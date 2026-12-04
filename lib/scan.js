/**
 * 本机 CLI agent 环境扫描：探测 PATH 上存在哪些主流 CLI，并给出可直接落盘的
 * 探机定义（spawn/resume 参数）。
 *
 * 设置页「+ 添加探机」的候选 = 本文件扫描结果。
 *
 * 实测状态标记：`experimental: false` 仅限本仓 README「resume 语义」表里标过的；
 * 其余一律 experimental=true（未实测就承认未实测）。
 *
 * @module dsh-warp-prism/scan
 */

import { execFile, spawn } from 'node:child_process';
import { taskInput } from './runner.js';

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
    modelArgs: ['--model', '{model}'],
    effortArgs: ['--thinking', '{effort}'],
    answerSelector: 'agent_end',
    experimental: false,
  },
  {
    id: 'claude',
    displayName: 'Claude Code',
    command: 'claude',
    spawnArgs: ['-p', '--output-format', 'stream-json', '--verbose'],
    resumeArgs: ['-p', '--output-format', 'stream-json', '--verbose', '--resume', '{session}'],
    modelArgs: ['--model', '{model}'],
    effortArgs: ['--effort', '{effort}'],
    // 仅连通性测试拼 --bare 跳 hooks/LSP/plugin（派遣全功能不用）。
    pureArgs: ['--bare'],
    sessionIdPattern: '"session_id"\\s*:\\s*"([^"]+)"',
    // stream-json 的 result 事件只有 result 字段无 text；答案在 assistant 事件的 text 块里。
    answerSelector: 'assistant',
    experimental: true,
  },
  {
    id: 'codex',
    displayName: 'Codex',
    command: 'codex',
    spawnArgs: ['exec', '--json', '-'],
    modelArgs: ['-m', '{model}'],
    resumeArgs: ['exec', 'resume', '{session}', '-'],
    sessionIdPattern: '"thread_id"\\s*:\\s*"([^"]+)"',
    // exec --json 无 thread_end 事件；答案在最后一个 item.completed 的 agent_message text 里。
    answerSelector: 'item.completed',
    experimental: true,
  },
  {
    id: 'kilo',
    displayName: 'Kilo',
    command: 'kilo',
    messageVia: 'argv',
    modelArgs: ['--model', '{model}'],
    effortArgs: ['--variant', '{effort}'],
    // 仅连通性测试拼 --pure 跳插件加载（派遣全功能不用）。
    pureArgs: ['--pure'],
    spawnArgs: ['run', '--format', 'json'],
    resumeArgs: ['run', '--format', 'json', '--session', '{session}'],
    // Kilo SDK 事件里是 sessionID（大写 D，run.ts 两处独立引用 part.sessionID/properties.sessionID）。
    sessionIdPattern: '"sessionID"\\s*:\\s*"([^"]+)"',
    // 实测事件表：step_start|text|step_finish；答案在 text 事件里。
    answerSelector: 'text',
    // kilo 答案出完进程不退：step_finish 一到即 kill 判 ok。
    doneSelectors: ['step_finish'],
    experimental: true,
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    command: 'opencode',
    messageVia: 'argv',
    modelArgs: ['--model', '{model}'],
    effortArgs: ['--variant', '{effort}'],
    pureArgs: ['--pure'],
    spawnArgs: ['run', '--format', 'json'],
    resumeArgs: ['run', '--format', 'json', '--session', '{session}'],
    sessionIdPattern: '"sessionID"\\s*:\\s*"([^"]+)"',
    answerSelector: 'agent_end',
    doneSelectors: ['step_finish'],
    experimental: true,
  },
  {
    id: 'pi',
    displayName: 'Pi',
    command: 'pi',
    // 折跃模式走 SDK 直调（lib/pi-sdk.js），不 spawn。以下 argv 仅连通性测试/塔台兜底用。
    sdk: true,
    // 内置探机：不可删/改名，且始终在 enabled 里（折跃初始默认探机）。
    builtin: true,
    modelArgs: ['--model', '{model}'],
    effortArgs: ['--thinking', '{effort}'],
    // 仅连通性测试拼两无跳插件/工具加载（派遣全功能不用）。pi 0.87 已无 --no-mcp。
    pureArgs: ['--no-tools', '--no-extensions'],
    spawnArgs: ['-p', '--mode', 'json'],
    resumeArgs: ['-p', '--mode', 'json', '--session', '{session}'],
    answerSelector: 'agent_end',
    // 已实测：SDK 首轮 + 续轮跑通（详见 README「探机适配状态」），不再标 experimental。
    experimental: false,
  },
  {
    id: 'gemini',
    displayName: 'Gemini CLI',
    command: 'gemini',
    modelArgs: ['-m', '{model}'],
    spawnArgs: ['-p'],
    messageVia: 'argv',
    resumeArgs: [],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'aider',
    displayName: 'Aider',
    command: 'aider',
    modelArgs: ['--model', '{model}'],
    spawnArgs: ['--message-file', '-'],
    resumeArgs: [],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'cursor-agent',
    displayName: 'Cursor Agent',
    command: 'cursor-agent',
    modelArgs: ['--model', '{model}'],
    spawnArgs: ['-p'],
    messageVia: 'argv',
    resumeArgs: ['--resume', '{session}', '-p'],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'copilot',
    displayName: 'GitHub Copilot CLI',
    command: 'copilot',
    modelArgs: ['--model', '{model}'],
    // -p 必须紧跟值（裸 -p 会吞掉后一个 flag）；-s 放前面只输出答案。
    spawnArgs: ['-s', '-p'],
    messageVia: 'argv',
    resumeArgs: ['--resume={session}', '-s', '-p'],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'qwen',
    displayName: 'Qwen Code',
    command: 'qwen',
    modelArgs: ['-m', '{model}'],
    spawnArgs: ['-p'],
    messageVia: 'argv',
    resumeArgs: ['--resume', '{session}', '-p'],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'amp',
    displayName: 'Amp',
    command: 'amp',
    // amp 没有 -p；执行模式是 -x <消息>（见 ampcode.com/docs/cli/execute-mode）。
    spawnArgs: ['-x'],
    messageVia: 'argv',
    resumeArgs: [],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'crush',
    displayName: 'Crush',
    command: 'crush',
    spawnArgs: ['run'],
    messageVia: 'argv',
    // run.go 实测：run 无 -p 旗；--session 续会话（id 提取未验证，续轮暂不触发）。
    resumeArgs: ['run', '--session', '{session}'],
    experimental: true,
  },
  {
    id: 'goose',
    displayName: 'Goose',
    command: 'goose',
    modelArgs: ['--model', '{model}'],
    spawnArgs: ['run', '-t'],
    // -t 必须带值（man goose-run）；任务走 argv 即 goose run -t "<任务>"。
    messageVia: 'argv',
    resumeArgs: [],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'prime-agent',
    displayName: 'Prime Agent',
    command: 'prime-agent',
    modelArgs: ['--model', '{model}'],
    // pi 同系列（--mode/--session-dir 同款），stdin 同 pi（README 已实测 pi）。
    spawnArgs: ['-p', '--mode', 'json'],
    resumeArgs: ['-p', '--mode', 'json', '--resume', '{session}'],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'cline',
    displayName: 'Cline',
    command: 'cline',
    modelArgs: ['--model', '{model}'],
    // 注意 -p 是 plan 模式不是 print；裸位置参数即非交互运行，纯文本输出走 fallback。
    spawnArgs: [],
    messageVia: 'argv',
    resumeArgs: ['--id', '{session}'],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'hermes',
    displayName: 'Hermes',
    command: 'hermes',
    modelArgs: ['-m', '{model}'],
    // -z 即脚本模式只吐最终文本；--resume 续会话（无 session 行输出续轮暂不触发）。
    spawnArgs: ['-z'],
    messageVia: 'argv',
    resumeArgs: ['--resume', '{session}', '-z'],
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'opencode2',
    displayName: 'OpenCode 2',
    command: 'opencode2',
    modelArgs: ['--model', '{model}'],
    spawnArgs: ['run', '--format', 'json'],
    messageVia: 'argv',
    resumeArgs: ['run', '--format', 'json', '--session', '{session}'],
    sessionIdPattern: '"sessionID"\\s*:\\s*"([^"]+)"',
    answerSelector: 'agent_end',
    experimental: true,
  },
  {
    id: 'grok',
    displayName: 'Grok',
    command: 'grok',
    modelArgs: ['--model', '{model}'],
    spawnArgs: ['-p'],
    messageVia: 'argv',
    resumeArgs: ['--resume', '{session}', '-p'],
    answerSelector: 'agent_end',
    experimental: true,
  },
  // —— 以下为 orca 适配但本插件尚未验证 headless 用法的占位 ——
  // headless:false：扫描照常列出，加得进；派遣/测试直接拒单（不起子进程不 hanging），标「待适配」。
  { id: 'codebuddy', displayName: 'CodeBuddy', command: 'codebuddy', headless: false, experimental: true },
  { id: 'openclaude', displayName: 'OpenClaude', command: 'openclaude', headless: false, experimental: true },
  { id: 'autohand', displayName: 'AutoHand', command: 'autohand', headless: false, experimental: true },
  { id: 'ante', displayName: 'Ante', command: 'ante', headless: false, experimental: true },
  { id: 'trae', displayName: 'Trae', command: 'traecli', headless: false, experimental: true },
  { id: 'mimo-code', displayName: 'Mimo', command: 'mimo', headless: false, experimental: true },
  { id: 'qoder', displayName: 'Qoder', command: 'qodercli', headless: false, experimental: true },
  { id: 'qoder-cn', displayName: 'Qoder CN', command: 'qoderclicn', headless: false, experimental: true },
  { id: 'antigravity', displayName: 'Antigravity', command: 'agy', headless: false, experimental: true },
  { id: 'kiro', displayName: 'Kiro', command: 'kiro-cli', headless: false, experimental: true },
  { id: 'aug', displayName: 'Augment', command: 'auggie', headless: false, experimental: true },
  { id: 'freebuff', displayName: 'FreeBuff', command: 'freebuff', headless: false, experimental: true },
  { id: 'codebuff', displayName: 'CodeBuff', command: 'codebuff', headless: false, experimental: true },
  { id: 'command-code', displayName: 'CommandCode', command: 'command-code', headless: false, experimental: true },
  { id: 'continue', displayName: 'Continue', command: 'cn', headless: false, experimental: true },
  { id: 'droid', displayName: 'Droid', command: 'droid', headless: false, experimental: true },
  { id: 'kimi', displayName: 'Kimi', command: 'kimi', headless: false, experimental: true },
  { id: 'mistral-vibe', displayName: 'Mistral Vibe', command: 'vibe', headless: false, experimental: true },
  { id: 'rovo', displayName: 'Rovo', command: 'acli', headless: false, experimental: true },
  { id: 'openclaw', displayName: 'OpenClaw', command: 'openclaw', headless: false, experimental: true },
  { id: 'muse', displayName: 'Muse', command: 'muse', headless: false, experimental: true },
  { id: 'dsh', displayName: 'DSH', command: 'dsh-tui', headless: false, experimental: true },
  { id: 'zcode', displayName: 'ZCode', command: 'zcode', headless: false, experimental: true },
  { id: 'jcode', displayName: 'JCode', command: 'jcode', headless: false, experimental: true },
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
 * 同一 CLI 可重复添加（多个 omp 探机各走独立会话），所以不排除已存在的 id；
 * 调用方可传 `usedIds` 让结果带上 `suggestedId`（omp / omp-2 / omp-3…）。
 * @param {object} [options]
 * @param {string[]} [options.usedIds] - 现有探机 id（用于生成不撞车的建议 id）。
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
        sdk: c.sdk === true,
        messageVia: c.messageVia,
        modelArgs: c.modelArgs,
        effortArgs: c.effortArgs,
        pureArgs: c.pureArgs,
        spawnArgs: c.spawnArgs,
        resumeArgs: c.resumeArgs,
        sessionIdPattern: c.sessionIdPattern,
        answerSelector: c.answerSelector,
        doneSelectors: c.doneSelectors,
      });
    } else {
      missing.push(c.command);
    }
  });
  return { available, missing };
}

