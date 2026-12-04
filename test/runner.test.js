/**
 * runner.js 单元测试：会话 id 提取、答案提取、派遣。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { dispatch, ensureWarpMcp, extractAnswer, extractSessionId, taskInput } from '../lib/runner.js';

const SESSION_LINE = '{"type":"session","version":3,"id":"01a2308f-abc","timestamp":"2026-12-01T07:44:13.816Z","cwd":"/tmp"}';
const AGENT_END = (text) => JSON.stringify({
  type: 'agent_end',
  messages: [{ role: 'assistant', content: [{ type: 'text', text }] }],
});
const DEFAULT_PATTERN = '"type"\\s*:\\s*"session"[^\\n]*?"id"\\s*:\\s*"([^"]+)"';

describe('extractSessionId', () => {
  it('从 session 行提取 id', () => {
    assert.equal(extractSessionId(`${SESSION_LINE}\n{"type":"agent_start"}`, DEFAULT_PATTERN), '01a2308f-abc');
  });

  it('无匹配回 undefined', () => {
    assert.equal(extractSessionId('no json here', DEFAULT_PATTERN), undefined);
  });

  it('非法正则回 undefined（不抛）', () => {
    assert.equal(extractSessionId(SESSION_LINE, '(['), undefined);
  });
});

describe('extractAnswer', () => {
  it('取最后一个 agent_end 的 assistant 文本', () => {
    const stdout = [SESSION_LINE, AGENT_END('first'), 'some banner noise', AGENT_END('second')].join('\n');
    assert.equal(extractAnswer(stdout, 'agent_end'), 'second');
  });

  it('跳过 thinking 块只取 text', () => {
    const stdout = JSON.stringify({
      type: 'agent_end',
      messages: [{ role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'done' }] }],
    });
    assert.equal(extractAnswer(stdout, 'agent_end'), 'done');
  });

  it('无事件回空串', () => {
    assert.equal(extractAnswer('{"type":"session"}', 'agent_end'), '');
  });

  it('非 JSON 行跳过', () => {
    assert.equal(extractAnswer('banner\n' + AGENT_END('ok'), 'agent_end'), 'ok');
  });
});

describe('dispatch', () => {
  it('用 argv[0]=true 的假 CLI 跑通（无 session 行 → probeSession undefined）', async () => {
    const outcome = await dispatch(
      {
        id: 'fake', command: 'true', spawnArgs: [], resumeArgs: [],
        sessionIdPattern: DEFAULT_PATTERN, answerSelector: 'agent_end', env: {},
      },
      { task: 'hi', cwd: '/tmp', maxTimeMs: 5000 },
    );
    assert.equal(outcome.exitCode, 0);
    assert.equal(outcome.answer, '');
    assert.equal(outcome.probeSession, undefined);
  });

  it('abort 杀子进程：cancelled=true 且已吐 session 照提（不断联）', async () => {
    const outcome = await dispatch(
      {
        id: 'fake', command: process.execPath,
        spawnArgs: ['-e', `console.log('${SESSION_LINE}');setTimeout(()=>{},30000)`, '--'],
        resumeArgs: [], messageVia: 'argv',
        sessionIdPattern: DEFAULT_PATTERN, answerSelector: 'agent_end', env: {},
      },
      { task: 'hi', cwd: '/tmp', maxTimeMs: 30000, signal: AbortSignal.timeout(800) },
    );
    assert.equal(outcome.cancelled, true);
    assert.equal(outcome.probeSession, '01a2308f-abc');
  });

  it('spawn 失败（命令不存在）返回非零诊断不抛', async () => {
    const outcome = await dispatch(
      {
        id: 'fake', command: '/nonexistent-binary-xyz', spawnArgs: [], resumeArgs: [],
        sessionIdPattern: DEFAULT_PATTERN, answerSelector: 'agent_end', env: {},
      },
      { task: 'hi', cwd: '/tmp', maxTimeMs: 5000 },
    );
    assert.equal(outcome.spawnError ?? outcome.exitCode !== 0, true);
  });
});

describe('pi-sdk', () => {
  it('模块可加载：dispatchPi/dropPiSession 导出存在', async () => {
    const m = await import('../lib/pi-sdk.js');
    assert.equal(typeof m.dispatchPi, 'function');
    assert.equal(typeof m.dropPiSession, 'function');
  });

  it('dispatchPi 签名：单 opts 对象，dropPiSession 不存在的 key 不抛', async () => {
    const m = await import('../lib/pi-sdk.js');
    assert.equal(m.dispatchPi.length, 1);
    m.dropPiSession('/tmp', 'no-such-session');
  });
});

describe('taskInput', () => {
  it('缺省走 stdin（omp/pi 系）', () => {
    assert.deepEqual(taskInput({ messageVia: 'stdin' }, ['-p'], 'hi'), { args: ['-p'], stdinText: 'hi' });
  });
  it('argv 系任务追加为位置参数且 stdin 置空（kilo 系）', () => {
    assert.deepEqual(
      taskInput({ messageVia: 'argv' }, ['run', '--format', 'json'], 'hi'),
      { args: ['run', '--format', 'json', 'hi'], stdinText: '' },
    );
  });
});

describe('model 透传', () => {
  it('有 modelArgs：拼进 argv（首轮 + 续轮都拼）', async () => {
    const outcome = await dispatch(
      {
        id: 'fake', command: process.execPath, spawnArgs: ['-e', 'console.log(JSON.stringify({type:"agent_end",text:process.argv.slice(1).join(" ")}))', '--'],
        resumeArgs: [], modelArgs: ['--model', '{model}'], messageVia: 'argv',
        sessionIdPattern: DEFAULT_PATTERN, answerSelector: 'agent_end', env: {},
      },
      { task: 'hi', cwd: '/tmp', maxTimeMs: 5000, model: 'foo/bar' },
    );
    assert.equal(outcome.exitCode, 0);
    assert.match(outcome.answer, /--model foo\/bar/);
  });
  it('无 modelArgs 传 model：拒单并报清楚', async () => {
    const outcome = await dispatch(
      {
        id: 'x', command: 'no-such-cmd-xyz', spawnArgs: [], resumeArgs: [],
        sessionIdPattern: DEFAULT_PATTERN, answerSelector: 'agent_end', env: {},
      },
      { task: 'hi', cwd: '/tmp', maxTimeMs: 5000, model: 'foo/bar' },
    );
    assert.equal(outcome.spawnError, true);
    assert.match(outcome.stderrTail, /不支持折跃模型/);
  });
});

describe('headless 守卫', () => {
  it('dispatch：headless:false 直接拒单不起子进程', async () => {
    const outcome = await dispatch(
      { id: 'x', command: 'no-such-cmd-xyz', spawnArgs: [], resumeArgs: [], headless: false },
      { task: 'hi', cwd: '/tmp', maxTimeMs: 5000 },
    );
    assert.equal(outcome.spawnError, true);
    assert.match(outcome.stderrTail, /尚未适配/);
  });
});

describe('ensureWarpMcp', () => {
  it('写入 .omp/mcp.json（幂等，已有不动）', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { readFileSync, existsSync } = await import('node:fs');
    const dir = mkdtempSync(join(tmpdir(), 'warp-mcp-'));
    assert.equal(ensureWarpMcp(dir, '/x/mcp-server.js', '/s'), true);
    const doc = JSON.parse(readFileSync(join(dir, '.omp', 'mcp.json'), 'utf8'));
    assert.deepEqual(doc.mcpServers.warp, { command: 'node', args: ['/x/mcp-server.js', '--state-dir', '/s'] });
    assert.equal(ensureWarpMcp(dir, '/x/mcp-server.js', '/s'), false);
  });

  it('保留用户自有 server 只增 warp', async () => {
    const { mkdtempSync, writeFileSync, mkdirSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'warp-mcp-'));
    mkdirSync(join(dir, '.omp'), { recursive: true });
    writeFileSync(join(dir, '.omp', 'mcp.json'), JSON.stringify({ mcpServers: { mine: { command: 'x' } } }), 'utf8');
    assert.equal(ensureWarpMcp(dir, '/x/mcp-server.js', '/s'), true);
    const doc = JSON.parse(readFileSync(join(dir, '.omp', 'mcp.json'), 'utf8'));
    assert.deepEqual(doc.mcpServers.mine, { command: 'x' });
    assert.ok(doc.mcpServers.warp);
  });

  it('同时写 .omp/.gitignore 挡住 mcp.json（已有内容不覆盖）', async () => {
    const { mkdtempSync, writeFileSync, mkdirSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'warp-mcp-'));
    mkdirSync(join(dir, '.omp'), { recursive: true });
    writeFileSync(join(dir, '.omp', '.gitignore'), 'cache/', 'utf8');
    ensureWarpMcp(dir, '/x/mcp-server.js', '/s');
    const text = readFileSync(join(dir, '.omp', '.gitignore'), 'utf8');
    assert.match(text, /^cache\/$/m, '用户已有规则保留');
    assert.match(text, /^mcp\.json$/m, 'mcp.json 进 ignore');
    ensureWarpMcp(dir, '/x/mcp-server.js', '/s');
    assert.equal(readFileSync(join(dir, '.omp', '.gitignore'), 'utf8'), text, '重复注入不重复追加');
  });
});
