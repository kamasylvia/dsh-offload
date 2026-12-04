/**
 * 探机定义：插件管理的探机 YAML（agents.d/*.yml）加载、校验与存活探测。
 * 没有内置探机：omp 也是 agents.d/omp.yml，删/改/重命名与其它探机同权。
 *
 * YAML 错误必须指明文件 + 行（红线）：解析失败抛错信息含 `file:line`，
 * 字段缺失同样指明文件 + 违规字段。绝不静默跳过。
 *
 * @module dsh-warp-prism/workers
 */

import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CLI_CATALOG } from './scan.js';

/**
 * 扫描生成的 agents.d 文件里，适配字段会落后于目录（kilo 曾缺 modelArgs/messageVia、
 * answerSelector 还是旧的）。载入时按目录刷新这些字段；displayName/command/experimental
 * 等用户态字段保留文件值（experimental 还会被测试通过后主动摘掉）。
 */
const GENERATED_MARK = '由 dsh-warp-prism 设置页扫描';
const CATALOG_FIELDS = ['messageVia', 'modelArgs', 'effortArgs', 'pureArgs', 'doneSelectors', 'answerSelector', 'sessionIdPattern', 'spawnArgs', 'resumeArgs', 'headless', 'sdk'];

function refreshFromCatalog(def, text) {
  if (!String(text).includes(GENERATED_MARK)) return def;
  const base = String(def.id ?? '').replace(/-\d+$/, '');
  const preset = CLI_CATALOG.find((c) => c.id === base);
  if (!preset) return def;
  for (const key of CATALOG_FIELDS) {
    if (preset[key] !== undefined) def[key] = preset[key];
  }
  return def;
}

/** YAML 标量行号回查：找 `key:` 首次出现的行（1-based），找不到回 1。 */
export function locateKeyLine(text, key) {
  const lines = String(text).split('\n');
  const re = new RegExp(`^\\s*${key}\\s*:`);
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) return i + 1;
  }
  return 1;
}

/**
 * 极简 YAML 子集解析（本 schema 只用扁平标量 + 字符串数组 + env 映射）。
 * 用缩进识别层级；故意不用外部依赖，出错行号可精确定位。
 * @param {string} text - 文件全文。
 * @param {string} file - 文件路径（报错用）。
 * @returns {object} 扁平对象；env 为对象，spawnArgs/resumeArgs/probeArgs 为数组。
 */
/** 这些段是映射（键: 值），其余段是字符串列表。 */
const MAP_SECTIONS = new Set(['env', 'proxyWorkers', 'modelWorkers', 'effortWorkers', 'review']);

