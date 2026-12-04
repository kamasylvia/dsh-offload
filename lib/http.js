/**
 * 设置页 HTTP API：GET /api/warp-prism/state，PUT /api/warp-prism/config。
 * 抄 dsh-preset-editor 的 connection.fetch.register 写法。
 *
 * @module dsh-warp-prism/http
 */

import { DEFAULT_CONFIG, dropHealth, ensureDir, proxyEnvForConfig, readConfig, readReviewSessions, recordTestResults, setReviewSession, writeConfig } from './store.js';
import { refreshWorkers, sessionKeyOf, snapshot } from './index.js';
import { dropExperimental, scanCliAgents, testConnectivity, toYaml, uniqueId, withDisplayName } from './scan.js';
import { collectOrphans } from './gc.js';
import { homedir } from 'node:os';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';


export const ROUTES = Object.freeze({
  state: '/api/warp-prism/state',
  config: '/api/warp-prism/config',
  scan: '/api/warp-prism/scan',
  probes: '/api/warp-prism/probes',
  probeRename: '/api/warp-prism/probe/rename',
  probeRemove: '/api/warp-prism/probe/remove',
  test: '/api/warp-prism/test',
  gc: '/api/warp-prism/gc',
  reviewSession: '/api/warp-prism/review-session',
});

/** 会话级复审视图：显式覆盖优先，缺省跟随设置项。 */
function reviewViewOf(state, key) {
  const settings = { ...DEFAULT_CONFIG.review, ...(state.config.review ?? {}) };
  const map = readReviewSessions(state.stateDir);
  const override = key && typeof map[key] === 'boolean' ? map[key] : null;
  return {
    sessionKey: key ?? null,
    sessionOverride: override,
    reviewEnabled: override === null ? settings.enabled === true : override,
  };
}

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

