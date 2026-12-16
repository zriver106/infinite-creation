// 确定性调色（总导 12-15 批）：只剩整体光线、色调不对的格，不再交生成模型重画，本机按固定档位调颜色和明暗，像素位置一个不动。
// 只用在几何和内容都已审过、只剩光色问题的格（规则书资产卷 ⑤ 第 9 条）；调完照常进审图。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** 五档。level 2 是同一档加强一次（第一次调完审图说「还不够」时用）。 */
export const GRADE_PRESETS = {
  夜景路灯: { gamma: 1.9, gain: 0.55, tint: [0.82, 0.90, 1.12], wall: 0.62, sky: 'night', lamp: 0.9, sat: 0.9 },
  傍晚: { gamma: 1.35, gain: 0.78, tint: [1.05, 0.93, 0.92], wall: 0.85, sky: 'dusk', lamp: 0.5, sat: 0.95 },
  白天暖阳: { gamma: 0.9, gain: 1.06, tint: [1.07, 1.0, 0.88], wall: 1, sky: '', lamp: 0, sat: 1.08 },
  阴天冷灰: { gamma: 1.05, gain: 0.92, tint: [0.95, 0.98, 1.05], wall: 1, sky: '', lamp: 0, sat: 0.72 },
  室内暖光: { gamma: 1.15, gain: 0.9, tint: [1.08, 0.98, 0.85], wall: 0.95, sky: '', lamp: 0.4, sat: 0.95 },
};
export const GRADE_NAMES = Object.keys(GRADE_PRESETS);
export const GRADE_MAX_LEVEL = 2;

function readRgb(abs) {
  const pr = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', abs], { encoding: 'utf8', timeout: 30000 });
  const m = String(pr.stdout || '').trim().match(/^(\d+)x(\d+)/);
  if (!m) throw new Error('读不出尺寸：' + abs);
  const W = Number(m[1]), H = Number(m[2]);
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', abs, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { timeout: 60000, maxBuffer: W * H * 3 + 1024 });
  if (r.status !== 0 || !r.stdout || r.stdout.length !== W * H * 3) throw new Error('读图失败：' + abs);
  return { W, H, px: r.stdout };
}
function writeRgb(out, W, H, buf) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', W + 'x' + H, '-i', 'pipe:0', '-frames:v', '1', out], { input: buf, timeout: 60000 });
  if (r.status !== 0) throw new Error('写图失败：' + String(r.stderr || '').slice(0, 200));
  return out;
}
/** 盒式模糊（两遍一维），给天空蒙版羽化用。 */
function blur(a, W, H, r) {
  const t = new Float32Array(W * H), o = new Float32Array(W * H);
  for (let y = 0; y < H; y++) { let s = 0; for (let x = -r; x <= r; x++) s += a[y * W + Math.min(W - 1, Math.max(0, x))]; for (let x = 0; x < W; x++) { t[y * W + x] = s / (2 * r + 1); s += a[y * W + Math.min(W - 1, x + r + 1)] - a[y * W + Math.max(0, x - r)]; } }
  for (let x = 0; x < W; x++) { let s = 0; for (let y = -r; y <= r; y++) s += t[Math.min(H - 1, Math.max(0, y)) * W + x]; for (let y = 0; y < H; y++) { o[y * W + x] = s / (2 * r + 1); s += t[Math.min(H - 1, y + r + 1) * W + x] - t[Math.max(0, y - r) * W + x]; } }
  return o;
}

/**
 * 调一张图。返回 { out, sky, lamps }：sky 是换掉的天空占比，lamps 是认出的暖色光源像素数（夜景没认出灯，审图要特别看灯晕）。
 * 只改颜色和明暗：每个像素只按自己（和天空蒙版、灯距离）算新颜色，不挪、不加、不删任何东西。
 */
