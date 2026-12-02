/**
 * 多路复审的纯逻辑：lane 报告解析、票数归族、轮次推进。
 * 不碰进程/网络，便于单测；执行与门禁在 index.js。
 *
 * lane 报告契约（CLI 最后必须输出一行 JSON）：
 * {"verdict":"pass"|"fail","violations":[{"family":"稳定标识","severity":"error"|"minor","summary":"一句话"}]}
 */

/** 从文本里找最后一个带 verdict 的 JSON 对象。 */
export function parseVerdict(text) {
  const source = String(text ?? '');
  const starts = [];
  for (let i = 0; i < source.length; i += 1) if (source[i] === '{') starts.push(i);
  for (let s = starts.length - 1; s >= 0; s -= 1) {
    const start = starts[s];
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < source.length; i += 1) {
      const ch = source[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          let parsed;
          try {
            parsed = JSON.parse(source.slice(start, i + 1));
          } catch {
            break;
          }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) break;
          if (parsed.verdict === undefined && parsed.passed === undefined) break;
          const raw = Array.isArray(parsed.violations) ? parsed.violations : [];
          const violations = raw
            .filter((v) => v && typeof v === 'object')
            .map((v) => ({
              family: String(v.family ?? '').trim() || familyOf(v.summary),
              severity: v.severity === 'minor' ? 'minor' : 'error',
              summary: String(v.summary ?? '').slice(0, 240),
            }))
            .filter((v) => v.family !== '');
          return {
            passed: parsed.verdict === 'pass' || parsed.verdict === true || parsed.passed === true,
            violations,
          };
        }
      }
    }
  }
  return null;
}

/** 无 family 字段时按 summary 归一化成稳定标识。 */
export function familyOf(summary) {
  return String(summary ?? '')
    .toLowerCase()
    .replace(/[0-9]+/g, '#')
    .replace(/[^\p{L}\p{N}#]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/**
 * 单轮计票：同一族被 ≥minVotes 条有效 lane 提到 = 实际违反。
 * @param {Array<{lane:string, verdict:object}>} reports - 有效 lane 的解析结果。
 * @param {number} minVotes
 */
export function tallyReports(reports, minVotes) {
  const families = new Map();
  for (const report of reports ?? []) {
    for (const v of report?.verdict?.violations ?? []) {
      const key = v.family;
      let entry = families.get(key);
      if (!entry) {
        entry = { family: key, lanes: new Set(), severity: 'minor', summary: v.summary };
        families.set(key, entry);
      }
      entry.lanes.add(report.lane);
      if (v.severity === 'error') {
        entry.severity = 'error';
        if (!entry.summary) entry.summary = v.summary;
      }
    }
  }
  const counted = [];
  const advisory = [];
  for (const entry of families.values()) {
    const item = { family: entry.family, summary: entry.summary, lanes: [...entry.lanes] };
    if (entry.severity === 'error' && entry.lanes.size >= minVotes) counted.push(item);
    else advisory.push(item);
  }
  return { counted, advisory, validLanes: (reports ?? []).length };
}

/**
 * 轮次推进（matrix 过关条件）：
 * - 连续 cleanStreakClose 轮 0 实际违反 → pass
 * - 总轮次到 maxRounds → handoff
 * - 同一族连续 staleRounds 轮未消 → handoff
 * @param {object} history - {streak, round, firstSeen: Map, lastSeen: Map}
 * @param {{counted:object[]}} tally
 * @param {{cleanStreakClose:number,maxRounds:number,staleRounds:number}} limits
 */
export function advanceReview(history, tally, limits) {
  const round = history.round + 1;
  const firstSeen = history.firstSeen ?? new Map();
  const lastSeen = history.lastSeen ?? new Map();
  // 有效 lane 不足 = 该轮无效：不推进清洁连击，也不更新停滞计时（matrix：空报告不计）。
  const enough = (tally?.validLanes ?? 0) >= (limits.minValidLanes ?? 1);
  const seen = new Set((tally?.counted ?? []).map((v) => v.family));
  if (enough) {
    for (const family of seen) {
      if (!firstSeen.has(family) || round - (lastSeen.get(family) ?? round - 1) > 1) firstSeen.set(family, round);
      lastSeen.set(family, round);
    }
  }
  const stale = enough
    ? [...seen].filter((family) => round - firstSeen.get(family) + 1 >= limits.staleRounds)
    : [];
  const counted = tally?.counted?.length ?? 0;
  const streak = !enough ? history.streak : (counted === 0 ? history.streak + 1 : 0);
  let stop = null;
  if (enough && streak >= limits.cleanStreakClose) stop = 'pass';
  else if (stale.length > 0) stop = 'stale';
  else if (round >= limits.maxRounds) stop = 'max-rounds';
  return { round, streak, firstSeen, lastSeen, stale, stop };
}

/**
 * 轮次结束门禁：只有编排模式、开启硬门禁、本轮派过苦力、且复审未闭环时才 steer。
 * 逃生阀：有效 lane 不足 / steer 次数到 maxRounds 时放行（转人工）。
 */
export function gateDecision({ mode, enforce, delegates, approved, steers, maxRounds, usableLanes, minValidLanes }) {
  if (mode !== 'orchestrator') return { action: 'reset' };
  if (enforce !== true) return { action: 'reset' };
  if (!(delegates > 0)) return { action: 'reset' };
  if (approved === true) return { action: 'reset' };
  if (usableLanes < minValidLanes) return { action: 'allow', reason: 'lanes' };
  if (steers >= maxRounds) return { action: 'allow', reason: 'max-rounds' };
  return { action: 'steer' };
}

/** 给模型的复审提醒（steer 文本与工具描述共用）。 */
export function reviewReminder(review) {
  return `多路复审门禁：本轮已派发苦力，但复审未闭环。请调用 offload_review 完成 matrix 复审（连续 ${review.cleanStreakClose} 轮 0 实际违反、≥${review.minVotes} 路同判、≥${review.minValidLanes} 条有效 lane、≤${review.maxRounds} 轮、同类 ${review.staleRounds} 轮未消即停）。`;
}
