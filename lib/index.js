/**
 * dsh-foremen host：多工头 provider 注册 + subagent_foreman 分发工具 +
 * 设置页 HTTP API + 广播。
 *
 * 会话绑定：sessions.json {dshKey: {foreman, foremanSession}}，原子写盘，
 * 重启 DSH 映射还在（resume 续轮）。
 * 记忆：全在工头侧；DSH 只存 id 映射。
 *
 * @module dsh-foremen
 */

import { randomUUID } from 'node:crypto';
import { watch } from 'node:fs';
import { join } from 'node:path';

import { debug } from './debug.js';

import { loadForemen, parseSimpleYaml } from './foremen.js';
import { dispatch, extractAnswer, ForemanQueue } from './runner.js';
import {
  DEFAULT_CONFIG,
  ensureDir,
  readConfig,
  readSessions,
  readSubscriptions,
  resolveStateDir,
  syncSubscriptions,
  writeConfig,
  writeSessions,
} from './store.js';
import { installForemenRoutes } from './http.js';

export const name = 'subagent-foremen';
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
  if (!m) throw new Error(`subagent-foremen: maxTime 非法 "${value}"（如 30m/2h）`);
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
    if (request.signal.aborted) throw new Error(`subagent-foremen: ${foremanId} 请求已取消`);
    const key = sessionKeyOf(request.parent, cwd);
    const mapKey = `${key}::${foremanId}`;
    return state.queue(foremanId).run(async () => {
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
        {
          onProgress: (text) => state.broadcastProgress(foremanId, key, text),
        },
      );
      if (outcome.foremanSession) {
        sessions[mapKey] = { foreman: foremanId, foremanSession: outcome.foremanSession, updatedAt: new Date().toISOString() };
        writeSessions(state.stateDir, sessions);
      }
      debug('provider.done', { foreman: foremanId, exit: outcome.exitCode, ms: Date.now() - t0, answerChars: outcome.answer.length, session: outcome.foremanSession ?? null });
      const output = outcome.answer;
      if (request.signal.aborted) return { output: [{ type: 'text', text: output }], stopReason: 'aborted' };
      if (outcome.exitCode === 0 && output.length > 0) {
        logger.info?.(`subagent-foremen: ${foremanId} ${outcome.continued ? '续轮' : '首轮'} ${Date.now() - t0}ms`);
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
          diagnostic: `subagent-foremen: ${foremanId} 派遣失败: ${error?.message ?? String(error)}`.slice(0, 4096),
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
  if (!text) throw new Error('subagent-foremen: 空任务');
  return text;
}


/**
 * 可选用工头 id 列表：config.enabled 保序 + agents.d/*.yml 同步扫描补齐
 * （自配 YAML 即使尚未勾选也列出，描述首行展示用；execute 仍以 enabledSet 校验）。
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
/**
 * 行配置（原生设置表单）与 config.yml 文件同源合并：
 * 行优先；首轮 apply 时行全为 schema 缺省且文件有定制则采纳文件（一次性导入）。
 * 之后行每次重载都写回文件（watcher 有回环 guard），两处永不分叉。
 */
function mergeConfig(rawConfig, stateDir, logger) {
  // 空数组视同缺省：设置页多选全不勾时表单写回 []，?? 兜不住，
  // 直接穿过会覆盖 DEFAULT ['omp'] 致启用列表为空（用户实测传声筒报错）。
  // 空 ≠ 禁用全部，一律回退默认；文件另有定制则仍采纳文件。
  if (Array.isArray(rawConfig.enabled) && rawConfig.enabled.length === 0) {
    logger.warn('subagent-foremen: 行配置 enabled 为空数组，视同缺省回退默认');
  }
  const row = {
    mode: rawConfig.mode ?? DEFAULT_CONFIG.mode,
    enabled: (Array.isArray(rawConfig.enabled) && rawConfig.enabled.length > 0)
      ? rawConfig.enabled
      : DEFAULT_CONFIG.enabled,
    broadcast: rawConfig.broadcast ?? DEFAULT_CONFIG.broadcast,
    maxConcurrency: rawConfig.maxConcurrency ?? DEFAULT_CONFIG.maxConcurrency,
  };
  let file;
  try {
    file = readConfig(stateDir);
  } catch (error) {
    logger.warn(`subagent-foremen: 配置读取失败，用默认: ${error.message}`);
    file = { ...DEFAULT_CONFIG };
  }
  const rowPristine =
    row.mode === DEFAULT_CONFIG.mode &&
    JSON.stringify([...row.enabled].sort()) === JSON.stringify([...DEFAULT_CONFIG.enabled].sort()) &&
    JSON.stringify(row.broadcast) === JSON.stringify(DEFAULT_CONFIG.broadcast) &&
    row.maxConcurrency === DEFAULT_CONFIG.maxConcurrency;
  const fileCustomized =
    file.mode !== DEFAULT_CONFIG.mode ||
    JSON.stringify([...file.enabled].sort()) !== JSON.stringify([...DEFAULT_CONFIG.enabled].sort()) ||
    JSON.stringify(file.broadcast) !== JSON.stringify(DEFAULT_CONFIG.broadcast) ||
    file.maxConcurrency !== DEFAULT_CONFIG.maxConcurrency;
  let merged;
  if (rowPristine && fileCustomized) {
    logger.info('subagent-foremen: 行配置为缺省，采纳 config.yml 定制');
    merged = file;
  } else {
    merged = row;
  }
  // 文件手改出空 enabled 同样回退（写回时自愈文件；watcher 热加载口同步兜底）。
  if (!Array.isArray(merged.enabled) || merged.enabled.length === 0) {
    logger.warn('subagent-foremen: 合并后 enabled 为空，视同缺省回退默认');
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
    queues: new Map(),
    foremenReady: Promise.resolve(),
    queue(foremanId) {
      let q = this.queues.get(foremanId);
      if (!q) {
        q = new ForemanQueue(this.config.maxConcurrency ?? 1);
        this.queues.set(foremanId, q);
      }
      return q;
    },
    foreman(id) {
      const def = this.foremen.get(id);
      if (!def) throw new Error(`subagent-foremen: 未知工头 "${id}"`);
      return def;
    },
    broadcastProgress(foremanId, key, text) {
      tryBroadcast(this, foremanId, key, text);
    },
  };
  // 关键：先加载工头定义；provider.start / subagent_foreman 都会 await。
  state.foremenReady = refreshForemen(state);
  const enabledSet = new Set(config.enabled ?? DEFAULT_CONFIG.enabled);
  for (const id of enabledSet) {
    try {
      ctx.subagents.registerProvider(new ForemanProvider(id, state));
    } catch (error) {
      logger.warn(`subagent-foremen: 注册 provider "${id}" 失败: ${error.message}`);
    }
  }
  // subagent_foreman 描述首行动态列出可选工头（session-58df58ca 教训：
  // 静态描述没给可选值，模型自造 foreman:"default" 白白浪费一轮）。
  // 来源 = config.enabled（含自配 YAML 的 id）+ agents.d/*.yml 同步扫描补齐。
  const choiceIds = listForemanChoices(config, stateDir);
  const choicesLine = `foreman 可选: ${choiceIds.join(', ') || 'omp'}`;
  const foremanDescription =
    `${choicesLine}。把自包含任务转交给本地 CLI 工头（会话级绑定，自动续轮）。` +
    'foreman 只能填上述可选值之一，严禁自造（"default" 等无效值会被拒绝）；task 写完整任务。' +
    '传声筒模式的主力转交工具；自定义 YAML 工头只走这个工具。';
  // 自定义工头分发工具（tool 名 subagent_foreman，foreman 参数选工头）。
  try {
    ctx.tools?.register?.({
      name: 'subagent_foreman',
      description: foremanDescription,
      parameters: {
        type: 'object',
        properties: {
          foreman: { type: 'string', description: `工头 id（只能是可选值之一：${choiceIds.join(', ') || 'omp'}）。` },
          task: { type: 'string', description: '完整任务文本。' },
          description: { type: 'string', description: '3-5 词短描述，用于展示。' },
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
          throw new Error(`subagent-foremen: 未知工头 "${foremanId}"（设置页启用列表：${[...state.foremen.keys()].join(', ')})`);
        }
        if (!enabledSet.has(foremanId)) {
          throw new Error(`subagent-foremen: 工头 "${foremanId}" 未启用（设置页勾选后重启桌面端）`);
        }
        const parent = exec?.agent;
        const cwd = parent?.cwd ?? state.defaultCwd ?? process.cwd();
        const key = sessionKeyOf(parent, typeof cwd === 'string' ? cwd : process.cwd());
        const mapKey = `${key}::${foremanId}`;
        return state.queue(foremanId).run(async () => {
          const sessions = readSessions(state.stateDir);
          const stored = sessions[mapKey];
          const outcome = await dispatch(state.foreman(foremanId), {
            task: String(args.task ?? ''),
            cwd: typeof cwd === 'string' ? cwd : process.cwd(),
            foremanSession: stored?.foremanSession,
            maxTimeMs: maxTimeToMs(state.maxTime),
            sessionDir: join(state.stateDir, 'foreman-sessions', foremanId),
            env: state.env,
          });
          if (outcome.foremanSession) {
            sessions[mapKey] = { foreman: foremanId, foremanSession: outcome.foremanSession, updatedAt: new Date().toISOString() };
            writeSessions(state.stateDir, sessions);
          }
          state.broadcastProgress(foremanId, mapKey, outcome.answer.slice(0, 500));
          if (outcome.exitCode === 0 && outcome.answer) return outcome.answer;
          throw new Error(`subagent-foremen: ${foremanId} 失败 (exit ${String(outcome.exitCode)}): ${outcome.stderrTail.slice(-1024)}`);
        });
      },
    });
  } catch (error) {
    logger.warn(`subagent-foremen: 注册 subagent_foreman 失败: ${error.message}`);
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
    logger.warn(`subagent-foremen: 配置写回失败: ${error.message}`);
  }

  // config.yml 热加载：mode/maxConcurrency 即时生效；enabled 变更需重启（provider 注册时确定）。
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
            logger.warn('subagent-foremen: config.yml enabled 为空，视同缺省回退默认');
            next.enabled = [...DEFAULT_CONFIG.enabled];
          }
          const enabledChanged = JSON.stringify([...enabledSet].sort()) !== JSON.stringify([...(next.enabled ?? [])].sort());
          state.config = next;
          state._lastWritten = text;
          for (const q of state.queues.values()) q.setConcurrency(next.maxConcurrency ?? 1);
          syncSubscriptions(stateDir, next.broadcast);
          if (enabledChanged) logger.warn('subagent-foremen: 启用列表变更需重启桌面端生效');
          else logger.info('subagent-foremen: 配置已热加载');
        } catch (error) {
          logger.warn(`subagent-foremen: 配置热加载失败: ${error.message}`);
        }
      }, 300);
    });
    watcher.unref?.();
  } catch {
    // 无 config.yml 或不支持 watch：保持启动时配置。
  }

  return {
    version: '0.3.5',
    state,
    describe: () => ({
      mode: state.config.mode,
      foremen: [...state.foremen.values()].map((f) => ({ id: f.id, displayName: f.displayName, experimental: f.experimental, ok: state.probes[f.id]?.ok })),
      loadErrors: state.loadErrors,
      routes: state.routeAttempts,
    }),
  };
}

