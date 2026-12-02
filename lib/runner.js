/**
 * 通用工头运行器：spawn 首轮 → stdout 提取 foremanSession → resume 续轮 → 取答案。
 *
 * 实测语义（见 README 验证节）：
 * - omp：spawn `omp -p --mode json`（stdin 传任务），resume `omp -p --mode json
 *   --resume {session}`；会话 id 取 JSONL 首行 `{"type":"session",...,"id"}`。
 * - pi：spawn `pi -p --mode json --model <m>`，resume 时 `--session {session}`；
 *   同为 JSONL session 行。注意 pi 默认模型可能过期，必须显式 --model。
 * - codex/kilo/claude 样例标 experimental（未实测，文档写清）。
 *
 * 不限并发：同一苦力的多次派遣各自独立 spawn，不排队。
 *
 * @module dsh-offload/runner
 */

import { spawn } from 'node:child_process';

import { debug } from './debug.js';

/** stdout 保留上限（agent_end 在流尾，tail 截断省内存，同 dsh-subagent-omp 2MiB）。 */
const STDOUT_CAP = 2 * 1024 * 1024;

/** 缺省会话 id 正则（omp/pi 系 JSONL session 行；YAML 缺省同此）。 */
export const DEFAULT_SESSION_PATTERN = '"type"\\s*:\\s*"session"[^\\n]*?"id"\\s*:\\s*"([^"]+)"';

/**
 * 从 JSONL stdout 提取会话 id（首轮 spawn 用）。
 * @param {string} stdout - 完整 stdout。
 * @param {string} pattern - sessionIdPattern 正则（须含 1 个捕获组）。
 * @returns {string|undefined}
 */
export function extractSessionId(stdout, pattern = DEFAULT_SESSION_PATTERN) {
  let re;
  try {
    re = new RegExp(pattern);
  } catch {
    return undefined;
  }
  const m = re.exec(String(stdout));
  return m?.[1];
}

/**
 * 从 JSONL stdout 提取最终答案：取最后一个 answerSelector 事件的
 * assistant text 合并（注释性 thinking 块跳过，只取 text）。
 * @param {string} stdout - 完整 stdout。
 * @param {string} selector - 事件名（omp/pi 为 agent_end）。
 * @returns {string} 答案文本，无则 ''。
 */
export function extractAnswer(stdout, selector = 'agent_end') {
  const events = [];
  for (const line of String(stdout).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const event = JSON.parse(trimmed);
      if (event?.type === selector) events.push(event);
    } catch {
      // 非 JSON 行（banner/日志）跳过
    }
  }
  if (events.length === 0) return '';
  return assistantText(events[events.length - 1]);
}

/** 取单个事件中所有 assistant text 块（跳过 thinking）。 */
function assistantText(event) {
  const out = [];
  const messages = Array.isArray(event.messages) ? event.messages : [];
  for (const msg of messages) {
    if (msg?.role !== 'assistant' || !Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
        out.push(block.text);
      }
    }
  }
  // 兼容裸文本事件：{type: agent_end, text: ...}
  if (out.length === 0 && typeof event.text === 'string') out.push(event.text);
  return out.join('\n\n');
}


/**
 * 跑一次 CLI 子进程：argv + stdin 任务 → {stdout, stderrTail, exitCode, signal}。
 * @param {object} opts - {command, args, env, cwd, stdinText, maxTimeMs}。
 * @param {object} [hooks] - {onStdoutChunk}。
 */
export function runChild({ command, args, env, cwd, stdinText, maxTimeMs }, hooks = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env: { ...process.env, ...(env ?? {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: maxTimeMs,
      });
      debug('runner.spawn', { command, args, cwd, stdinChars: String(stdinText ?? '').length, maxTimeMs });
    } catch (error) {
      debug('runner.spawn-error', { command, error: String(error?.message ?? error) });
      resolve({ stdout: '', stderrTail: String(error?.message ?? error), exitCode: null, signal: null, spawnError: true });
      return;
    }
    let stdout = '';
    let truncated = false;
    let stderrTail = '';
    child.stdout?.on('data', (chunk) => {
      const text = String(chunk);
      hooks.onStdoutChunk?.(text);
      if (stdout.length + text.length > STDOUT_CAP) {
        stdout = (stdout + text).slice(-STDOUT_CAP);
        truncated = true;
      } else {
        stdout += text;
      }
    });
    child.stdout?.on('error', () => {});
    child.stderr?.on('data', (chunk) => {
      const text = String(chunk);
      const merged = stderrTail + text;
      stderrTail = merged.length > 8192 ? merged.slice(-8192) : merged;
    });
    child.stderr?.on('error', () => {});
    child.stdin?.on('error', () => {});
    child.on('error', (error) => {
      resolve({ stdout, stderrTail: `${stderrTail}\nspawn error: ${error.message}`.trim(), exitCode: null, signal: null, spawnError: true, truncated });
    });
    child.on('close', (exitCode, signal) => {
      debug('runner.exit', { command, exitCode, signal, stdoutChars: stdout.length, stderrTail: stderrTail.slice(-300) });
      resolve({ stdout, stderrTail, exitCode, signal, truncated });
    });
    try {
      child.stdin?.write(stdinText);
      child.stdin?.end();
    } catch {
      // stdin 写入失败：子进程侧会以非零退出，close 里结算
    }
  });
}

