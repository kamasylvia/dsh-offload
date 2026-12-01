/**
 * store.js 单元测试：config 读写/校验、会话映射原子写。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  readConfig,
  readSessions,
  writeConfig,
  writeSessions,
} from '../lib/store.js';

function freshDir() {
  return mkdtempSync(join(tmpdir(), 'orch-store-'));
}

describe('writeConfig/readConfig', () => {
  it('往返一致', () => {
    const dir = freshDir();
    writeConfig(dir, { mode: 'orchestrator', enabled: ['omp'], broadcast: { omp: false }, maxConcurrency: 2 });
    const back = readConfig(dir);
    assert.equal(back.mode, 'orchestrator');
    assert.deepEqual(back.enabled, ['omp']);
    assert.equal(back.maxConcurrency, 2);
  });

  it('缺省文件回默认（relay/omp/并发1）', () => {
    const back = readConfig(freshDir());
    assert.equal(back.mode, 'relay');
    assert.deepEqual(back.enabled, ['omp']);
    assert.equal(back.maxConcurrency, 1);
  });

  it('非法 mode 报错', () => {
    const dir = freshDir();
    writeConfig(dir, { mode: 'relay', enabled: ['omp'], broadcast: {}, maxConcurrency: 1 });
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