/**
 * 生成不撞车的探机 id：base 空闲就用 base，否则 base-2 / base-3 …
 * @param {string} base - 目录里的 CLI id。
 * @param {Set<string>} used - 已占用的探机 id。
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
    `# 由 dsh-warp-prism 设置页扫描本机 CLI 后生成（id=${cli.id}）。`,
    `# ${cli.experimental ? 'experimental：resume 语义未实测，跑通后删掉这行。' : '已实测。'}`,
    `id: ${cli.id}`,
    `displayName: ${JSON.stringify(String(cli.displayName))}`,
    `command: ${cli.command}`,
    ...list('spawnArgs', cli.spawnArgs),
    ...list('resumeArgs', cli.resumeArgs),
    ...list('modelArgs', cli.modelArgs),
    ...list('effortArgs', cli.effortArgs),
    ...list('pureArgs', cli.pureArgs),
    ...list('doneSelectors', cli.doneSelectors),
  ];
  if (cli.sessionIdPattern) lines.push(`sessionIdPattern: ${JSON.stringify(cli.sessionIdPattern)}`);
  if (cli.answerSelector) lines.push(`answerSelector: ${cli.answerSelector}`);
  if (cli.messageVia === 'argv') lines.push('messageVia: argv');
  if (cli.headless === false) lines.push('headless: false');
  if (cli.sdk === true) lines.push('sdk: true');
  if (cli.builtin === true) lines.push('builtin: true');
  lines.push('probeArgs:', '  - "--version"');
  if (cli.experimental) lines.push('experimental: true');
  return lines.join('\n') + '\n';
}

/**
 * 改 YAML 里的 displayName（重命名探机）。
 * 已有该行就替换，否则插在 id 行后；其余字段原样保留。
 * @param {string} text - YAML 全文。
 * @param {string} displayName - 新名称。
 * @returns {string} 新全文。
 */
