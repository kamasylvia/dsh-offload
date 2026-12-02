import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scanCliAgents, probeCommand, toYaml, CLI_CATALOG, testConnectivity, uniqueId, dropExperimental } from '../lib/scan.js';
import { parseSimpleYaml, validateForemanDef } from '../lib/foremen.js';

describe('probeCommand', () => {
  it('存在的命令 → ok=true 且有版本行', async () => {
    const r = await probeCommand(process.execPath, ['--version']);
    assert.equal(r.ok, true);
    assert.ok(r.version.length > 0);
  });

  it('不存在的命令 → ok=false 不抛', async () => {
    const r = await probeCommand('definitely-not-a-real-cli-xyz', ['--version']);
    assert.equal(r.ok, false);
    assert.equal(r.version, '');
  });
});

describe('scanCliAgents', () => {
  it('扫描本机：只返回实际存在的 CLI，missing 列出其余', async () => {
    const { available, missing } = await scanCliAgents();
    assert.ok(Array.isArray(available));
    assert.ok(Array.isArray(missing));
    // available + missing 覆盖全部候选（除排除项）
    assert.equal(available.length + missing.length, CLI_CATALOG.length);
    for (const a of available) {
      assert.ok(a.id && a.command, 'available 项须有 id 与 command');
      assert.equal(typeof a.experimental, 'boolean');
    }
  });

  it('excludeIds 把已在配置里的 CLI 排除掉', async () => {
    const all = await scanCliAgents();
    if (all.available.length === 0) return; // 无任何 CLI 的机器跳过
    const first = all.available[0].id;
    const filtered = await scanCliAgents({ excludeIds: [first] });
    assert.ok(!filtered.available.some((c) => c.id === first));
  });

  it('usedIds 生成不撞车的 suggestedId（同一 CLI 可重复添加）', async () => {
    const all = await scanCliAgents();
    if (all.available.length === 0) return;
    const first = all.available[0].id;
    // 未占用 → suggestedId 等于 base
    assert.equal(all.available[0].suggestedId, first);
    // 已占用 → 后缀递增，且 CLI 本身仍留在候选里（重复添加的前提）
    const again = await scanCliAgents({ usedIds: [first] });
    const same = again.available.find((c) => c.id === first);
    assert.ok(same, '已占用的 CLI 不应从候选中消失');
    assert.equal(same.suggestedId, `${first}-2`);
  });
});

describe('uniqueId', () => {
  it('空闲直接用 base，占用则递增', () => {
    assert.equal(uniqueId('omp', new Set()), 'omp');
    assert.equal(uniqueId('omp', new Set(['omp'])), 'omp-2');
    assert.equal(uniqueId('omp', new Set(['omp', 'omp-2'])), 'omp-3');
  });
});

