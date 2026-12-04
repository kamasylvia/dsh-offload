/**
 * dsh-warp-prism host：多探机 provider 注册 + warp_probe 分发工具 +
 * 设置页 HTTP API。
 *
 * 会话绑定：sessions.json {dshKey: {worker, probeSession}}，原子写盘，
 * 重启 DSH 映射还在（resume 续轮）。
 * 记忆：全在探机侧；DSH 只存 id 映射。
 *
 * @module dsh-warp-prism
 */

import { randomUUID } from 'node:crypto';
import { watch } from 'node:fs';
import { join } from 'node:path';

import { debug } from './debug.js';

import { loadWorkers, parseSimpleYaml } from './workers.js';
import { CLI_CATALOG, toYaml } from './scan.js';
import { dispatch, ensureWarpMcp, extractAnswer } from './runner.js';
import {
  DEFAULT_CONFIG,
  drainSteerQueue,
  ensureDir,
  proxyEnvForConfig,
  readConfig,
  readHealth,
  readReviewSessions,
  readSessions,
  resolveStateDir,
  setReviewSession,
  writeConfig,
  writeSessions,
} from './store.js';
import { installWorkersRoutes } from './http.js';
import { advanceReview, gateDecision, parseVerdict, reviewReminder, tallyReports } from './review.js';

export const name = 'warp-prism';
/** 插件版本号（设置页 footer 展示，诊断宿主跑的是哪版）。 */
export const PLUGIN_VERSION = '0.7.5';
/** tools 进注入：warp_probe 分发工具必须注册成功，不止拿 subagents。 */
export const inject = ['subagents', 'tools'];

/** 最大整轮时长缺省（透给 CLI 的 resume/新会话，同 dsh-subagent-omp 语义）。 */
const DEFAULT_MAX_TIME = '2h';

/** Config schema 见 ./schema.js（手写 descriptor，零运行时依赖，模块加载必不挂）。 */
export { Config } from './schema.js';

/** maxTime "30m"/"2h" → ms（沿用 dsh-subagent-omp 的形状校验）。 */
const MAX_TIME_RE = /^(\d+(?:\.\d+)?)([smh])$/;
function maxTimeToMs(value) {
  const m = MAX_TIME_RE.exec(String(value));
  if (!m) throw new Error(`warp-prism: maxTime 非法 "${value}"（如 30m/2h）`);
  const n = Number(m[1]);
  return n * (m[2] === 's' ? 1000 : m[2] === 'm' ? 60000 : 3600000);
}

/** seam 能力：外部进程后端，无复用（抄 dsh-subagent-omp 的 NO_START_CAPABILITIES）。 */
const NO_START_CAPABILITIES = Object.freeze({
  depthLimit: false,
  agentOptions: false,
  continuable: false,
  fork: false,
});

/** DSH 会话键：parent.session 的稳定 id，取不到回 cwd，再取不到回 global。 */
/**
 * 探机工作目录：DSH 的 agent 没有顶层 `cwd`，工作区路径在 `agent.session.cwd`。
 * 取不到才回退 config 的 cwd / 宿主进程 cwd（后者是 DSH 安装目录，容易让探机读错上下文）。
 * @param {object} agent - exec.agent。
 * @returns {string|undefined} 目录。
 */
export function workspaceCwdOf(agent) {
  const direct = agent?.cwd;
  if (typeof direct === 'string' && direct.length > 0) return direct;
  const scoped = agent?.session?.cwd;
  if (typeof scoped === 'string' && scoped.length > 0) return scoped;
  return undefined;
}

export function sessionKeyOf(parent, cwd) {
  const session = parent?.session;
  for (const field of ['id', 'sessionId', 'key']) {
    const value = session?.[field];
    if (typeof value === 'string' && value.length > 0) return `session:${value}`;
    if (typeof value === 'number') return `session:${value}`;
  }
  if (typeof cwd === 'string' && cwd.length > 0) return `cwd:${cwd}`;
  return 'global';
}

/**
 * 会话映射落盘：读-改-写在同一同步 tick 内完成。
 * 探机不再限并发，异步 dispatch 回来后才写；同步读改写避免并发互覆。
 */
function recordSession(state, mapKey, value) {
  const sessions = readSessions(state.stateDir);
  sessions[mapKey] = value;
  writeSessions(state.stateDir, sessions);
}

function loggerOf(ctx) {
  const source = ctx?.logger;
  const call = (level, message) => {
    try {
      source?.[level]?.(message);
    } catch {
      // 日志永不打断派遣。
    }
  };
  return {
    info: (message) => call('info', message),
    warn: (message) => call('warn', message),
    error: (message) => call('error', message),
  };
}

/**
 * 探机 provider：provider 名 = 探机 id（tool-subagent 行 provider: <id> 对应）。
 */
class WorkerProvider {
  constructor(id, state) {
    this.name = id;
    this.state = state;
    this.ctx = state.ctx;
    this.capabilities = NO_START_CAPABILITIES;
    this.inheritsParentContext = false;
  }

