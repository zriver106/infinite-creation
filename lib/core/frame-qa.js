// 交付前白屏检查（总导 12-11 对照片对比：EP17 约 5:00 白屏 2–3 秒进了成片）。
// 做法：成片每秒抽 2 帧缩小，取亮度 10% 分位（YLOW）；整幅都亮（YLOW ≥ 200）连续 ≥ 1.5 秒算白屏，拦交付；
// 0.5–1.5 秒只提醒。屏幕插入镜的白底卡外面有暗背景，YLOW 低，不算。CPU 解码，不占 GPU。
import { runFfmpegCapture } from './ffmpeg.js';

export const WHITE_YLOW = 200;
export const WHITE_BLOCK_SEC = 1.5;
export const WHITE_WARN_SEC = 0.5;
const FPS = 2;

/** 解析 metadata=print 输出：[{ t, ylow }]。 */
export function parseYlow(text) {
  const out = []; let t = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /pts_time:([\d.]+)/.exec(line); if (m) { t = Number(m[1]); continue; }
    const y = /lavfi\.signalstats\.YLOW=([\d.]+)/.exec(line); if (y && t != null) { out.push({ t, ylow: Number(y[1]) }); t = null; }
  }
  return out;
}

/** 连续白帧段：[{ start, end, sec }]（按抽帧间隔算长度）。 */
export function whiteRuns(samples, { ylow = WHITE_YLOW, step = 1 / FPS } = {}) {
  const runs = []; let cur = null;
  for (const s of samples) {
    if (s.ylow >= ylow) { if (cur && s.t - cur.last <= step * 1.5) cur.last = s.t; else { if (cur) runs.push(cur); cur = { start: s.t, last: s.t }; } }
  }
  if (cur) runs.push(cur);
  return runs.map((r) => ({ start: +r.start.toFixed(1), end: +(r.last + step).toFixed(1), sec: +(r.last + step - r.start).toFixed(1) }));
}

export async function runFrameQa(srcAbs, { capture = runFfmpegCapture } = {}) {
  const text = await capture(['-v', 'error', '-i', srcAbs, '-vf', 'fps=' + FPS + ',scale=96:-1,signalstats,metadata=print:key=lavfi.signalstats.YLOW:file=-', '-f', 'null', '-'], { captureStdout: true, timeoutMs: 10 * 60 * 1000 });
  const runs = whiteRuns(parseYlow(text)).filter((x) => x.sec >= WHITE_WARN_SEC);
  const blocking = runs.filter((x) => x.sec >= WHITE_BLOCK_SEC);
  const fmt = (x) => Math.floor(x.start / 60) + ':' + String(Math.floor(x.start % 60)).padStart(2, '0') + '（' + x.sec + ' 秒）';
  return { runs, block: blocking.length > 0, reasons: blocking.length ? ['白屏 ' + blocking.length + ' 处：' + blocking.slice(0, 3).map(fmt).join('；')] : [], warn: runs.filter((x) => x.sec < WHITE_BLOCK_SEC).map(fmt) };
}