/** 异步刷新工头表（探测含子进程，不能阻塞 apply）。 */
async function refreshForemen(state) {
  try {
    const { foremen, errors, probes } = await loadForemen(state.stateDir);
    state.loadErrors = errors;
    for (const def of foremen) state.foremen.set(def.id, def);
    state.probes = probes;
    debug('foremen.ready', { ids: foremen.map((f) => f.id), errors, probes });
    for (const error of errors) state.logger.warn(`subagent-foremen: ${error}`);
    const missing = [...state.foremen.values()].filter((f) => probes[f.id] && !probes[f.id].ok);
    for (const f of missing) {
      state.logger.warn(`subagent-foremen: 工头 "${f.id}" 二进制不可用: ${(probes[f.id].version || '').slice(0, 120)}`);
    }
  } catch (error) {
    state.logger.warn(`subagent-foremen: 工头加载失败: ${error.message}`);
  }
}

/** 同步刷新已启用的 provider 探针快照（设置页状态用）。 */
export function snapshot(state) {
  return {
    mode: state.config.mode,
    enabled: [...(state.config.enabled ?? [])],
    broadcast: { ...(state.config.broadcast ?? {}) },
    maxConcurrency: state.config.maxConcurrency ?? 1,
    foremen: [...state.foremen.values()].map((f) => ({
      id: f.id,
      displayName: f.displayName,
      command: f.command,
      experimental: f.experimental === true,
      source: f.source,
      ok: state.probes[f.id]?.ok ?? null,
      version: state.probes[f.id]?.version ?? '',
    })),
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
      recordRouteAttempt({ via: 'raw', installed: true });
      logger.info('subagent-foremen: 设置页 API 已安装（raw）');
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
          'subagent-foremen: settings API routes',
        ) ?? installForemenRoutes(scope, state);
        recordRouteAttempt({ via: 'injected-connection-scope', installed: true });
        logger.info('subagent-foremen: 设置页 API 已安装（injected-connection-scope）');
        done = true;
      } catch (error) {
        recordRouteAttempt({ via: 'injected-connection-scope', error: String(error?.message ?? error), installed: false });
        logger.warn(`subagent-foremen: 设置页 API 安装失败: ${error.message}`);
      }
    });
    return done;
  } catch (error) {
    recordRouteAttempt({ via: 'inject-connection', error: String(error?.message ?? error), installed: false });
    logger.warn(`subagent-foremen: inject connection 不可用: ${error.message}`);
    return false;
  }
}

