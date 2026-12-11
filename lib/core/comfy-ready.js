// 等 ComfyUI 启动（总导 12-11：电脑夜里重启后 8189 没人开，出片任务会逐镜失败）。
// 出片前先看本地 ComfyUI 在不在：不在就原地等，进度写「等 ComfyUI 启动」，通了自动开始；等待不算失败，可以停止。
// 只看不动：不启动、不停止 ComfyUI。云端 RunningHub 不走这里。
import { loadConfig } from './config.js';
import { poolEndpoints } from './comfy-pool.js';
import { normBaseUrl } from './utils.js';
import { logger } from './logger.js';

export const COMFY_WAIT_PHASE = '等 ComfyUI 启动';
const POLL_MS = Number(process.env.IC_COMFY_WAIT_POLL_MS) || 10_000;
const BEAT_MS = Number(process.env.IC_COMFY_WAIT_BEAT_MS) || 60_000;   // 等待期间按时报进度：排在后面的任务据此知道前面还活着，不判超时

/** 有一个启用的端点能应答 /queue 就算在。连得上但忙（超时）也算在：那是在跑任务，不是没启动。 */
export async function comfyUp(cfg = loadConfig(), { timeoutMs = 5000, fetchFn = fetch } = {}) {
  if (cfg?.comfyui?.provider === 'runninghub') return true;
  const urls = poolEndpoints(cfg).map((e) => e.url);
  if (!urls.length) return true;   // 没配端点：让后面按原样报配置错误
  const one = async (u) => {
    try { const r = await fetchFn(normBaseUrl(u) + '/queue', { signal: AbortSignal.timeout(timeoutMs) }); return r.status < 500; } catch (e) { return !!e && (e.name === 'TimeoutError' || e.name === 'AbortError'); }
  };
  return (await Promise.all(urls.map(one))).some(Boolean);
}

/**
 * ComfyUI 不在就等到它在。返回等了多少毫秒（没等返回 0）。停止时抛「任务已停止」。
 * @param {object} cfg
 * @param {{ isAborted?: () => boolean, report?: (p: {phase:string, detail:string}) => void, subject?: string }} [o]
 */
export async function waitComfy(cfg, { isAborted, report, subject = '', up = comfyUp, pollMs = POLL_MS, beatMs = BEAT_MS } = {}) {
  if (await up(cfg)) return 0;
  const t0 = Date.now(); let beat = 0;
  logger.warn('ComfyUI 没启动，出片任务原地等', { subject });
  for (;;) {
    if (isAborted && isAborted()) throw new Error('任务已停止');
    if (report && Date.now() - beat >= beatMs) {
      beat = Date.now();
      const min = Math.floor((Date.now() - t0) / 60000);
      report({ phase: COMFY_WAIT_PHASE, detail: (subject ? subject + '：' : '') + 'ComfyUI 还没启动，启动后自动开始' + (min ? '（已等 ' + min + ' 分钟）' : '') });
    }
    await new Promise((r) => setTimeout(r, pollMs));
    if (await up(cfg)) break;
  }
  const ms = Date.now() - t0;
  logger.info('ComfyUI 已启动，继续出片', { subject, waitedSec: Math.round(ms / 1000) });
  if (report) report({ phase: '分镜视频', detail: (subject ? subject + '：' : '') + 'ComfyUI 已启动，继续' });
  return ms;
}

/** 端口拒绝连接（请求没送到）、或出片中途 ComfyUI 没了（generate 标 comfyGone）：这一镜没有产出，等它回来可以重新提交。
 *  连接中途断开不算：任务可能已经收下，重提交会出两份。 */
export function isComfyGone(e) { return !!e && (e.comfyGone === true || e.refused === true); }
