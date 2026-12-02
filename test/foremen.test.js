/**
 * foremen.js 单元测试：YAML 解析/校验的行号报错、内置定义、名称可选。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  builtinForemen,
  loadForemen,
  locateKeyLine,
  parseSimpleYaml,
  validateForemanDef,
} from '../lib/foremen.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('parseSimpleYaml', () => {
  it('块式列表 + 行内流式值', () => {
    const def = parseSimpleYaml(
      'id: myagent\ndisplayName: X\ncommand: /bin/foo\nspawnArgs:\n  - "-p"\n  - "--mode, json"\nresumeArgs: ["--resume", "{session}"]\nenv: { A: 1 }\n',
      'f.yml',
    );
    assert.deepEqual(def.spawnArgs, ['-p', '--mode, json']);
    assert.deepEqual(def.resumeArgs, ['--resume', '{session}']);
    assert.deepEqual(def.env, { A: '1' });
  });

  it('列表缩进错误指明文件+行', () => {
    assert.throws(() => parseSimpleYaml('spawnArgs:\n  oops\n', 'g.yml'), /g\.yml:2/);
  });

  it('无法解析的行指明文件+行', () => {
    assert.throws(() => parseSimpleYaml('id: x\n??? not yaml\n', 'h.yml'), /h\.yml:2/);
  });
});

describe('validateForemanDef', () => {
  it('缺失必填字段报错', () => {
    assert.throws(() => validateForemanDef({ id: 'x' }, 'f.yml', 'id: x'), /f\.yml:.*command/);
  });

  it('displayName 可选，缺省跟 command 走', () => {
    const def = validateForemanDef({ id: 'x', command: 'mycli', spawnArgs: ['a'] }, 'f.yml', 'id: x');
    assert.equal(def.displayName, 'mycli');
    assert.equal(def.headless, true);
  });

  it('headless:false 免 spawnArgs（orca 名单占位）', () => {
    const def = validateForemanDef({ id: 'x', command: 'mycli', headless: false }, 'f.yml', 'id: x');
    assert.equal(def.headless, false);
    assert.deepEqual(def.spawnArgs, []);
  });

  it('messageVia 缺省 stdin，非法值报错', () => {
    const def = validateForemanDef({ id: 'x', command: 'c', spawnArgs: ['a'] }, 'f.yml', 'id: x');
    assert.equal(def.messageVia, 'stdin');
    assert.throws(
      () => validateForemanDef({ id: 'x', command: 'c', spawnArgs: ['a'], messageVia: 'pipe' }, 'f.yml', 'id: x'),
      /messageVia.*stdin \| argv/,
    );
  });
  it('modelArgs 缺省空，无占位要求；有值必须含 {model}', () => {
    const def = validateForemanDef({ id: 'x', command: 'c', spawnArgs: ['a'] }, 'f.yml', 'id: x');
    assert.deepEqual(def.modelArgs, []);
    assert.throws(
      () => validateForemanDef({ id: 'x', command: 'c', spawnArgs: ['a'], modelArgs: ['--model'] }, 'f.yml', 'id: x'),
      /modelArgs 须含 "\{model\}" 占位/,
    );
  });
  it('非法 id 报错', () => {
    assert.throws(
      () => validateForemanDef({ id: 'Bad', displayName: 'X', command: 'c', spawnArgs: ['a'] }, 'f.yml', 'id: Bad'),
      /id 非法/,
    );
  });

  it('resumeArgs 无占位报错', () => {
    assert.throws(
      () => validateForemanDef({ id: 'x', displayName: 'X', command: 'c', spawnArgs: ['a'], resumeArgs: ['--x'] }, 'f.yml', 'resumeArgs:\n  - "--x"'),
      /resumeArgs.*\{session\}/,
    );
  });
});

describe('locateKeyLine', () => {
  it('返回 1-based 行号', () => {
    assert.equal(locateKeyLine('a: 1\nb: 2\n', 'b'), 2);
    assert.equal(locateKeyLine('a: 1\n', 'zzz'), 1);
  });
});

describe('builtinForemen', () => {
  it('仅 omp 内置', () => {
    const ids = builtinForemen().map((f) => f.id);
    assert.deepEqual(ids, ['omp']);
  });
});

describe('loadForemen', () => {
  it('空目录只返回内置 + 探针', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'orch-'));
    const { foremen, errors } = await loadForemen(dir);
    assert.deepEqual(foremen.map((f) => f.id), ['omp']);
    assert.deepEqual(errors, []);
  });

  it('坏 YAML 指明文件+行且不中断内置', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'orch-'));
    mkdirSync(join(dir, 'agents.d'));
    writeFileSync(join(dir, 'agents.d', 'bad.yml'), 'id: bad\nspawnArgs:\n  wrong-line\n');
    const { foremen, errors } = await loadForemen(dir);
    assert.deepEqual(foremen.map((f) => f.id), ['omp']);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /bad\.yml:3/);
  });
});