describe('CLI_CATALOG 适配审计（2026-12-02 实测/源码核对）', () => {
  const byId = Object.fromEntries(CLI_CATALOG.map((c) => [c.id, c]));
  it('argv 系：任务必须走位置参数（stdin 会被忽略或报错）', () => {
    for (const id of ['kilo', 'opencode', 'gemini', 'qwen', 'cursor-agent', 'copilot', 'amp', 'crush', 'goose']) {
      assert.equal(byId[id].messageVia, 'argv', `${id} 必须 messageVia: argv`);
    }
    // -p 必须紧跟值：copilot 的 -s 只能放 -p 前面否则被当 prompt 吞掉。
    assert.deepEqual(byId.copilot.spawnArgs, ['-s', '-p']);
  });
  it('codex：resume 必须带 - 否则续轮任务丢失；--json 无 thread_end 事件', () => {
    assert.ok(byId.codex.resumeArgs.includes('-'), 'resume 必须显式 - 读 stdin');
    assert.equal(byId.codex.answerSelector, 'item.completed');
  });
  it('claude：答案在 assistant 事件不在 result 事件', () => {
    assert.equal(byId.claude.answerSelector, 'assistant');
  });
  it('kilo：实测事件表 step_start|text|step_finish，答案在 text 事件', () => {
    assert.equal(byId.kilo.answerSelector, 'text');
  });
  it('crush/amp：run 系无 -p 旗（源码/文档核对）', () => {
    assert.deepEqual(byId.crush.spawnArgs, ['run']);
    assert.deepEqual(byId.amp.spawnArgs, ['-x']);
  });
  it('modelArgs：amp/crush 不支持透传模型，其余 17 个可用项都要有', () => {
    for (const [id, want] of [
      ['omp', ['--model', '{model}']], ['claude', ['--model', '{model}']],
      ['codex', ['-m', '{model}']], ['kilo', ['--model', '{model}']],
      ['opencode', ['--model', '{model}']], ['pi', ['--model', '{model}']],
      ['gemini', ['-m', '{model}']], ['aider', ['--model', '{model}']],
      ['cursor-agent', ['--model', '{model}']], ['copilot', ['--model', '{model}']],
      ['qwen', ['-m', '{model}']], ['goose', ['--model', '{model}']],
      ['prime-agent', ['--model', '{model}']], ['cline', ['--model', '{model}']],
      ['hermes', ['-m', '{model}']], ['opencode2', ['--model', '{model}']],
      ['grok', ['--model', '{model}']],
    ]) {
      assert.deepEqual(byId[id].modelArgs, want, `${id} 缺 modelArgs`);
    }
    assert.equal(byId.amp.modelArgs, undefined, 'amp 无 -p 系旗不支持透传');
    assert.equal(byId.crush.modelArgs, undefined, 'crush run 系无 model 旗不支持透传');
  });
  it('orca 名单全覆盖：新增 5 可用 + 24 占位（devin/claude-agent-teams 除外）', () => {
    for (const id of ['prime-agent', 'cline', 'hermes', 'opencode2', 'grok']) {
      assert.ok(byId[id] && byId[id].headless !== false, `${id} 应为可用条目`);
    }
    for (const id of ['codebuddy', 'openclaude', 'autohand', 'ante', 'trae', 'mimo-code',
      'qoder', 'qoder-cn', 'antigravity', 'kiro', 'aug', 'freebuff', 'codebuff',
      'command-code', 'continue', 'droid', 'kimi', 'mistral-vibe', 'rovo', 'openclaw',
      'muse', 'dsh', 'zcode', 'jcode']) {
      assert.ok(byId[id], `缺 orca 名单：${id}`);
      assert.equal(byId[id].headless, false, `${id} 未验证 headless 必须占位`);
      assert.equal(byId[id].experimental, true);
    }
    // 占位项 YAML 写盘读回应保留 headless:false。
    const text = toYaml({ ...byId.trae, version: '1.0' });
    assert.match(text, /headless: false/);
    const def = validateForemanDef(parseSimpleYaml(text, 't.yml'), 't.yml', text);
    assert.equal(def.headless, false);
    assert.deepEqual(def.spawnArgs, []);
  });
});

describe('toYaml', () => {
  it('生成的 YAML 能被现有解析器读回并校验通过', () => {
    const cli = {
      id: 'demo-cli',
      displayName: 'Demo CLI',
      command: 'demo',
      version: '1.0.0',
      experimental: true,
      spawnArgs: ['-p', '--json'],
      resumeArgs: ['-p', '--json', '--session', '{session}'],
      sessionIdPattern: '"session"\\s*:\\s*"([^"]+)"',
      answerSelector: 'agent_end',
    };
    const text = toYaml(cli);
    const parsed = parseSimpleYaml(text, 'demo.yml');
    assert.equal(parsed.id, 'demo-cli');
    assert.equal(parsed.command, 'demo');
    assert.deepEqual(parsed.spawnArgs, ['-p', '--json']);
    assert.deepEqual(parsed.resumeArgs, ['-p', '--json', '--session', '{session}']);
    assert.equal(parsed.experimental, true);
    const def = validateForemanDef(parsed, 'demo.yml', text);
    assert.equal(def.id, 'demo-cli');
    assert.equal(def.experimental, true);
  });

  it('dropExperimental 只删 experimental 行', () => {
    const { text, changed } = dropExperimental('id: k\ncommand: k\nexperimental: true\nanswerSelector: text\n');
    assert.equal(changed, true);
    assert.match(text, /answerSelector/);
    assert.doesNotMatch(text, /experimental/);
    assert.equal(dropExperimental('id: k\ncommand: k\n').changed, false);
  });

  it('无 resumeArgs 时不写该键（解析器回空数组）', () => {
    const text = toYaml({
      id: 'x', displayName: 'X', command: 'x', experimental: false,
      spawnArgs: ['-p'], resumeArgs: [], answerSelector: 'agent_end',
    });
    const parsed = parseSimpleYaml(text, 'x.yml');
    assert.equal(parsed.resumeArgs, undefined);
    const def = validateForemanDef(parsed, 'x.yml', text);
    assert.deepEqual(def.resumeArgs, []);
  });

  it('messageVia argv 写盘读回（kilo 系位置参数）', () => {
    const text = toYaml({
      id: 'k', displayName: 'K', command: 'k', experimental: true, messageVia: 'argv',
      spawnArgs: ['run'], resumeArgs: [], answerSelector: 'agent_end',
    });
    assert.match(text, /messageVia: argv/);
    const def = validateForemanDef(parseSimpleYaml(text, 'k.yml'), 'k.yml', text);
    assert.equal(def.messageVia, 'argv');
  });
});

