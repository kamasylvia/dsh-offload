/**
 * dsh-orchestration host：多工头 provider 注册 + subagent_foreman 分发工具 +
 * 设置页 HTTP API + 广播。
 *
 * 会话绑定：sessions.json {dshKey: {foreman, foremanSession}}，原子写盘，
 * 重启 DSH 映射还在（resume 续轮）。
 * 记忆：全在工头侧；DSH 只存 id 映射。
 *
 * @module dsh-orchestration
 */

import { randomUUID } from 'node:crypto';
import { watch } from 'node:fs';
import { join } from 'node:path';

import { loadForemen } from './foremen.js';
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
import { installOrchestrationRoutes } from './http.js';

export const name = 'subagent-orchestration';
/** tools 进注入：subagent_foreman 分发工具必须注册成功，不止拿 subagents。 */
export const inject = ['subagents', 'tools'];

/** 最大整轮时长缺省（透给 CLI 的 resume/新会话，同 dsh-subagent-omp 语义）。 */
const DEFAULT_MAX_TIME = '2h';

/** maxTime "30m"/"2h" → ms（沿用 dsh-subagent-omp 的形状校验）。 */
const MAX_TIME_RE = /^(\d+(?:\.\d+)?)([smh])$/;
function maxTimeToMs(value) {
  const m = MAX_TIME_RE.exec(String(value));
  if (!m) throw new Error(`subagent-orchestration: maxTime 非法 "${value}"（如 30m/2h）`);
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

  start(request) {
    const state = this.state;
    const foremanId = this.name;
    const logger = state.logger;
    let cwd = request.cwd;
    if (typeof cwd !== 'string' || cwd.length === 0) cwd = state.defaultCwd ?? process.cwd();
    if (request.signal.aborted) throw new Error(`subagent-orchestration: ${foremanId} 请求已取消`);
    const key = sessionKeyOf(request.parent, cwd);
    const mapKey = `${key}::${foremanId}`;
    return state.queue(foremanId).run(async () => {
      const task = textTask(request.prompt);
      const sessions = readSessions(state.stateDir);
      const stored = sessions[mapKey];
      const t0 = Date.now();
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
      const output = outcome.answer;
      if (request.signal.aborted) return { output: [{ type: 'text', text: output }], stopReason: 'aborted' };
      if (outcome.exitCode === 0 && output.length > 0) {
        logger.info?.(`subagent-orchestration: ${foremanId} ${outcome.continued ? '续轮' : '首轮'} ${Date.now() - t0}ms`);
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
          diagnostic: `subagent-orchestration: ${foremanId} 派遣失败: ${error?.message ?? String(error)}`.slice(0, 4096),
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
  if (!text) throw new Error('subagent-orchestration: 空任务');
  return text;
}

export function apply(ctx, rawConfig = {}) {
  const logger = loggerOf(ctx);
  const stateDir = resolveStateDir(rawConfig.stateDir);
  ensureDir(stateDir);
  ensureDir(join(stateDir, 'agents.d'));
  let config;
  try {
    config = readConfig(stateDir);
  } catch (error) {
    logger.warn(`subagent-orchestration: 配置读取失败，用默认: ${error.message}`);
    config = { ...DEFAULT_CONFIG };
  }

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
      if (!def) throw new Error(`subagent-orchestration: 未知工头 "${id}"`);
      return def;
    },
    broadcastProgress(foremanId, key, text) {
      tryBroadcast(this, foremanId, key, text);
    },
  };

  // 同步加载（apply 为同步入口；loadForemen 探测含 execFile，需异步——
  // provider 先按内置+配置注册占位，探测完成后更新探针表；spawn 本身是懒的）。
  void refreshForemen(state);

  const enabledSet = new Set(config.enabled ?? DEFAULT_CONFIG.enabled);
  for (const id of enabledSet) {
    try {
      ctx.subagents.registerProvider(new ForemanProvider(id, state));
    } catch (error) {
      logger.warn(`subagent-orchestration: 注册 provider "${id}" 失败: ${error.message}`);
    }
  }

  // 自定义工头分发工具（tool 名 subagent_foreman，foreman 参数选工头）。
  try {
    ctx.tools?.register?.({
      name: 'subagent_foreman',
      description:
        '把自包含任务转交给本地 CLI 工头（会话级绑定，自动续轮）。foreman 选工头 id；task 写完整任务。传声筒模式的主力转交工具；自定义 YAML 工头只走这个工具。',
      parameters: {
        type: 'object',
        properties: {
          foreman: { type: 'string', description: '工头 id（设置页启用列表）。' },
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
        if (!state.foremen.has(foremanId)) {
          throw new Error(`subagent-orchestration: 未知工头 "${foremanId}"（设置页启用列表：${[...state.foremen.keys()].join(', ')})`);
        }
        if (!enabledSet.has(foremanId)) {
          throw new Error(`subagent-orchestration: 工头 "${foremanId}" 未启用（设置页勾选后重启桌面端）`);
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
          throw new Error(`subagent-orchestration: ${foremanId} 失败 (exit ${String(outcome.exitCode)}): ${outcome.stderrTail.slice(-1024)}`);
        });
      },
    });
  } catch (error) {
    logger.warn(`subagent-orchestration: 注册 subagent_foreman 失败: ${error.message}`);
  }

  // 设置页 HTTP API（connection.fetch 路由，无此服务时静默跳过）。
  try {
    installOrchestrationRoutes(ctx, state);
  } catch (error) {
    logger.warn(`subagent-orchestration: 设置页 API 安装失败: ${error.message}`);
  }

  // config.yml 热加载：mode/maxConcurrency 即时生效；enabled 变更需重启（provider 注册时确定）。
  try {
    const watcher = watch(join(stateDir, 'config.yml'), { persistent: false }, () => {
      clearTimeout(state._reloadTimer);
      state._reloadTimer = setTimeout(() => {
        try {
          const next = readConfig(stateDir);
          const enabledChanged = JSON.stringify([...enabledSet].sort()) !== JSON.stringify([...(next.enabled ?? [])].sort());
          state.config = next;
          for (const q of state.queues.values()) q.setConcurrency(next.maxConcurrency ?? 1);
          syncSubscriptions(stateDir, next.broadcast);
          if (enabledChanged) logger.warn('subagent-orchestration: 启用列表变更需重启桌面端生效');
          else logger.info('subagent-orchestration: 配置已热加载');
        } catch (error) {
          logger.warn(`subagent-orchestration: 配置热加载失败: ${error.message}`);
        }
      }, 300);
    });
    watcher.unref?.();
  } catch {
    // 无 config.yml 或不支持 watch：保持启动时配置。
  }

  return {
    version: '0.1.0',
    state,
    describe: () => ({
      mode: state.config.mode,
      foremen: [...state.foremen.values()].map((f) => ({ id: f.id, displayName: f.displayName, experimental: f.experimental, ok: state.probes[f.id]?.ok })),
      loadErrors: state.loadErrors,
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
    for (const error of errors) state.logger.warn(`subagent-orchestration: ${error}`);
    const missing = [...state.foremen.values()].filter((f) => probes[f.id] && !probes[f.id].ok);
    for (const f of missing) {
      state.logger.warn(`subagent-orchestration: 工头 "${f.id}" 二进制不可用: ${(probes[f.id].version || '').slice(0, 120)}`);
    }
  } catch (error) {
    state.logger.warn(`subagent-orchestration: 工头加载失败: ${error.message}`);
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
        state.logger.warn(`subagent-orchestration: 广播投递失败: ${error.message}`);
      });
      return;
    }
  } catch (error) {
    state.logger.warn(`subagent-orchestration: 广播通道异常: ${error.message}`);
  }
  try {
    const { appendFileSync } = process.getBuiltinModule('node:fs');
    appendFileSync(join(state.stateDir, 'broadcast.log'), `${new Date().toISOString()} ${key} ${summary}\n`);
  } catch {
    // 审计日志写失败不打断主流程。
  }
  state.logger.warn(`subagent-orchestration: 无 sibling 投递 API，广播记 broadcast.log: ${summary.slice(0, 120)}`);
}

export { extractAnswer };
