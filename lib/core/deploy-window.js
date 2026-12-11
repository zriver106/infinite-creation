// 上线窗口（总导 12-10）：窗口打开期间，能在重启后原样重排的新任务先不开始，正在跑的照常跑完；到 until 自动恢复。
// 上线脚本（moviePro 工具/deploy/deploy_4610_v8.sh）写 / 删 DATA_DIR/deploy_window.json，这里只读。
// 文件坏了、缺 until、过期，一律当没开：宁可这次上线等不到空档，也不能把队列一直卡住。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from './config.js';

export const WINDOW_MAX_MS = 6 * 3600 * 1000;
export function deployWindowFile() { return path.join(DATA_DIR, 'deploy_window.json'); }

/** 当前打开的窗口 { by, opened_at, until }（毫秒），没开返回 null。 */
export function deployWindow(now = Date.now()) {
  let w;
  try { w = JSON.parse(fs.readFileSync(deployWindowFile(), 'utf8')); } catch { return null; }
  const until = Number(w && w.until);
  if (!Number.isFinite(until) || until <= now || until > now + WINDOW_MAX_MS) return null;
  if (ownerless(w, now)) return null;
  return { ...w, until };
}

/** 这次开机之前就开着的窗口：开它的脚本已经随重启没了，不算数，免得断电后队列还被它压着（总导 12-11）。 */
export function ownerless(w, now = Date.now(), bootAt = now - os.uptime() * 1000) { const at = Number(w && w.opened_at); return Number.isFinite(at) && at > 0 && at < bootAt; }

/** 临上线了（出片任务已经跑完，只差收尾）：自动出图、审图也先停。等整章出片跑完的那几个小时里照常。 */
export function deployWindowFinal(now = Date.now()) { const w = deployWindow(now); return !!(w && w.final); }
