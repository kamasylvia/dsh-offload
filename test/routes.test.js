/**
 * HTTP 路由 mock：双路安装 + GET state / PUT config 全链路（无 DSH）。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { installRoutesDual, refreshWorkers, resolveDefaultProbe, snapshot } from '../lib/index.js';

const logger = { info() {}, warn() {}, error() {} };

/** 从 config.yml 摘 order 列表（不引 readConfig，避免和路由测试的写盘状态串味）。 */
function readConfigOrder(dir) {
  const text = readFileSync(join(dir, 'config.yml'), 'utf8');
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.trim() === 'order:');
  const out = [];
  for (let n = i + 1; n < lines.length && /^\s+-\s/.test(lines[n]); n += 1) out.push(lines[n].trim().replace(/^-\s*/, '').replace(/^"|"$/g, ''));
  return out;
}

function fakeConnection(captured) {
  return {
    fetch: {
      register({ path, methods, fetch }) {
        captured.push({ path, methods, fetch });
        return () => {};
      },
    },
  };
}

function fakeState(dir) {
  return {
    ctx: {},
    logger,
    stateDir: dir,
    config: { mode: 'relay', enabled: ['omp'] },
    workers: new Map([['omp', {
      id: 'omp', displayName: 'OMP', command: 'omp', source: 'builtin',
      spawnArgs: ['-p', '--mode', 'json'], resumeArgs: ['-p', '--mode', 'json', '--resume', '{session}'],
      answerSelector: 'agent_end', probeArgs: ['--version'],
    }]]),
    worker(id) {
      const def = this.workers.get(id);
      if (!def) throw new Error(`warp-prism: 未知探机 "${id}"`);
      return def;
    },
    probes: { omp: { ok: true, version: 'omp v19.3.0' } },
    loadErrors: [],
  };
}

function jsonRequest(method, body, headers = {}, url = 'http://localhost/api/warp-prism/state') {
  return {
    method,
    url,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  };
}

describe('installRoutesDual', () => {
  it('raw 抛 without-inject → 走 inject(connection) 正路装上', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    const rawCtx = {
      // DSH 0.2.2-rc.5：未声明 inject 直接读属性即抛。
      get connection() { throw new Error('cannot get property "connection" without inject'); },
      get() { throw new Error('cannot get property "connection" without inject'); },
      inject: (deps, cb) => {
        assert.deepEqual(deps, ['connection']);
        cb({ connection: fakeConnection(captured), effect: (fn) => fn() });
      },
    };
    const ok = installRoutesDual(rawCtx, state, logger, dir);
    assert.equal(ok, true);
    assert.equal(captured.length, 9);
    assert.deepEqual(
      [...new Set(captured.map((r) => r.path))].sort(),
      ['/api/warp-prism/config', '/api/warp-prism/gc', '/api/warp-prism/probe/remove', '/api/warp-prism/probe/rename', '/api/warp-prism/probes', '/api/warp-prism/review-session', '/api/warp-prism/scan', '/api/warp-prism/state', '/api/warp-prism/test'],
    );
    const status = JSON.parse(readFileSync(join(dir, 'routes-status.json'), 'utf8'));
    assert.ok(status.some((s) => s.via === 'raw' && /without inject/.test(s.error ?? '')));
    assert.ok(status.some((s) => s.via === 'injected-connection-scope' && s.installed === true));
  });

  it('raw ctx 自带 connection → 直接装，不走 inject', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    let injected = false;
    const rawCtx = {
      connection: fakeConnection(captured),
      inject: () => { injected = true; },
    };
    const ok = installRoutesDual(rawCtx, state, logger, dir);
    assert.equal(ok, true);
    assert.equal(injected, false);
    assert.equal(captured.length, 9);
  });

  it('两路皆无 → false + 落盘 miss（不抛）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const state = fakeState(dir);
    const rawCtx = {
      get connection() { throw new Error('cannot get property "connection" without inject'); },
      get() { throw new Error('cannot get property "connection" without inject'); },
      inject: () => {}
    };
    const ok = installRoutesDual(rawCtx, state, logger, dir);
    assert.equal(ok, false);
    const status = JSON.parse(readFileSync(join(dir, 'routes-status.json'), 'utf8'));
    assert.ok(status.some((s) => /without inject/.test(s.error ?? '')));
    assert.ok(status.every((s) => s.installed !== true));
  });

  it('旧实例路由残留导致撞车 → 跳过该条不断链（test/gc 照装）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    // 模拟 01:07 现场：probes POST 已被旧实例占用，register 抛 already registered。
    const conn = {
      fetch: {
        register({ path, methods, fetch }) {
          if (path === '/api/warp-prism/probes') {
            throw new Error(`connection: exact Fetch route "${path}" is already registered`);
          }
          captured.push({ path, methods, fetch });
          return () => {};
        },
      },
    };
    const ok = installRoutesDual({ connection: conn }, state, logger, dir);
    assert.equal(ok, true);
    const paths = captured.map((r) => r.path);
    assert.ok(paths.includes('/api/warp-prism/test'), 'test 路由必须装上');
    assert.ok(paths.includes('/api/warp-prism/gc'), 'gc 路由必须装上');
    assert.ok(state.routeSkipped.some((s) => s.includes('/api/warp-prism/probes')), '跳过名单必须记录');
    const status = JSON.parse(readFileSync(join(dir, 'routes-status.json'), 'utf8'));
    assert.ok(status.some((s) => s.installed === true && (s.skipped ?? []).some((x) => x.includes('/api/warp-prism/probes'))));
  });

  it('宿主按 path 去重：同一 path 只注册一次（改名/删除走独立 path）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    const rawCtx = {
      connection: fakeConnection(captured),
      inject: () => {},
    };
    assert.equal(installRoutesDual(rawCtx, state, logger, dir), true);
    const paths = captured.map((r) => r.path);
    assert.equal(new Set(paths).size, paths.length, 'path 重复注册宿主必撞车');
  });
});