  async start(request) {
    const state = this.state;
    const workerId = this.name;
    const logger = state.logger;
    await state.workersReady;
    let cwd = request.cwd;
    if (typeof cwd !== 'string' || cwd.length === 0) cwd = state.defaultCwd ?? process.cwd();
    if (request.signal.aborted) throw new Error(`warp-prism: ${workerId} 请求已取消`);
    const key = sessionKeyOf(request.parent, cwd);
    const mapKey = `${key}::${workerId}`;
    return (async () => {
      const task = textTask(request.prompt);
      const sessions = readSessions(state.stateDir);
      const stored = sessions[mapKey];
      const t0 = Date.now();
      debug('provider.start', { probe: workerId, cwd, chars: task.length, resumed: Boolean(stored?.probeSession) });
      const outcome = await dispatch(
        state.worker(workerId),
        {
          task,
          cwd,
          probeSession: stored?.probeSession,
          maxTimeMs: maxTimeToMs(state.maxTime),
          sessionDir: join(state.stateDir, 'probe-sessions', workerId),
          env: state.env,
        },
      );
      if (outcome.probeSession) {
        recordSession(state, mapKey, { probe: workerId, probeSession: outcome.probeSession, updatedAt: new Date().toISOString() });
      }
      debug('provider.done', { probe: workerId, exit: outcome.exitCode, ms: Date.now() - t0, answerChars: outcome.answer.length, session: outcome.probeSession ?? null });
      const output = outcome.answer;
      if (request.signal.aborted) return { output: [{ type: 'text', text: output }], stopReason: 'aborted' };
      if (outcome.exitCode === 0 && output.length > 0) {
        logger.info?.(`warp-prism: ${workerId} ${outcome.continued ? '续轮' : '首轮'} ${Date.now() - t0}ms`);
        return { output: [{ type: 'text', text: output }], stopReason: 'completed' };
      }
      const detail = outcome.stderrTail ? `\n${outcome.stderrTail.slice(-2048)}` : '';
      return {
        output: [{ type: 'text', text: output }],
        stopReason: 'error',
        diagnostic: `Product subagent failure (product: ${workerId}; stage: turn; exit code: ${String(outcome.exitCode)}; signal: ${String(outcome.signal)})${detail}`,
      };
    }).then(
      (result) => ({
        id: randomUUID(),
        result: Promise.resolve(result),
        dispose() {},
      }),
      (error) => ({
        id: randomUUID(),
        result: Promise.resolve({
          output: [{ type: 'text', text: '' }],
          stopReason: 'error',
          diagnostic: `warp-prism: ${workerId} 派遣失败: ${error?.message ?? String(error)}`.slice(0, 4096),
        }),
        dispose() {},
      }),
    );
  }
}

function textTask(prompt) {
  const parts = Array.isArray(prompt) ? prompt : [prompt];
  const text = parts
    .filter((p) => p && (p.type === 'text' || typeof p.text === 'string'))
    .map((p) => p.text)
    .join('\n')
    .trim();
  if (!text) throw new Error('warp-prism: 空任务');
  return text;
}


/**
 * 可选用探机 id 列表：config.enabled 保序 + 插件管理的 agents.d/*.yml 补齐
 * （已添加但尚未勾选也列出；execute 仍以 enabled 校验）。
 */