export function withDisplayName(text, displayName) {
  const line = `displayName: ${JSON.stringify(String(displayName))}`;
  const existing = /^[ \t]*displayName[ \t]*:.*$/m;
  if (existing.test(text)) return text.replace(existing, line);
  const idLine = text.match(/^[ \t]*id[ \t]*:.*$/m);
  if (!idLine) return `${line}\n${text}`;
  return text.replace(idLine[0], `${idLine[0]}\n${line}`);
}

/**
 * 摘掉 YAML 的 experimental 行（spawn 已实测）。resume 语义仍以 README 表为准。
 * @param {string} text - YAML 全文。
 * @returns {{text: string, changed: boolean}} 去掉 experimental 行后的文本。
 */
export function dropExperimental(text) {
  const lines = String(text).split('\n');
  const kept = lines.filter((l) => !/^[ \t]*experimental[ \t]*:/.test(l));
  return { text: kept.join('\n'), changed: kept.length !== lines.length };
}

/** 连通性测试用的探针任务：极短、无副作用、答案可判别。 */
const CONNECTIVITY_TASK = 'Reply with exactly: ok';

/** 连通性测试默认超时（ms）。kilo 这类 CLI hang 住零输出时 90s 太久，30s 足够判死。 */
const CONNECTIVITY_TIMEOUT_MS = 30_000;

