/**
 * 本机 CLI agent 环境扫描：探测 PATH 上存在哪些主流 CLI，并给出可直接落盘的
 * 苦力定义（spawn/resume 参数）。
 *
 * 目的：用户不必手写 YAML。设置页下拉框的选项 = 本文件扫描结果 + agents.d 已有项。
 *
 * 实测状态标记：`experimental: false` 仅限本仓 README「resume 语义」表里标过的；
 * 其余一律 experimental=true（未实测就承认未实测）。
 *
 * @module dsh-offload/scan
 */

import { execFile, spawn } from 'node:child_process';

/**
 * 内置 CLI 目录：id → 定义模板。
 * command 未找到时该条不出现（不报错，环境差异正常）。
 */
export const CLI_CATALOG = Object.freeze([
  {
    id: 'omp',
    displayName: 'OMP',
    command: 'omp',
    spawnArgs: ['-p', '--mode', 'json'],
    resumeArgs: ['-p', '--mode', 'json', '--resume', '{session}'],
    answerSelector: 'agent_end',
    experimental: false,
  },
  {
    id: 'claude',
    displayName: 'Claude Code',
    command: 'claude',
    spawnArgs: ['-p', '--output-format', 'stream-json', '--verbose'],
    resumeArgs: ['-p', '--output-format', 'stream-json', '--verbose', '--resume', '{session}'],
    sessionIdPattern: '"session_id"\\s*:\\s*"([^"]+)"',
    answerSelector: 'result',
    experimental: true,
  },
  {
    id: 'codex',
    displayName: 'Codex',
    command: 'codex',
    spawnArgs: ['exec', '--json', '-'],
    resumeArgs: ['exec', 'resume', '{session}'],
    sessionIdPattern: '"thread_id"\\s*:\\s*"([^"]+)"',
    answerSelector: 'thread_end',
    experimental: true,
  },
  {
    id: 'kilo',
    displayName: 'Kilo',
    command: 'kilo',
    spawnArgs: ['run', '--format', 'json'],
    resumeArgs: ['run', '--format', 'json', '--session', '{session}'],
    sessionIdPattern: '"sessionId"\\s*:\\s*"([^"]+)"',
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    command: 'opencode',
    spawnArgs: ['run', '--format', 'json'],
    resumeArgs: ['run', '--format', 'json', '--session', '{session}'],
    sessionIdPattern: '"sessionID"\\s*:\\s*"([^"]+)"',
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'pi',
    displayName: 'Pi',
    command: 'pi',
    spawnArgs: ['-p', '--mode', 'json'],
    resumeArgs: ['-p', '--mode', 'json', '--session', '{session}'],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'gemini',
    displayName: 'Gemini CLI',
    command: 'gemini',
    spawnArgs: ['-p'],
    resumeArgs: [],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'aider',
    displayName: 'Aider',
    command: 'aider',
    spawnArgs: ['--message-file', '-'],
    resumeArgs: [],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'cursor-agent',
    displayName: 'Cursor Agent',
    command: 'cursor-agent',
    spawnArgs: ['-p'],
    resumeArgs: [],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'copilot',
    displayName: 'GitHub Copilot CLI',
    command: 'copilot',
    spawnArgs: ['-p'],
    resumeArgs: [],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'qwen',
    displayName: 'Qwen Code',
    command: 'qwen',
    spawnArgs: ['-p'],
    resumeArgs: [],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'amp',
    displayName: 'Amp',
    command: 'amp',
    spawnArgs: ['-p'],
    resumeArgs: [],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'crush',
    displayName: 'Crush',
    command: 'crush',
    spawnArgs: ['run', '-p'],
    resumeArgs: [],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'goose',
    displayName: 'Goose',
    command: 'goose',
    spawnArgs: ['run', '-t'],
    resumeArgs: [],
    answerSelector: 'agent_end',
    experimental: true,
  },
]);

/** 单条探测超时（ms）。扫描并发跑，慢命令不拖垮整页。 */
const PROBE_TIMEOUT_MS = 3000;

/**
 * 探测单个命令是否在 PATH 上且可执行，并取一行版本。
 * @param {string} command - 命令名。
 * @param {string[]} probeArgs - 探测参数。
 * @returns {Promise<{ok: boolean, version: string}>}
 */
