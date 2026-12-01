/**
 * HTTP 路由 mock：双路安装 + GET state / PUT config 全链路（无 DSH）。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { installRoutesDual } from '../lib/index.js';

const logger = { info() {}, warn() {}, error() {} };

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
    config: { mode: 'relay', enabled: ['omp'], broadcast: {}, maxConcurrency: 1 },
    foremen: new Map([['omp', { id: 'omp', displayName: 'OMP', command: 'omp', source: 'builtin', experimental: false }]]),
    probes: { omp: { ok: true, version: 'omp v19.3.0' } },
    loadErrors: [],
    queues: new Map(),
  };
}

function jsonRequest(method, body, headers = {}, url = 'http://localhost/api/offload/state') {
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
    assert.equal(captured.length, 7);
    assert.deepEqual(
      [...new Set(captured.map((r) => r.path))].sort(),
      ['/api/offload/config', '/api/offload/gc', '/api/offload/scan', '/api/offload/state', '/api/offload/test', '/api/offload/workers'],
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
    assert.equal(captured.length, 7);
  });

  it('两路皆无 → false + 落盘 miss（不抛）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const state = fakeState(dir);
    const rawCtx = {
      get connection() { throw new Error('cannot get property "connection" without inject'); },
      get() { throw new Error('cannot get property "connection" without inject'); },
      inject: () => {},
    };
    const ok = installRoutesDual(rawCtx, state, logger, dir);
    assert.equal(ok, false);
    const status = JSON.parse(readFileSync(join(dir, 'routes-status.json'), 'utf8'));
    assert.ok(status.some((s) => /without inject/.test(s.error ?? '')));
    assert.ok(status.every((s) => s.installed !== true));
  });
});

describe('路由全链路', () => {
  it('GET state 回设置快照', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const get = captured.find((r) => r.path === '/api/offload/state');
    const resp = await get.fetch(jsonRequest('GET'));
    assert.equal(resp.status, 200);
    const payload = JSON.parse(await resp.text());
    assert.equal(payload.ok, true);
    assert.equal(payload.mode, 'relay');
    assert.equal(payload.foremen[0].id, 'omp');
  });

  it('PUT config 校验+写盘+热更新（缺头 403，非法值 400）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const put = captured.find((r) => r.path === '/api/offload/config');

    // 无管理头 → 403
    const r403 = await put.fetch(jsonRequest('PUT', { mode: 'orchestrator' }));
    assert.equal(r403.status, 403);

    // 非法 mode → 400 且不写盘
    const r400 = await put.fetch(jsonRequest('PUT', { mode: 'bogus' }, { 'x-dsh-offload-action': '1', 'content-type': 'application/json' }));
    assert.equal(r400.status, 400);
    assert.equal(state.config.mode, 'relay');

    // 合法 → 200 + state 更新 + config.yml 落盘
    const r200 = await put.fetch(jsonRequest('PUT', { mode: 'orchestrator', orchestratorStyle: 'cooperative' }, { 'x-dsh-offload-action': '1', 'content-type': 'application/json' }));
    assert.equal(r200.status, 200);
    assert.equal(state.config.mode, 'orchestrator');
    assert.equal(state.config.orchestratorStyle, 'cooperative');
    assert.match(readFileSync(join(dir, 'config.yml'), 'utf8'), /mode: orchestrator/);
  });

  it('加苦力：写 YAML + 自动纳入 enabled + 热注册 provider（不重启）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    state.stateDir = dir;
    // 热加载钩子：真实现由 refreshForemen 触发；此处只断言被调用。
    const syncCalls = [];
    state.syncProviders = () => syncCalls.push(state.config.enabled.slice());
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const post = captured.find((r) => r.path === '/api/offload/workers' && r.methods.includes('POST'));

    const resp = await post.fetch(jsonRequest('POST', {
      id: 'kilo',
      def: { displayName: 'Kilo', command: 'kilo', spawnArgs: ['run'], resumeArgs: ['run', '--session', '{session}'] },
    }, { 'x-dsh-offload-action': '1', 'content-type': 'application/json' }));

    assert.equal(resp.status, 200);
    const payload = JSON.parse(await resp.text());
    assert.equal(payload.ok, true);
    assert.deepEqual(payload.enabled, ['omp', 'kilo']);
    // YAML 落盘 + enabled 写回 config.yml
    assert.match(readFileSync(join(dir, 'agents.d', 'kilo.yml'), 'utf8'), /id: kilo/);
    assert.match(readFileSync(join(dir, 'config.yml'), 'utf8'), /- "kilo"/);
    // 热注册被触发（无需重启）
    assert.ok(syncCalls.length > 0, 'syncProviders 应被调用');
    assert.deepEqual(syncCalls[syncCalls.length - 1], ['omp', 'kilo']);
  });

  it('删苦力：从 enabled 摘除 + 热卸载 provider（不重启）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-r-'));
    const captured = [];
    const state = fakeState(dir);
    state.config.enabled = ['omp', 'kilo'];
    state.foremen.set('kilo', { id: 'kilo', displayName: 'Kilo', command: 'kilo', source: 'custom', experimental: true });
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'agents.d', 'kilo.yml'), 'id: kilo\ncommand: kilo\n', 'utf8');
    writeFileSync(join(dir, 'config.yml'), 'mode: relay\nenabled:\n  - "omp"\n  - "kilo"\n', 'utf8');
    const syncCalls = [];
    state.syncProviders = () => syncCalls.push(state.config.enabled.slice());
    installRoutesDual({ connection: fakeConnection(captured) }, state, logger, dir);
    const del = captured.find((r) => r.path === '/api/offload/workers' && r.methods.includes('DELETE'));

    const resp = await del.fetch(jsonRequest('DELETE', undefined,
      { 'x-dsh-offload-action': '1' }, 'http://localhost/api/offload/workers?id=kilo'));
    assert.equal(resp.status, 200);
    const payload = JSON.parse(await resp.text());
    assert.deepEqual(payload.enabled, ['omp']);
    assert.match(readFileSync(join(dir, 'config.yml'), 'utf8'), /enabled:\n\s+- "omp"\n/);
    assert.deepEqual(syncCalls[syncCalls.length - 1], ['omp']);
  });
});