export function listWorkerChoices(config, stateDir) {
  const ids = [];
  for (const id of config?.enabled ?? []) {
    const s = String(id);
    if (s && !ids.includes(s)) ids.push(s);
  }
  try {
    const { readdirSync, readFileSync } = process.getBuiltinModule('node:fs');
    const dir = join(stateDir, 'agents.d');
    const files = readdirSync(dir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml')).sort();
    for (const f of files) {
      try {
        const parsed = parseSimpleYaml(readFileSync(join(dir, f), 'utf8'), join(dir, f));
        const s = String(parsed?.id ?? '');
        if (s && !ids.includes(s)) ids.push(s);
      } catch {
        // 坏 YAML 由异步 refreshWorkers 报错指明文件行；描述列举时跳过。
      }
    }
  } catch {
    // 无 agents.d：只用 enabled。
  }
  return ids;
}
/**
 * 折跃默认探机：显式 defaultProbe 可用就用它否则 enabled 里第一个有定义的。
 * 全部不可用返回 ''（调用方负责报「没有可用探机」）。
 */
export function resolveDefaultProbe(state) {
  const enabled = (state.config.enabled ?? DEFAULT_CONFIG.enabled).filter((id) => state.workers.has(id));
  const builtin = enabled.find((id) => state.workers.get(id)?.builtin === true);
  if (builtin && !state.config.defaultProbe) return builtin;
  const pref = String(state.config.defaultProbe ?? '');
  return pref && enabled.includes(pref) ? pref : (enabled[0] ?? '');
}

/** 同上，但只用 config + 目录（工具描述在 workers 加载前后都能算）。 */
function defaultChoiceOf(config, stateDir) {
  const ids = listWorkerChoices(config, stateDir);
  const pref = String(config?.defaultProbe ?? '');
  return pref && ids.includes(pref) ? pref : (ids[0] ?? '');
}

export { mergeConfig };

/** warp_probe 工具描述：每次调用即时重算，保证列出当前可选 id。 */
function workerDescriptionOf(config, stateDir) {
  const ids = listWorkerChoices(config, stateDir);
  if (ids.length === 0) {
    return '当前没有可用探机：请提示用户打开「设置 → 折跃棱镜」（或会话右侧「折跃棱镜」页）添加并启用至少 1 台探机，再重试转交。';
  }
  const def = defaultChoiceOf(config, stateDir);
  const relayNote = config?.mode === 'relay'
    ? `折跃模式可省略 probe，省略即转给默认探机 "${def}"（Probe：跑任务的命令行助手，如 omp）。`
    : '';
  return `probe 可选: ${ids.join(', ')}。把自包含任务转交给本地 CLI 探机（会话级绑定，自动续轮）。` +
    'probe 只能填上述可选值之一，严禁自造（"default" 等无效值会被拒绝）；task 写完整任务。' +
    relayNote + '自定义 YAML 探机只走这个工具。';
}

/** warp_probe 的 probe 参数说明：同上，随启用列表刷新。 */
function workerChoicesOf(config, stateDir) {
  const ids = listWorkerChoices(config, stateDir);
  if (ids.length === 0) return '当前没有可用探机先提示用户到「设置 → 折跃棱镜」添加并启用。';
  return `探机 id（只能是可选值之一：${ids.join(', ')}；折跃模式可省略，默认 ${defaultChoiceOf(config, stateDir)}）。`;
}
/**
 * 行配置（原生设置表单）与 config.yml 文件同源合并：
 * 行优先；首轮 apply 时行全为 schema 缺省且文件有定制则采纳文件（一次性导入）。
 * 之后行每次重载都写回文件（watcher 有回环 guard），两处永不分叉。
 */
function mergeConfig(rawConfig, stateDir, logger) {
  // 空数组视同缺省：设置页多选全不勾时表单写回 []，?? 兜不住，
  // 直接穿过会覆盖 DEFAULT ['omp'] 致启用列表为空（用户实测折跃模式报错）。
  // 空 ≠ 禁用全部，一律回退默认；文件另有定制则仍采纳文件。
  if (Array.isArray(rawConfig.enabled) && rawConfig.enabled.length === 0) {
    logger.warn('warp-prism: 行配置 enabled 为空数组，视同缺省回退默认');
  }
  const row = {
    mode: rawConfig.mode ?? DEFAULT_CONFIG.mode,
    orchestratorStyle: rawConfig.orchestratorStyle ?? DEFAULT_CONFIG.orchestratorStyle,
    enabled: (Array.isArray(rawConfig.enabled) && rawConfig.enabled.length > 0)
      ? rawConfig.enabled
      : DEFAULT_CONFIG.enabled,
  };
  let file;
  try {
    file = readConfig(stateDir);
  } catch (error) {
    logger.warn(`warp-prism: 配置读取失败，用默认: ${error.message}`);
    file = { ...DEFAULT_CONFIG };
  }
  const rowPristine =
    row.mode === DEFAULT_CONFIG.mode &&
    row.orchestratorStyle === DEFAULT_CONFIG.orchestratorStyle &&
    JSON.stringify([...row.enabled].sort()) === JSON.stringify([...DEFAULT_CONFIG.enabled].sort());
  const fileCustomized =
    file.mode !== DEFAULT_CONFIG.mode ||
    file.orchestratorStyle !== DEFAULT_CONFIG.orchestratorStyle ||
    JSON.stringify([...file.enabled].sort()) !== JSON.stringify([...DEFAULT_CONFIG.enabled].sort());
  let merged;
  if (rowPristine && fileCustomized) {
    logger.info('warp-prism: 行配置为缺省，采纳 config.yml 定制');
    merged = file;
  } else {
    merged = row;
  }
  // 代理配置行不管：文件有就保留（设置页自有表单 + 热加载都走它）。
  merged = { ...merged, proxyUrl: file.proxyUrl ?? DEFAULT_CONFIG.proxyUrl, proxyWorkers: file.proxyWorkers ?? { ...DEFAULT_CONFIG.proxyWorkers }, defaultProbe: file.defaultProbe ?? '', khalaRelay: file.khalaRelay ?? DEFAULT_CONFIG.khalaRelay, order: file.order ?? [...DEFAULT_CONFIG.order] };
  // 文件手改出空 enabled 同样回退（写回时自愈文件；watcher 热加载口同步兜底）。
  if (!Array.isArray(merged.enabled) || merged.enabled.length === 0) {
    logger.warn('warp-prism: 合并后 enabled 为空，视同缺省回退默认');
    merged = { ...merged, enabled: [...DEFAULT_CONFIG.enabled] };
  }
  // 内置探机不可删 → 必须在 enabled 里；老 config.yml（只有 omp）自动补上，不用用户手改。
  const builtins = CLI_CATALOG.filter((c) => c.builtin === true).map((c) => String(c.id));
  const missing = builtins.filter((id) => !merged.enabled.includes(id));
  if (missing.length > 0) merged = { ...merged, enabled: [...missing, ...merged.enabled] };
  return merged;
}

/** 给 lane 的复审指令：只认最后一行 JSON。 */
function reviewPromptOf(target, laneIndex) {
  return [
    `你是第 ${laneIndex + 1} 路独立代码/方案审查。只找真实缺陷（错误、风险、不一致、缺失），风格意见不算。`,
    '审查对象：',
    String(target).slice(0, 12000),
    '',
    '最后必须只输出一行 JSON（前面不要解释）：',
    '{"verdict":"pass"|"fail","violations":[{"family":"稳定短标识","severity":"error"|"minor","summary":"一句话"}]}',
    '没有真实缺陷时 verdict 为 pass、violations 为空数组。family 用同一问题的稳定标识，便于跨 lane 归族。',
  ].join('\n');
}

/**
 * 内置 pi 常驻：每次启动保证 agents.d/pi.yml 与目录一致（builtin 不可删改，
 * 用户手改/手删会被覆写回来）。omp 仍走一次性 seed（删掉不再种）。
 */
function ensureDefaultWorker(stateDir) {
  const fs = process.getBuiltinModule('node:fs');
  const dir = join(stateDir, 'agents.d');
  // pi 内置：目录即事实源，每次覆写（用户改名/改参不持久，设置页只留启用+代理+模型）。
  try {
    const pi = CLI_CATALOG.find((c) => c.id === 'pi');
    if (pi) fs.writeFileSync(join(dir, 'pi.yml'), toYaml({ ...pi, builtin: true }), 'utf8');
  } catch (error) {
    debug('seed.pi', { error: String(error?.message ?? error) });
  }
  const marker = join(dir, '.seeded');
  if (fs.existsSync(marker)) return;
  if (!fs.existsSync(join(dir, 'omp.yml')) && !fs.existsSync(join(dir, 'omp.yaml'))) {
    fs.writeFileSync(join(dir, 'omp.yml'), toYaml(CLI_CATALOG.find((c) => c.id === 'omp')), 'utf8');
  }
  fs.writeFileSync(marker, '', 'utf8');
}

export function apply(ctx, rawConfig = {}) {
  const logger = loggerOf(ctx);
  const stateDir = resolveStateDir(rawConfig.stateDir);
  ensureDir(stateDir);
  ensureDir(join(stateDir, 'agents.d'));
  ensureDefaultWorker(stateDir);
  const config = mergeConfig(rawConfig, stateDir, logger);
  debug('apply', { mode: config.mode, enabled: config.enabled, stateDir, maxTime: rawConfig.maxTime ?? DEFAULT_MAX_TIME });

  const state = {
    ctx,
    logger,
    stateDir,
    config,
    maxTime: rawConfig.maxTime ?? DEFAULT_MAX_TIME,
    env: rawConfig.env ?? {},
    defaultCwd: rawConfig.cwd,
    workers: new Map(),
    probes: {},
    loadErrors: [],
    workersReady: Promise.resolve(),
    worker(id) {
      const def = this.workers.get(id);
      if (!def) throw new Error(`warp-prism: 未知探机 "${id}"`);
      return def;
    },
  };
  // 探机递话队列收割（warp_steer：pi 走 pi-tools、omp 走 mcp-server，都落 steer.json）：
  // 只写不读等于丢话，这里在轮次结束前读空文件并喂回 agent，让探机真能把话递到。
  const drainSteer = () => drainSteerQueue(join(stateDir, 'steer.json'));
  try {
    ctx.on?.('agent/turn-stopping', ({ agent }) => {
      if (!agent) return;
      let messages;
      try {
        messages = drainSteer();
      } catch (error) {
        logger.warn(`warp-prism: 读取探机递话失败: ${String(error?.message ?? error)}`);
        return;
      }
      if (messages.length === 0) return;
      debug('steer.drain', { count: messages.length });
      try {
        agent.steer({
          content: [{ type: 'text', text: `探机递话：\n${messages.map((m) => `- ${m}`).join('\n')}` }],
          source: { kind: 'dsh-warp-prism' },
        });
      } catch (error) {
        logger.warn(`warp-prism: 探机递话 steer 失败: ${String(error?.message ?? error)}`);
      }
    });
  } catch (error) {
    logger.warn(`warp-prism: 注册探机递话收割失败: ${String(error?.message ?? error)}`);
  }

  // 每轮复审门禁状态：派发次数 / 复审是否闭环 / 已 steer 次数。
  const turnStates = new WeakMap();
  const turnStateOf = (agent) => {
    if (!agent || typeof agent !== 'object') return null;
    let ts = turnStates.get(agent);
    if (!ts) {
      ts = { delegates: 0, approved: false, steers: 0 };
      turnStates.set(agent, ts);
    }
    return ts;
  };
  // 关键：先加载探机定义；provider.start / warp_probe 都会 await。
  state.workersReady = refreshWorkers(state);
  // provider 注册表：id → disposer。热加载靠它撤销旧 provider 再注册新的。
  state.providerDisposers = new Map();
  state.syncProviders = () => syncProviders(state, logger);
  state.syncProviders();
  // warp_probe 描述首行动态列出可选探机（session-58df58ca 教训：
  // 静态描述没给可选值，模型自造 probe:"default" 白白浪费一轮）。
  // 来源 = config.enabled + 插件管理的 agents.d/*.yml 同步扫描补齐。
  // 描述与参数在启用列表变化时就地改写（host 每次列工具都读当前值），
  // 所以加/删探机后模型立刻看到新 id，不用重启桌面端。
  const workerTool = {
    name: 'warp_probe',
    description: workerDescriptionOf(config, stateDir),
    parameters: {
      type: 'object',
      properties: {
        probe: { type: 'string', description: workerChoicesOf(config, stateDir) },
        task: { type: 'string', description: '完整任务文本。' },
        description: { type: 'string', description: '3-5 词短描述，用于展示。' },
      },
      required: ['task'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      await state.workersReady;
      // 折跃模式允许省略 probe：落到默认探机（设置页卡片头「设为默认」）。
      const explicit = String(args.probe ?? '');
      const workerId = explicit || (state.config.mode === 'relay' ? resolveDefaultProbe(state) : '');
      debug('tool.warp_probe', { probe: workerId, chars: String(args.task ?? '').length });
      if (!workerId) {
        throw new Error('warp-prism: 未指定探机，且当前没有默认探机。请提示用户到「设置 → 折跃棱镜」点某台探机的「设为默认」。');
      }
      const usable = (state.config.enabled ?? DEFAULT_CONFIG.enabled).filter((x) => state.workers.has(x));
      if (usable.length === 0) {
        throw new Error('warp-prism: 当前没有可用探机。请提示用户打开「设置 → 折跃棱镜」（或会话右侧「折跃棱镜」页）添加并启用至少 1 台探机。');
      }
      if (!state.workers.has(workerId)) {
        throw new Error(`warp-prism: 未知探机 "${workerId}"（可选：${[...state.workers.keys()].join(', ') || 'omp'}）`);
      }
      // 启用列表运行时判断（热加载后 state.config 已换新）：不缓存 Set。
      if (!(state.config.enabled ?? DEFAULT_CONFIG.enabled).includes(workerId)) {
        throw new Error(`warp-prism: 探机 "${workerId}" 未启用（设置页勾选后即时生效）`);
      }
      const parent = exec?.agent;
      const gateState = turnStateOf(parent);
      if (gateState) {
        gateState.delegates += 1;
        gateState.approved = false; // 新一轮委派让之前的复审结论失效
      }
      const cwd = workspaceCwdOf(parent) ?? state.defaultCwd ?? process.cwd();
      const key = sessionKeyOf(parent, typeof cwd === 'string' ? cwd : process.cwd());
      const mapKey = `${key}::${workerId}`;
      return (async () => {
        const sessions = readSessions(state.stateDir);
        const stored = sessions[mapKey];
        // 折跃卡拉：joined（默认）= 同生共死，DSH 取消即杀探机；severed = 各过各的，不透 signal。
        const khala = state.config.khalaRelay ?? 'joined';
        // SDK 直调（pi：in-process 会话；omp 等保持 spawn）。SDK 不可用/失败即抛错不回退 spawn（语义不同，静默回退会丢上下文）。
        const def = state.worker(workerId);
        const task = String(args.task ?? '');
        const taskCwd = typeof cwd === 'string' ? cwd : process.cwd();
        let outcome;
        if (def.sdk === true) {
          const { dispatchPi } = await import('./pi-sdk.js');
          outcome = await dispatchPi({
            task,
            cwd: taskCwd,
            stateDir: state.stateDir,
            sessionDir: join(state.stateDir, 'probe-sessions', workerId),
            probeSession: stored?.probeSession,
            signal: khala === 'joined' ? (exec?.signal ?? exec?.agent?.signal) : undefined,
            // 模型/思考强度不归插件管：pi SDK 用自己 ~/.pi 的配置（auth.json + 模型角色）。
          });
        } else {
          // omp 系：注入 warp MCP 桥（.omp/mcp.json project 层，幂等只增不改）。
          if (def.command === 'omp') {
            try {
              const { fileURLToPath } = await import('node:url');
              const here = join(fileURLToPath(new URL('.', import.meta.url)), 'mcp-server.js');
              ensureWarpMcp(taskCwd, here, state.stateDir);
            } catch { /* 注入失败不拦派遣 */ }
          }
          outcome = await dispatch(def, {
            task,
            cwd: taskCwd,
            probeSession: stored?.probeSession,
            signal: khala === 'joined' ? (exec?.signal ?? exec?.agent?.signal) : undefined,
            maxTimeMs: maxTimeToMs(state.maxTime),
            sessionDir: join(state.stateDir, 'probe-sessions', workerId),
            env: { ...state.env, ...proxyEnvForConfig(state.config, workerId) },
            // 模型/思考强度不归插件管：CLI 用自己配置文件里的默认（见 README「模型与思考强度」）。
          });
        }
        if (outcome.probeSession) {
          // 不断联：取消也写映射（已吐 stdout 里提了 session id），下次同会话可续。
          recordSession(state, mapKey, { probe: workerId, probeSession: outcome.probeSession, updatedAt: new Date().toISOString() });
        }
        if (outcome.cancelled === true) throw new Error(`warp-prism: ${workerId} 已中断（DSH 侧取消；上下文保留下次同会话可续）`);
        if (outcome.answer) return outcome.answer;
        if (outcome.exitCode != null && outcome.exitCode !== 0) throw new Error(`warp-prism: ${workerId} 失败 (exit ${String(outcome.exitCode)}): ${String(outcome.stderrTail ?? '').slice(-1024)}`);
        throw new Error(`warp-prism: ${workerId} 无答案${outcome.stderrTail ? `：${String(outcome.stderrTail).slice(-512)}` : ''}`);
      })();
    },
  };
  state.workerTool = workerTool;
  // 自定义探机分发工具（tool 名 warp_probe，probe 参数选探机；兼容旧参数名 worker）。
  try {
    ctx.tools?.register?.(workerTool);
  } catch (error) {
    logger.warn(`warp-prism: 注册 warp_probe 失败: ${error.message}`);
  }

  // 多路复审：插件自己并发派 lane（独立会话），票数/轮次/停滞全部代码判定。
  const reviewTool = {
    name: 'warp_probe_review',
    description: '多路复审（塔台模式、独立开关）：并发派发独立 lane 会话审查同一目标按票数/轮次/停滞自动判定。本会话开启后，派发过 warp_probe 的轮次必须先闭环才能结束（硬门禁）。lane 建议用不同 CLI/模型 的探机。',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '要复审的目标（任务描述、diff、文件路径或产出摘要）。' },
        probes: {
          type: 'array',
          items: { type: 'string' },
          description: '指定 lane 探机 id；缺省用全部已启用探机。',
        },
      },
      required: ['target'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      await state.workersReady;
      const ts = turnStateOf(exec?.agent);
      const cfg = state.config;
      const review = { ...DEFAULT_CONFIG.review, ...(cfg.review ?? {}) };
      const enabled = (cfg.enabled ?? DEFAULT_CONFIG.enabled).filter((id) => state.workers.has(id));
      const requested = (Array.isArray(args.probes) ? args.probes : []).map(String);
      const wanted = requested.length > 0 ? requested : enabled;
      const lanes = wanted.filter((id, i) => state.workers.has(id) && wanted.indexOf(id) === i);
      const target = String(args.target ?? '').trim();
      if (!target) throw new Error('warp_probe_review: target 不能为空');
      if (lanes.length < review.minValidLanes) {
        if (ts) ts.approved = true; // 无法复审 → 转人工，允许本轮结束
        throw new Error(`warp_probe_review: 有效 lane ${lanes.length} < 最少 ${review.minValidLanes}，已标记转人工（本轮可结束）。请添加/启用更多探机。`);
      }
      const cwd = workspaceCwdOf(exec?.agent) ?? state.defaultCwd ?? process.cwd();
      // 会话内显式调用 = 本会话开启多路复审（新会话仍读设置项）。
      setReviewSession(state.stateDir, sessionKeyOf(exec?.agent, cwd), true);
      const runId = randomUUID();
      const results = [];
      const history = { streak: 0, round: 0, firstSeen: new Map(), lastSeen: new Map() };
      let last = null;
      let lastTally = { counted: [], advisory: [], validLanes: 0 };
      while (true) {
        const round = history.round + 1;
        const reports = await Promise.all(lanes.map(async (lane, i) => {
          const outcome = await dispatch(state.worker(lane), {
            task: reviewPromptOf(target, i),
            cwd,
            maxTimeMs: maxTimeToMs(state.maxTime),
            sessionDir: join(state.stateDir, 'review-sessions', runId, `${lane}-${round}`),
            env: { ...state.env, ...proxyEnvForConfig(cfg, lane) },
          });
          if (outcome.exitCode !== 0 || !outcome.answer) return null;
          const verdict = parseVerdict(outcome.answer);
          if (!verdict) return null;
          return { lane, verdict };
        }));
        const valid = reports.filter(Boolean);
        lastTally = tallyReports(valid, review.minVotes);
        last = advanceReview(history, lastTally, review);
        history.streak = last.streak;
        history.round = last.round;
        results.push({ round, validLanes: lastTally.validLanes, counted: lastTally.counted.length, stop: last.stop });
        if (last.stop) break;
      }
      if (ts) ts.approved = true;
      const lines = [
        `多路复审：${last.stop === 'pass' ? 'PASS（闭环）' : `HANDOFF（${last.stop}）`} · ${last.round} 轮 · lane=${lanes.length} · 连续清洁 ${last.streak} 轮`,
        `阈值：清洁 ${review.cleanStreakClose} / 定罪 ${review.minVotes} 票 / 有效路 ${review.minValidLanes} / 上限 ${review.maxRounds} 轮 / 停滞 ${review.staleRounds} 轮`,
      ];
      if (lastTally.counted.length > 0) lines.push('计票违反：' + lastTally.counted.map((v) => `${v.family}(×${v.lanes.length})`).join('、'));
      if (lastTally.advisory.length > 0) lines.push('单路/次要（不计票，建议自查）：' + lastTally.advisory.map((v) => v.family).join('、'));
      if (last.stop !== 'pass') lines.push('已转人工：请人工复核上述未闭环项。');
      return lines.join('\n');
    },
  };
  try {
    ctx.tools?.register?.(reviewTool);
  } catch (error) {
    logger.warn(`warp-prism: 注册 warp_probe_review 失败: ${error.message}`);
  }

  // 硬门禁：轮次结束前检查复审是否闭环；未闭环就 steer 让轮次继续。
  try {
    ctx.on?.('agent/turn-stopping', ({ agent }) => {
      if (!agent) return;
      const ts = turnStates.get(agent);
      if (!ts) return;
      const cfg = state.config;
      const review = { ...DEFAULT_CONFIG.review, ...(cfg.review ?? {}) };
      const usableLanes = (cfg.enabled ?? DEFAULT_CONFIG.enabled).filter((id) => state.workers.has(id)).length;
      const sessionKey = sessionKeyOf(agent, workspaceCwdOf(agent));
      const overrideMap = readReviewSessions(state.stateDir);
      const override = typeof overrideMap[sessionKey] === 'boolean' ? overrideMap[sessionKey] : null;
      const reviewOn = override === null ? review.enabled === true : override;
      const decision = gateDecision({
        mode: cfg.mode,
        sessionReview: reviewOn,
        delegates: ts.delegates,
        approved: ts.approved,
        steers: ts.steers,
        maxRounds: review.maxRounds,
        usableLanes,
        minValidLanes: review.minValidLanes,
      });
      if (decision.action === 'steer') {
        ts.steers += 1;
        debug('review.gate.steer', { steers: ts.steers, delegates: ts.delegates });
        try {
          agent.steer({
            content: [{ type: 'text', text: reviewReminder(review) }],
            source: { kind: 'dsh-warp-prism' },
          });
        } catch (error) {
          logger.warn(`warp-prism: 复审门禁 steer 失败: ${String(error?.message ?? error)}`);
        }
        return;
      }
      if (decision.action === 'allow') debug('review.gate.allow', { reason: decision.reason });
      turnStates.delete(agent);
    });
  } catch (error) {
    logger.warn(`warp-prism: 注册复审门禁失败: ${error.message}`);
  }

  // 设置页 HTTP API：raw ctx 与 inject scope 双路尝试（preset-editor 用 scope.connection；
  // 本插件 raw ctx 在此 DSH 版本疑似拿不到 connection）。每次尝试记 routes-status.json，
  // 用户 cat 即知哪路通（DSH 日志不可见时的诊断口）。
  installRoutesDual(ctx, state, logger, stateDir);

  // 行配置写回 config.yml（watcher 有回环 guard）：原生表单与文件永不分叉。
  try {
    const { readFileSync } = process.getBuiltinModule('node:fs');
    const written = writeConfig(stateDir, state.config);
    state._lastWritten = readFileSync(written, 'utf8');
  } catch (error) {
    logger.warn(`warp-prism: 配置写回失败: ${error.message}`);
  }

  // config.yml 热加载：mode / orchestratorStyle / enabled 全部即时生效。
  // enabled 变化 → syncProviders 撤销/补注册 provider 并刷新工具描述；
  // mode 变化 → notifyChange 让 prompt 侧对每个活跃会话重算 restrict/persona。
  try {
    const { readFileSync } = process.getBuiltinModule('node:fs');
    const watcher = watch(join(stateDir, 'config.yml'), { persistent: false }, () => {
      clearTimeout(state._reloadTimer);
      state._reloadTimer = setTimeout(() => {
        try {
          const text = readFileSync(join(stateDir, 'config.yml'), 'utf8');
          if (text === state._lastWritten) return; // 自家写回，不回环
          const next = readConfig(stateDir);
          if (!Array.isArray(next.enabled) || next.enabled.length === 0) {
            logger.warn('warp-prism: config.yml enabled 为空，视同缺省回退默认');
            next.enabled = [...DEFAULT_CONFIG.enabled];
          }
          const before = [...(state.config.enabled ?? [])].sort().join(',');
          const modeBefore = state.config.mode;
          const configBefore = JSON.stringify({ mode: modeBefore, enabled: before, proxyUrl: state.config.proxyUrl ?? '', proxyWorkers: state.config.proxyWorkers ?? {} });
          state.config = next;
          state._lastWritten = text;
          state.syncProviders?.();
          const after = [...(next.enabled ?? [])].sort().join(',');
          const configAfter = JSON.stringify({ mode: next.mode, enabled: after, proxyUrl: next.proxyUrl ?? '', proxyWorkers: next.proxyWorkers ?? {} });
          logger.info(configBefore === configAfter
            ? 'warp-prism: 配置已热加载'
            : `warp-prism: 配置已热加载（${modeBefore} → ${next.mode}；${before} → ${after}）`);
        } catch (error) {
          logger.warn(`warp-prism: 配置热加载失败: ${error.message}`);
        }
      }, 300);
    });
    watcher.unref?.();
  } catch {
    // 无 config.yml 或不支持 watch：保持启动时配置。
  }

  return {
    version: PLUGIN_VERSION,
    state,
    describe: () => ({
      mode: state.config.mode,
      workers: [...state.workers.values()].map((f) => ({ id: f.id, displayName: f.displayName, experimental: f.experimental, ok: state.probes[f.id]?.ok })),
      loadErrors: state.loadErrors,
      routes: state.routeAttempts,
    }),
  };
}

