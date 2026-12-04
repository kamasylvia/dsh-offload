/**
 * 原生设置页契约：Config descriptor 形状 + 行/文件合并 + 写回回环。
 * descriptor 与真 schemastery 做结构对拍（字段→类型一致即过）。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Config, mergeConfig } from '../lib/index.js';
import { buildRefs, resolveConfig } from '../lib/schema.js';
import { readConfig } from '../lib/store.js';

const ROW_DEFAULTS = { mode: 'relay', orchestratorStyle: 'independent', enabled: ['pi', 'omp'], stateDir: '', maxTime: '2h' };

describe('Config schema', () => {
  it('字段齐全，DSH 原生表单可渲染', () => {
    const shape = Config.toJSON();
    const fields = Object.keys(shape.refs[shape.uid].dict);
    for (const f of ['mode', 'orchestratorStyle', 'enabled', 'stateDir', 'maxTime']) {
      assert.ok(fields.includes(f), `缺字段: ${f}`);
    }
    // 已移除的调参项不得复活（并发数固定串行，广播已删）。
    assert.ok(!fields.includes('maxConcurrency'), 'maxConcurrency 应已移除');
    assert.ok(!fields.includes('broadcast'), 'broadcast 应已移除');
  });

  it('缺省行配置校验通过', () => {
    const v = Config({});
    assert.ok(v);
  });

  it('非法 mode 拒绝', () => {
    assert.throws(() => Config({ ...ROW_DEFAULTS, mode: 'bogus' }));
  });

  it('enabled 空数组拒绝', () => {
    assert.throws(() => Config({ ...ROW_DEFAULTS, enabled: [] }));
  });
});

describe('mergeConfig', () => {
  it('行缺省 + 文件定制 → 采纳文件（一次性导入）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-m-'));
    const { writeFileSync, mkdirSync } = process.getBuiltinModule('node:fs');
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'config.yml'), 'mode: orchestrator\norchestratorStyle: cooperative\nenabled:\n  - "omp"\n');
    const merged = mergeConfig({ ...ROW_DEFAULTS }, dir, { info() {}, warn() {}, error() {} });
    assert.equal(merged.mode, 'orchestrator');
    assert.equal(merged.orchestratorStyle, 'cooperative');
  });

  it('内置探机（pi）不进 enabled 也自动补上', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-m-'));
    const { writeFileSync, mkdirSync } = process.getBuiltinModule('node:fs');
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'config.yml'), 'mode: relay\nenabled:\n  - "omp"\n');
    // 老 config.yml 只写了 omp：内置 pi 必须被补回（不可删 → 也不可停用）。
    const merged = mergeConfig({ ...ROW_DEFAULTS }, dir, { info() {}, warn() {}, error() {} });
    assert.deepEqual(merged.enabled, ['pi', 'omp']);
  });

  it('行有定制 → 行胜出', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orch-m-'));
    const { writeFileSync, mkdirSync } = process.getBuiltinModule('node:fs');
    mkdirSync(join(dir, 'agents.d'), { recursive: true });
    writeFileSync(join(dir, 'config.yml'), 'mode: orchestrator\nenabled:\n  - "omp"\n');
    // 行 enabled 与缺省是不同集合 → 行不 pristine → 整行胜出（mode 也回 relay）。
    const merged = mergeConfig({ ...ROW_DEFAULTS, mode: 'relay', enabled: ['omp'] }, dir, { info() {}, warn() {}, error() {} });
    assert.equal(merged.mode, 'relay');
    // 内置 pi 不可停用：行只写 omp 也会被补回。
    assert.deepEqual(merged.enabled, ['pi', 'omp']);
  });
});

describe('writeConfig 回环', () => {
  it('writeConfig → readConfig 往返', async () => {
    const { writeConfig } = await import('../lib/store.js');
    const dir = mkdtempSync(join(tmpdir(), 'orch-m-'));
    const file = writeConfig(dir, { mode: 'orchestrator', orchestratorStyle: 'cooperative', enabled: ['omp', 'pi'] });
    const text = readFileSync(file, 'utf8');
    const back = readConfig(dir);
    assert.equal(back.mode, 'orchestrator');
    assert.equal(back.orchestratorStyle, 'cooperative');
    assert.deepEqual(back.enabled, ['omp', 'pi']);
    assert.doesNotMatch(text, /maxConcurrency/);
    assert.doesNotMatch(text, /broadcast_/);
  });

  it('旧键（maxConcurrency/broadcast_*）读到即忽略', async () => {
    const { writeConfig } = await import('../lib/store.js');
    const dir = mkdtempSync(join(tmpdir(), 'orch-m-'));
    writeConfig(dir, { mode: 'relay', enabled: ['omp'] });
    const { writeFileSync } = process.getBuiltinModule('node:fs');
    writeFileSync(join(dir, 'config.yml'), 'mode: relay\nmaxConcurrency: 3\nenabled:\n  - "omp"\nbroadcast_omp: true\n');
    const back = readConfig(dir);
    assert.equal(back.mode, 'relay');
    assert.equal(back.maxConcurrency, undefined);
    assert.equal(back.broadcast, undefined);
  });
});

describe('手写 descriptor 结构对拍', () => {
  it('refs 自洽：uid 可解，引用闭包完整', () => {
    const { uid, refs } = buildRefs();
    assert.equal(refs[uid].type, 'object');
    const seen = new Set([uid]);
    const walk = (id) => {
      const node = refs[id];
      assert.ok(node, `引用缺失: ${id}`);
      for (const child of [...(node.list ?? []), node.inner, node.sKey, ...Object.values(node.dict ?? {})]) {
        if (child !== undefined && !seen.has(child)) {
          seen.add(child);
          walk(child);
        }
      }
    };
    walk(uid);
  });

  it('字段→类型与真 schemastery 一致', async () => {
    const { createRequire } = await import('node:module');
    const { homedir } = await import('node:os');
    const { join } = await import('node:path');
    let z = null;
    for (const base of [process.env.DSH_HOME ? join(process.env.DSH_HOME, 'profiles', 'desktop') : null, join(homedir(), '.dsh', 'profiles', 'desktop')].filter(Boolean)) {
      try {
        const req = createRequire(join(base, 'package.json'));
        const mod = req('@deepseek-ai/schemastery');
        z = mod?.default ?? mod;
        break;
      } catch { /* 下一个候选 */ }
    }
    if (!z) return; // 宿主无真库时跳过（CI 有）。
    const real = z.object({
      mode: z.union([z.const('relay'), z.const('orchestrator')]).default('relay'),
      orchestratorStyle: z.union([z.const('independent'), z.const('cooperative')]).default('independent'),
      enabled: z.array(z.string()).default(['omp']),
      stateDir: z.string().default(''),
      maxTime: z.string().default('2h'),
    }).toJSON();
    const mine = buildRefs();
    const typeOf = (shape, field) => shape.refs[shape.refs[shape.uid].dict[field]].type;
    for (const f of ['mode', 'orchestratorStyle', 'enabled', 'stateDir', 'maxTime']) {
      assert.equal(typeOf(mine, f), typeOf(real, f), `字段类型分叉: ${f}`);
    }
    assert.deepEqual(Object.keys(mine.refs[mine.uid].dict).sort(), Object.keys(real.refs[real.uid].dict).sort());
    // union 分支与缺省也一致
    const unionOf = (shape) => {
      const u = shape.refs[shape.refs[shape.uid].dict.mode];
      return { list: u.list.map((id) => shape.refs[id].value).sort(), def: u.meta.default };
    };
    assert.deepEqual(unionOf(mine), unionOf(real));
  });

  it('resolveConfig 缺省/非法与行语义一致', () => {
    assert.deepEqual(resolveConfig({}), ROW_DEFAULTS);
    assert.throws(() => resolveConfig({ mode: 'x' }), /relay/);
    assert.throws(() => resolveConfig({ orchestratorStyle: 'x' }), /independent/);
    assert.throws(() => resolveConfig({ enabled: [] }), /至少保留 1 台探机/);
  });
});
