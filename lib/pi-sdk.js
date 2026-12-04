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
 * 取 ModelRuntime：authPath 固定用户 ~/.pi/agent/auth.json；
 * apiKey 优先用调用方给的（设置页每探机模型 key），缺省读进程 env。
 */
async function ensureRuntime(sdk, opts) {
  if (modelRuntime) return modelRuntime;
  const home = process.env.HOME || process.env.USERPROFILE || '~';
  const { join } = await import('node:path');
  const authPath = join(home, '.pi', 'agent', 'auth.json');
  let credentials;
  try {
    const mod = await import('@earendil-works/pi-coding-agent/dist/core/runtime-credentials.js');
    const store = new mod.RuntimeCredentials({
      read: async () => undefined, list: async () => [], modify: async () => undefined, delete: async () => {},
    });
    credentials = store;
    modelRuntime = { runtime: null, store };
  } catch {
    credentials = undefined;
    modelRuntime = { runtime: null, store: null };
  }
  const { ModelRuntime } = sdk;
  const runtime = await ModelRuntime.create({ credentials, authPath });
  // 默认 key 注入：opencode-go 走 OPENCODE_GO_KEY（进程 env），免得无 model 参数时鉴权不过。
  try {
    const key = process.env.OPENCODE_GO_KEY || process.env.OPENCODE_API_KEY;
    if (key && modelRuntime.store) modelRuntime.store.setRuntimeApiKey('opencode-go', key);
  } catch { /* 忽略 */ }
  modelRuntime.runtime = runtime;
  return modelRuntime;
}

/**
 * 解析 model 参数：`provider/id` 或裸 id（默认 provider=opencode-go）。
 * apiKey 注入 runtime（opencode-go 的 OPENCODE_GO_KEY 经 env 或调用方透传）。
 */
function resolvePiModel(modelRuntime, modelArg, apiKey) {
  if (!modelArg) return undefined;
  const slash = String(modelArg).indexOf('/');
  const provider = slash > 0 ? String(modelArg).slice(0, slash) : 'opencode-go';
  const id = slash > 0 ? String(modelArg).slice(slash + 1) : String(modelArg);
  const found = modelRuntime.getModels(provider).find((m) => m.id === id)
    ?? modelRuntime.getModels(provider).find((m) => m.id.includes(id))
    ?? modelRuntime.getModels(provider)[0];
  if (!found) throw new Error(`warp-prism: pi 无可用模型 ${modelArg}（provider ${provider} 无模型）`);
  if (apiKey && modelRuntime.store) {
    try { modelRuntime.store.setRuntimeApiKey(provider, apiKey); } catch { /* 忽略 */ }
  }
  return provider === 'opencode-go'
    ? { ...found, headers: { ...(found.headers ?? {}), 'x-opencode-session': `dsh-warp-${Date.now().toString(36)}` } }
    : found;
}

/**
 * 取/建 SDK 会话：有 probeSession（pi session id）则 open 续轮否则新建。
 * @param {object} sdk - SDK 模块。
 * @param {object} opts - {sessionDir, cwd, probeSession?, model?, thinkingLevel?, apiKey?}。
 */
async function getSession(sdk, opts) {
  const key = `${opts.cwd}::${opts.probeSession ?? 'new'}`;
  const hit = sessions.get(key);
  if (hit) return { session: hit, continued: Boolean(opts.probeSession) };
  const { createAgentSession, SessionManager, DefaultResourceLoader, SettingsManager } = sdk;
  const { getAgentDir, createCodemodeExtension, createToolSearchExtension, createMcpExtension } = sdk;
  let sessionManager;
  if (opts.probeSession) {
    const path = SessionManager.findById(opts.cwd, opts.probeSession, opts.sessionDir);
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
  const rt = await ensureRuntime(sdk, opts);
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
  const model = resolvePiModel(rt, opts.model, opts.apiKey);
  if (model) kwargs.model = model;
  if (opts.thinkingLevel) kwargs.thinkingLevel = opts.thinkingLevel;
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
 * SDK 派遣一次：prompt → waitForIdle → 取答案。
 * @param {object} opts - {task, cwd, sessionDir, stateDir?, probeSession?, model?, effort?, signal, modelRuntime}。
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
    if (opts.effort && typeof session.setThinkingLevel === 'function') {
      try { session.setThinkingLevel(opts.effort); } catch { /* 模型不支持就用默认 */ }
    }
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
    debug('pi-sdk.done', { ms: Date.now() - t0, continued, cancelled: aborted, events: [...new Set(events)].join(','), probeSession, answerChars: answer.length });
    return { answer, probeSession, cancelled: aborted, continued };
  } finally {
    try { opts.signal?.removeEventListener?.('abort', onAbort); } catch { /* 忽略 */ }
  }
}

/** 丢弃某会话的 SDK 会话（映射删了下次即新建；CLI 侧文件不动）。 */
export function dropPiSession(cwd, probeSession) {
  sessions.delete(`${cwd}::${probeSession ?? 'new'}`);
}