export function gradeImage(srcAbs, outAbs, preset, level = 1) {
  const P = GRADE_PRESETS[preset];
  if (!P) throw Object.assign(new Error('没有这一档：' + preset + '（可选：' + GRADE_NAMES.join('、') + '）'), { code: 'BAD_PRESET' });
  const lv = Math.max(1, Math.min(GRADE_MAX_LEVEL, Number(level) || 1));
  const k = lv === 2 ? 1.35 : 1;   // 加强档只多走三分之一（12-15 自测：翻倍会把夜景压成全黑）
  const { W, H, px } = readRgb(srcAbs);
  const N = W * H;
  const lum = new Float32Array(N), sat = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const r = px[i * 3] / 255, g = px[i * 3 + 1] / 255, b = px[i * 3 + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b; sat[i] = (mx - mn) / (mx + 1e-4);
  }
  // 天空：亮、低饱和、从上边连下来（逐行往下，上一行同列是天空才算）
  let skyA = new Float32Array(N), skyN = 0;
  if (P.sky) {
    const sky = new Uint8Array(N);
    for (let x = 0; x < W; x++) sky[x] = lum[x] > 0.55 && sat[x] < 0.2 ? 1 : 0;
    for (let y = 1; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; sky[i] = sky[i - W] && lum[i] > 0.5 && sat[i] < 0.22 ? 1 : 0; }
    for (let i = 0; i < N; i++) { skyA[i] = sky[i]; skyN += sky[i]; }
    skyA = blur(skyA, W, H, Math.max(2, Math.round(W / 400)));
  }
  // 灯：原图最亮又偏暖的小块（R 比 B 高）。多盏灯按连通的大致位置分别算中心太重，这里按列分桶取各桶中心
  const lamps = [];
  let lampN = 0;
  if (P.lamp) {
    const bucket = new Map();
    for (let i = 0; i < N; i++) {
      const r = px[i * 3] / 255, b = px[i * 3 + 2] / 255;
      if (lum[i] > 0.85 && r > b + 0.08) { lampN++; const x = i % W, y = (i / W) | 0; const key = Math.floor(x / (W / 16)) + ':' + Math.floor(y / (H / 9)); const c = bucket.get(key) || { x: 0, y: 0, n: 0 }; c.x += x; c.y += y; c.n++; bucket.set(key, c); }
    }
    for (const c of bucket.values()) if (c.n >= 8) lamps.push({ x: c.x / c.n, y: c.y / c.n, n: c.n });
  }
  const gamma = 1 + (P.gamma - 1) * k, gain = 1 + (P.gain - 1) * k, wall = 1 + (P.wall - 1) * k, sat0 = 1 + (P.sat - 1) * k;
  const tint = P.tint.map((t) => 1 + (t - 1) * k);
  const out = Buffer.alloc(N * 3);
  const skyCol = (y) => {
    const t = y / H;
    if (P.sky === 'night') return [0.04 + 0.06 * t, 0.07 + 0.07 * t, 0.17 + 0.10 * t];
    return [0.18 + 0.62 * t, 0.20 + 0.30 * t, 0.42 - 0.12 * t];   // 傍晚：上深蓝、下暖橙
  };
  for (let i = 0; i < N; i++) {
    const x = i % W, y = (i / W) | 0;
    const r0 = px[i * 3] / 255, g0 = px[i * 3 + 1] / 255, b0 = px[i * 3 + 2] / 255;
    let c = [r0, g0, b0].map((v, j) => Math.pow(v, gamma) * gain * tint[j]);
    // 饱和度
    const l = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    c = c.map((v) => l + (v - l) * sat0);
    // 亮而不彩的大面（白墙、白顶）再压一档（总导 12-15：原型白墙还偏亮）
    if (wall < 1 && lum[i] > 0.6 && sat[i] < 0.2) { const w2 = 1 - (1 - wall) * Math.min(1, (lum[i] - 0.6) / 0.25); c = c.map((v) => v * w2); }
    // 灯晕：离灯越近越接近原图亮度、带暖色
    if (lamps.length) {
      let gl = 0;
      for (const L of lamps) { const dx = (x - L.x) / (W * 0.16), dy = (y - L.y) / (H * 0.22); gl = Math.max(gl, Math.exp(-(dx * dx + dy * dy) * 2.2)); }
      if (gl > 0.002) { c[0] += gl * r0 * 1.0 * P.lamp; c[1] += gl * g0 * 0.72 * P.lamp; c[2] += gl * b0 * 0.38 * P.lamp; }
      const r = px[i * 3] / 255, b = px[i * 3 + 2] / 255;
      if (lum[i] > 0.85 && r > b + 0.08) c = [r0, g0, b0];   // 灯本身不压暗
    }
    if (skyA[i] > 0.001) { const s = skyCol(y); c = c.map((v, j) => v * (1 - skyA[i]) + s[j] * skyA[i]); }
    for (let j = 0; j < 3; j++) out[i * 3 + j] = Math.max(0, Math.min(255, Math.round(c[j] * 255)));
  }
  writeRgb(outAbs, W, H, out);
  return { out: outAbs, sky: skyN / N, lamps: lampN, preset, level: lv };
}
