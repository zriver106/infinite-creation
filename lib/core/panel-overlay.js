// 光幕后期合成（Andy 12-13「系统界面一个字没有 看着很奇怪」「类似的镜头都要不得」；总导定以对照片 R14 为准）：
// 视频模型不画光幕，提示词只让人物看向画面上半部留空的一侧；导出时本机把带字的光幕叠在那里，跟人物同框，浮现、轻微浮动、淡出。
// 字取本镜光幕那几刻里的【…】（必见原文），没有就取系统台词；一个字都没有就不叠（不出空面板）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { runFfmpeg, probeVideoInfo } from './ffmpeg.js';
import { momentsOfShot } from './shot-split.js';
import { ROOT } from './config.js';

export const PANEL_RE = /光幕|面板|系统界面/;
const BRACKET_RE = /【(?!必见|表现)([^】]{1,30})】/g;
const MUST_RE = /【必见[：:]\s*([^】]{1,60})】/g;
const MAX_LINES = 3;

const systemLines = (dialogue) => String(dialogue || '').split(/\r?\n/).map((l) => l.match(/^\s*[【\[]?系统(?:音|声|提示音?|女声|男声)?[】\]]?\s*[:：]\s*(.+)$/)).filter(Boolean).map((m) => m[1].trim());
const chunks = (t) => String(t || '').split(/[，。！？；,!?;…]+/).map((x) => x.trim()).filter(Boolean);
const clean = (t) => String(t || '').replace(/[「」『』【】"]/g, '').trim();

/** 画面文字里写明的光幕字：【…】（必见原文里的也算，拆开）；最多 3 行 */
export function ownPanelLines(text) {
  const out = [];
  for (const m of String(text || '').matchAll(MUST_RE)) for (const g of m[1].matchAll(/【([^】]+)】|([^【】]+)/g)) out.push(clean(g[1] || g[2]));
  for (const m of String(text || '').matchAll(BRACKET_RE)) out.push(clean(m[1]));
  return [...new Set(out.filter(Boolean))].slice(0, MAX_LINES);
}
/** 系统台词拆成光幕字 */
export const systemPanelLines = (dialogue) => systemLines(dialogue).flatMap(chunks).map(clean).filter(Boolean).slice(0, MAX_LINES);
/** 本镜有人照着光幕念（「江澈（念）：当前可交易物品：黄金、祛病丸」）：念的就是光幕上的字，一句一行 */
export const readPanelLines = (dialogue) => String(dialogue || '').split(/\r?\n/).map((l) => l.match(/^\s*[^（(：:\s]{1,12}[（(]念[）)]\s*[:：]\s*(.+)$/)).filter(Boolean).map((m) => clean(m[1])).filter(Boolean).slice(0, MAX_LINES);
/** 光幕上的字，只取本镜自己的：写明的【…】，再照着念的，再系统台词；都没有就不叠（总导 12-14：不沿用前面镜的字——
 *  8-12～15 沿用 8-11「检测到可交易物品」、23-25 念「累计十次」却显示奖励页；空光幕 Andy 也不要，连框都不叠）。carry 参数保留不用。 */
export function panelLinesOf(text, dialogue, carry = []) {   // eslint-disable-line no-unused-vars
  const own = ownPanelLines(text);
  if (own.length) return own;
  const read = readPanelLines(dialogue);
  if (read.length) return read;
  return systemPanelLines(dialogue);
}
/** 画面要叠光幕却没有自己的字（没有【…】、没有念的、没有系统台词）：画面预检判不过，先重写画面补【】（总导 12-14） */
export function panelTextMissing(shot) {
  if (!shot || shot.mode === 'ui_insert' || /^\s*插入[：:]/.test(String(shot.visual || ''))) return false;
  const text = String(shot.visual || '') + '\n' + (typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots || ''));
  if (!PANEL_RE.test(text)) return false;
  // 只写光幕消失、关掉的不算要叠
  if (!PANEL_RE.test(text.replace(/[^。；，\n]*(?:光幕[^。；，\n]{0,6}(?:消失|散去|淡出|收起|关闭|关掉|没了|不在)|刚才光幕|光幕所在)[^。；，\n]*/g, ''))) return false;
  // 取字和叠光幕一样：有时刻表只看写到光幕的那几刻＋画面（12-14 8-15：【必见：瓷砖小坑】在别的时刻，不算光幕字）
  const ms = momentsOfShot(shot);
  const src = ms ? ms.filter((m) => PANEL_RE.test(m.text)).map((m) => m.text).join('\n') + '\n' + String(shot.visual || '') : text;
  return panelLinesOf(src, shot.dialogue).length === 0;
}
/** 插入镜（含已撤掉的）上的光幕字：【…】，没有就取「插入：」后第一句 */
export function insertPanelLines(shot) {
  const v = String((shot && shot.visual) || '');
  if (!PANEL_RE.test(v) && !/交易系统|【/.test(v)) return [];
  const own = ownPanelLines(v);
  if (own.length) return own;
  const m = v.match(/插入[：:]\s*([^。]{1,30})/);
  return m ? [clean(m[1])] : [];
}

/** 光幕在画面上半部哪一侧：提示词写了 screen-left / screen-right 留空就照它；从人物身后拍的放正中 */
export function panelSideOf(prompt) {
  const p = String(prompt || '');
  const m = p.match(OPEN_SPACE_RE);
  return m && /left/i.test(m[1]) ? 'left' : 'right';
}

// 只给按新规则写的提示词叠：提示词里写了上半画面留空（旧片里模型自己画了光幕，再叠就成两块，旧片不叠）
export const OPEN_SPACE_RE = /upper part of the frame at screen-(left|right) stays open background/i;
/** 本镜要叠的光幕：{ windows:[{start,end}], lines, side } 或 null。插入镜、没写光幕、没字的都不叠 */
export function panelSpecOf(shot, dur, { carry = [] } = {}) {
  if (!shot || shot.mode === 'ui_insert') return null;
  if (!OPEN_SPACE_RE.test(String(shot.video_prompt || ''))) return null;
  const total = Number(dur || shot.duration || 0);
  const ms = momentsOfShot(shot);
  let windows = [];
  let text = '';
  if (ms) {
    let t = 0;
    for (const m of ms) { const a = t; t += m.seconds; if (PANEL_RE.test(m.text) && !/光幕(消失|散去|淡出|收起|关闭)/.test(m.text)) { windows.push({ start: a, end: t }); text += m.text + '\n'; } }
  } else if (PANEL_RE.test(String(shot.visual || '') + String(shot.sub_shots || ''))) {
    windows = [{ start: 0, end: total }]; text = String(shot.visual || '') + '\n' + String(shot.sub_shots || '');
  }
  if (!windows.length) return null;
  // 相邻时刻连成一段
  const merged = [];
  for (const w of windows) { const l = merged[merged.length - 1]; if (l && w.start - l.end < 0.05) l.end = w.end; else merged.push({ ...w }); }
  if (total > 0) for (const w of merged) w.end = Math.min(w.end, total);
  const lines = panelLinesOf(text + '\n' + String(shot.visual || ''), shot.dialogue, carry);
  if (!lines.length) return null;
  return { windows: merged.filter((w) => w.end - w.start >= 0.5), lines, side: panelSideOf(shot.video_prompt) };
}

export const BLOCK_ROW_MAX = 10;   // 一行最多 10 字（12-15 总导：480p 下每行 14 字只有约 19 像素，「圆」「黄」糊成「圓」「黃」，看着像繁体）
export const BLOCK_ROWS = 2;
// 光幕样式版本：改了字号、字体、分行就改这里，旧缓存（post/panel_overlay）作废重叠
export const PANEL_STYLE = 'r1215-10字常规体';       // 标题下面最多 2 行
const SOFT_CUT = /[的了到在和与及，、：；]/;
/** 长句拆行：行数取最少，各行字数尽量匀；切点优先落在虚字、标点之后，不把一个词拆开（「检测」不拆成「检 / 测」） */
export function splitRow(t, n = BLOCK_ROW_MAX) {
  const s = String(t || '');
  if (s.length <= n) return s ? [s] : [];
  const out = []; let r = s;
  while (r.length > n) {
    const k = Math.ceil(r.length / n); const even = Math.ceil(r.length / k);
    let cut = Math.min(even, n);
    for (let d = 0; d <= 3; d++) { const a = even + d; const b = even - d; if (a <= n && a < r.length && SOFT_CUT.test(r[a - 1])) { cut = a; break; } if (b >= 2 && SOFT_CUT.test(r[b - 1])) { cut = b; break; } }
    out.push(r.slice(0, cut)); r = r.slice(cut);
  }
  if (r) out.push(r);
  return out;
}
/** 光幕字分块（总导 12-13：长句在 480p 看不清就拆成几块依次浮现，不缩字号）：每块＝标题＋最多 2 行、每行最多 10 字；
 *  「标签：内容」太长时标签单占一行、内容拆成最多 2 行，三行留在同一块（这一块不带标题，免得面板过高） */
export function panelBlocks(lines) {
  const ls = (lines || []).filter(Boolean);
  if (!ls.length) return [];
  const title = ls.length > 1 && ls[0].length <= 8 ? ls[0] : '';
  const units = [];
  for (const l of title ? ls.slice(1) : ls) {
    if (l.length <= BLOCK_ROW_MAX) { units.push([l]); continue; }
    const k = l.search(/[：:]/);
    if (k > 0 && k < l.length - 1 && k + 1 <= BLOCK_ROW_MAX) {
      const rest = splitRow(l.slice(k + 1));
      if (rest.length <= BLOCK_ROWS) { units.push([l.slice(0, k + 1), ...rest]); continue; }
      units.push([l.slice(0, k + 1), ...rest.slice(0, BLOCK_ROWS)]);
      for (let i = BLOCK_ROWS; i < rest.length; i += BLOCK_ROWS) units.push(rest.slice(i, i + BLOCK_ROWS));
      continue;
    }
    const parts = splitRow(l);
    for (let i = 0; i < parts.length; i += BLOCK_ROWS) units.push(parts.slice(i, i + BLOCK_ROWS));
  }
  const blocks = [];
  let cur = [];
  for (const u of units) {
    if (u.length > BLOCK_ROWS) { if (cur.length) blocks.push(title ? [title, ...cur] : cur); cur = []; blocks.push(u); continue; }
    if (cur.length + u.length > BLOCK_ROWS) { blocks.push(title ? [title, ...cur] : cur); cur = []; }
    cur = cur.concat(u);
  }
  if (cur.length) blocks.push(title ? [title, ...cur] : cur);
  return blocks;
}

/** 整章：按镜号走，带着最近一次光幕上的字往后传；返回 Map(shot_id → spec)。chapterShots 含已撤的插入镜 */
export function panelSpecsOfChapter(chapterShots, durOf = (s) => s.duration) {
  const out = new Map();
  let carry = [];
  for (const s of [...(chapterShots || [])].sort((a, b) => Number(a.idx) - Number(b.idx))) {
    if (s.mode === 'ui_insert' || /^\s*插入[：:]/.test(String(s.visual || ''))) { const l = insertPanelLines(s); if (l.length) carry = l; continue; }
    if (s.status === 'obsolete') continue;
    const spec = panelSpecOf(s, durOf(s), { carry });
    if (spec) { out.set(s.id, spec); carry = spec.lines; }
    else { const own = systemPanelLines(s.dialogue); if (own.length && PANEL_RE.test(String(s.visual || '') + String(s.sub_shots || ''))) carry = own; }
  }
  return out;
}

/** ffmpeg 滤镜：光幕缩到画宽 32%，往人物那侧微微转（透视），半透明；每段光幕时间按块数等分，每块浮现 0.35 s、淡出 0.3 s，上下浮动 4 像素。第 k 块是输入 k+1 */
export function panelFilter(spec, w, h, nBlocks = 1) {
  const pw = Math.round(w * (spec.side === 'center' ? 0.44 : 0.4) / 2) * 2;
  const x = spec.side === 'left' ? Math.round(w * 0.05) : spec.side === 'center' ? Math.round((w - pw) / 2) : Math.round(w * 0.55);
  const y = Math.round(h * 0.06);
  const tilt = spec.side === 'left' ? 'x0=0:y0=H*0.07:x1=W:y1=0:x2=0:y2=H*0.93:x3=W:y3=H' : spec.side === 'right' ? 'x0=0:y0=0:x1=W:y1=H*0.07:x2=0:y2=H:x3=W:y3=H*0.93' : 'x0=0:y0=0:x1=W:y1=0:x2=0:y2=H:x3=W:y3=H';
  const slots = [];
  for (const win of spec.windows) { const d = (win.end - win.start) / nBlocks; for (let b = 0; b < nBlocks; b++) slots.push({ b, start: win.start + b * d, end: win.start + (b + 1) * d }); }
  const parts = [];
  for (let b = 0; b < nBlocks; b++) {
    const mine = slots.filter((x2) => x2.b === b);
    parts.push('[' + (b + 1) + ']scale=' + pw + ':-1,format=rgba,perspective=' + tilt + ':sense=destination,colorchannelmixer=aa=0.93,split=' + mine.length + mine.map((_, i2) => '[s' + b + '_' + i2 + ']').join(''));
  }
  let last = '0:v'; let n = 0;
  const byB = {};
  slots.forEach((sl, k) => {
    byB[sl.b] = (byB[sl.b] || 0);
    const lab = 's' + sl.b + '_' + byB[sl.b]; byB[sl.b] += 1;
    const st = sl.start.toFixed(2); const out = Math.max(sl.start + 0.4, sl.end - 0.3).toFixed(2);
    parts.push('[' + lab + ']fade=in:st=' + st + ':d=0.35:alpha=1,fade=out:st=' + out + ':d=0.3:alpha=1[p' + k + ']');
    const o = k === slots.length - 1 ? 'v' : 'o' + k;
    parts.push('[' + last + '][p' + k + "]overlay=x=" + x + ":y='" + y + "+4*sin(2*PI*t/3)':enable='between(t," + st + ',' + sl.end.toFixed(2) + ")'[" + o + ']');
    last = o; n += 1;
  });
  return parts.join(';');
}

/**
 * 给一条分镜视频叠光幕；没有要叠的返回原路径。产物按（视频、规格）缓存在 workDir。
 * compose(lines, out) 画光幕 PNG（默认本机 compose_ui.py panel_float）。
 */
export async function overlayPanel({ input, shot, workDir, dur, spec: given, compose, run = (a) => runFfmpeg(a, { timeoutMs: 5 * 60 * 1000 }), probe = probeVideoInfo }) {
  const spec = given !== undefined ? given : panelSpecOf(shot, dur);
  if (!spec || !spec.windows.length) return { path: input, spec: null };
  const st = fs.statSync(input);
  const key = crypto.createHash('md5').update(input + st.size + st.mtimeMs + JSON.stringify(spec) + PANEL_STYLE).digest('hex').slice(0, 12);
  fs.mkdirSync(workDir, { recursive: true });
  const out = path.join(workDir, 'panel_' + key + '.mp4');
  if (fs.existsSync(out) && fs.statSync(out).size > 0) return { path: out, spec };
  const blocks = panelBlocks(spec.lines);
  const pngs = [];
  for (let k = 0; k < blocks.length; k++) { const f = path.join(workDir, 'panel_' + key + '_' + k + '.png'); await (compose || composePanel)(blocks[k], f); pngs.push(f); }
  const info = await probe(input);
  const w = info.width || 1280; const h = info.height || 720;
  const args = ['-y', '-i', input, ...pngs.flatMap((f) => ['-loop', '1', '-i', f]), '-filter_complex', panelFilter(spec, w, h, pngs.length), '-map', '[v]', '-map', '0:a?', '-shortest', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'copy', out];
  await run(args);
  return { path: out, spec };
}

// 异步跑：导出时逐块合成光幕，同步调用会卡住 4610 的事件循环（12-13 导出期间 wait-status 超时）
export async function composePanel(lines, out, { python = process.env.IC_RIG_PYTHON || 'python', script = path.join(ROOT, 'tools', 'ui_master', 'compose_ui.py') } = {}) {
  await new Promise((resolve, reject) => execFile(python, ['-X', 'utf8', script, 'panel_float', out, ...lines], { timeout: 60000, windowsHide: true }, (e) => (e ? reject(e) : resolve())));
}

/**
 * 导出时给本章各镜叠光幕（三条导出路都调：export 接口、assemble_video、post_produce_chapter）。
 * shots 与 inputs 一一对应；光幕字的 carry 用本章全部分镜（含已撤的插入镜）。叠失败的镜用原片、报一句，不挡导出。
 * 项目 context.panel_overlay === false 时不叠。
 */
export async function applyPanelOverlays({ projectId, chapter, shots, inputs, report = () => {}, listAll, workDir, overlay = overlayPanel }) {
  const { Shots, Projects } = await import('./db.js');
  const { projectDir } = await import('./config.js');
  try { const p = Projects.get(projectId); if (p && p.context && p.context.panel_overlay === false) return { inputs, overlaid: [] }; } catch { /* 读不到项目设置就照常叠 */ }
  const every = (listAll || (() => Shots.list(projectId, { includeObsolete: true })))();
  const chs = chapter ? [chapter] : [...new Set((shots || []).map((s) => s && s.chapter).filter(Boolean))];
  const specs = new Map();
  for (const ch of chs) for (const [k, v] of panelSpecsOfChapter(every.filter((s) => s.chapter === ch))) specs.set(k, v);
  if (!specs.size) return { inputs, overlaid: [] };
  const dir = workDir || path.join(projectDir(projectId), 'post', 'panel_overlay');
  const out = [...inputs]; const overlaid = [];
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i]; const spec = s && specs.get(s.id);
    if (!spec || !out[i]) continue;
    try {
      const r = await overlay({ input: out[i], shot: s, spec, workDir: dir });
      if (r.spec) { out[i] = r.path; overlaid.push(s.idx); }
    } catch (e) { report('第' + s.idx + '镜光幕合成失败，用原片：' + String((e && e.message) || e).slice(0, 120)); }
  }
  if (overlaid.length) report('叠光幕 ' + overlaid.length + ' 镜：第' + overlaid.join('、') + '镜');
  return { inputs: out, overlaid };
}