describe('testConnectivity', () => {
  // 用 node 自身当假 CLI：读 stdin、吐一行 JSONL 模拟 agent_end。
  const fakeCli = (script) => ({ command: process.execPath, spawnArgs: ['-e', script] });

  it('headless:false 直接失败不起子进程', async () => {
    const r = await testConnectivity({ id: 'x', command: 'no-such-cmd-xyz', headless: false }, { timeoutMs: 5000 });
    assert.equal(r.ok, false);
    assert.match(r.error, /尚未适配/);
  });

  it('正常返回 → ok=true 且解析出答案', async () => {
    const def = fakeCli('process.stdin.on("data",()=>{});process.stdin.on("end",()=>console.log(JSON.stringify({type:"agent_end",text:"hello"})))');
    const r = await testConnectivity(def, { timeoutMs: 10000 });
    assert.equal(r.ok, true);
    assert.match(r.answer, /hello/);
    assert.equal(r.timedOut, undefined);
  });

  it('messageVia argv：任务走位置参数（kilo 系）', async () => {
    const def = {
      command: process.execPath,
      spawnArgs: ['-e', 'console.log(JSON.stringify({type:"agent_end",text:process.argv.slice(1).join(" ")}))'],
      messageVia: 'argv',
    };
    const r = await testConnectivity(def, { timeoutMs: 10000 });
    assert.equal(r.ok, true);
    assert.match(r.answer, /Reply with exactly: ok/);
  });

  it('model 透传：拼进 argv 一起发（与 dispatch 同形状）', async () => {
    const def = {
      command: process.execPath,
      spawnArgs: ['-e', 'console.log(JSON.stringify({type:"agent_end",text:process.argv.slice(1).join(" ")}))', '--'],
      messageVia: 'argv',
      modelArgs: ['--model', '{model}'],
    };
    const r = await testConnectivity(def, { model: 'foo/bar', timeoutMs: 10000 });
    assert.equal(r.ok, true);
    assert.match(r.answer, /--model foo\/bar/);
  });
  it('非零退出 → ok=false 并带 exit code', async () => {
    const def = fakeCli('console.error("boom");process.exit(3)');
    const r = await testConnectivity(def, { timeoutMs: 10000 });
    assert.equal(r.ok, false);
    assert.match(r.error, /exit 3/);
  });

  it('命令不存在 → ok=false 不抛（spawn 错误被捕获）', async () => {
    const r = await testConnectivity({ command: 'no-such-cli-xyz', spawnArgs: [] }, { timeoutMs: 5000 });
    assert.equal(r.ok, false);
    assert.match(r.error, /spawn 失败/);
  });

  it('超时 → ok=false 且 timedOut=true', async () => {
    const def = fakeCli('setInterval(()=>{},1000)');
    const r = await testConnectivity(def, { timeoutMs: 700 });
    assert.equal(r.ok, false);
    assert.equal(r.timedOut, true);
    assert.match(r.error, /零输出/);
    assert.equal(r.raw, '');
  });
  it('正常退出但无答案 → ok=false（不能把"没说话"当连通）', async () => {
    const def = fakeCli('process.exit(0)');
    const r = await testConnectivity(def, { timeoutMs: 10000 });
    assert.equal(r.ok, false);
    assert.match(r.error, /没解析出答案/);
  });

  it('无答案报错附事件类型（改 answerSelector 不用猜）', async () => {
    const def = fakeCli('console.log(JSON.stringify({type:"step_start",part:{}}));console.log(JSON.stringify({type:"step_done",part:{}}))');
    const r = await testConnectivity(def, { timeoutMs: 10000 });
    assert.equal(r.ok, false);
    assert.match(r.error, /事件类型：step_start\|step_done/);
  });

  it('纯文本输出（非 JSONL CLI）也能识别为连通', async () => {
    const def = fakeCli('process.stdout.write("ok\\n")');
    const r = await testConnectivity(def, { timeoutMs: 10000 });
    assert.equal(r.ok, true);
    assert.match(r.answer, /ok/);
  });
});
