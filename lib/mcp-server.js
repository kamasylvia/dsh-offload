#!/usr/bin/env node
/**
 * warp MCP server（stdio）：给 CLI 探机（omp 等无 SDK 的）提供与 pi customTools 同等的三件套。
 *
 * - warp_state：读插件状态（config.yml 关键行/health.json/sessions.json 计数）。
 * - warp_steer：pi/omp 反过来给 DSH 递话（append steer.json；DSH 在 agent/turn-stopping 收割）。
 * - warp_local：本地能力（read 白名单目录文件；get 仅内网 http）。
 *
 * 启动：`node lib/mcp-server.js --state-dir <dir>`（stdio 传输，omp 以 MCP server 接入）。
 * 传输细节用 @modelcontextprotocol/sdk（package.json dependencies）。
 *
 * @module dsh-warp-prism/mcp-server
 */

import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const stateDir = (() => {
  const i = process.argv.indexOf('--state-dir');
  return (i >= 0 && process.argv[i + 1]) ? process.argv[i + 1] : (process.env.DSH_WARP_STATE_DIR || '');
})();

const readJson = (name, fallback) => {
  try {
    return JSON.parse(readFileSync(join(stateDir, name), 'utf8'));
  } catch {
    return fallback;
  }
};

function stateText() {
  let mode = '', khala = 'joined';
  try {
    const text = readFileSync(join(stateDir, 'config.yml'), 'utf8');
    mode = (text.match(/^mode:\s*(\S+)/m) ?? [])[1] ?? '';
    khala = (text.match(/^khalaRelay:\s*(\S+)/m) ?? [])[1] ?? 'joined';
  } catch { /* 无文件 */ }
  const health = readJson('health.json', {});
  const sessions = readJson('sessions.json', {});
  const ok = Object.entries(health).filter(([, v]) => v?.ok === true).map(([k]) => k);
  const bad = Object.entries(health).filter(([, v]) => v?.ok === false).map(([k]) => k);
  return [
    `mode=${mode || '?'} khalaRelay=${khala}`,
    `探机健康 ok=[${ok.join(',') || '-'}] fail=[${bad.join(',') || '-'}]`,
    `sessions 映射 ${Object.keys(sessions).length} 条`,
  ].join('\n');
}

function localRead(p) {
  const roots = [process.env.HOME ?? '~', '/tmp', stateDir].filter(Boolean);
  if (!roots.some((r) => p === r || p.startsWith(r.replace(/\/$/, '') + '/'))) {
    throw new Error(`warp_local.read 越界（只许 ${roots.join(', ')} 下）：${p}`);
  }
  if (!existsSync(p)) throw new Error(`warp_local.read 不存在：${p}`);
  return readFileSync(p, 'utf8').slice(0, 8000);
}

async function localGet(u) {
  let parsed;
  try { parsed = new URL(u); } catch { throw new Error(`warp_local.get 非法 URL：${u}`); }
  if (parsed.protocol !== 'http:') throw new Error('warp_local.get 只许 http（内部服务）');
  const host = parsed.hostname;
  const inner = host === 'localhost' || host === '127.0.0.1' || host === '::1'
    || host.startsWith('10.') || host.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.ts.net');
  if (!inner) throw new Error(`warp_local.get 只许内网：${host}`);
  const resp = await fetch(u, { method: 'GET', signal: AbortSignal.timeout(15000) });
  const text = (await resp.text()).slice(0, 8000);
  if (!resp.ok) throw new Error(`warp_local.get HTTP ${resp.status}：${text.slice(0, 300)}`);
  return text;
}

async function main() {
  const { Server } = await import('@modelcontextprotocol/sdk/server/index.js');
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
  const { CallToolRequestSchema, ListToolsRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');

  const server = new Server({ name: 'dsh-warp-prism', version: '0.7.4' }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      { name: 'warp_state', description: '读 DSH 折跃插件状态：模式/卡拉/探机健康/sessions 映射数。', inputSchema: { type: 'object', properties: {} } },
      { name: 'warp_steer', description: '给 DSH 递话（要确认/切模式等），写入 steer 队列，DSH 在本轮结束时收割。', inputSchema: { type: 'object', properties: { message: { type: 'string', description: '递给 DSH 的话' } }, required: ['message'] } },
      {
        name: 'warp_local', description: 'DSH 宿主本地能力：read 白名单文件 / get 内网 http（POST/外网禁）。',
        inputSchema: { type: 'object', properties: { op: { type: 'string', enum: ['read', 'get'] }, path: { type: 'string' }, url: { type: 'string' } }, required: ['op'] },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      if (name === 'warp_state') return { content: [{ type: 'text', text: stateText() }] };
      if (name === 'warp_steer') {
        const line = JSON.stringify({ at: new Date().toISOString(), message: String(args?.message ?? '') }) + '\n';
        appendFileSync(join(stateDir, 'steer.json'), line, 'utf8');
        return { content: [{ type: 'text', text: '已递话 DSH，本轮结束时收割并继续对话。' }] };
      }
      if (name === 'warp_local') {
        if (args?.op === 'read') return { content: [{ type: 'text', text: localRead(String(args?.path ?? '')) }] };
        if (args?.op === 'get') return { content: [{ type: 'text', text: await localGet(String(args?.url ?? '')) }] };
        throw new Error('warp_local op 仅 read|get');
      }
      throw new Error(`未知工具：${name}`);
    } catch (error) {
      return { content: [{ type: 'text', text: `warp MCP 错误：${error.message}` }], isError: true };
    }
  });

  await server.connect(new StdioServerTransport());
}

main().catch((error) => {
  console.error(`warp-mcp: ${error?.message ?? error}`);
  process.exit(1);
});
