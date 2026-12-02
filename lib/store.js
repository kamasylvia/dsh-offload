/**
 * 状态持久化：config.yml / sessions.json。
 * 全部落在 stateDir（缺省 $DSH_HOME/offload）。
 *
 * sessions.json: {<dshSessionKey>::<foremanId>: {foreman, foremanSession, updatedAt}}
 * config.yml: {mode, orchestratorStyle, enabled}（设置页与本文件同源）
 *
 * @module dsh-offload/store
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSimpleYaml } from './foremen.js';

/** 默认配置（设置页单选默认透传）。 */
export const DEFAULT_CONFIG = Object.freeze({
  mode: 'relay', // relay | orchestrator
  orchestratorStyle: 'independent', // independent | cooperative（仅编排模式有意义）
  enabled: ['omp'], // 启用的苦力 id（按 loadForemen 顺序显示）
  proxyUrl: '', // 统一代理（仅供本插件调用 CLI 子进程用不是 DSH 的代理）
  proxyForemen: {}, // 每苦力代理开关 {<id>: true|false}，缺省跟随进程继承
  modelForemen: {}, // 每苦力默认透传模型 {<id>: model}，缺省空串 = 不传用 CLI 默认
  effortForemen: {}, // 每苦力默认思考强度 {<id>: effort}，缺省空串 = 不传用 CLI 默认
});

/**
 * 解析 stateDir（插件 config.stateDir 为空则用 $DSH_HOME/offload）。
 * @param {string} [stateDir] - 插件配置值。
 * @param {object} [env] - 环境变量表。
 */
