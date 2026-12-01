/**
 * 状态持久化：config.yml / sessions.json / subscriptions.json。
 * 全部落在 stateDir（缺省 $DSH_HOME/orchestration）。
 *
 * sessions.json: {<dshSessionKey>: {foreman, foremanSession, updatedAt}}
 * subscriptions.json: {<foremanId>: boolean}（广播开关，缺省全关）
 * config.yml: {mode, enabled, broadcast, maxConcurrency}（设置页与本文件同源）
 *
 * @module dsh-orchestration/store
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSimpleYaml } from './foremen.js';

/** 默认配置（设置页单选默认传声筒，广播默认全关）。 */
export const DEFAULT_CONFIG = Object.freeze({
  mode: 'relay', // relay | orchestrator
  enabled: ['omp'], // 启用的工头 id（按 loadForemen 顺序显示）
  broadcast: {}, // {<foremanId>: true} 缺省全关
  maxConcurrency: 1,
});

/**
 * 解析 stateDir（插件 config.stateDir 为空则用 $DSH_HOME/orchestration）。
 * @param {string} [stateDir] - 插件配置值。
 * @param {object} [env] - 环境变量表。
 */
export function resolveStateDir(stateDir, env = process.env) {
  if (stateDir) return stateDir;
  const home = env.DSH_HOME || join(env.HOME || '~', '.dsh');
  return join(home, 'orchestration');
}

/** 确保目录存在。 */
export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 读 JSON 文件，缺失回 fallback（不抛）。 */
export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** 原子写 JSON（写 tmp 后 rename，防重启丢映射）。 */
export function writeJson(file, value) {
  ensureDir(join(file, '..'));
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  const { renameSync } = process.getBuiltinModule('node:fs');
  renameSync(tmp, file);
}

/**
 * 读 config.yml（简单扁平 schema），缺失回默认。
 * 支持的键：mode / maxConcurrency / enabled[list] / broadcast_<id>[bool]。
 * 错误必须可定位：解析失败抛 file:line。
 */
export function readConfig(stateDir) {
  const file = join(stateDir, 'config.yml');
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { ...DEFAULT_CONFIG };
  }
  const parsed = parseSimpleYaml(text, file);
  const config = { ...DEFAULT_CONFIG };
  if (parsed.mode !== undefined) {
    if (parsed.mode !== 'relay' && parsed.mode !== 'orchestrator') {
      throw new Error(`${file}:${locateLine(text, 'mode')}: mode 非法 "${parsed.mode}"（仅 relay | orchestrator）`);
    }
    config.mode = parsed.mode;
  }
  if (parsed.maxConcurrency !== undefined) {
    const n = Number(parsed.maxConcurrency);
    if (!Number.isInteger(n) || n < 1 || n > 8) {
      throw new Error(`${file}:${locateLine(text, 'maxConcurrency')}: maxConcurrency 非法 "${parsed.maxConcurrency}"（整数 1-8）`);
    }
    config.maxConcurrency = n;
  }
  if (parsed.enabled !== undefined) {
    if (!Array.isArray(parsed.enabled)) throw new Error(`${file}:${locateLine(text, 'enabled')}: enabled 须为列表`);
    config.enabled = parsed.enabled.map(String);
  }
  const broadcast = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key.startsWith('broadcast_')) broadcast[key.slice('broadcast_'.length)] = value === true || value === 'true';
  }
  config.broadcast = broadcast;
  return config;
}

function locateLine(text, key) {
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (new RegExp(`^\\s*${key}\\s*:`).test(lines[i])) return i + 1;
  }
  return 1;
}

/**
 * 写 config.yml（设置页与本文件同源，UI 读写同一份）。
 * @param {string} stateDir - 状态目录。
 * @param {object} config - {mode, enabled, broadcast, maxConcurrency}。
 */
export function writeConfig(stateDir, config) {
  const file = join(stateDir, 'config.yml');
  ensureDir(stateDir);
  ensureDir(join(stateDir, 'agents.d'));
  const lines = [
    '# dsh-orchestration 配置（设置页读写同一份，改完重启桌面端生效）。',
    `mode: ${config.mode ?? 'relay'}`,
    `maxConcurrency: ${config.maxConcurrency ?? 1}`,
    'enabled:',
    ...((config.enabled ?? ['omp']).map((id) => `  - "${id}"`)),
  ];
  for (const [id, on] of Object.entries(config.broadcast ?? {})) {
    lines.push(`broadcast_${id}: ${on === true ? 'true' : 'false'}`);
  }
  writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

/** 会话映射表读写。 */
export function readSessions(stateDir) {
  return readJson(join(stateDir, 'sessions.json'), {});
}

export function writeSessions(stateDir, sessions) {
  writeJson(join(stateDir, 'sessions.json'), sessions);
}

/** 订阅表读写（broadcast 开关的持久化形态；设置页改 config.yml 后同步到此）。 */
export function readSubscriptions(stateDir) {
  return readJson(join(stateDir, 'subscriptions.json'), {});
}

export function writeSubscriptions(stateDir, subs) {
  writeJson(join(stateDir, 'subscriptions.json'), subs);
}

/** config.broadcast 同步进 subscriptions.json（设置保存时调用）。 */
export function syncSubscriptions(stateDir, broadcast) {
  writeSubscriptions(stateDir, { ...(broadcast ?? {}) });
}