export function probeCommand(command, probeArgs = ['--version']) {
  return new Promise((resolve) => {
    execFile(command, probeArgs, { timeout: PROBE_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error) {
        // ENOENT = 没装；其它错误（超时/非零退出）= 装了但探测失败，仍算存在。
        if (error.code === 'ENOENT') {
          resolve({ ok: false, version: '' });
          return;
        }
        resolve({ ok: true, version: String((stdout || stderr || error.message || '').trim().split('\n')[0]).slice(0, 120) });
        return;
      }
      resolve({ ok: true, version: String((stdout || stderr || '').trim().split('\n')[0]).slice(0, 120) });
    });
  });
}

/**
 * 扫描本机 CLI agent 环境。
 * 同一 CLI 可重复添加（多个 omp 苦力各走独立会话），所以不排除已存在的 id；
 * 调用方可传 `usedIds` 让结果带上 `suggestedId`（omp / omp-2 / omp-3…）。
 * @param {object} [options]
 * @param {string[]} [options.usedIds] - 现有苦力 id（用于生成不撞车的建议 id）。
 * @param {string[]} [options.excludeIds] - 确实要排除的 CLI id（一般不用）。
 * @returns {Promise<{available: object[], missing: string[]}>}
 */
export async function scanCliAgents(options = {}) {
  const exclude = new Set(options.excludeIds ?? []);
  const used = new Set(options.usedIds ?? []);
  const candidates = CLI_CATALOG.filter((c) => !exclude.has(c.id));
  const probes = await Promise.all(
    candidates.map((c) => probeCommand(c.command)),
  );
  const available = [];
  const missing = [];
  candidates.forEach((c, i) => {
    const probe = probes[i];
    if (probe.ok) {
      available.push({
        id: c.id,
        suggestedId: uniqueId(c.id, used),
        displayName: c.displayName,
        command: c.command,
        version: probe.version,
        experimental: c.experimental === true,
        spawnArgs: c.spawnArgs,
        resumeArgs: c.resumeArgs,
        sessionIdPattern: c.sessionIdPattern,
        answerSelector: c.answerSelector,
      });
    } else {
      missing.push(c.command);
    }
  });
  return { available, missing };
}

/**
 * 生成不撞车的苦力 id：base 空闲就用 base，否则 base-2 / base-3 …
 * @param {string} base - 目录里的 CLI id。
 * @param {Set<string>} used - 已占用的苦力 id。
 */
export function uniqueId(base, used) {
  if (!used.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const next = `${base}-${n}`;
    if (!used.has(next)) return next;
  }
  return `${base}-${Date.now()}`;
}

/**
 * 把扫描结果转成可落盘的 YAML 文本（用户点了「添加」时写进 agents.d/）。
 * @param {object} cli - scanCliAgents 返回的 available 项。
 * @returns {string} YAML 全文。
 */
export function toYaml(cli) {
  const list = (name, items) => {
    if (!items || items.length === 0) return [];
    return [`${name}:`, ...items.map((v) => `  - ${JSON.stringify(String(v))}`)];
  };
  const lines = [
    `# 由 dsh-offload 设置页扫描本机 CLI 后生成（id=${cli.id}）。`,
    `# ${cli.experimental ? 'experimental：resume 语义未实测，跑通后删掉这行。' : '已实测。'}`,
    `id: ${cli.id}`,
    `displayName: ${JSON.stringify(String(cli.displayName))}`,
    `command: ${cli.command}`,
    ...list('spawnArgs', cli.spawnArgs),
    ...list('resumeArgs', cli.resumeArgs),
  ];
  if (cli.sessionIdPattern) lines.push(`sessionIdPattern: ${JSON.stringify(cli.sessionIdPattern)}`);
  if (cli.answerSelector) lines.push(`answerSelector: ${cli.answerSelector}`);
  lines.push('probeArgs:', '  - "--version"');
  if (cli.experimental) lines.push('experimental: true');
  return lines.join('\n') + '\n';
}

/** 连通性测试用的探针任务：极短、无副作用、答案可判别。 */
const CONNECTIVITY_TASK = 'Reply with exactly: ok';

