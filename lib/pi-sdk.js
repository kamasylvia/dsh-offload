/**
 * pi SDK 直调：折跃模式 pi 探机不再 spawn 子进程，
 * in-process `createAgentSession()` + `prompt()` + `waitForIdle()` + 事件收答案。
 *
 * 依赖 `@earendil-works/pi-coding-agent`（package.json dependencies，npm 安装）。
 * 用量恢复前（opencode-go 额度空）真机验证不了，先写代码后驗。
 *
 * @module dsh-warp-prism/pi-sdk
 */

import { debug } from './debug.js';

/**
 * 代理注入（undici 不认 http_proxy env；opencode-go zen 网关 RegionError 需走代理）。
 * DSH 宿主带终端代理时进程 env 即有；直连环境下 ProxyAgent 构造失败就跳过。
 */
let proxyInstalled = false;
async function ensureProxy() {
  if (proxyInstalled) return;
  proxyInstalled = true;
  const url = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy;
  if (!url) return;
  try {
    const { ProxyAgent, setGlobalDispatcher } = await import('undici');
    setGlobalDispatcher(new ProxyAgent(url));
    debug('pi-sdk.proxy', { url: String(url).replace(/:[^:@/]+@/, ':***@') });
  } catch {
    // undici 不可用就直连。
  }
}

let sdkMod = null;
let sdkLoadError = null;

/** 懒加载 SDK（桌面端常驻进程只 load 一次，失败记错不再试）。 */
async function loadSdk() {
  if (sdkMod) return sdkMod;
  if (sdkLoadError) throw sdkLoadError;
  try {
    sdkMod = await import('@earendil-works/pi-coding-agent');
    return sdkMod;
  } catch (error) {
    sdkLoadError = error;
    throw new Error(`warp-prism: pi SDK 未安装或加载失败（npm i @earendil-works/pi-coding-agent）：${error?.message ?? error}`);
  }
}

/** 每个 dsh 会话 key 一份 AgentSession（内存常驻，不断联）。 */
const sessions = new Map();

/** 单例 ModelRuntime（authPath 指用户 pi 目录，credentials 叠 runtime key）。 */
let modelRuntime = null;

/**
 * 取 ModelRuntime：只用用户自己的 pi 认证（`~/.pi/agent/auth.json`）。
 * 模型/思考强度不归插件管——不在插件侧注入 key、不选模型，pi 用自己配置的默认。
 */
async function ensureRuntime(sdk) {
  if (modelRuntime) return modelRuntime;
  const home = process.env.HOME || process.env.USERPROFILE || '~';
  const { join } = await import('node:path');
  const authPath = join(home, '.pi', 'agent', 'auth.json');
  const { ModelRuntime } = sdk;
  const runtime = await ModelRuntime.create({ authPath });
  modelRuntime = { runtime };
  return modelRuntime;
}

/** 在 sessionDir 里按文件名找某 id 的会话文件（cwd 变过时 findById 会找不到）。 */
export function findSessionFile(sessionDir, id) {
  if (!sessionDir || !id) return null;
  try {
    const { readdirSync } = process.getBuiltinModule('node:fs');
    const { join } = process.getBuiltinModule('node:path');
    const hit = readdirSync(sessionDir).find((f) => f.endsWith('.jsonl') && f.includes(String(id)));
    return hit ? join(sessionDir, hit) : null;
  } catch {
    return null;
  }
}

/**
 * 取/建 SDK 会话：有 probeSession（pi session id）则 open 续轮否则新建。
 * @param {object} sdk - SDK 模块。
 * @param {object} opts - {sessionDir, cwd, probeSession?, signal?}。
 */
async function getSession(sdk, opts) {
  const key = `${opts.cwd}::${opts.probeSession ?? 'new'}`;
  const hit = sessions.get(key);
  if (hit) return { session: hit, continued: Boolean(opts.probeSession) };
  const { createAgentSession, SessionManager, DefaultResourceLoader, SettingsManager } = sdk;
  const { getAgentDir, createCodemodeExtension, createToolSearchExtension, createMcpExtension } = sdk;
  let sessionManager;
  if (opts.probeSession) {
    // findById 按 cwd 过滤；工作目录改过（或老映射写错 cwd）时按文件名兜底，别让续轮整条断掉。
    const path = SessionManager.findById(opts.cwd, opts.probeSession, opts.sessionDir)
      ?? findSessionFile(opts.sessionDir, opts.probeSession);
    if (!path) {
      sessions.delete(key);
      throw new Error(`warp-prism: pi 会话 ${opts.probeSession} 找不回（文件已删？），删映射后重试即建新会话`);
    }
    sessionManager = SessionManager.open(path, opts.sessionDir);
  } else {
    sessionManager = SessionManager.create(opts.cwd, opts.sessionDir);
  }
  // CLI 内建三扩展 SDK 默认不带：显式挂 extensionFactories（见 pi SDK examples/sdk/14-codemode-mcp.ts）。
  // DefaultResourceLoader 照常从 ~/.pi/agent/extensions/ 发现 todo.ts、subagent/ 等文件扩展。
  const resourceLoader = new DefaultResourceLoader({
    cwd: opts.cwd,
    agentDir: getAgentDir(),
    extensionFactories: [
      createCodemodeExtension({ mode: 'on' }),
      createToolSearchExtension(),
      createMcpExtension(),
    ],
  });
  await resourceLoader.reload();
  // codemode/tool_search 注册态 inactive：+ 前缀追加启用（不挤掉 MCP 工具）。
  const settingsManager = SettingsManager.create(opts.cwd);
  settingsManager.applyOverrides({ defaultTools: ['+codemode', '+tool_search'] });
  const rt = await ensureRuntime(sdk);
  const { buildWarpTools } = await import('./pi-tools.js');
  const kwargs = {
    cwd: opts.cwd,
    sessionManager,
    modelRuntime: rt.runtime,
    resourceLoader,
    settingsManager,
    // 全工具 + warp 桥工具（read/bash/edit/write 全开，MCP 跟 pi 默认）。
    customTools: await buildWarpTools({ stateDir: opts.stateDir ?? '' }),
  };
  const { session } = await createAgentSession(kwargs);
  // 触发 session_start：MCP 扩展此时后台连接各 server；连不上抛错不静默。
  try {
    await session.bindExtensions({});
  } catch (error) {
    debug('pi-sdk.bindExtensions', { error: error?.message ?? String(error) });
    throw new Error(`warp-prism: pi SDK bindExtensions 失败（MCP server 可能不可达）：${error?.message ?? error}`);
  }
  sessions.set(key, session);
  return { session, continued: Boolean(opts.probeSession) };
}