export function resolveStateDir(stateDir, env = process.env) {
  if (stateDir) return stateDir;
  const home = env.DSH_HOME || join(env.HOME || '~', '.dsh');
  return join(home, 'offload');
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
 * 支持的键：mode / orchestratorStyle / enabled[list]。
 * 留存的旧键（maxConcurrency / broadcast_*）读到即忽略，写回时自动清掉。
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
  if (parsed.orchestratorStyle !== undefined) {
    if (parsed.orchestratorStyle !== 'independent' && parsed.orchestratorStyle !== 'cooperative') {
      throw new Error(`${file}:${locateLine(text, 'orchestratorStyle')}: orchestratorStyle 非法 "${parsed.orchestratorStyle}"（仅 independent | cooperative）`);
    }
    config.orchestratorStyle = parsed.orchestratorStyle;
  }
  if (parsed.enabled !== undefined) {
    if (!Array.isArray(parsed.enabled)) throw new Error(`${file}:${locateLine(text, 'enabled')}: enabled 须为列表`);
    config.enabled = parsed.enabled.map(String);
  }
  // 统一代理（仅供本插件调用 CLI 子进程用，不是 DSH 的代理）：空串 = 未配置。
  if (parsed.proxyUrl !== undefined) {
    if (typeof parsed.proxyUrl !== 'string') throw new Error(`${file}:${locateLine(text, 'proxyUrl')}: proxyUrl 须为字符串`);
    config.proxyUrl = parsed.proxyUrl.trim();
  }
  // 每苦力代理开关：{<id>: true|false}；缺省跟随进程继承。proxyUrl 为空时开关无意义。
  if (parsed.proxyForemen !== undefined) {
    if (parsed.proxyForemen === null || typeof parsed.proxyForemen !== 'object' || Array.isArray(parsed.proxyForemen)) {
      throw new Error(`${file}:${locateLine(text, 'proxyForemen')}: proxyForemen 须为映射`);
    }
    const switches = {};
    for (const [k, v] of Object.entries(parsed.proxyForemen)) switches[String(k)] = v === true;
    config.proxyForemen = switches;
  }
  // 每苦力默认透传模型：{<id>: model}；空串/缺省 = 不传用 CLI 默认。
  if (parsed.modelForemen !== undefined) {
    if (parsed.modelForemen === null || typeof parsed.modelForemen !== 'object' || Array.isArray(parsed.modelForemen)) {
      throw new Error(`${file}:${locateLine(text, 'modelForemen')}: modelForemen 须为映射`);
    }
    const models = {};
    for (const [k, v] of Object.entries(parsed.modelForemen)) models[String(k)] = String(v ?? '');
    config.modelForemen = models;
  }
  // 每苦力默认思考强度：{<id>: effort}；空串/缺省 = 不传用 CLI 默认。
  if (parsed.effortForemen !== undefined) {
    if (parsed.effortForemen === null || typeof parsed.effortForemen !== 'object' || Array.isArray(parsed.effortForemen)) {
      throw new Error(`${file}:${locateLine(text, 'effortForemen')}: effortForemen 须为映射`);
    }
    const efforts = {};
    for (const [k, v] of Object.entries(parsed.effortForemen)) efforts[String(k)] = String(v ?? '');
    config.effortForemen = efforts;
  }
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
 * @param {object} config - {mode, orchestratorStyle, enabled}。
 */
export function writeConfig(stateDir, config) {
  const file = join(stateDir, 'config.yml');
  ensureDir(stateDir);
  ensureDir(join(stateDir, 'agents.d'));
  const lines = [
    '# dsh-offload 配置（设置页读写同一份，改完即时生效）。',
    `mode: ${config.mode ?? 'relay'}`,
    `orchestratorStyle: ${config.orchestratorStyle ?? 'independent'}`,
    'enabled:',
    ...((config.enabled ?? ['omp']).map((id) => `  - "${id}"`)),
    `# 统一代理（仅供本插件调用 CLI 子进程用不是 DSH 的代理）：${config.proxyUrl ? '已配' : '未配'}`,
    `proxyUrl: ${JSON.stringify(config.proxyUrl ?? '')}`,
    'proxyForemen:',
    ...Object.entries(config.proxyForemen ?? {}).map(([id, on]) => `  ${id}: ${on === true}`),
    'modelForemen:',
    ...Object.entries(config.modelForemen ?? {}).map(([id, m]) => `  ${id}: ${JSON.stringify(String(m ?? ''))}`),
    'effortForemen:',
    ...Object.entries(config.effortForemen ?? {}).map(([id, e]) => `  ${id}: ${JSON.stringify(String(e ?? ''))}`),
  ];
  writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

/** 连通性实测结果表读写（绿点只认它，不认 --version 探针）。 */
export function readHealth(stateDir) {
  return readJson(join(stateDir, 'health.json'), {});
}

/**
 * 落盘一次连通性实测结果（设置页「测试」/「测试全部」调完即记）。
 * @param {string} stateDir - 状态目录。
 * @param {object[]} results - testConnectivity 结果（含 id/ok/ms/answer/error）。
 * @returns {object} 全量表。
 */
export function recordTestResults(stateDir, results) {
  const health = readHealth(stateDir);
  const at = new Date().toISOString();
  for (const r of results ?? []) {
    if (!r || typeof r.id !== 'string') continue;
    health[r.id] = {
      ok: r.ok === true,
      ms: Number(r.ms) || 0,
      answer: typeof r.answer === 'string' ? r.answer.slice(0, 200) : '',
      error: typeof r.error === 'string' ? r.error.slice(0, 400) : '',
      raw: typeof r.raw === 'string' ? r.raw.slice(0, 8192) : '',
      at,
    };
  }
  writeJson(join(stateDir, 'health.json'), health);
  return health;
}

/**
 * 删一条实测记录（增/删苦力时清掉该 id 的旧账：重加回来不复活上次的红/绿）。
 * @param {string} stateDir - 状态目录。
 * @param {string} id - 苦力 id。
 */
export function dropHealth(stateDir, id) {
  const health = readHealth(stateDir);
  if (health[id] === undefined) return health;
  delete health[id];
  writeJson(join(stateDir, 'health.json'), health);
  return health;
}
/**
 * 某苦力的代理 env（仅供本插件调用 CLI 子进程用不是 DSH 的代理）。
 * - 未配 proxyUrl → {}（不动跟随进程继承）。
 * - 该苦力开关 === false → 主动剥掉继承来的六件套（显式直连）。
 * - 开关 true/缺省 → 注入 proxyUrl 六件套。
 * @param {object} config - 合并后配置 {proxyUrl, proxyForemen}。
 * @param {string} foremanId - 苦力 id。
 * @returns {object} 要合并进子进程 env 的键值。
 */
export function proxyEnvForConfig(config, foremanId) {
  const url = String(config?.proxyUrl ?? '').trim();
  if (!url) return {};
  if ((config?.proxyForemen ?? {})[foremanId] === false) {
    return {
      http_proxy: '', https_proxy: '', all_proxy: '', no_proxy: '',
      HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '',
    };
  }
  return {
    http_proxy: url, https_proxy: url, all_proxy: url, no_proxy: 'localhost,127.0.0.1',
    HTTP_PROXY: url, HTTPS_PROXY: url, ALL_PROXY: url, NO_PROXY: 'localhost,127.0.0.1',
  };
}

/** 会话映射表读写。 */
export function readSessions(stateDir) {
  return readJson(join(stateDir, 'sessions.json'), {});
}

export function writeSessions(stateDir, sessions) {
  writeJson(join(stateDir, 'sessions.json'), sessions);
}
