import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectOrphans, dshSessionIdOf, listLiveDshSessions } from '../lib/gc.js';

/** 造一个临时环境：dshHome/sessions/<workspace>/<id> + stateDir/sessions.json。 */
function fixture({ liveIds = [], mappings = {}, sessionDirs = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'gc-'));
  const dshHome = join(root, 'dsh');
  const stateDir = join(root, 'state');
  const workspace = join(dshHome, 'sessions', '--test-workspace--');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  for (const id of liveIds) mkdirSync(join(workspace, id), { recursive: true });
  for (const rel of sessionDirs) mkdirSync(join(stateDir, 'foreman-sessions', rel), { recursive: true });
  writeFileSync(join(stateDir, 'sessions.json'), JSON.stringify(mappings));
  return { root, dshHome, stateDir };
}

describe('dshSessionIdOf', () => {
  it('从标准键解出会话 id', () => {
    assert.equal(dshSessionIdOf('session:abc-123::omp'), 'abc-123');
  });
  it('非标准键返回 null（保守不动）', () => {
    assert.equal(dshSessionIdOf('weird-key'), null);
    assert.equal(dshSessionIdOf(''), null);
  });
});

describe('listLiveDshSessions', () => {
  it('列出 sessions/<workspace>/<id> 的会话 id（两层）', () => {
    const { dshHome } = fixture({ liveIds: ['s1', 's2'] });
    const set = listLiveDshSessions(dshHome);
    assert.ok(set.has('s1'));
    assert.ok(set.has('s2'));
    assert.equal(set.size, 2);
  });
  it('多工作区取并集', () => {
    const { dshHome } = fixture({ liveIds: ['s1'] });
    mkdirSync(join(dshHome, 'sessions', '--other-workspace--', 's9'), { recursive: true });
    const set = listLiveDshSessions(dshHome);
    assert.ok(set.has('s1'));
    assert.ok(set.has('s9'));
  });
  it('无 sessions 目录返回 null（调用方据此跳过）', () => {
    assert.equal(listLiveDshSessions('/nonexistent-dsh-home-xyz'), null);
  });
});

describe('collectOrphans', () => {
  it('DSH 会话还在 → 映射与目录都保留', () => {
    const { dshHome, stateDir } = fixture({
      liveIds: ['alive'],
      mappings: { 'session:alive::omp': { foreman: 'omp', foremanSession: 'fs-alive', updatedAt: 'x' } },
      sessionDirs: ['omp/fs-alive'],
    });
    const r = collectOrphans({ stateDir, dshHome });
    assert.equal(r.removed.length, 0);
    assert.equal(r.kept, 1);
    assert.ok(existsSync(join(stateDir, 'foreman-sessions', 'omp', 'fs-alive')));
  });

  it('DSH 会话已删 → 删映射 + 删苦力会话目录', () => {
    const { dshHome, stateDir } = fixture({
      liveIds: ['alive'],
      mappings: { 'session:gone::omp': { foreman: 'omp', foremanSession: 'fs-gone', updatedAt: 'x' } },
      sessionDirs: ['omp/fs-gone'],
    });
    const r = collectOrphans({ stateDir, dshHome });
    assert.equal(r.removed.length, 1);
    assert.equal(r.removed[0].dshSessionId, 'gone');
    assert.equal(r.removed[0].dirRemoved, true);
    assert.ok(!existsSync(join(stateDir, 'foreman-sessions', 'omp', 'fs-gone')));
  });

  it('dryRun → 只报告不删', () => {
    const { dshHome, stateDir } = fixture({
      liveIds: [],
      mappings: { 'session:gone::omp': { foreman: 'omp', foremanSession: 'fs-gone', updatedAt: 'x' } },
      sessionDirs: ['omp/fs-gone'],
    });
    const r = collectOrphans({ stateDir, dshHome, dryRun: true });
    assert.equal(r.removed.length, 1);
    assert.ok(existsSync(join(stateDir, 'foreman-sessions', 'omp', 'fs-gone')), 'dryRun 不应删目录');
  });

  it('会话目录不存在也不炸（映射照删）', () => {
    const { dshHome, stateDir } = fixture({
      liveIds: [],
      mappings: { 'session:gone::omp': { foreman: 'omp', foremanSession: 'no-such-dir', updatedAt: 'x' } },
    });
    const r = collectOrphans({ stateDir, dshHome });
    assert.equal(r.removed.length, 1);
    assert.equal(r.removed[0].dirRemoved, false);
  });

  it('无 DSH sessions 目录 → skipped，一条不删（防误删）', () => {
    const { stateDir } = fixture({
      mappings: { 'session:x::omp': { foreman: 'omp', foremanSession: 'fs-x', updatedAt: 'x' } },
      sessionDirs: ['omp/fs-x'],
    });
    const r = collectOrphans({ stateDir, dshHome: '/nonexistent-dsh-home-xyz' });
    assert.equal(r.skipped, 'no-sessions-dir');
    assert.equal(r.removed.length, 0);
  });

  it('非标准键保留不动', () => {
    const { dshHome, stateDir } = fixture({
      liveIds: [],
      mappings: { 'legacy-key': { foreman: 'omp', foremanSession: 'fs-y', updatedAt: 'x' } },
    });
    const r = collectOrphans({ stateDir, dshHome });
    assert.equal(r.removed.length, 0);
    assert.equal(r.kept, 1);
  });
});
