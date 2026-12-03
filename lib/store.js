/**
 * 状态持久化：config.yml / sessions.json。
 * 全部落在 stateDir（缺省 $DSH_HOME/warp-prism）。
 *
 * sessions.json: {<dshSessionKey>::<workerId>: {worker, workerSession, updatedAt}}
 * config.yml: {mode, orchestratorStyle, enabled}（设置页与本文件同源）
 *
 * @module dsh-warp-prism/store
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSimpleYaml } from './workers.js';

/**
 * 默认配置（设置页单选默认折跃）。
 *
 * 星灵命名（对外中文/说明）↔ 内部枚举（稳定键）对照，改中文不动键：
 * - mode: relay = 折跃模式（warp mode；DSH 只做折跃门原话转交，见 prompt.js）；orchestrator = 塔台模式（tower mode；DSH 当塔台做拆解/计划/审核）。
 * - orchestratorStyle: 仅塔台模式有意义，分组名「卡拉」。independent = 卡拉·斩断（severed；探机各干各的不互通）；cooperative = 卡拉·保留（joined；探机互通进度，适合有依赖的任务链）。
 *
 * 用户故事：折跃是把整支部队折跃到战场（整句任务原样送 CLI 探机）；塔台是建起控制塔指挥多线（DSH 拆解派多探机）；
 * 卡拉断不断决定探机之间通不通灵能链接（独立干活还是互报进度）。探机（Probe）即本地 CLI 助手（omp/pi/codex/kilo/claude…）。
 */

export const DEFAULT_CONFIG = Object.freeze({
  mode: 'relay', // relay = 折跃 | orchestrator = 塔台
  orchestratorStyle: 'independent', // 卡拉：independent = 斩断 | cooperative = 保留（仅塔台模式有意义）
  enabled: ['omp'], // 启用的探机 id（展示顺序见 order）
  proxyUrl: '', // 统一代理（仅供本插件调用 CLI 子进程用不是 DSH 的代理）
  proxyWorkers: {}, // 每探机代理开关 {<id>: true|false}；缺省（无条目）一律关
  modelWorkers: {}, // 每探机默认折跃模型 {<id>: model}，缺省空串 = 不传用 CLI 默认
  effortWorkers: {}, // 每探机默认思考强度 {<id>: effort}，缺省空串 = 不传用 CLI 默认
  defaultWorker: '', // 折跃默认探机；空串 = 用 enabled 里第一个可用探机
  order: ['omp'], // 探机展示顺序（#序号）；新加的追加到末尾，绝不按文件名/测试结果重排
  // 塔台模式多路复审（独立多路复审规则）；lane = 已启用探机。
  review: { enabled: false, cleanStreakClose: 3, minVotes: 2, minValidLanes: 4, maxRounds: 5, staleRounds: 3 },
});

/**
 * 解析 stateDir（插件 config.stateDir 为空则用 $DSH_HOME/warp-prism）。
 * @param {string} [stateDir] - 插件配置值。
 * @param {object} [env] - 环境变量表。
 */
export function resolveStateDir(stateDir, env = process.env) {
  if (stateDir) return stateDir;
  const home = env.DSH_HOME || join(env.HOME || '~', '.dsh');
  const next = join(home, 'warp-prism');
  migrateLegacyStateDir(join(home, 'offload'), next);
  return next;
}

/**
 * 老目录迁移：~/.dsh/offload → ~/.dsh/warp-prism（一次性，改名升级用）。
 * 新目录已存在则不动；老目录不存在也不动。
 */
