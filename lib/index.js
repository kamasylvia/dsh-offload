/**
 * dsh-offload host：多工头 provider 注册 + subagent_foreman 分发工具 +
 * 设置页 HTTP API。
 *
 * 会话绑定：sessions.json {dshKey: {foreman, foremanSession}}，原子写盘，
 * 重启 DSH 映射还在（resume 续轮）。
 * 记忆：全在工头侧；DSH 只存 id 映射。
 *
 * @module dsh-offload
 */

import { randomUUID } from 'node:crypto';
import { watch } from 'node:fs';
import { join } from 'node:path';

import { debug } from './debug.js';

import { loadForemen, parseSimpleYaml } from './foremen.js';
import { dispatch, extractAnswer } from './runner.js';
import {
  DEFAULT_CONFIG,
  ensureDir,
  proxyEnvForConfig,
  readConfig,
  readHealth,
  readSessions,
  resolveStateDir,
  writeConfig,
  writeSessions,
} from './store.js';
import { installForemenRoutes } from './http.js';

export const name = 'subagent-offload';
/** 插件版本号（设置页 footer 展示，诊断宿主跑的是哪版）。 */
export const PLUGIN_VERSION = '0.6.6';
/** tools 进注入：subagent_foreman 分发工具必须注册成功，不止拿 subagents。 */
export const inject = ['subagents', 'tools'];

/** 最大整轮时长缺省（透给 CLI 的 resume/新会话，同 dsh-subagent-omp 语义）。 */
const DEFAULT_MAX_TIME = '2h';

/** Config schema 见 ./schema.js（手写 descriptor，零运行时依赖，模块加载必不挂）。 */
export { Config } from './schema.js';

