/**
 * store.js 单元测试：config 读写/校验、会话映射原子写。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  drainSteerQueue,
  dropHealth,
  proxyEnvForConfig,
  readConfig,
  readHealth,
  readSessions,
  recordTestResults,
  resolveStateDir,
  writeConfig,
  writeSessions,
} from '../lib/store.js';

function freshDir() {
  return mkdtempSync(join(tmpdir(), 'orch-store-'));
}

describe('writeConfig/readConfig', () => {
  it('往返一致', () => {
    const dir = freshDir();
    writeConfig(dir, { mode: 'orchestrator', orchestratorStyle: 'cooperative', khalaRelay: 'severed', enabled: ['omp', 'pi'], defaultProbe: 'pi', order: ['pi', 'omp'], review: { enabled: true, cleanStreakClose: 4, minVotes: 1, minValidLanes: 3, maxRounds: 6, staleRounds: 2 } });
    const back = readConfig(dir);
    assert.equal(back.mode, 'orchestrator');
    assert.equal(back.orchestratorStyle, 'cooperative');
    assert.equal(back.khalaRelay, 'severed');
    assert.deepEqual(back.enabled, ['omp', 'pi']);
    assert.equal(back.defaultProbe, 'pi');
    assert.deepEqual(back.order, ['pi', 'omp']);
    assert.deepEqual(back.review, { enabled: true, cleanStreakClose: 4, minVotes: 1, minValidLanes: 3, maxRounds: 6, staleRounds: 2 });
  });

  it('缺省文件回默认（折跃/斩断/pi+omp）', () => {
    const back = readConfig(freshDir());
    assert.equal(back.mode, 'relay');
    assert.equal(back.orchestratorStyle, 'independent');
    assert.equal(back.khalaRelay, 'joined');
    assert.deepEqual(back.enabled, ['pi', 'omp']);
    assert.deepEqual(back.order, ['pi', 'omp']);
    assert.deepEqual(back.review, { enabled: false, cleanStreakClose: 3, minVotes: 2, minValidLanes: 4, maxRounds: 5, staleRounds: 3 });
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
    writeSessions(dir, { 'session:abc::omp': { probe: 'omp', probeSession: '01a2', updatedAt: 't' } });
    const back = readSessions(dir);
    assert.equal(back['session:abc::omp'].probeSession, '01a2');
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
  it('dropHealth 删单条（增/删探机清旧账）', () => {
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
  it('只有显式开关 true 才注入六件套', () => {
    const env = proxyEnvForConfig({ proxyUrl: 'http://127.0.0.1:10809', proxyWorkers: { kilo: true } }, 'kilo');
    assert.equal(env.http_proxy, 'http://127.0.0.1:10809');
    assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:10809');
    assert.equal(env.no_proxy, 'localhost,127.0.0.1');
  });
  it('缺省（无条目）/关闭 → 主动剥掉继承（显式直连）', () => {
    const off = proxyEnvForConfig({ proxyUrl: 'http://127.0.0.1:10809', proxyWorkers: {} }, 'kilo');
    assert.equal(off.http_proxy, '');
    assert.equal(off.HTTP_PROXY, '');
    const explicitOff = proxyEnvForConfig({ proxyUrl: 'http://127.0.0.1:10809', proxyWorkers: { kilo: false } }, 'kilo');
    assert.equal(explicitOff.http_proxy, '');
    // 别的探机不受影响
    assert.equal(proxyEnvForConfig({ proxyUrl: 'http://127.0.0.1:10809', proxyWorkers: { kilo: true } }, 'omp').http_proxy, '');
  });
  it('config.yml 往返保留代理配置；旧的模型/强度键读到即丢', () => {
    const dir = freshDir();
    writeConfig(dir, { mode: 'relay', orchestratorStyle: 'independent', enabled: ['omp'], proxyUrl: 'socks5://127.0.0.1:1080', proxyWorkers: { omp: true, kilo: false }, modelWorkers: { omp: 'm' }, effortWorkers: { omp: 'high' } });
    const back = readConfig(dir);
    assert.equal(back.proxyUrl, 'socks5://127.0.0.1:1080');
    assert.deepEqual(back.proxyWorkers, { omp: true }, 'false 与无条目等价，不脏配置');
    assert.equal(back.modelWorkers, undefined, '模型不归插件管');
    assert.equal(back.effortWorkers, undefined, '思考强度不归插件管');
    assert.doesNotMatch(readFileSync(join(dir, 'config.yml'), 'utf8'), /modelWorkers|effortWorkers/);
  });
  it('非法 proxyWorkers 报错带文件行', () => {
    const dir = freshDir();
    const { writeFileSync } = process.getBuiltinModule('node:fs');
    writeFileSync(join(dir, 'config.yml'), 'mode: relay\nenabled:\n  - "omp"\nproxyWorkers:\n  - "x"\n');
    assert.throws(() => readConfig(dir), /proxyWorkers 须为映射/);
  });
});

describe('resolveStateDir', () => {
  it('缺省指新目录', () => {
    assert.match(resolveStateDir('', { DSH_HOME: '/tmp/xxx-dsh', HOME: '/tmp' }), /warp-prism$/);
  });
});

describe('探机递话队列（steer.json）', () => {
  const write = (dir, lines) => {
    const { writeFileSync } = process.getBuiltinModule('node:fs');
    const file = join(dir, 'steer.json');
    writeFileSync(file, lines.join('\n') + '\n', 'utf8');
    return file;
  };
  it('JSON 行逐条取 message，读后清空', () => {
    const dir = freshDir();
    const file = write(dir, [
      JSON.stringify({ at: '2026-12-04T00:00:00.000Z', message: '要切塔台吗？' }),
      JSON.stringify({ at: '2026-12-04T00:00:01.000Z', message: '先备份再删' }),
    ]);
    assert.deepEqual(drainSteerQueue(file), ['要切塔台吗？', '先备份再删']);
    assert.equal(readFileSync(file, 'utf8'), '', '读后必须清空，否则每轮重复喂');
    assert.deepEqual(drainSteerQueue(file), [], '清空后再读无话');
  });
  it('无文件/空文件返回空数组（不抛）', () => {
    const dir = freshDir();
    assert.deepEqual(drainSteerQueue(join(dir, 'steer.json')), []);
    assert.deepEqual(drainSteerQueue(write(dir, [])), []);
  });
  it('非 JSON 行原样递，空 message 丢弃', () => {
    const dir = freshDir();
    const file = write(dir, ['裸文案一行', JSON.stringify({ message: '   ' }), JSON.stringify({ message: '留我' })]);
    assert.deepEqual(drainSteerQueue(file), ['裸文案一行', '留我']);
  });
});