/**
 * 按当前 enabled 列表同步 provider 注册（热加载核心）。
 *
 * `ctx.subagents.registerProvider()` 返回 Cordis effect disposer，撤销即卸载。
 * 所以探机增减不需要重启桌面端：先撤掉不该有的，再补上缺的共有的原地不动
 * （避免打断正在跑的会话绑定）。
 *
 * @param {object} state - 插件状态。
 * @param {object} logger - 日志器。
 */
function syncProviders(state, logger) {
  const want = new Set(state.config.enabled ?? DEFAULT_CONFIG.enabled);
  const have = state.providerDisposers ?? new Map();
  state.providerDisposers = have;

  // 0) 启用列表变了 → 就地刷新 warp_probe 的描述与参数（模型下一轮就看见新 id）。
  const tool = state.workerTool;
  if (tool) {
    try {
      tool.description = workerDescriptionOf(state.config, state.stateDir);
      tool.parameters.properties.probe.description = workerChoicesOf(state.config, state.stateDir);
    } catch (error) {
      logger.warn(`warp-prism: 刷新工具描述失败: ${error.message}`);
    }
  }

  // 1) 卸载不再启用的（含已删探机）。
  for (const [id, dispose] of [...have.entries()]) {
    if (want.has(id)) continue;
    try {
      dispose();
      have.delete(id);
      logger.info?.(`warp-prism: 已卸载 provider "${id}"（热加载）`);
    } catch (error) {
      logger.warn(`warp-prism: 卸载 provider "${id}" 失败: ${error.message}`);
    }
  }

  // 2) 注册新启用的（含刚加的探机）。定义还没加载完的跳过，等下一轮。
  for (const id of want) {
    if (have.has(id)) continue;
    if (!state.workers.has(id)) continue; // 探机文件还没扫到，等 refresh 后重试
    try {
      const dispose = state.ctx.subagents.registerProvider(new WorkerProvider(id, state));
      have.set(id, dispose);
      logger.info?.(`warp-prism: 已注册 provider "${id}"（热加载）`);
    } catch (error) {
      logger.warn(`warp-prism: 注册 provider "${id}" 失败: ${error.message}`);
    }
  }
}