export function migrateLegacyStateDir(legacy, next) {
  try {
    const { existsSync, readdirSync, renameSync } = process.getBuiltinModule('node:fs');
    if (existsSync(next) || !existsSync(legacy)) return false;
    ensureDir(next);
    for (const name of readdirSync(legacy)) {
      try {
        const from = join(legacy, name);
        if (!existsSync(from)) continue;
        renameSync(from, join(next, name));
      } catch { /* 单项失败跳过 */ }
    }
    return true;
  } catch { return false; }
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
  // 每探机代理开关：{<id>: true|false}；缺省（无条目）一律关。proxyUrl 为空时开关无意义。
  if (parsed.proxyWorkers !== undefined) {
    if (parsed.proxyWorkers === null || typeof parsed.proxyWorkers !== 'object' || Array.isArray(parsed.proxyWorkers)) {
      throw new Error(`${file}:${locateLine(text, 'proxyWorkers')}: proxyWorkers 须为映射`);
    }
    const switches = {};
    for (const [k, v] of Object.entries(parsed.proxyWorkers)) switches[String(k)] = v === true;
    config.proxyWorkers = switches;
  }
  // 每探机默认折跃模型：{<id>: model}；空串/缺省 = 不传用 CLI 默认。
  if (parsed.modelWorkers !== undefined) {
    if (parsed.modelWorkers === null || typeof parsed.modelWorkers !== 'object' || Array.isArray(parsed.modelWorkers)) {
      throw new Error(`${file}:${locateLine(text, 'modelWorkers')}: modelWorkers 须为映射`);
    }
    const models = {};
    for (const [k, v] of Object.entries(parsed.modelWorkers)) models[String(k)] = String(v ?? '');
    config.modelWorkers = models;
  }
  // 探机展示顺序：只由添加/删除维护，测试/重扫都不动它。
  if (parsed.order !== undefined) {
    if (!Array.isArray(parsed.order)) throw new Error(`${file}:${locateLine(text, 'order')}: order 须为列表`);
    config.order = parsed.order.map(String);
  }
  // 多路复审阈值：只认 1-99 整数，非法即报文件行。
  if (parsed.review !== undefined) {
    if (parsed.review === null || typeof parsed.review !== 'object' || Array.isArray(parsed.review)) {
      throw new Error(`${file}:${locateLine(text, 'review')}: review 须为映射`);
    }
    const review = { ...DEFAULT_CONFIG.review };
    for (const key of Object.keys(DEFAULT_CONFIG.review)) {
      if (key === 'enabled') continue;
      if (parsed.review[key] === undefined) continue;
      const n = Number(parsed.review[key]);
      if (!Number.isInteger(n) || n < 1 || n > 99) {
        throw new Error(`${file}:${locateLine(text, key)}: review.${key} 须为 1-99 的整数`);
      }
      review[key] = n;
    }
    if (parsed.review.enabled !== undefined) {
      const b = String(parsed.review.enabled).trim();
      if (b !== 'true' && b !== 'false') {
        throw new Error(`${file}:${locateLine(text, 'enabled')}: review.enabled 须为 true/false`);
      }
      review.enabled = b === 'true';
    }
    config.review = review;
  }
  // 折跃默认探机：空串/缺省 = 用 enabled 第一个。
  if (parsed.defaultWorker !== undefined) {
    if (typeof parsed.defaultWorker !== 'string') throw new Error(`${file}:${locateLine(text, 'defaultWorker')}: defaultWorker 须为字符串`);
    config.defaultWorker = parsed.defaultWorker.trim();
  }
  // 每探机默认思考强度：{<id>: effort}；空串/缺省 = 不传用 CLI 默认。
  if (parsed.effortWorkers !== undefined) {
    if (parsed.effortWorkers === null || typeof parsed.effortWorkers !== 'object' || Array.isArray(parsed.effortWorkers)) {
      throw new Error(`${file}:${locateLine(text, 'effortWorkers')}: effortWorkers 须为映射`);
    }
    const efforts = {};
    for (const [k, v] of Object.entries(parsed.effortWorkers)) efforts[String(k)] = String(v ?? '');
    config.effortWorkers = efforts;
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
    '# dsh-warp-prism 配置（设置页读写同一份，改完即时生效）。',
    `mode: ${config.mode ?? 'relay'}`,
    `orchestratorStyle: ${config.orchestratorStyle ?? 'independent'}`,
    'enabled:',
    ...((config.enabled ?? ['omp']).map((id) => `  - "${id}"`)),
    `# 统一代理（仅供本插件调用 CLI 子进程用不是 DSH 的代理）：${config.proxyUrl ? '已配' : '未配'}`,
    `defaultWorker: ${JSON.stringify(config.defaultWorker ?? '')}`,
    'order:',
    ...((config.order ?? ['omp']).map((id) => `  - "${id}"`)),
    'review:',
    ...Object.entries(config.review ?? DEFAULT_CONFIG.review).map(([k, v]) => `  ${k}: ${v}`),
    `proxyUrl: ${JSON.stringify(config.proxyUrl ?? '')}`,
    'proxyWorkers:',
    // 只有显式 true 有意义；false 与无条目等价，落盘时丢掉不留脏配置。
    ...Object.entries(config.proxyWorkers ?? {}).filter(([, on]) => on === true).map(([id]) => `  ${id}: true`),
    'modelWorkers:',
    ...Object.entries(config.modelWorkers ?? {}).map(([id, m]) => `  ${id}: ${JSON.stringify(String(m ?? ''))}`),
    'effortWorkers:',
    ...Object.entries(config.effortWorkers ?? {}).map(([id, e]) => `  ${id}: ${JSON.stringify(String(e ?? ''))}`),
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
 * 删一条实测记录（增/删探机时清掉该 id 的旧账：重加回来不复活上次的红/绿）。
 * @param {string} stateDir - 状态目录。
 * @param {string} id - 探机 id。
 */
export function dropHealth(stateDir, id) {
  const health = readHealth(stateDir);
  if (health[id] === undefined) return health;
  delete health[id];
  writeJson(join(stateDir, 'health.json'), health);
  return health;
}
/**
 * 某探机的代理 env（仅供本插件调用 CLI 子进程用不是 DSH 的代理）。
 * - 未配 proxyUrl → {}（不动跟随进程继承）。
 * - 该探机开关 === true → 注入 proxyUrl 六件套。
 * - 其余（false / 无条目）→ 主动剥掉继承来的六件套（显式直连）：只有手动打开才走代理。
 * @param {object} config - 合并后配置 {proxyUrl, proxyWorkers}。
 * @param {string} workerId - 探机 id。
 * @returns {object} 要合并进子进程 env 的键值。
 */
export function proxyEnvForConfig(config, workerId) {
  const url = String(config?.proxyUrl ?? '').trim();
  if (!url) return {};
  if ((config?.proxyWorkers ?? {})[workerId] !== true) {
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

/** 会话级多路复审开关：{ "session:<id>": true|false }；缺省 = 跟随设置项。 */
export function readReviewSessions(stateDir) {
  return readJson(join(stateDir, 'review-sessions.json'), {});
}

export function setReviewSession(stateDir, key, enabled) {
  const map = readReviewSessions(stateDir);
  map[key] = enabled === true;
  writeJson(join(stateDir, 'review-sessions.json'), map);
  return map;
}
