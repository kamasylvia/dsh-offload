/**
 * 苦力会话生命周期：孤儿清理。
 *
 * 场景：DSH 会话被永久删除（如 dsh-deep-purge）后，sessions.json 里的映射成了
 * 孤儿——映射还在，但 DSH 侧会话已不存在。对应的苦力会话（omp/pi 的 session
 * 目录）也就没人能续，白占磁盘。
 *
 * 做法（用户指定方向 B）：反查 DSH 现存会话集合，映射表里找不到对应 DSH 会话的
 * 条目即孤儿，删映射 + 删该苦力的 session 目录。比"钩进 dsh-deep-purge 的删除
 * 流程"更稳——不依赖别的插件内部实现，任何删除路径都能兜住。
 *
 * @module dsh-offload/gc
 */

import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readSessions, writeSessions } from './store.js';

/** 映射键格式：`session:<id>::<foremanId>`（见 index.js sessionKeyOf）。 */
const MAP_KEY_PATTERN = /^session:(.+?)::(.+)$/;

/**
 * 枚举 DSH 现存会话 id。
 *
 * 实际布局是两层：`sessions/<workspace-slug>/<session-id>/`
 * （workspace slug 形如 `--Users-x-Documents-y--`）。会话 id 是**叶子目录名**，
 * 同名 session 可能出现在不同工作区下，所以扫全部工作区目录取并集。
 *
 * 拿不到 sessions/ 就返回 null（调用方据此跳过清理，不误删）。
 *
 * @param {string} dshHome - DSH home（含 sessions/）。
 * @returns {Set<string>|null} 现存 id 集合；不可读时 null。
 */
export function listLiveDshSessions(dshHome) {
  const root = join(dshHome, 'sessions');
  if (!existsSync(root)) return null;
  try {
    const ids = new Set();
    for (const workspace of readdirSync(root)) {
      if (workspace.startsWith('.')) continue;
      const wsDir = join(root, workspace);
      let isDir = false;
      try {
        isDir = statSync(wsDir).isDirectory();
      } catch {
        continue;
      }
      if (!isDir) continue;
      let entries;
      try {
        entries = readdirSync(wsDir);
      } catch {
        continue;
      }
      for (const sessionId of entries) {
        if (sessionId.startsWith('.')) continue;
        ids.add(sessionId);
      }
    }
    return ids;
  } catch {
    return null;
  }
}

/**
 * 从映射键里解出 DSH 会话 id。
 *
 * 不是该格式时返回 null（保守起见不动）。
 *
 * @param {string} mapKey - sessions.json 的键。
 * @returns {string|null}
 */
export function dshSessionIdOf(mapKey) {
  const m = String(mapKey).match(MAP_KEY_PATTERN);
  return m ? m[1] : null;
}

/**
 * 清理孤儿：DSH 会话已不存在 → 删映射 + 删苦力 session 目录。
 *
 * @param {object} options
 * @param {string} options.stateDir - 插件状态目录（sessions.json 所在）。
 * @param {string} options.dshHome - DSH home（sessions/ 所在）。
 * @param {boolean} [options.dryRun] - 只报告不删。
 * @returns {{removed: object[], skipped: string, kept: number}}
 */
export function collectOrphans(options) {
  const { stateDir, dshHome, dryRun = false } = options;
  const live = listLiveDshSessions(dshHome);
  if (live === null) {
    return { removed: [], skipped: 'no-sessions-dir', kept: 0 };
  }
  const sessions = readSessions(stateDir);
  const removed = [];
  let kept = 0;
  const next = { ...sessions };

  for (const [mapKey, entry] of Object.entries(sessions)) {
    const dshSessionId = dshSessionIdOf(mapKey);
    if (dshSessionId === null) {
      kept += 1; // 格式不认识，保守保留
      continue;
    }
    if (live.has(dshSessionId)) {
      kept += 1;
      continue;
    }
    const foremanId = entry?.foreman;
    const foremanSession = entry?.foremanSession;
    const target = foremanId && foremanSession
      ? join(stateDir, 'foreman-sessions', foremanId, foremanSession)
      : null;
    const existed = target !== null && existsSync(target);

    if (!dryRun) {
      delete next[mapKey];
      if (existed) {
        try {
          rmSync(target, { recursive: true, force: true });
        } catch (error) {
          // 删目录失败不回滚映射：下次再试，避免映射残留导致永远清不掉。
          removed.push({ dshSessionId, foremanId, foremanSession, dirRemoved: false, error: String(error.message) });
          continue;
        }
      }
    }
    removed.push({ dshSessionId, foremanId, foremanSession, dirRemoved: existed });
  }

  if (!dryRun && removed.length > 0) writeSessions(stateDir, next);
  return { removed, skipped: '', kept };
}