/**
 * 任务投递方式：omp/pi 系走 stdin；kilo/opencode 系 `run` 只认位置参数。
 * @param {object} def - 归一化工头定义（含 messageVia）。
 * @param {string[]} baseArgs - spawn/resume 基础参数。
 * @param {string} task - 任务文本。
 * @returns {{args: string[], stdinText: string}}
 */
export function taskInput(def, baseArgs, task) {
  if (def.messageVia === 'argv') return { args: [...baseArgs, task], stdinText: '' };
  return { args: baseArgs, stdinText: task };
}
/**
 * 一次派遣：有 foremanSession 则 resume，否则 spawn；回填映射由调用方持久化。
 * 会话落盘隔离到工头专属目录（argv --session-dir；勿用 PI_CODING_AGENT_DIR
 * 环境覆盖——空目录会让 omp 直接退出，argv 方式无此问题，实测）。
 * @param {object} foreman - 归一化工头定义。
 * @param {object} opts - {task, cwd, foremanSession?, maxTimeMs, sessionDir, env}。
 * @param {object} [hooks] - {onStdoutChunk, onProgress}。
 * @returns {Promise<{answer, foremanSession?, exitCode, signal, stderrTail, continued: boolean}>}
 */
export async function dispatch(foreman, opts, hooks = {}) {
  // headless:false（orca 名单占位）：不起子进程直接拒单，避免 TUI hanging。
  if (foreman.headless === false) {
    return {
      answer: '',
      foremanSession: undefined,
      exitCode: null,
      signal: null,
      spawnError: true,
      stderrTail: `尚未适配 headless 用法（orca 名单占位，待适配）：${foreman.id}`,
      continued: false,
    };
  }
  // 模型透传：有 model 才拼 modelArgs（spawn/resume 都拼）；该 CLI 不支持则拒单。
  const model = typeof opts.model === 'string' && opts.model.trim() !== '' ? opts.model.trim() : null;
  if (model !== null && !(foreman.modelArgs ?? []).length) {
    return {
      answer: '',
      foremanSession: undefined,
      exitCode: null,
      signal: null,
      spawnError: true,
      stderrTail: `该苦力不支持透传模型（无 modelArgs）：${foreman.id}`,
      continued: false,
    };
  }
  // 思考强度透传：有 effort 才拼 effortArgs（spawn/resume 都拼）；该 CLI 不支持则拒单。
  const effort = typeof opts.effort === 'string' && opts.effort.trim() !== '' ? opts.effort.trim() : null;
  if (effort !== null && !(foreman.effortArgs ?? []).length) {
    return {
      answer: '',
      foremanSession: undefined,
      exitCode: null,
      signal: null,
      spawnError: true,
      stderrTail: `该苦力不支持透传思考强度（无 effortArgs）：${foreman.id}`,
      continued: false,
    };
  }
  const sessionDir = opts.sessionDir;
  const continued = Boolean(opts.foremanSession && foreman.resumeArgs.length > 0);
  const baseArgs = (continued
    ? foreman.resumeArgs.map((a) => a.replaceAll('{session}', opts.foremanSession))
    : [...foreman.spawnArgs]
  ).concat(model === null ? [] : foreman.modelArgs.map((a) => a.replaceAll('{model}', model))
  ).concat(effort === null ? [] : foreman.effortArgs.map((a) => a.replaceAll('{effort}', effort)));
  const { args: taskArgs, stdinText } = taskInput(foreman, baseArgs, opts.task);
  const result = await runChild(
    {
      command: foreman.command,
      args: withSessionDir(foreman.id, taskArgs, sessionDir),
      env: { ...(opts.env ?? {}), ...(foreman.env ?? {}) },
      cwd: opts.cwd,
      stdinText,
      maxTimeMs: opts.maxTimeMs,
    },
    hooks,
  );
  const answer = extractAnswer(result.stdout, foreman.answerSelector);
  const foremanSession = continued
    ? opts.foremanSession
    : extractSessionId(result.stdout, foreman.sessionIdPattern);
  return {
    answer,
    foremanSession,
    exitCode: result.exitCode,
    signal: result.signal,
    stderrTail: result.stderrTail,
    continued,
  };
}

/**
 * 会话目录注入：omp/pi 系 CLI 用 --session-dir 显式隔离（argv 优先于 env）。
 * 未知 CLI 不注入（只用 env 兜底），避免打断其自有语义。
 */
export function withSessionDir(foremanId, args, sessionDir) {
  if (!sessionDir) return args;
  if (foremanId === 'omp' || foremanId === 'pi') {
    if (args.includes('--session-dir')) return args;
    return [...args, '--session-dir', sessionDir];
  }
  return args;
}