describe('路由全链路', () => {
  it('GET state 回设置快照', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const get = captured.find((r) => r.path === '/api/warp-prism/state');
    const resp = await get.fetch(jsonRequest('GET'));
    assert.equal(resp.status, 200);
    const payload = JSON.parse(await resp.text());
    assert.equal(payload.ok, true);
    assert.equal(payload.mode, 'relay');
    assert.equal(payload.probes[0].id, 'omp');
  });

  it('PUT config 校验+写盘+热更新（缺头 403，非法值 400）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const put = captured.find((r) => r.path === '/api/warp-prism/config');

    // 无管理头 → 403
    const r403 = await put.fetch(jsonRequest('PUT', { mode: 'orchestrator' }));
    assert.equal(r403.status, 403);

    // 非法 mode → 400 且不写盘
    const r400 = await put.fetch(jsonRequest('PUT', { mode: 'bogus' }, { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(r400.status, 400);
    assert.equal(state.config.mode, 'relay');

    // 合法 → 200 + state 更新 + config.yml 落盘
    const r200 = await put.fetch(jsonRequest('PUT', { mode: 'orchestrator', orchestratorStyle: 'cooperative' }, { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(r200.status, 200);
    assert.equal(state.config.mode, 'orchestrator');
    assert.equal(state.config.orchestratorStyle, 'cooperative');
    assert.match(readFileSync(join(dir, 'config.yml'), 'utf8'), /mode: orchestrator/);
  });

  it('PUT config 代理+模型：合法写盘非法 400', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const put = captured.find((r) => r.path === '/api/warp-prism/config');
    const head = { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' };
    // 非法 proxyUrl → 400
    const bad = await put.fetch(jsonRequest('PUT', { proxyUrl: 'not-a-url' }, head));
    assert.equal(bad.status, 400);
    // 未知探机 id → 400
    const bad2 = await put.fetch(jsonRequest('PUT', { proxyWorkers: { nope: true } }, head));
    assert.equal(bad2.status, 400);
    // 合法：代理 + 开关写盘（模型/思考强度已不归插件管，提交了也不落盘）
    const ok = await put.fetch(jsonRequest('PUT', {
      proxyUrl: 'http://127.0.0.1:10809',
      proxyWorkers: { omp: true },
      modelWorkers: { omp: 'foo/bar' },
      effortWorkers: { omp: 'high' },
    }, head));
    assert.equal(ok.status, 200);
    assert.equal(state.config.proxyUrl, 'http://127.0.0.1:10809');
    assert.deepEqual(state.config.proxyWorkers, { omp: true });
    assert.equal(state.config.modelWorkers, undefined, '模型不归插件管：不落盘');
    assert.equal(state.config.effortWorkers, undefined, '思考强度不归插件管：不落盘');
    assert.match(readFileSync(join(dir, 'config.yml'), 'utf8'), /proxyUrl:/);
    // 默认探机必须已启用
    const badDefault = await put.fetch(jsonRequest('PUT', { defaultProbe: 'nope' }, head));
    assert.equal(badDefault.status, 400);
    const okDefault = await put.fetch(jsonRequest('PUT', { defaultProbe: 'omp' }, head));
    assert.equal(okDefault.status, 200);
    assert.equal(state.config.defaultProbe, 'omp');
  });

  it('加探机：写 YAML + 自动纳入 enabled + 热注册 provider（不重启）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    state.stateDir = dir;
    // 热加载钩子：真实现由 refreshWorkers 触发；此处只断言被调用。
    const syncCalls = [];
    state.syncProviders = () => syncCalls.push(state.config.enabled.slice());
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const post = captured.find((r) => r.path === '/api/warp-prism/probes' && r.methods.includes('POST'));

    const resp = await post.fetch(jsonRequest('POST', {
      id: 'kilo',
      def: { displayName: 'Kilo', command: 'kilo', spawnArgs: ['run'], resumeArgs: ['run', '--session', '{session}'] },
    }, { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));

    assert.equal(resp.status, 200);
    const payload = JSON.parse(await resp.text());
    assert.equal(payload.ok, true);
    assert.deepEqual(payload.enabled, ['omp', 'kilo']);
    assert.deepEqual(readConfigOrder(dir), ['omp', 'kilo']);
    // YAML 落盘 + enabled 写回 config.yml
    assert.match(readFileSync(join(dir, 'agents.d', 'kilo.yml'), 'utf8'), /id: kilo/);
    assert.match(readFileSync(join(dir, 'config.yml'), 'utf8'), /- "kilo"/);
    // 热注册被触发（无需重启）
    assert.ok(syncCalls.length > 0, 'syncProviders 应被调用');
    assert.deepEqual(syncCalls[syncCalls.length - 1], ['omp', 'kilo']);
    // 增探机清旧健康账单独测（见下）。
  });

  it('增探机清旧健康账：重加回来先显示未知', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    state.stateDir = dir;
    state.syncProviders = () => {};
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const post = captured.find((r) => r.path === '/api/warp-prism/probes' && r.methods.includes('POST'));
    // 预埋一条陈旧失败记录（之前删掉的同名探机留下的）。
    writeFileSync(join(dir, 'health.json'), JSON.stringify({ kilo: { ok: false, error: 'old' } }));
    const resp = await post.fetch(jsonRequest('POST', {
      id: 'kilo',
      def: { displayName: 'Kilo', command: 'kilo', spawnArgs: ['run'], resumeArgs: [] },
    }, { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(resp.status, 200);
    assert.equal(JSON.parse(readFileSync(join(dir, 'health.json'), 'utf8')).kilo, undefined);
  });

  it('删默认探机：默认自动落到下一个', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    state.config.enabled = ['omp', 'kilo'];
    state.config.defaultProbe = 'kilo';
    state.workers.set('kilo', { id: 'kilo', displayName: 'Kilo', command: 'kilo', source: 'custom' });
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'agents.d', 'kilo.yml'), 'id: kilo\ncommand: kilo\n', 'utf8');
    writeFileSync(join(dir, 'config.yml'), 'mode: relay\nenabled:\n  - "omp"\n  - "kilo"\ndefaultProbe: "kilo"\n', 'utf8');
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const del = captured.find((r) => r.path === '/api/warp-prism/probe/remove');
    const resp = await del.fetch(jsonRequest('POST', { id: 'kilo' },
      { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(resp.status, 200);
    assert.equal(JSON.parse(await resp.text()).defaultProbe, 'omp');
  });

  it('删探机：从 enabled 摘除 + 热卸载 provider（不重启）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    state.config.enabled = ['omp', 'kilo'];
    state.workers.set('kilo', { id: 'kilo', displayName: 'Kilo', command: 'kilo', source: 'custom', experimental: true });
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'agents.d', 'kilo.yml'), 'id: kilo\ncommand: kilo\n', 'utf8');
    writeFileSync(join(dir, 'config.yml'), 'mode: relay\nenabled:\n  - "omp"\n  - "kilo"\n', 'utf8');
    writeFileSync(join(dir, 'health.json'), JSON.stringify({ kilo: { ok: false, error: 'old' } }));
    const syncCalls = [];
    state.syncProviders = () => syncCalls.push(state.config.enabled.slice());
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const del = captured.find((r) => r.path === '/api/warp-prism/probe/remove');

    const resp = await del.fetch(jsonRequest('POST', { id: 'kilo' },
      { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(resp.status, 200);
    const payload = JSON.parse(await resp.text());
    assert.deepEqual(payload.enabled, ['omp']);
    assert.deepEqual(readConfigOrder(dir), ['omp']);
    assert.match(readFileSync(join(dir, 'config.yml'), 'utf8'), /enabled:\n\s+- "omp"\n/);
    assert.deepEqual(syncCalls[syncCalls.length - 1], ['omp']);
    assert.equal(JSON.parse(readFileSync(join(dir, 'health.json'), 'utf8')).kilo, undefined);
  });

  it('重命名探机：改 YAML displayName 并热加载', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    state.workers.set('kilo', { id: 'kilo', displayName: 'Kilo', command: 'kilo', source: 'custom', experimental: true });
    state.workersReady = Promise.resolve();
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'agents.d', 'kilo.yml'), 'id: kilo\ncommand: kilo\ndisplayName: "Kilo"\nspawnArgs:\n  - "run"\n', 'utf8');
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const patch = captured.find((r) => r.path === '/api/warp-prism/probe/rename');

    const resp = await patch.fetch(jsonRequest('POST', { id: 'kilo', displayName: '二号探机' },
      { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(resp.status, 200);
    assert.match(readFileSync(join(dir, 'agents.d', 'kilo.yml'), 'utf8'), /displayName: "二号探机"/);
  });

  it('重命名探机：改 YAML displayName（omp 不特殊）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'agents.d', 'omp.yml'), 'id: omp\ncommand: omp\ndisplayName: "OMP"\nspawnArgs:\n  - "-p"\n');
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const patch = captured.find((r) => r.path === '/api/warp-prism/probe/rename');
    const resp = await patch.fetch(jsonRequest('POST', { id: 'omp', displayName: '主探机' },
      { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(resp.status, 200);
    assert.match(readFileSync(join(dir, 'agents.d', 'omp.yml'), 'utf8'), /displayName: "主探机"/);
  });

  it('POST /test 落盘 health.json（绿点只认实测）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    // `true` 秒退无输出：不断言连通只断言落盘（无网络无费用）。
    state.workers.set('fake', {
      id: 'fake', displayName: 'Fake', command: 'true', source: 'custom',
      spawnArgs: [], resumeArgs: [], answerSelector: 'agent_end', probeArgs: ['--version'],
    });
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const test = captured.find((r) => r.path === '/api/warp-prism/test');
    const resp = await test.fetch(jsonRequest('POST', { id: 'fake' },
      { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(resp.status, 200);
    const payload = JSON.parse(await resp.text());
    const health = JSON.parse(readFileSync(join(dir, 'health.json'), 'utf8'));
    assert.equal(typeof health.fake.ok, 'boolean');
    assert.ok(health.fake.at);
    // 测试响应带刷新后的快照：前端整块替换，不再本地合成 ok/experimental。
    const snap = payload.probes.find((f) => f.id === 'fake');
    assert.ok(snap, 'workers 快照缺被测探机');
    assert.deepEqual(snap.lastTest, health.fake);
    assert.equal(snap.experimental, false);
  });

  it('删 omp：与其它探机同权，删 YAML 即消失（唯一规则是至少留 1 个）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    state.config.enabled = ['omp', 'kilo'];
    state.workers.set('kilo', { id: 'kilo', displayName: 'Kilo', command: 'kilo', source: 'custom' });
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'agents.d', 'omp.yml'), 'id: omp\ncommand: omp\nspawnArgs:\n  - "-p"\n');
    writeFileSync(join(dir, 'agents.d', 'kilo.yml'), 'id: kilo\ncommand: kilo\nspawnArgs:\n  - "run"\n');
    writeFileSync(join(dir, 'config.yml'), 'mode: relay\nenabled:\n  - "omp"\n  - "kilo"\n', 'utf8');
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const del = captured.find((r) => r.path === '/api/warp-prism/probe/remove');
    const resp = await del.fetch(jsonRequest('POST', { id: 'omp' },
      { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(resp.status, 200);
    assert.equal(JSON.parse(await resp.text()).removed, 'omp');
    assert.equal(state.workers.has('omp'), false);
    assert.deepEqual(readConfigOrder(dir), ['kilo']);
    assert.throws(() => readFileSync(join(dir, 'agents.d', 'omp.yml'), 'utf8'));
  });

  it('builtin 置顶：pi 首位其余按 order', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'agents.d', 'kilo.yml'), 'id: kilo\ncommand: kilo\nspawnArgs:\n  - "run"\n', 'utf8');
    writeFileSync(join(dir, 'agents.d', 'pi.yml'), 'id: pi\ncommand: pi\nsdk: true\nbuiltin: true\nspawnArgs:\n  - "-p"\n', 'utf8');
    writeFileSync(join(dir, 'agents.d', 'omp.yml'), 'id: omp\ncommand: omp\nspawnArgs:\n  - "-p"\n', 'utf8');
    const state = {
      stateDir: dir,
      config: { enabled: ['omp', 'kilo', 'pi'], order: ['omp', 'kilo', 'pi'] },
      workers: new Map(),
      probes: {},
      loadErrors: [],
      logger,
    };
    await refreshWorkers(state);
    assert.deepEqual([...state.workers.keys()], ['pi', 'omp', 'kilo']);
  });

  it('默认探机：显式优先其次builtin(pi)最后enabled首个', async () => {
    const st = (enabled, workers, defaultProbe = '') => ({
      config: { enabled, defaultProbe },
      workers: new Map(workers.map((id) => [id, { id, builtin: id === 'pi' }])),
    });
    assert.equal(resolveDefaultProbe(st(['omp', 'pi'], ['omp', 'pi'])), 'pi');
    assert.equal(resolveDefaultProbe(st(['omp', 'pi'], ['omp', 'pi'], 'omp')), 'omp');
    assert.equal(resolveDefaultProbe(st(['omp'], ['omp'])), 'omp');
  });

  it('refreshWorkers 按 config.order 排：文件名字典序不影响 #序号', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'agents.d', 'kilo.yml'), 'id: kilo\ncommand: kilo\nspawnArgs:\n  - "run"\n', 'utf8');
    writeFileSync(join(dir, 'agents.d', 'omp.yml'), 'id: omp\ncommand: omp\nspawnArgs:\n  - "-p"\n', 'utf8');
    const state = {
      stateDir: dir,
      config: { enabled: ['omp', 'kilo'], order: ['omp', 'kilo'] },
      workers: new Map(),
      probes: {},
      loadErrors: [],
      logger,
    };
    await refreshWorkers(state);
    assert.deepEqual([...state.workers.keys()], ['omp', 'kilo']);
  });

  it('builtin 探机不可删 → 403', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    state.workers.set('pi', { id: 'pi', displayName: 'Pi', command: 'pi', builtin: true, sdk: true });
    state.config.enabled = ['omp', 'pi'];
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'agents.d', 'pi.yml'), 'id: pi\ncommand: pi\nbuiltin: true\nsdk: true\n', 'utf8');
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const del = captured.find((r) => r.path === '/api/warp-prism/probe/remove');
    const resp = await del.fetch(jsonRequest('POST', { id: 'pi' },
      { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(resp.status, 403);
    assert.match(JSON.parse(await resp.text()).error, /不可删除/);
  });

  it('builtin 探机不可改名 → 403', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    state.workers.set('pi', { id: 'pi', displayName: 'Pi', command: 'pi', builtin: true, sdk: true });
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'agents.d', 'pi.yml'), 'id: pi\ncommand: pi\nbuiltin: true\nsdk: true\n', 'utf8');
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const patch = captured.find((r) => r.path === '/api/warp-prism/probe/rename');
    const resp = await patch.fetch(jsonRequest('POST', { id: 'pi', displayName: '改名' },
      { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(resp.status, 403);
    assert.match(JSON.parse(await resp.text()).error, /不可改名/);
  });

  it('删最后一台探机 → 400', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const del = captured.find((r) => r.path === '/api/warp-prism/probe/remove');
    const resp = await del.fetch(jsonRequest('POST', { id: 'omp' },
      { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(resp.status, 400);
    assert.match(JSON.parse(await resp.text()).error, /至少保留 1 台探机/);
  });

  it('保存 0 台可用探机 → 400（前端红字展示该错误）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const put = captured.find((r) => r.path === '/api/warp-prism/config');
    const resp = await put.fetch(jsonRequest('PUT', { enabled: [] },
      { 'x-dsh-warp-prism-action': '1', 'content-type': 'application/json' }));
    assert.equal(resp.status, 400);
    assert.match(JSON.parse(await resp.text()).error, /至少保留 1 台可用探机/);
  });

});

describe('绿点语义', () => {
  function snapState(dir, probes, health) {
    if (health) writeFileSync(join(dir, 'health.json'), JSON.stringify(health));
    return {
      config: { mode: 'relay', enabled: ['omp'] },
      workers: new Map([['omp', { id: 'omp', displayName: 'OMP', command: 'omp', source: 'builtin' }]]),
      probes, loadErrors: [],
      stateDir: dir,
    };
  }
  it('快照必带设置页全部字段（缺一个前端就白屏：Cannot read properties of undefined）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-h-'));
    const snap = snapshot(snapState(dir, { omp: { ok: true, version: 'omp/19.4.0' } }));
    for (const k of ['mode', 'orchestratorStyle', 'enabled', 'defaultProbe', 'review', 'proxyUrl', 'proxyWorkers', 'probes', 'loadErrors', 'sessions']) {
      assert.ok(snap[k] !== undefined, `快照缺字段: ${k}`);
    }
    assert.ok(Array.isArray(snap.enabled), 'enabled 必须是数组（前端直接 .slice）');
  });
  it('二进制在但没测过 → 未知（null）不显示可用', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-h-'));
    const snap = snapshot(snapState(dir, { omp: { ok: true, version: 'omp/19.4.0' } }));
    assert.equal(snap.probes[0].ok, null);
    assert.equal(snap.probes[0].lastTest, null);
  });
  it('测过 → 跟实测结果走', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-h-'));
    const snap = snapshot(snapState(dir, { omp: { ok: true, version: 'omp/19.4.0' } },
      { omp: { ok: true, ms: 5000, answer: 'ok', error: '', at: 't' } }));
    assert.equal(snap.probes[0].ok, true);
    assert.equal(snap.probes[0].lastTest.answer, 'ok');
  });
  it('二进制没了 → 不可用（无视旧实测）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-h-'));
    const snap = snapshot(snapState(dir, { omp: { ok: false, version: 'spawn ENOENT' } },
      { omp: { ok: true, ms: 5000, answer: 'ok', error: '', at: 't' } }));
    assert.equal(snap.probes[0].ok, false);
  });
});

describe('探机工作目录解析', () => {
  it('DSH 的 cwd 在 agent.session.cwd（agent.cwd 通常没有）', async () => {
    const { workspaceCwdOf } = await import('../lib/index.js');
    assert.equal(workspaceCwdOf({ session: { cwd: '/w/proj' } }), '/w/proj');
    assert.equal(workspaceCwdOf({ cwd: '/direct', session: { cwd: '/w/proj' } }), '/direct');
    assert.equal(workspaceCwdOf({ session: {} }), undefined);
    assert.equal(workspaceCwdOf(undefined), undefined);
  });
});
