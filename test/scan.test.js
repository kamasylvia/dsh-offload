import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scanCliAgents, probeCommand, toYaml, CLI_CATALOG, testConnectivity, uniqueId } from '../lib/scan.js';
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
});

describe('testConnectivity', () => {
  // 用 node 自身当假 CLI：读 stdin、吐一行 JSONL 模拟 agent_end。
  const fakeCli = (script) => ({ command: process.execPath, spawnArgs: ['-e', script] });

  it('正常返回 → ok=true 且解析出答案', async () => {
    const def = fakeCli('process.stdin.on("data",()=>{});process.stdin.on("end",()=>console.log(JSON.stringify({type:"agent_end",text:"hello"})))');
    const r = await testConnectivity(def, { timeoutMs: 10000 });
    assert.equal(r.ok, true);
    assert.match(r.answer, /hello/);
    assert.equal(r.timedOut, undefined);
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
  });

  it('正常退出但无答案 → ok=false（不能把"没说话"当连通）', async () => {
    const def = fakeCli('process.exit(0)');
    const r = await testConnectivity(def, { timeoutMs: 10000 });
    assert.equal(r.ok, false);
    assert.match(r.error, /没解析出答案/);
  });

  it('纯文本输出（非 JSONL CLI）也能识别为连通', async () => {
    const def = fakeCli('process.stdout.write("ok\\n")');
    const r = await testConnectivity(def, { timeoutMs: 10000 });
    assert.equal(r.ok, true);
    assert.match(r.answer, /ok/);
  });
});