/** 连通性测试默认超时（ms）。真跑一次模型，慢是正常的。 */
const CONNECTIVITY_TIMEOUT_MS = 90_000;

/**
 * 苦力连通性测试：真发一个最小任务，验证 CLI 能起来、能出答案。
 *
 * 与 probeCommand 的区别：probeCommand 只 `--version`（证明装了），
 * 这里要证明「能干活」——包括鉴权、模型可用、输出可解析。
 *
 * @param {object} def - 归一化后的苦力定义（含 command/spawnArgs/answerSelector）。
 * @param {object} [options]
 * @param {string} [options.cwd] - 工作目录。
 * @param {number} [options.timeoutMs] - 超时。
 * @param {object} [options.env] - 额外环境变量。
 * @returns {Promise<{ok: boolean, ms: number, answer?: string, error?: string, timedOut?: boolean}>}
 */
export function testConnectivity(def, options = {}) {
  const timeoutMs = options.timeoutMs ?? CONNECTIVITY_TIMEOUT_MS;
  const started = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve({ ...result, ms: Date.now() - started });
    };

    let child;
    try {
      child = spawn(def.command, def.spawnArgs ?? [], {
        cwd: options.cwd ?? process.cwd(),
        env: { ...process.env, ...(options.env ?? {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      finish({ ok: false, error: `spawn 失败: ${error.message}` });
      return;
    }

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch { /* 已退出 */ }
    }, timeoutMs);

    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.stdin?.on('error', () => { /* 子进程提前退出时 EPIPE，忽略 */ });

    child.on('error', (error) => {
      clearTimeout(timer);
      finish({ ok: false, error: `spawn 失败: ${error.message}` });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        finish({ ok: false, timedOut: true, error: `超时 ${Math.round(timeoutMs / 1000)}s 未返回` });
        return;
      }
      // 解析答案：优先 JSONL（按 answerSelector 找最后的 assistant 文本），退化到纯文本。
      const answer = extractConnectivityAnswer(stdout, def.answerSelector);
      if (code !== 0) {
        finish({
          ok: false,
          error: `exit ${code}: ${String(stderr || stdout).trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`,
        });
        return;
      }
      if (!answer) {
        finish({ ok: false, error: `进程正常退出但没解析出答案（输出 ${stdout.length} 字节）` });
        return;
      }
      finish({ ok: true, answer: answer.slice(0, 200) });
    });

    try {
      child.stdin?.end(CONNECTIVITY_TASK);
    } catch { /* 已关闭 */ }
  });
}

/**
 * 从 CLI 输出里取一段能判「它回了话」的答案。
 * 先试 JSONL（有 answerSelector 的语义），失败则整段纯文本当答案。
 * @param {string} stdout - 子进程 stdout。
 * @param {string} [answerSelector] - 事件名（如 agent_end / result）。
 * @returns {string} 答案文本；空串表示没东西。
 */
function extractConnectivityAnswer(stdout, answerSelector) {
  const raw = String(stdout).trim();
  if (!raw) return '';
  const texts = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }
    // 有 selector 就按它过滤；没有则收所有带 assistant 文本的事件。
    if (answerSelector && event.type !== answerSelector && event.kind !== answerSelector) continue;
    texts.push(...collectText(event));
  }
  if (texts.length > 0) return texts.join('\n').trim();
  // 无 JSONL：整段当纯文本（gemini/aider 这类 `-p` 直出）。
  const nonJson = raw.split('\n').filter((l) => !l.trim().startsWith('{')).join('\n').trim();
  return nonJson;
}

/** 递归收事件里的 text 字段（跳过 thinking）。 */
function collectText(node, out = [], inThinking = false) {
  if (node === null || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectText(item, out, inThinking);
    return out;
  }
  const kind = node.type ?? node.kind ?? '';
  const thinking = inThinking || /thinking|reasoning/i.test(String(kind));
  if (!thinking && typeof node.text === 'string' && node.text.trim()) out.push(node.text);
  for (const value of Object.values(node)) {
    if (value !== null && typeof value === 'object') collectText(value, out, thinking);
  }
  return out;
}