/** 异步刷新探机表（探测含子进程不能阻塞 apply）。 */
export async function refreshWorkers(state) {  try {
    const { workers, errors, probes } = await loadWorkers(state.stateDir);
    state.loadErrors = errors;
    // 展示顺序只认 config.order（删了自然跳过，新加的在末尾）；不按文件名字典序。
    const order = (state.config.order ?? DEFAULT_CONFIG.order).map(String);
    const byId = new Map(workers.map((f) => [f.id, f]));
    const ordered = [];
    // 内置探机置顶（pi 首位），其余按 config.order。
    for (const [id, def] of [...byId]) {
      if (def.builtin === true) {
        ordered.push(def);
        byId.delete(id);
      }
    }
    for (const id of order) {
      const def = byId.get(id);
      if (def) {
        ordered.push(def);
        byId.delete(id);
      }
    }
    ordered.push(...byId.values());
    // 整表重建：删掉的探机必须从 Map 消失（增量 set 会留僵尸）。
    state.workers.clear();
    for (const def of ordered) state.workers.set(def.id, def);
    state.probes = probes;
    debug('workers.ready', { ids: ordered.map((f) => f.id), errors, probes });
    for (const error of errors) state.logger.warn(`warp-prism: ${error}`);
    const missing = [...state.workers.values()].filter((f) => probes[f.id] && !probes[f.id].ok);
    for (const f of missing) {
      state.logger.warn(`warp-prism: 探机 "${f.id}" 二进制不可用: ${(probes[f.id].version || '').slice(0, 120)}`);
    }
    // 探机表变了 → provider 也跟着同步（新加的能注册，删掉的要卸载）。
    state.syncProviders?.();
  } catch (error) {
    state.logger.warn(`warp-prism: 探机加载失败: ${error.message}`);
  }
}