/** maxTime "30m"/"2h" → ms（沿用 dsh-subagent-omp 的形状校验）。 */
const MAX_TIME_RE = /^(\d+(?:\.\d+)?)([smh])$/;
function maxTimeToMs(value) {
  const m = MAX_TIME_RE.exec(String(value));
  if (!m) throw new Error(`subagent-offload: maxTime 非法 "${value}"（如 30m/2h）`);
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
 * 苦力不再限并发，异步 dispatch 回来后才写；同步读改写避免并发互覆。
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
 * 工头 provider：provider 名 = 工头 id（tool-subagent 行 provider: <id> 对应）。
 */
class ForemanProvider {
  constructor(id, state) {
    this.name = id;
    this.state = state;
    this.ctx = state.ctx;
    this.capabilities = NO_START_CAPABILITIES;
    this.inheritsParentContext = false;
  }

  async start(request) {
    const state = this.state;
    const foremanId = this.name;
    const logger = state.logger;
    await state.foremenReady;
    let cwd = request.cwd;
    if (typeof cwd !== 'string' || cwd.length === 0) cwd = state.defaultCwd ?? process.cwd();
    if (request.signal.aborted) throw new Error(`subagent-offload: ${foremanId} 请求已取消`);
    const key = sessionKeyOf(request.parent, cwd);
    const mapKey = `${key}::${foremanId}`;
    return (async () => {
      const task = textTask(request.prompt);
      const sessions = readSessions(state.stateDir);
      const stored = sessions[mapKey];
      const t0 = Date.now();
      debug('provider.start', { foreman: foremanId, cwd, chars: task.length, resumed: Boolean(stored?.foremanSession) });
      const outcome = await dispatch(
        state.foreman(foremanId),
        {
          task,
          cwd,
          foremanSession: stored?.foremanSession,
          maxTimeMs: maxTimeToMs(state.maxTime),
          sessionDir: join(state.stateDir, 'foreman-sessions', foremanId),
          env: state.env,
        },
      );
      if (outcome.foremanSession) {
        recordSession(state, mapKey, { foreman: foremanId, foremanSession: outcome.foremanSession, updatedAt: new Date().toISOString() });
      }
      debug('provider.done', { foreman: foremanId, exit: outcome.exitCode, ms: Date.now() - t0, answerChars: outcome.answer.length, session: outcome.foremanSession ?? null });
      const output = outcome.answer;
      if (request.signal.aborted) return { output: [{ type: 'text', text: output }], stopReason: 'aborted' };
      if (outcome.exitCode === 0 && output.length > 0) {
        logger.info?.(`subagent-offload: ${foremanId} ${outcome.continued ? '续轮' : '首轮'} ${Date.now() - t0}ms`);
        return { output: [{ type: 'text', text: output }], stopReason: 'completed' };
      }
      const detail = outcome.stderrTail ? `\n${outcome.stderrTail.slice(-2048)}` : '';
      return {
        output: [{ type: 'text', text: output }],
        stopReason: 'error',
        diagnostic: `Product subagent failure (product: ${foremanId}; stage: turn; exit code: ${String(outcome.exitCode)}; signal: ${String(outcome.signal)})${detail}`,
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
          diagnostic: `subagent-offload: ${foremanId} 派遣失败: ${error?.message ?? String(error)}`.slice(0, 4096),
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
  if (!text) throw new Error('subagent-offload: 空任务');
  return text;
}


/**
 * 可选用工头 id 列表：config.enabled 保序 + 插件管理的 agents.d/*.yml 补齐
 * （已添加但尚未勾选也列出；execute 仍以 enabled 校验）。
 */
export function listForemanChoices(config, stateDir) {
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
        // 坏 YAML 由异步 refreshForemen 报错指明文件行；描述列举时跳过。
      }
    }
  } catch {
    // 无 agents.d：只用 enabled。
  }
  return ids;
}
export { mergeConfig };

/** subagent_foreman 工具描述：每次调用即时重算，保证列出当前可选 id。 */
function foremanDescriptionOf(config, stateDir) {
  const ids = listForemanChoices(config, stateDir);
  return `foreman 可选: ${ids.join(', ') || 'omp'}。把自包含任务转交给本地 CLI 工头（会话级绑定，自动续轮）。` +
    'foreman 只能填上述可选值之一，严禁自造（"default" 等无效值会被拒绝）；task 写完整任务。' +
    '透传模式的主力转交工具；自定义 YAML 工头只走这个工具。';
}

/** subagent_foreman 的 foreman 参数说明：同上，随启用列表刷新。 */
function foremanChoicesOf(config, stateDir) {
  const ids = listForemanChoices(config, stateDir);
  return `工头 id（只能是可选值之一：${ids.join(', ') || 'omp'}）。`;
}
/**
 * 行配置（原生设置表单）与 config.yml 文件同源合并：
 * 行优先；首轮 apply 时行全为 schema 缺省且文件有定制则采纳文件（一次性导入）。
 * 之后行每次重载都写回文件（watcher 有回环 guard），两处永不分叉。
 */
function mergeConfig(rawConfig, stateDir, logger) {
  // 空数组视同缺省：设置页多选全不勾时表单写回 []，?? 兜不住，
  // 直接穿过会覆盖 DEFAULT ['omp'] 致启用列表为空（用户实测透传模式报错）。
  // 空 ≠ 禁用全部，一律回退默认；文件另有定制则仍采纳文件。
  if (Array.isArray(rawConfig.enabled) && rawConfig.enabled.length === 0) {
    logger.warn('subagent-offload: 行配置 enabled 为空数组，视同缺省回退默认');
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
    logger.warn(`subagent-offload: 配置读取失败，用默认: ${error.message}`);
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
    logger.info('subagent-offload: 行配置为缺省，采纳 config.yml 定制');
    merged = file;
  } else {
    merged = row;
  }
  // 代理配置行不管：文件有就保留（设置页自有表单 + 热加载都走它）。
  merged = { ...merged, proxyUrl: file.proxyUrl ?? DEFAULT_CONFIG.proxyUrl, proxyForemen: file.proxyForemen ?? { ...DEFAULT_CONFIG.proxyForemen }, modelForemen: file.modelForemen ?? { ...DEFAULT_CONFIG.modelForemen }, effortForemen: file.effortForemen ?? { ...DEFAULT_CONFIG.effortForemen } };
  // 文件手改出空 enabled 同样回退（写回时自愈文件；watcher 热加载口同步兜底）。
  if (!Array.isArray(merged.enabled) || merged.enabled.length === 0) {
    logger.warn('subagent-offload: 合并后 enabled 为空，视同缺省回退默认');
    merged = { ...merged, enabled: [...DEFAULT_CONFIG.enabled] };
  }
  return merged;
}

export function apply(ctx, rawConfig = {}) {
  const logger = loggerOf(ctx);
  const stateDir = resolveStateDir(rawConfig.stateDir);
  ensureDir(stateDir);
  ensureDir(join(stateDir, 'agents.d'));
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
    foremen: new Map(),
    probes: {},
    loadErrors: [],
    foremenReady: Promise.resolve(),
    foreman(id) {
      const def = this.foremen.get(id);
      if (!def) throw new Error(`subagent-offload: 未知工头 "${id}"`);
      return def;
    },
  };
  // 关键：先加载工头定义；provider.start / subagent_foreman 都会 await。
  state.foremenReady = refreshForemen(state);
  // provider 注册表：id → disposer。热加载靠它撤销旧 provider 再注册新的。
  state.providerDisposers = new Map();
  state.syncProviders = () => syncProviders(state, logger);
  state.syncProviders();
  // subagent_foreman 描述首行动态列出可选工头（session-58df58ca 教训：
  // 静态描述没给可选值，模型自造 foreman:"default" 白白浪费一轮）。
  // 来源 = config.enabled + 插件管理的 agents.d/*.yml 同步扫描补齐。
  // 描述与参数在启用列表变化时就地改写（host 每次列工具都读当前值），
  // 所以加/删苦力后模型立刻看到新 id，不用重启桌面端。
  const foremanTool = {
    name: 'subagent_foreman',
    description: foremanDescriptionOf(config, stateDir),
    parameters: {
      type: 'object',
      properties: {
        foreman: { type: 'string', description: foremanChoicesOf(config, stateDir) },
        task: { type: 'string', description: '完整任务文本。' },
        description: { type: 'string', description: '3-5 词短描述，用于展示。' },
        model: {
          type: 'string',
          description: '可选：透传给该苦力 CLI 的模型（如 kilo 系填 provider/model，omp 填别名）。首项（缺省/空串）= 不传该苦力默认模型。',
        },
        effort: {
          type: 'string',
          description: '可选：透传给该苦力 CLI 的思考强度（如 low/medium/high，omp 用 --thinking，claude 用 --effort）。缺省/空串 = 用苦力配置的默认强度。',
        },
      },
      required: ['foreman', 'task'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const foremanId = String(args.foreman ?? '');
      debug('tool.subagent_foreman', { foreman: foremanId, chars: String(args.task ?? '').length });
      await state.foremenReady;
      if (!state.foremen.has(foremanId)) {
        throw new Error(`subagent-offload: 未知工头 "${foremanId}"（可选：${[...state.foremen.keys()].join(', ') || 'omp'}）`);
      }
      // 启用列表运行时判断（热加载后 state.config 已换新）：不缓存 Set。
      if (!(state.config.enabled ?? DEFAULT_CONFIG.enabled).includes(foremanId)) {
        throw new Error(`subagent-offload: 工头 "${foremanId}" 未启用（设置页勾选后即时生效）`);
      }
      const parent = exec?.agent;
      const cwd = parent?.cwd ?? state.defaultCwd ?? process.cwd();
      const key = sessionKeyOf(parent, typeof cwd === 'string' ? cwd : process.cwd());
      const mapKey = `${key}::${foremanId}`;
      return (async () => {
        const sessions = readSessions(state.stateDir);
        const stored = sessions[mapKey];
        const outcome = await dispatch(state.foreman(foremanId), {
          task: String(args.task ?? ''),
          cwd: typeof cwd === 'string' ? cwd : process.cwd(),
          foremanSession: stored?.foremanSession,
          maxTimeMs: maxTimeToMs(state.maxTime),
          sessionDir: join(state.stateDir, 'foreman-sessions', foremanId),
          env: { ...state.env, ...proxyEnvForConfig(state.config, foremanId) },
          model: typeof args.model === 'string' ? args.model : undefined,
          effort: typeof args.effort === 'string' && args.effort.trim() !== ''
            ? args.effort
            : (String(state.config?.effortForemen?.[foremanId] ?? '').trim() || undefined),
        });
        if (outcome.foremanSession) {
          recordSession(state, mapKey, { foreman: foremanId, foremanSession: outcome.foremanSession, updatedAt: new Date().toISOString() });
        }
        if (outcome.exitCode === 0 && outcome.answer) return outcome.answer;
        throw new Error(`subagent-offload: ${foremanId} 失败 (exit ${String(outcome.exitCode)}): ${outcome.stderrTail.slice(-1024)}`);
      })();
    },
  };
  state.foremanTool = foremanTool;
  // 自定义工头分发工具（tool 名 subagent_foreman，foreman 参数选工头）。
  try {
    ctx.tools?.register?.(foremanTool);
  } catch (error) {
    logger.warn(`subagent-offload: 注册 subagent_foreman 失败: ${error.message}`);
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
    logger.warn(`subagent-offload: 配置写回失败: ${error.message}`);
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
            logger.warn('subagent-offload: config.yml enabled 为空，视同缺省回退默认');
            next.enabled = [...DEFAULT_CONFIG.enabled];
          }
          const before = [...(state.config.enabled ?? [])].sort().join(',');
          const modeBefore = state.config.mode;
          const configBefore = JSON.stringify({ mode: modeBefore, enabled: before, proxyUrl: state.config.proxyUrl ?? '', proxyForemen: state.config.proxyForemen ?? {}, modelForemen: state.config.modelForemen ?? {}, effortForemen: state.config.effortForemen ?? {} });
          state.config = next;
          state._lastWritten = text;
          state.syncProviders?.();
          const after = [...(next.enabled ?? [])].sort().join(',');
          const configAfter = JSON.stringify({ mode: next.mode, enabled: after, proxyUrl: next.proxyUrl ?? '', proxyForemen: next.proxyForemen ?? {}, modelForemen: next.modelForemen ?? {}, effortForemen: next.effortForemen ?? {} });
          logger.info(configBefore === configAfter
            ? 'subagent-offload: 配置已热加载'
            : `subagent-offload: 配置已热加载（${modeBefore} → ${next.mode}；${before} → ${after}）`);
        } catch (error) {
          logger.warn(`subagent-offload: 配置热加载失败: ${error.message}`);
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
      foremen: [...state.foremen.values()].map((f) => ({ id: f.id, displayName: f.displayName, experimental: f.experimental, ok: state.probes[f.id]?.ok })),
      loadErrors: state.loadErrors,
      routes: state.routeAttempts,
    }),
  };
}

