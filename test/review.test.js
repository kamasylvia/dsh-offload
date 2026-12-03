/**
 * review.js：lane 报告解析、计票归族、轮次推进、门禁决策。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { advanceReview, gateDecision, parseVerdict, tallyReports } from '../lib/review.js';

describe('parseVerdict', () => {
  it('从说明文字后取最后一行 JSON', () => {
    const v = parseVerdict('审查如下…\n{"verdict":"fail","violations":[{"family":"race","severity":"error","summary":"竞态"}]}');
    assert.equal(v.passed, false);
    assert.deepEqual(v.violations, [{ family: 'race', severity: 'error', summary: '竞态' }]);
  });
  it('pass + 空 violations', () => {
    const v = parseVerdict('```json\n{"verdict":"pass","violations":[]}\n```');
    assert.equal(v.passed, true);
    assert.deepEqual(v.violations, []);
  });
  it('没有 verdict 返回 null', () => {
    assert.equal(parseVerdict('no json here'), null);
    assert.equal(parseVerdict('{"foo":1}'), null);
  });
  it('缺 family 按 summary 归族', () => {
    const v = parseVerdict('{"verdict":"fail","violations":[{"summary":"Missing Test 42","severity":"error"}]}');
    assert.equal(v.violations[0].family, 'missing-test-#');
    assert.equal(v.violations[0].severity, 'error');
  });
});

describe('tallyReports', () => {
  const lane = (name, violations) => ({ lane: name, verdict: { passed: violations.length === 0, violations } });
  it('达到 minVotes 才计票；单路进 advisory', () => {
    const tally = tallyReports([
      lane('a', [{ family: 'x', severity: 'error', summary: 'x' }]),
      lane('b', [{ family: 'x', severity: 'error', summary: 'x' }, { family: 'y', severity: 'error', summary: 'y' }]),
    ], 2);
    assert.deepEqual(tally.counted.map((v) => v.family), ['x']);
    assert.deepEqual(tally.advisory.map((v) => v.family).sort(), ['y']);
    assert.equal(tally.validLanes, 2);
  });
  it('minor 永不计票', () => {
    const tally = tallyReports([
      lane('a', [{ family: 'x', severity: 'minor', summary: 'x' }]),
      lane('b', [{ family: 'x', severity: 'minor', summary: 'x' }]),
    ], 2);
    assert.equal(tally.counted.length, 0);
    assert.equal(tally.advisory.length, 1);
  });
});

describe('advanceReview', () => {
  const limits = { cleanStreakClose: 3, minVotes: 2, minValidLanes: 2, maxRounds: 5, staleRounds: 3 };
  const empty = () => ({ streak: 0, round: 0, firstSeen: new Map(), lastSeen: new Map() });
  it('连续 3 轮清洁 → pass', () => {
    let h = empty();
    for (let i = 0; i < 3; i += 1) h = advanceReview(h, { counted: [], validLanes: 2 }, limits);
    assert.equal(h.stop, 'pass');
    assert.equal(h.round, 3);
  });
  it('有效 lane 不足的轮次不推进清洁连击', () => {
    let h = empty();
    h = advanceReview(h, { counted: [], validLanes: 0 }, limits);
    assert.equal(h.streak, 0);
    assert.equal(h.stop, null);
  });
  it('同一族连续 staleRounds 轮 → stale', () => {
    let h = empty();
    const bad = { counted: [{ family: 'x' }], validLanes: 2 };
    h = advanceReview(h, bad, limits);
    h = advanceReview(h, bad, limits);
    assert.equal(h.stop, null);
    h = advanceReview(h, bad, limits);
    assert.equal(h.stop, 'stale');
  });
  it('到 maxRounds → max-rounds', () => {
    let h = empty();
    for (let i = 0; i < 5; i += 1) {
      h = advanceReview(h, { counted: [], validLanes: 0 }, limits); // 无效轮
    }
    assert.equal(h.stop, 'max-rounds');
  });
});

describe('gateDecision', () => {
  const base = { mode: 'orchestrator', sessionReview: true, delegates: 1, approved: false, steers: 0, maxRounds: 5, usableLanes: 4, minValidLanes: 4 };
  it('派过探机且未闭环 → steer', () => {
    assert.equal(gateDecision(base).action, 'steer');
  });
  it('透传/未启用/已闭环/未派发 → reset', () => {
    assert.equal(gateDecision({ ...base, mode: 'relay' }).action, 'reset');
    assert.equal(gateDecision({ ...base, sessionReview: false }).action, 'reset');
    assert.equal(gateDecision({ ...base, approved: true }).action, 'reset');
    assert.equal(gateDecision({ ...base, delegates: 0 }).action, 'reset');
  });
  it('lane 不足或 steer 达上限 → 放行', () => {
    assert.deepEqual(gateDecision({ ...base, usableLanes: 1 }), { action: 'allow', reason: 'lanes' });
    assert.deepEqual(gateDecision({ ...base, steers: 5 }), { action: 'allow', reason: 'max-rounds' });
  });
});
