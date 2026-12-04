/**
 * pi SDK customTools：warp 桥工具（跑在 DSH 宿主进程里，非沙盒自行控权限）。
 *
 * - warp_state：读插件状态（config/sessions/health 快照，不调 HTTP）。
 * - warp_steer：pi 反过来给 DSH 递话（写进 steering 队列由 DSH 消费；MVP 先落盘 steer.json）。
 * - warp_local：本地能力补齐（读 DSH 侧文件/调内部 HTTP，allowlist 控权限）。
 *
 * @module dsh-warp-prism/pi-tools
 */

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/** TypeBox 懒加载（SDK 依赖里自带 typebox@1.3.27）。 */
let Type = null;
async function typebox() {
  if (Type) return Type;
  try {
    ({ Type } = await import('typebox'));
  } catch {
    const mod = await import('@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-6FED4JSS.js').catch(() => null);
    Type = mod?.Type ?? (await import('typebox'));
  }
  return Type;
}

/**
 * 构造三个 warp 工具（需 stateDir + steering 写盘回调）。
 * @param {object} ctx - {stateDir, logger}。
 */
export async function buildWarpTools(ctx) {
  const T = await typebox();
  const stateDir = ctx?.stateDir ?? '';

  /** 读 JSON 文件缺失回 fallback（不抛）。 */
  const readJson = (name, fallback) => {
    try {
      return JSON.parse(readFileSync(join(stateDir, name), 'utf8'));
    } catch {
      return fallback;
    }
  };

  const warp_state = {
    name: 'warp_state',
    label: '折跃状态',
    description: '读 DSH 折跃插件状态：当前模式/卡拉/探机列表/健康度/sessions 映射数。不调 HTTP直接读盘。',
    parameters: T.Object({}),
    async execute() {
      const config = readJson('config.yml.txt', null) ?? readJson('config.yml', null);
      // config.yml 是 YAML：只摘关键行不全解析。
      let mode = '', khala = '';
      try {
        const text = readFileSync(join(stateDir, 'config.yml'), 'utf8');
        mode = (text.match(/^mode:\s*(\S+)/m) ?? [])[1] ?? '';
        khala = (text.match(/^khalaRelay:\s*(\S+)/m) ?? [])[1] ?? 'joined';
      } catch { /* 无文件 */ }
      const health = readJson('health.json', {});
      const sessions = readJson('sessions.json', {});
      const ok = Object.entries(health).filter(([, v]) => v?.ok === true).map(([k]) => k);
      const bad = Object.entries(health).filter(([, v]) => v?.ok === false).map(([k]) => k);
      const text = [
        `mode=${mode || '?'} khalaRelay=${khala}`,
        `探机健康 ok=[${ok.join(',') || '-'}] fail=[${bad.join(',') || '-'}]`,
        `sessions 映射 ${Object.keys(sessions).length} 条`,
      ].join('\n');
      return { content: [{ type: 'text', text }], details: { mode, khalaRelay: khala, ok, bad, sessionCount: Object.keys(sessions).length } };
    },
  };

  const warp_steer = {
    name: 'warp_steer',
    label: '递话 DSH',
    description: 'pi 反过来给 DSH 递话（比如要用户确认、要 DSH 切模式）。写进 steer 队列由 DSH 下次收割；MVP 落盘 steer.json。',
    parameters: T.Object({ message: T.String({ description: '递给 DSH 的话' }) }),
    async execute(_id, params) {
      const { appendFileSync } = await import('node:fs');
      const line = JSON.stringify({ at: new Date().toISOString(), message: String(params?.message ?? '') }) + '\n';
      try {
        appendFileSync(join(stateDir, 'steer.json'), line, 'utf8');
      } catch (error) {
        throw new Error(`warp_steer 落盘失败：${error.message}`);
      }
      return { content: [{ type: 'text', text: '已递话 DSH（steer.json），DSH 下次收割处理。' }], details: {} };
    },
  };

  // 本地能力 allowlist：只读文件 + GET 内部 HTTP（POST/危险头一律禁）。
  const warp_local = {
    name: 'warp_local',
    label: '本地能力',
    description: 'DSH 宿主侧本地能力：读白名单目录下文件；GET 内部 HTTP（localhost/127.0.0.1/localhost 域或 10/172.16/192.168 内网段才放行；POST/自定义危险头禁）。',
    parameters: T.Object({
      op: T.Union([T.Literal('read'), T.Literal('get')]),
      path: T.Optional(T.String({ description: 'read: 白名单内文件路径' })),
      url: T.Optional(T.String({ description: 'get: 内部 URL' })),
    }),
    async execute(_id, params) {
      const op = params?.op;
      if (op === 'read') {
        const roots = [process.env.HOME ?? '~', '/tmp', stateDir].filter(Boolean);
        const p = String(params?.path ?? '');
        const ok = roots.some((r) => p === r || p.startsWith(r.replace(/\/$/, '') + '/'));
        if (!ok) throw new Error(`warp_local.read 越界（只许 ${roots.join(', ')} 下）：${p}`);
        if (!existsSync(p)) throw new Error(`warp_local.read 不存在：${p}`);
        const text = readFileSync(p, 'utf8').slice(0, 8000);
        return { content: [{ type: 'text', text }], details: { path: p } };
      }
      if (op === 'get') {
        const u = String(params?.url ?? '');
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
        return { content: [{ type: 'text', text }], details: { url: u, status: resp.status } };
      }
      throw new Error('warp_local op 仅 read|get');
    },
  };

  return [warp_state, warp_steer, warp_local];
}