/**
 * 按当前 enabled 列表同步 provider 注册（热加载核心）。
 *
 * `ctx.subagents.registerProvider()` 返回 Cordis effect disposer，撤销即卸载。
 * 所以苦力增减不需要重启桌面端：先撤掉不该有的，再补上缺的，共有的原地不动
 * （避免打断正在跑的会话绑定）。
 *
 * @param {object} state - 插件状态。
 * @param {object} logger - 日志器。
 */
function syncProviders(state, logger) {
  const want = new Set(state.config.enabled ?? DEFAULT_CONFIG.enabled);
  const have = state.providerDisposers ?? new Map();
  state.providerDisposers = have;

  // 0) 启用列表变了 → 就地刷新 subagent_foreman 的描述与参数（模型下一轮就看见新 id）。
  const tool = state.foremanTool;
  if (tool) {
    try {
      tool.description = foremanDescriptionOf(state.config, state.stateDir);
      tool.parameters.properties.foreman.description = foremanChoicesOf(state.config, state.stateDir);
    } catch (error) {
      logger.warn(`subagent-offload: 刷新工具描述失败: ${error.message}`);
    }
  }

  // 1) 卸载不再启用的（含已删苦力）。
  for (const [id, dispose] of [...have.entries()]) {
    if (want.has(id)) continue;
    try {
      dispose();
      have.delete(id);
      logger.info?.(`subagent-offload: 已卸载 provider "${id}"（热加载）`);
    } catch (error) {
      logger.warn(`subagent-offload: 卸载 provider "${id}" 失败: ${error.message}`);
    }
  }

  // 2) 注册新启用的（含刚加的苦力）。定义还没加载完的跳过，等下一轮。
  for (const id of want) {
    if (have.has(id)) continue;
    if (!state.foremen.has(id)) continue; // 苦力文件还没扫到，等 refresh 后重试
    try {
      const dispose = state.ctx.subagents.registerProvider(new ForemanProvider(id, state));
      have.set(id, dispose);
      logger.info?.(`subagent-offload: 已注册 provider "${id}"（热加载）`);
    } catch (error) {
      logger.warn(`subagent-offload: 注册 provider "${id}" 失败: ${error.message}`);
    }
  }
}

