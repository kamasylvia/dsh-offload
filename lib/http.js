/**
 * 设置页 HTTP API：GET /api/orchestration/state，PUT /api/orchestration/config。
 * 抄 dsh-preset-editor 的 connection.fetch.register 写法。
 *
 * @module dsh-orchestration/http
 */

import { readConfig, syncSubscriptions, writeConfig } from './store.js';
import { snapshot } from './index.js';

export const ROUTES = Object.freeze({
  state: '/api/orchestration/state',
  config: '/api/orchestration/config',
});

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

async function readJson(request) {
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > 64 * 1024) {
    throw Object.assign(new Error('请求体过大'), { status: 413 });
  }
  try {
    const parsed = text.length === 0 ? {} : JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('bad shape');
    }
    return parsed;
  } catch {
    throw Object.assign(new Error('请求体不是合法 JSON 对象'), { status: 400 });
  }
}

function assertWrite(request) {
  if (request.headers.get('x-dsh-orchestration-action') !== '1') {
    throw Object.assign(new Error('缺少管理操作请求头'), { status: 403 });
  }
  if (!String(request.headers.get('content-type') ?? '').includes('application/json')) {
    throw Object.assign(new Error('管理写操作必须使用 application/json'), { status: 415 });
  }
}

async function respond(handler) {
  try {
    return json({ ok: true, ...(await handler()) });
  } catch (error) {
    return json({ ok: false, error: messageOf(error) }, error?.status ?? 500);
  }
}

/**
 * 安装设置页路由（无 connection.fetch 服务时返回空清理函数）。
 * @param {object} ctx - host 上下文。
 * @param {object} state - 插件状态（index.js apply 产物）。
 */
export function installOrchestrationRoutes(ctx, state) {
  const connection = ctx.connection ?? ctx.get?.('connection');
  if (typeof connection?.fetch?.register !== 'function') return () => {};
  const disposers = [];
  const register = (path, methods, fetch) => {
    disposers.push(connection.fetch.register({ path, methods, requestBody: 'buffered', fetch }));
  };

  register(ROUTES.state, ['GET'], () =>
    respond(async () => snapshot(state)),
  );

  register(ROUTES.config, ['PUT'], (request) =>
    respond(async () => {
      assertWrite(request);
      const body = await readJson(request);
      const next = validateConfigBody(body, state);
      writeConfig(state.stateDir, next);
      state.config = readConfig(state.stateDir);
      for (const q of state.queues.values()) q.setConcurrency(state.config.maxConcurrency ?? 1);
      syncSubscriptions(state.stateDir, state.config.broadcast);
      return { config: state.config };
    }),
  );

  return () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {
        // 清理失败忽略。
      }
    }
  };
}

/** 校验设置页提交（非法值 400，不写盘）。 */
function validateConfigBody(body, state) {
  const knownIds = new Set(state.foremen.keys());
  const next = {
    mode: body.mode ?? state.config.mode,
    enabled: body.enabled ?? state.config.enabled,
    broadcast: body.broadcast ?? state.config.broadcast,
    maxConcurrency: body.maxConcurrency ?? state.config.maxConcurrency ?? 1,
  };
  if (next.mode !== 'relay' && next.mode !== 'orchestrator') {
    throw Object.assign(new Error('mode 非法（仅 relay | orchestrator）'), { status: 400 });
  }
  if (!Array.isArray(next.enabled) || next.enabled.some((id) => typeof id !== 'string' || !knownIds.has(id))) {
    throw Object.assign(new Error('enabled 含未知工头 id'), { status: 400 });
  }
  if (next.broadcast === null || typeof next.broadcast !== 'object' || Array.isArray(next.broadcast)) {
    throw Object.assign(new Error('broadcast 须为对象'), { status: 400 });
  }
  for (const [id, on] of Object.entries(next.broadcast)) {
    if (!knownIds.has(id) || (on !== true && on !== false)) {
      throw Object.assign(new Error(`broadcast[${id}] 非法`), { status: 400 });
    }
  }
  const n = Number(next.maxConcurrency);
  if (!Number.isInteger(n) || n < 1 || n > 8) {
    throw Object.assign(new Error('maxConcurrency 须为 1-8 整数'), { status: 400 });
  }
  next.maxConcurrency = n;
  return next;
}