/** 从 assistant 消息提纯文本（只取 type=text 块；thinking 块跳过）。 */
function answerOf(messages) {
  const last = [...(messages ?? [])].reverse().find((m) => m?.role === 'assistant' && Array.isArray(m.content) && m.content.some((b) => b?.type === 'text' && typeof b.text === 'string' && b.text.length > 0));
  if (!last) return '';
  return last.content.filter((b) => b?.type === 'text' && typeof b.text === 'string' && b.text.length > 0).map((b) => b.text).join('\n\n');
}

/**
 * 从消息里取最后一次失败原因。pi SDK 不抛 API 错误：它把 4xx/429 塞在 assistant
 * 消息上（`stopReason: 'error'` + `errorMessage`），不读出来就会被当成「无答案」吞掉。
 * @param {object[]} messages - session.messages。
 * @returns {string} 错误文案（空串 = 无错误）。
 */
export function piErrorOf(messages) {
  for (const m of [...(messages ?? [])].reverse()) {
    if (m?.role !== 'assistant') continue;
    const msg = typeof m.errorMessage === 'string' ? m.errorMessage.trim() : '';
    if (msg) return msg;
    if (m.stopReason === 'error') return 'provider 返回错误（无 errorMessage）';
  }
  return '';
}

/**
 * SDK 派遣一次：prompt → waitForIdle → 取答案。
 * @param {object} opts - {task, cwd, sessionDir, stateDir?, probeSession?, signal}。
 * @returns {Promise<{answer, probeSession?, cancelled, continued}>} 字段与 runner.dispatch 对齐。
 */
export async function dispatchPi(opts) {
  await ensureProxy();
  const sdk = await loadSdk();
  const t0 = Date.now();
  // abort 透进 session.abort（DSH 停 → pi 停，同生共死不断联靠外层映射）。
  let aborted = false;
  const onAbort = () => { aborted = true; };
  try { opts.signal?.addEventListener?.('abort', onAbort, { once: true }); } catch { /* 忽略 */ }
  try {
    const { session, continued } = await getSession(sdk, opts);
    if (opts.signal?.aborted) return { answer: '', probeSession: undefined, cancelled: true, continued };
    const events = [];
    const unsub = session.subscribe((e) => { if (e?.type) events.push(e.type); });
    try {
      const abortProxy = () => session.abort().catch(() => {});
      try { opts.signal?.addEventListener?.('abort', abortProxy, { once: true }); } catch { /* 忽略 */ }
      try {
        await session.prompt(opts.task);
        await session.waitForIdle();
      } finally {
        try { opts.signal?.removeEventListener?.('abort', abortProxy); } catch { /* 忽略 */ }
      }
    } finally {
      unsub();
    }
    const probeSession = session.sessionManager?.getSessionId?.() ?? opts.probeSession;
    const answer = answerOf(session.messages);
    // SDK 不抛 API 错误：先读消息上的失败原因，再把空答案当「无答案」报（否则 429/401 全被吞）。
    const failure = aborted ? '' : piErrorOf(session.messages);
    if (failure) {
      debug('pi-sdk.failed', { ms: Date.now() - t0, reason: failure.slice(0, 200), probeSession });
      throw new Error(`warp-prism: pi 调用失败（${probeSession ?? 'new'}）：${failure.slice(0, 1024)}`);
    }
    // 空答案诊断：只记角色/块类型，不记正文（形状变了要能一眼看出来）。
    if (!answer) {
      const msgs = session.messages ?? [];
      debug('pi-sdk.no-answer', {
        count: msgs.length,
        tail: msgs.slice(-3).map((m) => ({ role: m?.role, blocks: Array.isArray(m?.content) ? m.content.map((b) => b?.type) : typeof m?.content })),
      });
    }
    debug('pi-sdk.done', { ms: Date.now() - t0, continued, cancelled: aborted, events: [...new Set(events)].join(','), probeSession, answerChars: answer.length });
    return { answer, probeSession, cancelled: aborted, continued };
  } finally {
    try { opts.signal?.removeEventListener?.('abort', onAbort); } catch { /* 忽略 */ }
  }
}

/**
 * 丢弃某 pi 会话的内存副本（映射被删/会话被回收时调，避免常驻进程持续占着）。
 * 键是 `${cwd}::${sessionId}`：按 id 匹配所有 cwd（工作目录可能改过）。
 * @param {string} probeSession - pi 会话 id。
 * @returns {number} 丢弃的条数。
 */
export function dropPiSession(probeSession) {
  if (!probeSession) return 0;
  let dropped = 0;
  const suffix = `::${String(probeSession)}`;
  for (const key of [...sessions.keys()]) {
    if (key.endsWith(suffix)) {
      sessions.delete(key);
      dropped += 1;
    }
  }
  return dropped;
}