/** 写操作鉴权：管理头必带；带 body 的再要求 JSON content-type（DELETE 无 body）。 */
function assertWrite(request, { body = true } = {}) {
  if (request.headers.get('x-dsh-warp-prism-action') !== '1') {
    throw Object.assign(new Error('缺少管理操作请求头'), { status: 403 });
  }
  if (body && !String(request.headers.get('content-type') ?? '').includes('application/json')) {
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
export function installWorkersRoutes(ctx, state) {
  const connection = ctx.connection ?? ctx.get?.('connection');
  if (typeof connection?.fetch?.register !== 'function') return () => {};
  // 热重载/多 scope 并发 apply 时旧实例的路由可能还活着：逐条 try/catch，
  // 撞车（already registered）只跳过该条，保证后面的 test/gc/DELETE/PATCH
  // 不受牵连。跳过名单记 state.routeSkipped 供诊断。
  const skipped = [];
  state.routeSkipped = skipped;
  const disposers = [];
  const register = (path, methods, fetch) => {
    try {
      disposers.push(connection.fetch.register({ path, methods, requestBody: 'buffered', fetch }));
    } catch (error) {
      skipped.push(`${methods.join(',')} ${path}`);
      try {
        state.logger?.warn?.(`warp-prism: 路由 ${path} 已存在，跳过: ${error?.message ?? error}`);
      } catch {
        // 日志永不打断安装。
      }
    }
  };

  register(ROUTES.state, ['GET'], (request) =>
    respond(async () => {
      const snap = snapshot(state);
      // 右栏按会话读：?session=<dsh session id>，用于显示/切换本会话的复审开关。
      let sessionId = null;
      try {
        sessionId = new URL(String(request?.url ?? ''), 'http://localhost').searchParams.get('session');
      } catch {
        sessionId = null;
      }
      const view = reviewViewOf(state, sessionId ? `session:${sessionId}` : null);
      return { ...snap, ...view };
    }),
  );

  // 会话级多路复审开关（右栏）。只影响当前会话；新会话仍读设置项。
  register(ROUTES.reviewSession, ['POST'], (request) =>
    respond(async () => {
      assertWrite(request);
      const body = await readJson(request);
      const sessionId = String(body.sessionId ?? '');
      if (!sessionId) throw Object.assign(new Error('缺少 sessionId'), { status: 400 });
      if (typeof body.enabled !== 'boolean') throw Object.assign(new Error('enabled 须为布尔值'), { status: 400 });
      const key = `session:${sessionId}`;
      setReviewSession(state.stateDir, key, body.enabled);
      return reviewViewOf(state, key);
    }),
  );

  register(ROUTES.config, ['PUT'], (request) =>
    respond(async () => {
      assertWrite(request);
      const body = await readJson(request);
      const next = validateConfigBody(body, state);
      commitConfig(state, next);
      return { config: state.config };
    }),
  );

  // 扫描本机 CLI：同一 CLI 允许重复添加，用 suggestedId 生成不撞车的 id。
  register(ROUTES.scan, ['GET'], () =>
    respond(async () => {
      return scanCliAgents({ usedIds: [...state.workers.keys()] });
    }),
  );

  // 添加探机：同一 CLI 可加多次（多个 omp 各走独立会话）。
  // id 缺省时按 base / base-2 / base-3… 自动分配；显式传 id 则校验唯一。
  const addProbe = (request) =>
    respond(async () => {
      assertWrite(request);
      const body = await readJson(request);
      if (!body.def || typeof body.def !== 'object') {
        throw Object.assign(new Error('缺少 def'), { status: 400 });
      }
      const base = String(body.id ?? body.def.id ?? '');
      const id = body.id === undefined ? uniqueId(base, new Set(state.workers.keys())) : String(body.id);
      if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
        throw Object.assign(new Error('探机 id 非法（小写字母/数字/连字符）'), { status: 400 });
      }
      if (state.workers.has(id)) {
        throw Object.assign(new Error(`探机 "${id}" 已存在`), { status: 400 });
      }
      const dir = join(state.stateDir, 'agents.d');
      ensureDir(dir);
      // 名称可选：留空跟该 CLI 自带名（command）走。
      const def = { ...body.def, id };
      if (def.displayName === undefined || def.displayName === '') def.displayName = def.command;
      writeFileSync(join(dir, `${id}.yml`), toYaml(def), 'utf8');
      // 先纳入 enabled（provider 注册要它）+ 顺序表末尾，再重扫定义 → 一轮就注册上。
      const nextEnabled = (state.config.enabled ?? []).includes(id)
        ? [...(state.config.enabled ?? [])]
        : [...(state.config.enabled ?? []), id];
      const nextOrder = [...new Set([...(state.config.order ?? [...state.workers.keys()]), id])];
      commitConfig(state, { ...state.config, enabled: nextEnabled, order: nextOrder });
      state.workersReady = refreshWorkers(state);
      await state.workersReady;
      dropHealth(state.stateDir, id); // 新探机不继承旧账：重加回来先显示未知
      return { probe: snapshot(state).probes.find((f) => f.id === id) ?? null, enabled: state.config.enabled ?? [] };
    });
  register(ROUTES.probes, ['POST'], addProbe);

  // 重命名探机：名称可选，留空回落该 CLI 自带名（command）。
  // 注：宿主按 path 去重注册，同 path 多 method 永撞车故独立 path全走 POST。
  const renameProbe = (request) =>
    respond(async () => {
      assertWrite(request);
      const body = await readJson(request);
      const id = String(body.id ?? '');
      if (!id) throw Object.assign(new Error('缺少 id'), { status: 400 });
      const def = state.worker(id);
      if (def.builtin === true) throw Object.assign(new Error(`探机 "${id}" 是内置探机不可改名`), { status: 403 });
      const name = String(body.displayName ?? '').trim() || def.command;
      const dir = join(state.stateDir, 'agents.d');
      const file = join(dir, `${id}.yml`);
      let text;
      try {
        text = withDisplayName(readFileSync(file, 'utf8'), name);
      } catch {
        throw Object.assign(new Error(`探机 "${id}" 无对应 YAML 可改名`), { status: 400 });
      }
      writeFileSync(file, text, 'utf8');
      state.workersReady = refreshWorkers(state);
      await state.workersReady;
      return { probe: snapshot(state).probes.find((f) => f.id === id) ?? null };
    });
  register(ROUTES.probeRename, ['POST'], renameProbe);

  // 探机连通性测试：真发一个最小任务。id 缺省 = 测全部已启用探机。
  register(ROUTES.test, ['POST'], (request) =>
    respond(async () => {
      assertWrite(request);
      const body = await readJson(request);
      const id = body.id === undefined ? null : String(body.id);
      const model = body.model === undefined || body.model === null ? null : String(body.model).trim();
      const effort = body.effort === undefined || body.effort === null ? null : String(body.effort).trim() || null;
      await state.workersReady;

      const targets = id === null
        ? [...state.workers.values()]
        : (state.workers.has(id) ? [state.workers.get(id)] : []);
      if (targets.length === 0) {
        throw Object.assign(new Error(id === null ? '没有可测的探机' : `未知探机 "${id}"`), { status: 400 });
      }

      const results = [];
      for (const def of targets) {
        if (body.id === null && !(state.config.enabled ?? []).includes(def.id)) continue;
        const useModel = body.id === null ? (String(state.config?.modelWorkers?.[def.id] ?? '').trim() || null) : (model === '' ? null : model);
        if (useModel !== null && !(def.modelArgs ?? []).length) {
          const r = { ok: false, ms: 0, error: `该探机不支持透传模型（无 modelArgs）：${def.id}，清空模型再测` };
          results.push({ id: def.id, displayName: def.displayName, ...r });
          continue;
        }
        const useEffort = body.id === null ? (String(state.config?.effortWorkers?.[def.id] ?? '').trim() || null) : effort;
        if (useEffort !== null && !(def.effortArgs ?? []).length) {
          const r = { ok: false, ms: 0, error: `该探机不支持透传思考强度（无 effortArgs）：${def.id}，清空强度再测` };
          results.push({ id: def.id, displayName: def.displayName, ...r });
          continue;
        }
        // 测试走与真实派遣相同的 env（含代理）/model/effort否则测出来的连通性是假的。
        const r = await testConnectivity(def, {
          cwd: state.defaultCwd,
          env: { ...state.env, ...proxyEnvForConfig(state.config, def.id) },
          model: useModel,
          effort: useEffort,
          timeoutMs: Number(body.timeoutMs) > 0 ? Number(body.timeoutMs) : undefined,
        });
        results.push({ id: def.id, displayName: def.displayName, ...r });
        // spawn 通即摘 experimental（该 CLI 已实测能干活；resume 语义仍以 README 表为准）。
        if (r.ok && def.experimental === true) {
          try {
            const file = join(state.stateDir, 'agents.d', `${def.id}.yml`);
            const { text, changed } = dropExperimental(readFileSync(file, 'utf8'));
            if (changed) {
              writeFileSync(file, text, 'utf8');
              state.workersReady = refreshWorkers(state);
              await state.workersReady;
            }
          } catch { /* 无文件不摘 */ }
        }
      }
      // 实测结果落盘：绿点只认它下次打开设置页还在。
      recordTestResults(state.stateDir, results);
      // 带上刷新后的探机快照：前端整块替换，摘 experimental/改名等不再靠本地猜测。
      return { results, probes: snapshot(state).probes };
    }),
  );

  // 孤儿会话清理：DSH 会话已不存在 → 删映射 + 删探机 session 目录。
  register(ROUTES.gc, ['POST'], (request) =>
    respond(async () => {
      assertWrite(request);
      const body = await readJson(request);
      const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
      return collectOrphans({
        stateDir: state.stateDir,
        dshHome,
        dryRun: body.dryRun === true,
      });
    }),
  );

  // 删除探机：唯一规则是至少保留 1 台。
  const removeProbe = (request) =>
    respond(async () => {
      assertWrite(request);
      const body = await readJson(request);
      const id = String(body.id ?? '');
      if (!id) throw Object.assign(new Error('缺少 id'), { status: 400 });
      if (!state.workers.has(id)) throw Object.assign(new Error(`未知探机 "${id}"`), { status: 400 });
      if (state.workers.get(id)?.builtin === true) throw Object.assign(new Error(`探机 "${id}" 是内置探机不可删除`), { status: 403 });
      // 规则只有一条：至少保留 1 台探机。
      const remaining = [...state.workers.keys()].filter((k) => k !== id);
      if (remaining.length < 1) {
        throw Object.assign(new Error('至少保留 1 台探机：这是最后一台，删掉就没法折跃了'), { status: 400 });
      }
      const dir = join(state.stateDir, 'agents.d');
      let deleted = false;
      for (const name of [`${id}.yml`, `${id}.yaml`]) {
        try {
          unlinkSync(join(dir, name));
          deleted = true;
          break;
        } catch {
          // 换下一个后缀。
        }
      }
      if (!deleted) {
        throw Object.assign(new Error(`探机 "${id}" 无对应 YAML 可删`), { status: 400 });
      }
      const enabled = (state.config.enabled ?? []).filter((x) => x !== id);
      // 删掉的是最后一个启用的 → 顶上一个剩下的，别写出空 enabled（配置文件不允许）。
      const nextEnabled = enabled.length > 0 ? enabled : [remaining[0]];
      // 删的正是默认探机（或默认已不可用）→ 落到下一个；空串保持「自动第一个」。
      let nextDefault = state.config.defaultProbe ?? '';
      if (nextDefault && (nextDefault === id || !nextEnabled.includes(nextDefault))) {
        nextDefault = nextEnabled[0] ?? '';
      }
      const nextOrder = (state.config.order ?? [...state.workers.keys()]).filter((x) => x !== id);
      commitConfig(state, { ...state.config, enabled: nextEnabled, defaultProbe: nextDefault, order: nextOrder });
      state.workersReady = refreshWorkers(state);
      await state.workersReady;
      dropHealth(state.stateDir, id); // 人走账清：重加回来先显示未知
      return { removed: id, enabled: state.config.enabled ?? [], defaultProbe: nextDefault };
    });
  register(ROUTES.probeRemove, ['POST'], removeProbe);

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

/**
 * 写盘 + 就地热应用：config.yml 是唯一事实源，改完立刻生效（不重启）。
 * 同步 _lastWritten，免得 watcher 把自家写入当外部改动再热加载一轮。
 */
function commitConfig(state, next) {
  const file = writeConfig(state.stateDir, next);
  state.config = readConfig(state.stateDir);
  try {
    state._lastWritten = readFileSync(file, 'utf8');
  } catch {
    // 读回失败不阻断：watcher 那轮多余热加载无害（幂等）。
  }
  state.syncProviders?.();
}

/** 校验每探机默认折跃模型映射（非法值 400）。 */
function normalizeModelWorkers(value, knownIds) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error('modelWorkers 须为映射'), { status: 400 });
  }
  const models = {};
  for (const [k, v] of Object.entries(value)) {
    if (!knownIds.has(String(k))) throw Object.assign(new Error(`modelWorkers 含未知探机 id "${k}"`), { status: 400 });
    models[String(k)] = String(v ?? '');
  }
  return models;
}

