/**
 * 轻量诊断日志：只记事件/苦力/id/退出码，不记任务正文。
 * 默认 ~/.dsh/warp-prism/debug.log；DSH_WARP_PRISM_DEBUG_FILE 可覆盖。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const FILE = process.env.DSH_WARP_PRISM_DEBUG_FILE || join(homedir(), '.dsh', 'warp-prism', 'debug.log');
let ready = false;

export function debug(event, data = {}) {
  try {
    if (!ready) {
      mkdirSync(dirname(FILE), { recursive: true });
      ready = true;
    }
    appendFileSync(FILE, `${new Date().toISOString()} ${event} ${JSON.stringify(data)}\n`);
  } catch {
    // 诊断不得影响主链路。
  }
}
