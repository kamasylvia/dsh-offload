/**
 * pi SDK 派遣的错误面：SDK 不抛 API 错误（塞在 assistant 消息上），
 * 这里锁住读取口径，防止 429/401 被当成「无答案」吞掉。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { piErrorOf } from '../lib/pi-sdk.js';

describe('piErrorOf', () => {
  it('读 assistant 上的 errorMessage（429 原文）', () => {
    const messages = [
      { role: 'user', content: [{ type: 'text', text: '任务' }] },
      { role: 'assistant', content: [], stopReason: 'error', errorMessage: '429: {"type":"GoUsageLimitError","message":"OpenCode Go usage limit reached' },
    ];
    assert.match(piErrorOf(messages), /429/);
    assert.match(piErrorOf(messages), /GoUsageLimitError/);
  });

  it('stopReason=error 但无 errorMessage 也给兜底文案', () => {
    assert.match(piErrorOf([{ role: 'assistant', content: [], stopReason: 'error' }]), /provider 返回错误/);
  });

  it('正常结束/空消息返回空串；取最后一次失败', () => {
    assert.equal(piErrorOf([]), '');
    assert.equal(piErrorOf(undefined), '');
    assert.equal(piErrorOf([{ role: 'assistant', content: [{ type: 'text', text: 'ok' }], stopReason: 'stop' }]), '');
    const mixed = [
      { role: 'assistant', stopReason: 'error', errorMessage: '旧的失败' },
      { role: 'user', content: [] },
      { role: 'assistant', stopReason: 'error', errorMessage: '新的失败' },
    ];
    assert.equal(piErrorOf(mixed), '新的失败');
  });
});

describe('findSessionFile', () => {
  it('cwd 变过也能按文件名找回会话（findById 会按 cwd 过滤掉）', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { findSessionFile } = await import('../lib/pi-sdk.js');
    const dir = mkdtempSync(join(tmpdir(), 'pi-sess-'));
    writeFileSync(join(dir, '2026-12-04T17-25-22-279Z_01a24216-d4e7-717d-927f-44357a914856.jsonl'), '{}', 'utf8');
    const hit = findSessionFile(dir, '01a24216-d4e7-717d-927f-44357a914856');
    assert.equal(hit, join(dir, '2026-12-04T17-25-22-279Z_01a24216-d4e7-717d-927f-44357a914856.jsonl'));
    assert.equal(findSessionFile(dir, 'no-such-id'), null);
    assert.equal(findSessionFile(join(dir, 'missing'), 'x'), null);
  });
});