/** 校验每探机默认思考强度映射（非法值 400）。 */
function normalizeEffortWorkers(value, knownIds) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error('effortWorkers 须为映射'), { status: 400 });
  }
  const efforts = {};
  for (const [k, v] of Object.entries(value)) {
    if (!knownIds.has(String(k))) throw Object.assign(new Error(`effortWorkers 含未知探机 id "${k}"`), { status: 400 });
    efforts[String(k)] = String(v ?? '');
  }
  return efforts;
}

/** 多路复审阈值：1-99 整数；缺省沿用当前值。 */
function normalizeReview(value, state) {
  const base = state.config.review ?? DEFAULT_CONFIG.review;
  const src = value === undefined ? base : value;
  if (src === null || typeof src !== 'object' || Array.isArray(src)) {
    throw Object.assign(new Error('review 须为映射'), { status: 400 });
  }
  const out = { ...DEFAULT_CONFIG.review };
  for (const key of Object.keys(DEFAULT_CONFIG.review)) {
    if (key === 'enabled') continue;
    const n = src[key] === undefined ? (base[key] ?? DEFAULT_CONFIG.review[key]) : Number(src[key]);
    if (!Number.isInteger(n) || n < 1 || n > 99) {
      throw Object.assign(new Error(`review.${key} 须为 1-99 的整数`), { status: 400 });
    }
    out[key] = n;
  }
  const rawEnabled = src.enabled === undefined ? (base.enabled ?? false) : src.enabled;
  if (![true, false, 'true', 'false'].includes(rawEnabled)) {
    throw Object.assign(new Error('review.enabled 须为 true/false'), { status: 400 });
  }
  out.enabled = rawEnabled === true || rawEnabled === 'true';
  return out;
}