/** 异步刷新工头表（探测含子进程，不能阻塞 apply）。 */
export async function refreshForemen(state) {  try {
    const { foremen, errors, probes } = await loadForemen(state.stateDir);
    state.loadErrors = errors;
    // 整表重建：删掉的苦力必须从 Map 消失（增量 set 会留僵尸）。
    state.foremen.clear();
    for (const def of foremen) state.foremen.set(def.id, def);
    state.probes = probes;
    debug('foremen.ready', { ids: foremen.map((f) => f.id), errors, probes });
    for (const error of errors) state.logger.warn(`subagent-offload: ${error}`);
    const missing = [...state.foremen.values()].filter((f) => probes[f.id] && !probes[f.id].ok);
    for (const f of missing) {
      state.logger.warn(`subagent-offload: 工头 "${f.id}" 二进制不可用: ${(probes[f.id].version || '').slice(0, 120)}`);
    }
    // 苦力表变了 → provider 也跟着同步（新加的能注册，删掉的要卸载）。
    state.syncProviders?.();
  } catch (error) {
    state.logger.warn(`subagent-offload: 工头加载失败: ${error.message}`);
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
    proxyForemen: { ...(state.config.proxyForemen ?? {}) },
    modelForemen: { ...(state.config.modelForemen ?? {}) },
    effortForemen: { ...(state.config.effortForemen ?? {}) },
    mode: state.config.mode,
    orchestratorStyle: state.config.orchestratorStyle ?? 'independent',
    enabled: [...(state.config.enabled ?? [])],
    foremen: [...state.foremen.values()].map((f) => {
      const probeOk = state.probes[f.id]?.ok;
      const last = health[f.id] ?? null;
      return {
        id: f.id,
        displayName: f.displayName,
        command: f.command,
        experimental: f.experimental === true,
        headless: f.headless === false ? false : true,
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
      installForemenRoutes(rawScope, state);
      recordRouteAttempt({ via: 'raw', installed: true, skipped: state.routeSkipped ?? [] });
      logger.info('subagent-offload: 设置页 API 已安装（raw）');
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
          () => installForemenRoutes(scope, state),
          'subagent-offload: settings API routes',
        ) ?? installForemenRoutes(scope, state);
        recordRouteAttempt({ via: 'injected-connection-scope', installed: true, skipped: state.routeSkipped ?? [] });
        logger.info('subagent-offload: 设置页 API 已安装（injected-connection-scope）');
        done = true;
      } catch (error) {
        recordRouteAttempt({ via: 'injected-connection-scope', error: String(error?.message ?? error), installed: false });
        logger.warn(`subagent-offload: 设置页 API 安装失败: ${error.message}`);
      }
    });
    return done;
  } catch (error) {
    recordRouteAttempt({ via: 'inject-connection', error: String(error?.message ?? error), installed: false });
    logger.warn(`subagent-offload: inject connection 不可用: ${error.message}`);
    return false;
  }
}

export { extractAnswer };