/** 同步刷新已启用的 provider 探针快照（设置页状态用）。 */
export function snapshot(state) {
  // 绿点语义：二进制不存在（探针 false）= 不可用；存在但从未实测 = 未知（null）；
  // 只有 health.json 里有真测结果才显示可用/不可用。
  const health = readHealth(state.stateDir);
  return {
    pluginVersion: PLUGIN_VERSION,
    proxyUrl: state.config.proxyUrl ?? '',
    proxyWorkers: { ...(state.config.proxyWorkers ?? {}) },
    mode: state.config.mode,
    orchestratorStyle: state.config.orchestratorStyle ?? 'independent',
    khalaRelay: state.config.khalaRelay ?? 'joined',
    enabled: [...(state.config.enabled ?? [])],
    defaultProbe: resolveDefaultProbe(state),
    review: { ...DEFAULT_CONFIG.review, ...(state.config.review ?? {}) },
    probes: [...state.workers.values()].map((f) => {
      const probeOk = state.probes[f.id]?.ok;
      const last = health[f.id] ?? null;
      return {
        id: f.id,
        displayName: f.displayName,
        command: f.command,
        experimental: f.experimental === true,
        headless: f.headless === false ? false : true,
        builtin: f.builtin === true,
        sdk: f.sdk === true,
        source: f.source,
        ok: probeOk === true ? (last ? last.ok === true : null) : (probeOk === false ? false : null),
        version: state.probes[f.id]?.version ?? '',
        lastTest: last,
      };
    }),
    loadErrors: [...state.loadErrors],
    sessions: Object.keys(readSessions(state.stateDir)).length,
  };
}