/**
 * 探机连通性测试：真发一个最小任务，验证 CLI 能起来、能出答案。
 *
 * 与 probeCommand 的区别：probeCommand 只 `--version`（证明装了），
 * 这里要证明「能干活」——包括鉴权、模型可用、输出可解析。
 *
 * @param {object} def - 归一化后的探机定义（含 command/spawnArgs/answerSelector）。
 * @param {object} [options]
 * @param {string} [options.cwd] - 工作目录。
 * @param {number} [options.timeoutMs] - 超时。
 * @param {object} [options.env] - 额外环境变量。
 * @returns {Promise<{ok: boolean, ms: number, answer?: string, error?: string, timedOut?: boolean}>}
 */
export function testConnectivity(def, options = {}) {
  // headless:false（orca 名单占位）：不起子进程直接失败，TUI  binary 交互会 hanging。
  if (def.headless === false) {
    return Promise.resolve({ ok: false, ms: 0, error: `尚未适配 headless 用法（orca 名单占位，待适配）：${def.id}` });
  }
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

    // 任务投递与派遣一致：argv 系 CLI 任务放位置参数，stdin 系走 stdin；model/effort 同 dispatch 拼法。
    // 另拼 pureArgs（仅测试加速，派遣不用，保证全功能）。
    const model = typeof options.model === 'string' && options.model.trim() !== '' ? options.model.trim() : null;
    const modelArgs = model === null ? [] : (def.modelArgs ?? []).map((a) => a.replaceAll('{model}', model));
    const effort = typeof options.effort === 'string' && options.effort.trim() !== '' ? options.effort.trim() : null;
    const effortArgs = effort === null ? [] : (def.effortArgs ?? []).map((a) => a.replaceAll('{effort}', effort));
    const { args: taskArgs, stdinText } = taskInput(def, [...(def.spawnArgs ?? []), ...modelArgs, ...effortArgs, ...(def.pureArgs ?? [])], CONNECTIVITY_TASK);
    let child;
    try {
      child = spawn(def.command, taskArgs, {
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

    // 静默判赢：已有答案且 3s 无新输出即判 ok（kilo 这类答案出完不退的兜底）。
    let quietTimer = null;
    const armQuiet = () => {
      clearTimeout(quietTimer);
      quietTimer = setTimeout(() => {
        if (settled) return;
        const answer = extractConnectivityAnswer(stdout, def.answerSelector);
        if (answer) {
          clearTimeout(timer);
          try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
          finish({ ok: true, answer: answer.slice(0, 200) });
        }
      }, 3000);
    };
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
      armQuiet();
      // 结束事件一到即判 ok（kilo 答案出完进程不退不能干等 close）。
      if ((def.doneSelectors ?? []).length > 0 && !settled) {
        const hit = String(chunk).split('\n').some((line) => {
          const t = line.trim();
          if (!t.startsWith('{')) return false;
          try {
            const ev = JSON.parse(t);
            return (def.doneSelectors ?? []).includes(ev.type) || (def.doneSelectors ?? []).includes(ev.kind);
          } catch { return false; }
        });
        if (hit) {
          clearTimeout(timer);
          clearTimeout(quietTimer);
          try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
          const answer = extractConnectivityAnswer(stdout, def.answerSelector);
          if (answer) finish({ ok: true, answer: answer.slice(0, 200) });
          else finish({ ok: false, error: '收到结束事件但没解析出答案' });
        }
      }
    });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.stdin?.on('error', () => { /* 子进程提前退出时 EPIPE，忽略 */ });

    child.on('error', (error) => {
      clearTimeout(timer);
      clearTimeout(quietTimer);
      finish({ ok: false, error: `spawn 失败: ${error.message}` });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      clearTimeout(quietTimer);
      if (timedOut) {
        const hint = stdout.length === 0 && stderr.length === 0
          ? '（零输出：CLI 起来了但第一个 step 就不往下走，大概率卡在鉴权/权限确认/本地服务，先去它家 TUI 跑通再说）'
          : `（已吐 ${stdout.length} 字节 stdout+${stderr.length} 字节 stderr 仍没退出，见 health.json 全文）`;
        finish({ ok: false, timedOut: true, raw: [stdout, stderr && ('---stderr---\n' + stderr)].filter(Boolean).join('\n').slice(0, 8192), error: `超时 ${Math.round(timeoutMs / 1000)}s 未返回${hint}` });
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
        // 首行 + 事件类型：下次一眼区分环境/适配问题（如 kilo 空任务退 0 的用法提示），
        // 且直接暴露该 CLI 的事件词汇表，改 answerSelector 不用再猜。
        const firstLine = stdout.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
        const types = collectEventTypes(stdout).slice(0, 12).join('|') || '无';
        finish({ ok: false, error: `进程正常退出但没解析出答案（输出 ${stdout.length} 字节，首行：${firstLine.slice(0, 160)}；事件类型：${types}）` });
        return;
      }
      finish({ ok: true, answer: answer.slice(0, 200) });
    });

    try {
      child.stdin?.end(stdinText);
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

/**
 * 收 JSONL 里出现过的所有事件 type（去重保序），供无答案报错时暴露该 CLI 的事件词汇表。
 * @param {string} stdout - 子进程 stdout。
 * @returns {string[]} 事件 type 列表。
 */
function collectEventTypes(stdout) {
  const types = [];
  for (const line of String(stdout).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const event = JSON.parse(trimmed);
      if (typeof event.type === 'string' && event.type && !types.includes(event.type)) {
        types.push(event.type);
      }
    } catch {
      // 非 JSON 行跳过。
    }
  }
  return types;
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