/** 校验设置页提交（非法值 400不写盘）。 */
function validateConfigBody(body, state) {
  const knownIds = new Set(state.workers.keys());
  const proxyUrl = body.proxyUrl === undefined ? (state.config.proxyUrl ?? '') : String(body.proxyUrl).trim();
  if (proxyUrl !== '' && !/^(https?|socks5h?|socks4a?):\/\/.+/.test(proxyUrl)) {
    throw Object.assign(new Error('proxyUrl 非法（须如 http://127.0.0.1:10809 或 socks5://…）'), { status: 400 });
  }
  const proxyWorkers = body.proxyWorkers === undefined ? (state.config.proxyWorkers ?? {}) : body.proxyWorkers;
  if (proxyWorkers === null || typeof proxyWorkers !== 'object' || Array.isArray(proxyWorkers)) {
    throw Object.assign(new Error('proxyWorkers 须为映射'), { status: 400 });
  }
  const switches = {};
  for (const [k, v] of Object.entries(proxyWorkers)) {
    if (!knownIds.has(String(k))) throw Object.assign(new Error(`proxyWorkers 含未知探机 id "${k}"`), { status: 400 });
    switches[String(k)] = v === true;
  }
  const next = {
    mode: body.mode ?? state.config.mode,
    orchestratorStyle: body.orchestratorStyle ?? state.config.orchestratorStyle ?? 'independent',
    khalaRelay: body.khalaRelay ?? state.config.khalaRelay ?? 'joined',
    enabled: body.enabled ?? state.config.enabled,
    proxyUrl,
    proxyWorkers: switches,
    modelWorkers: body.modelWorkers === undefined ? (state.config.modelWorkers ?? {}) : normalizeModelWorkers(body.modelWorkers, knownIds),
    effortWorkers: body.effortWorkers === undefined ? (state.config.effortWorkers ?? {}) : normalizeEffortWorkers(body.effortWorkers, knownIds),
    defaultProbe: body.defaultProbe === undefined ? (state.config.defaultProbe ?? '') : String(body.defaultProbe ?? '').trim(),
    review: normalizeReview(body.review, state),
    // 顺序表只由添加/删除维护；保存设置不能重排。
    order: [...(state.config.order ?? [])],
  };
  if (next.mode !== 'relay' && next.mode !== 'orchestrator') {
    throw Object.assign(new Error('mode 非法（仅 relay | orchestrator）'), { status: 400 });
  }
  if (next.khalaRelay !== 'joined' && next.khalaRelay !== 'severed') {
    throw Object.assign(new Error('khalaRelay 非法（仅 joined | severed）'), { status: 400 });
  }
  if (next.orchestratorStyle !== 'independent' && next.orchestratorStyle !== 'cooperative') {
    throw Object.assign(new Error('orchestratorStyle 非法（仅 independent | cooperative）'), { status: 400 });
  }
  if (!Array.isArray(next.enabled) || next.enabled.length === 0) {
    throw Object.assign(new Error('至少保留 1 台可用探机（当前 0 台）：请先启用或添加一个'), { status: 400 });
  }
  if (next.enabled.some((id) => typeof id !== 'string' || !knownIds.has(id))) {
    throw Object.assign(new Error('enabled 含未知探机 id'), { status: 400 });
  }
  if (next.defaultProbe && (!knownIds.has(next.defaultProbe) || !next.enabled.includes(next.defaultProbe))) {
    throw Object.assign(new Error(`默认探机 "${next.defaultProbe}" 必须是已启用的探机`), { status: 400 });
  }
  return next;
}