/**
 * 广播：per-agent 开关默认全关。开→尝试经 agents 服务通知同会话其他 agent；
 * 无此 API 时记 broadcast.log（可审计）+ logger，不伪造送达。
 */
function tryBroadcast(state, foremanId, key, text) {
  const on = state.config.broadcast?.[foremanId] === true;
  if (!on || !text) return;
  const summary = `[${foremanId}] ${String(text).slice(0, 300)}`;
  try {
    const agents = state.ctx.get?.('agents');
    const deliver = agents?.broadcast ?? agents?.notify ?? agents?.send;
    if (typeof deliver === 'function') {
      void Promise.resolve(deliver.call(agents, { key, summary })).catch((error) => {
        state.logger.warn(`subagent-foremen: 广播投递失败: ${error.message}`);
      });
      return;
    }
  } catch (error) {
    state.logger.warn(`subagent-foremen: 广播通道异常: ${error.message}`);
  }
  try {
    const { appendFileSync } = process.getBuiltinModule('node:fs');
    appendFileSync(join(state.stateDir, 'broadcast.log'), `${new Date().toISOString()} ${key} ${summary}\n`);
  } catch {
    // 审计日志写失败不打断主流程。
  }
  state.logger.warn(`subagent-foremen: 无 sibling 投递 API，广播记 broadcast.log: ${summary.slice(0, 120)}`);
}

export { extractAnswer };
