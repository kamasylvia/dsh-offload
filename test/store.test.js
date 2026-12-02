/**
 * store.js 单元测试：config 读写/校验、会话映射原子写。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  dropHealth,
  proxyEnvForConfig,
  readConfig,
  readHealth,
  readSessions,
  recordTestResults,
  writeConfig,
  writeSessions,
} from '../lib/store.js';

function freshDir() {
  return mkdtempSync(join(tmpdir(), 'orch-store-'));
}

describe('writeConfig/readConfig', () => {
  it('往返一致', () => {
    const dir = freshDir();
    writeConfig(dir, { mode: 'orchestrator', orchestratorStyle: 'cooperative', enabled: ['omp', 'pi'] });
    const back = readConfig(dir);
    assert.equal(back.mode, 'orchestrator');
    assert.equal(back.orchestratorStyle, 'cooperative');
    assert.deepEqual(back.enabled, ['omp', 'pi']);
  });

  it('缺省文件回默认（relay/独立/仅 omp）', () => {
    const back = readConfig(freshDir());
    assert.equal(back.mode, 'relay');
    assert.equal(back.orchestratorStyle, 'independent');
    assert.deepEqual(back.enabled, ['omp']);
  });

  it('非法 mode 报错', () => {
    const dir = freshDir();
    writeConfig(dir, { mode: 'relay', enabled: ['omp'] });
    const { writeFileSync } = process.getBuiltinModule('node:fs');
    writeFileSync(join(dir, 'config.yml'), 'mode: bogus\n');
    assert.throws(() => readConfig(dir), /mode 非法/);
  });
});

describe('sessions', () => {
  it('映射写盘可读（重启后 resume 依据）', () => {
    const dir = freshDir();
    writeSessions(dir, { 'session:abc::omp': { foreman: 'omp', foremanSession: '01a2', updatedAt: 't' } });
    const back = readSessions(dir);
    assert.equal(back['session:abc::omp'].foremanSession, '01a2');
    assert.match(readFileSync(join(dir, 'sessions.json'), 'utf8'), /01a2/);
  });
});

describe('health', () => {
  it('缺省空表', () => {
    assert.deepEqual(readHealth(freshDir()), {});
  });
  it('recordTestResults 落盘回读（含 at）', () => {
    const dir = freshDir();
    const back = recordTestResults(dir, [
      { id: 'omp', ok: true, ms: 5123, answer: 'ok' },
      { id: 'kilo', ok: false, ms: 200, error: 'boom' },
      null,
    ]);
    assert.equal(back.omp.ok, true);
    assert.equal(back.omp.ms, 5123);
    assert.ok(back.omp.at);
    assert.equal(back.kilo.ok, false);
    assert.equal(readHealth(dir).kilo.error, 'boom');
    assert.equal(readHealth(dir).kilo.raw, '');
  });
  it('dropHealth 删单条（增/删苦力清旧账）', () => {
    const dir = freshDir();
    recordTestResults(dir, [{ id: 'kilo', ok: false, ms: 100, error: 'x' }]);
    assert.ok(readHealth(dir).kilo);
    dropHealth(dir, 'kilo');
    assert.equal(readHealth(dir).kilo, undefined);
    dropHealth(dir, 'kilo'); // 幂等：没有也不抛
  });
});

describe('proxy', () => {
  it('未配 proxyUrl → 空对象（跟随进程继承）', () => {
    assert.deepEqual(proxyEnvForConfig({}, 'kilo'), {});
    assert.deepEqual(proxyEnvForConfig({ proxyUrl: '' }, 'kilo'), {});
  });
  it('配了地址 + 开关开/缺省 → 注入六件套', () => {
    const env = proxyEnvForConfig({ proxyUrl: 'http://127.0.0.1:10809', proxyForemen: {} }, 'kilo');
    assert.equal(env.http_proxy, 'http://127.0.0.1:10809');
    assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:10809');
    assert.equal(env.no_proxy, 'localhost,127.0.0.1');
  });
  it('开关关 → 主动剥掉继承（显式直连）', () => {
    const env = proxyEnvForConfig({ proxyUrl: 'http://127.0.0.1:10809', proxyForemen: { kilo: false } }, 'kilo');
    assert.equal(env.http_proxy, '');
    assert.equal(env.HTTP_PROXY, '');
    // 别的苦力不受影响
    assert.equal(proxyEnvForConfig({ proxyUrl: 'http://127.0.0.1:10809', proxyForemen: { kilo: false } }, 'omp').http_proxy, 'http://127.0.0.1:10809');
  });
  it('config.yml 往返保留代理与模型配置', () => {
    const dir = freshDir();
    writeConfig(dir, { mode: 'relay', orchestratorStyle: 'independent', enabled: ['omp'], proxyUrl: 'socks5://127.0.0.1:1080', proxyForemen: { omp: true }, modelForemen: { omp: 'm' }, effortForemen: { omp: 'high' } });
    const back = readConfig(dir);
    assert.equal(back.proxyUrl, 'socks5://127.0.0.1:1080');
    assert.deepEqual(back.proxyForemen, { omp: true });
    assert.deepEqual(back.modelForemen, { omp: 'm' });
    assert.deepEqual(back.effortForemen, { omp: 'high' });
  });
  it('非法 proxyForemen/modelForemen 报错带文件行', () => {
    const dir = freshDir();
    const { writeFileSync } = process.getBuiltinModule('node:fs');
    writeFileSync(join(dir, 'config.yml'), 'mode: relay\nenabled:\n  - "omp"\nproxyForemen:\n  - "x"\n');
    assert.throws(() => readConfig(dir), /proxyForemen 须为映射/);
  });
});