export function parseSimpleYaml(text, file) {
  const out = {};
  const lines = String(text).split('\n');
  let section = null; // 当前 list/map 段名
  let sectionIndent = 0;
  lines.forEach((raw, idx) => {
    const lineNo = idx + 1;
    if (/^\s*(#|$)/.test(raw)) return;
    const indent = raw.match(/^\s*/)[0].length;
    const trimmed = raw.trim();
    if (indent === 0 && trimmed.endsWith(':') && !trimmed.includes(' ')) {
      section = trimmed.slice(0, -1);
      sectionIndent = 0;
      if (MAP_SECTIONS.has(section)) out[section] = {};
      else out[section] = [];
      return;
    }
    if (section) {
      if (sectionIndent !== 0 && indent < sectionIndent) {
        section = null; // 回到顶层
      } else if (indent === 0) {
        section = null; // 空段后紧跟顶层键
      } else {
        if (sectionIndent === 0) sectionIndent = indent;
        if (MAP_SECTIONS.has(section)) {
          if (/^-\s/.test(trimmed)) throw new Error(`${file}:${lineNo}: ${section} 须为映射（"键: 值"），不是列表`);
          const m = trimmed.match(/^([^:#]+):\s*(.*)$/);
          if (!m) throw new Error(`${file}:${lineNo}: ${section} 行无法解析: ${trimmed}`);
          out[section][m[1].trim()] = unquote(m[2].trim());
        } else {
          const m = trimmed.match(/^-\s*(.*)$/);
          if (!m) throw new Error(`${file}:${lineNo}: 列表行须以 "- " 开头: ${trimmed}`);
          if (!Array.isArray(out[section])) out[section] = [];
          out[section].push(unquote(m[1]));
        }
        return;
      }
    }
    section = null;
    const m = trimmed.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (!m) throw new Error(`${file}:${lineNo}: 无法解析: ${trimmed}`);
    const value = m[2].trim();
    if (value === '' || value === '|' || value === '>') {
      // 空值：视为段头（list/map），后续缩进行填充
      section = m[1];
      sectionIndent = 0;
      out[section] = MAP_SECTIONS.has(section) ? {} : [];
      return;
    }
    if (value.startsWith('{')) out[m[1]] = parseFlowMap(value, file, lineNo);
    else if (value.startsWith('[')) out[m[1]] = parseFlowList(value);
    else out[m[1]] = unquote(value);
  });
  return out;
}

/** 行内流式值解析（扁平标量；优先用块式写法）。 */
function parseFlowMap(value, file, lineNo) {
  const inner = value.trim().replace(/^\{/, '').replace(/\}$/, '');
  const out = {};
  if (inner.trim() === '') return out;
  for (const part of inner.split(',')) {
    const m = part.match(/^\s*([^:]+):\s*(.*)\s*$/);
    if (!m) throw new Error(`${file}:${lineNo}: 流式映射无法解析: ${part.trim()}`);
    out[m[1].trim()] = unquote(m[2].trim());
  }
  return out;
}

/** 解析行内流式列表 `["a", "b"]`（扁平标量，识别引号内逗号）。 */
function parseFlowList(value) {
  const inner = value.trim().replace(/^\[/, '').replace(/\]$/, '');
  if (inner.trim() === '') return [];
  const items = [];
  let cur = '';
  let quote = null;
  for (const ch of inner) {
    if (quote !== null) {
      cur += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ',') {
      items.push(unquote(cur.trim()));
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim() !== '') items.push(unquote(cur.trim()));
  return items;
}

/** 去单/双引号。 */
function unquote(value) {
  if (value.length >= 2) {
    const q = value[0];
    if ((q === '"' || q === "'") && value.endsWith(q)) {
      let inner = value.slice(1, -1);
      if (q === '"') inner = inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      return inner;
    }
  }
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/** 探机 schema 必填字段（名称可选，缺省跟 command 走；headless:false 免 spawnArgs）。 */
const REQUIRED_FIELDS = ['id', 'command'];

/**
 * 校验单个探机定义（已解析对象），缺失字段报错指明文件。
 * @param {object} def - 解析后的定义。
 * @param {string} file - 来源文件。
 * @param {string} text - 来源全文（行号定位用）。
 * @returns {object} 归一化后的定义。
 */
export function validateWorkerDef(def, file, text) {
  for (const field of REQUIRED_FIELDS) {
    if (def[field] === undefined || def[field] === '') {
      const line = text !== undefined ? locateKeyLine(text, field) : 1;
      throw new Error(`${file}:${line}: 缺少必填字段 "${field}"`);
    }
  }
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(def.id))) {
    throw new Error(`${file}:${locateKeyLine(text ?? '', 'id')}: id 非法 "${def.id}"（仅小写字母/数字/连字符，字母或数字开头）`);
  }
  // headless:false（orca 名单占位）免 spawnArgs：反正派遣/测试直接拒单不起子进程。
  const headless = def.headless === false ? false : true;
  const spawnArgs = def.spawnArgs ?? (headless ? undefined : []);
  if (!Array.isArray(spawnArgs)) {
    throw new Error(`${file}:${locateKeyLine(text ?? '', 'spawnArgs')}: spawnArgs 须为列表`);
  }
  const resumeArgs = def.resumeArgs ?? [];
  if (!Array.isArray(resumeArgs)) {
    throw new Error(`${file}:${locateKeyLine(text ?? '', 'resumeArgs')}: resumeArgs 须为列表`);
  }
  if (resumeArgs.length > 0 && !resumeArgs.some((a) => String(a).includes('{session}'))) {
    throw new Error(`${file}:${locateKeyLine(text ?? '', 'resumeArgs')}: resumeArgs 须含 "{session}" 占位`);
  }
  if (def.messageVia !== undefined && def.messageVia !== 'stdin' && def.messageVia !== 'argv') {
    throw new Error(`${file}:${locateKeyLine(text ?? '', 'messageVia')}: messageVia 非法 "${def.messageVia}"（仅 stdin | argv）`);
  }
  const modelArgs = def.modelArgs ?? [];
  if (!Array.isArray(modelArgs)) {
    throw new Error(`${file}:${locateKeyLine(text ?? '', 'modelArgs')}: modelArgs 须为列表`);
  }
  if (modelArgs.length > 0 && !modelArgs.some((a) => String(a).includes('{model}'))) {
    throw new Error(`${file}:${locateKeyLine(text ?? '', 'modelArgs')}: modelArgs 须含 "{model}" 占位`);
  }
  const effortArgs = def.effortArgs ?? [];
  if (!Array.isArray(effortArgs)) {
    throw new Error(`${file}:${locateKeyLine(text ?? '', 'effortArgs')}: effortArgs 须为列表`);
  }
  if (effortArgs.length > 0 && !effortArgs.some((a) => String(a).includes('{effort}'))) {
    throw new Error(`${file}:${locateKeyLine(text ?? '', 'effortArgs')}: effortArgs 须含 "{effort}" 占位`);
  }
  return {
    id: String(def.id),
    // 名称可选：留空跟该 CLI 自带名（command）走可按需自定义。
    displayName: def.displayName === undefined || def.displayName === '' ? String(def.command) : String(def.displayName),
    // 任务投递：缺省 stdin；kilo/opencode 系 run 只认位置参数用 argv。
    messageVia: def.messageVia === 'argv' ? 'argv' : 'stdin',
    headless,
    command: String(def.command),
    spawnArgs: spawnArgs.map(String),
    resumeArgs: resumeArgs.map(String),
    // 模型折跃形状：缺省无；有则拼进 spawn/resume（如 --model {model}，codex 用 -m）。
    modelArgs: modelArgs.map(String),
    // 思考强度折跃形状：缺省无；有则拼进 spawn/resume（如 --thinking {effort}，claude 用 --effort）。
    effortArgs: effortArgs.map(String),
    // 测试加速形状：缺省无；仅连通性测试拼（如 kilo/opencode 的 --pure 跳插件加载）。
    pureArgs: Array.isArray(def.pureArgs) ? def.pureArgs.map(String) : [],
    sessionIdPattern: String(def.sessionIdPattern ?? '"type"\\s*:\\s*"session"[^\\n]*?"id"\\s*:\\s*"([^"]+)"'),
    answerSelector: String(def.answerSelector ?? 'agent_end'),
    // 结束事件：缺省空 = 等进程退出；kilo 这类答案出完进程不退的配 step_finish，收到即 kill 判 ok。
    doneSelectors: Array.isArray(def.doneSelectors) ? def.doneSelectors.map(String) : [],
    env: def.env ?? {},
    // SDK 直调标记（pi）：折跃模式走 lib/pi-sdk.js 不 spawn；连通性测试仍走 CLI。
    sdk: def.sdk === true,
    // 内置探机（pi）：不可删、不可改名，只留启用/代理/模型开关（client 隐藏按钮，后端 403）。
    builtin: def.builtin === true || def.id === 'pi',
    probeArgs: def.probeArgs !== undefined ? def.probeArgs.map(String) : ['--version'],
    experimental: def.experimental === true,
    source: file,
  };
}

/**
 * 探测二进制可用性 + 版本（一行）。
 * @param {object} def - 归一化定义。
 * @param {number} timeoutMs - 超时。
 * @returns {Promise<{ok: boolean, version: string}>}
 */
export function probeWorker(def, timeoutMs = 8000) {
  return new Promise((resolve) => {
    execFile(def.command, def.probeArgs, { timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error) {
        resolve({ ok: false, version: String((stderr || error.message || '').trim().split('\n')[0]).slice(0, 160) });
        return;
      }
      resolve({ ok: true, version: String((stdout || stderr || '').trim().split('\n')[0]).slice(0, 160) });
    });
  });
}

/**
 * 扫描状态目录：agents.d/*.yml 全加载校验 + 二进制探测。
 * @param {string} stateDir - 状态目录。
 * @returns {Promise<{workers: object[], errors: string[], probes: Record<string, {ok: boolean, version: string}>}>}
 */
export async function loadWorkers(stateDir) {
  const workers = [];
  const errors = [];
  const probes = {};
  let files = [];
  try {
    files = readdirSync(join(stateDir, 'agents.d')).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml')).sort();
  } catch {
    return { workers, errors, probes };
  }
  for (const f of files) {
    const file = join(stateDir, 'agents.d', f);
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      errors.push(`${file}:1: 读取失败: ${error.message}`);
      continue;
    }
    try {
      const parsed = parseSimpleYaml(text, file);
      workers.push(validateWorkerDef(refreshFromCatalog(parsed, text), file, text));
    } catch (error) {
      errors.push(error.message);
      continue;
    }
    const def = workers[workers.length - 1];
    probes[def.id] = await probeWorker(def);
  }
  return { workers, errors, probes };
}