/**
 * 多路安装设置页路由（DSH 0.2.2-rc.5 实测结论）：
 * `connection` 是需声明的 inject 服务直接读属性抛
 * "cannot get property without inject"。preset-editor 用法：
 * `scope.inject(['connection'], (s) => s.effect(() => install(s), '…'))`。
 * 每次尝试记 routes-status.json（DSH 日志不可见时的诊断口）。
 * @returns {boolean} 任一路装上即 true。
 */
export function installRoutesDual(ctx, state, logger, stateDir) {
  state.routeAttempts = [];
  const recordRouteAttempt = (entry) => {
    state.routeAttempts.push({ at: new Date().toISOString(), ...entry });
    try {
      const { writeFileSync } = process.getBuiltinModule('node:fs');
      writeFileSync(join(stateDir, 'routes-status.json'), JSON.stringify(state.routeAttempts, null, 2) + '\n');
    } catch {
      // 诊断落盘失败不打断主流程。
    }
  };
  const probeConnection = (scope, via) => {
    try {
      const connection = scope?.connection ?? scope?.get?.('connection');
      const has = typeof connection?.fetch?.register === 'function';
      recordRouteAttempt({ via, fetchRegister: has, installed: false });
      return has ? scope : null;
    } catch (error) {
      recordRouteAttempt({ via, error: String(error?.message ?? error), installed: false });
      return null;
    }
  };
  // 1）raw ctx 直读（历史路径，实测不通，留作诊断）。
  const rawScope = probeConnection(ctx, 'raw');
  if (rawScope) {
    try {
      installWorkersRoutes(rawScope, state);
      recordRouteAttempt({ via: 'raw', installed: true, skipped: state.routeSkipped ?? [] });
      logger.info('warp-prism: 设置页 API 已安装（raw）');
      return true;
    } catch (error) {
      recordRouteAttempt({ via: 'raw', error: String(error?.message ?? error), installed: false });
    }
  }
  // 2）inject connection（preset-editor 同款正路）+ effect 托管清理。
  try {
    let done = false;
    ctx.inject?.(['connection'], (connectionScope) => {
      const scope = probeConnection(connectionScope, 'injected-connection-scope');
      if (!scope) return;
      try {
        connectionScope.effect?.(
          () => installWorkersRoutes(scope, state),
          'warp-prism: settings API routes',
        ) ?? installWorkersRoutes(scope, state);
        recordRouteAttempt({ via: 'injected-connection-scope', installed: true, skipped: state.routeSkipped ?? [] });
        logger.info('warp-prism: 设置页 API 已安装（injected-connection-scope）');
        done = true;
      } catch (error) {
        recordRouteAttempt({ via: 'injected-connection-scope', error: String(error?.message ?? error), installed: false });
        logger.warn(`warp-prism: 设置页 API 安装失败: ${error.message}`);
      }
    });
    return done;
  } catch (error) {
    recordRouteAttempt({ via: 'inject-connection', error: String(error?.message ?? error), installed: false });
    logger.warn(`warp-prism: inject connection 不可用: ${error.message}`);
    return false;
  }
}

export { extractAnswer };
