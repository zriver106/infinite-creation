// 光幕后期合成（Andy 12-13「系统界面一个字没有 看着很奇怪」「类似的镜头都要不得」；总导定以对照片 R14 为准）：
// 视频模型不画光幕，提示词只让人物看向画面上半部留空的一侧；导出时本机把带字的光幕叠在那里，跟人物同框，浮现、轻微浮动、淡出。
// 字取本镜光幕那几刻里的【…】（必见原文），没有就取系统台词；一个字都没有就不叠（不出空面板）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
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
/** 光幕上的字：先本镜写明的，再 carry（本章前面最近一次光幕上的字，含已撤的插入镜），再本镜系统台词 */
export function panelLinesOf(text, dialogue, carry = []) {
  const own = ownPanelLines(text);
  if (own.length) return own;
  if (carry && carry.length) return carry.slice(0, MAX_LINES);
  return systemPanelLines(dialogue);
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
  const m = p.match(/(screen-left|screen-right)[^.]{0,60}(open|empty|stays)|(open|empty)[^.]{0,60}(screen-left|screen-right)/i);
  if (m) return /left/i.test(m[0]) ? 'left' : 'right';
  if (/from behind/i.test(p)) return 'center';
  return 'right';
}

/** 本镜要叠的光幕：{ windows:[{start,end}], lines, side } 或 null。插入镜、没写光幕、没字的都不叠 */
export function panelSpecOf(shot, dur, { carry = [] } = {}) {
  if (!shot || shot.mode === 'ui_insert') return null;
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

/** ffmpeg 滤镜：光幕缩到画宽 32%，往人物那侧微微转（透视），半透明，每段浮现 0.35 s、淡出 0.3 s，上下浮动 4 像素 */
export function panelFilter(spec, w, h) {
  const pw = Math.round(w * (spec.side === 'center' ? 0.4 : 0.32) / 2) * 2;
  const x = spec.side === 'left' ? Math.round(w * 0.08) : spec.side === 'center' ? Math.round((w - pw) / 2) : Math.round(w * 0.6);
  const y = Math.round(h * (spec.side === 'center' ? 0.06 : 0.1));
  const tilt = spec.side === 'left' ? 'x0=0:y0=H*0.07:x1=W:y1=0:x2=0:y2=H*0.93:x3=W:y3=H' : spec.side === 'right' ? 'x0=0:y0=0:x1=W:y1=H*0.07:x2=0:y2=H:x3=W:y3=H*0.93' : 'x0=0:y0=0:x1=W:y1=0:x2=0:y2=H:x3=W:y3=H';
  const parts = ['[1]scale=' + pw + ':-1,format=rgba,perspective=' + tilt + ':sense=destination,colorchannelmixer=aa=0.93,split=' + spec.windows.length + spec.windows.map((_, i) => '[s' + i + ']').join('')];
  let last = '0:v';
  spec.windows.forEach((win, i) => {
    const st = win.start.toFixed(2); const out = Math.max(win.start + 0.4, win.end - 0.3).toFixed(2);
    parts.push('[s' + i + ']fade=in:st=' + st + ':d=0.35:alpha=1,fade=out:st=' + out + ':d=0.3:alpha=1[p' + i + ']');
    const o = i === spec.windows.length - 1 ? 'v' : 'o' + i;
    parts.push('[' + last + '][p' + i + "]overlay=x=" + x + ":y='" + y + "+4*sin(2*PI*t/3)':enable='between(t," + st + ',' + win.end.toFixed(2) + ")'[" + o + ']');
    last = o;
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
  const key = crypto.createHash('md5').update(input + st.size + st.mtimeMs + JSON.stringify(spec)).digest('hex').slice(0, 12);
  fs.mkdirSync(workDir, { recursive: true });
  const out = path.join(workDir, 'panel_' + key + '.mp4');
  if (fs.existsSync(out) && fs.statSync(out).size > 0) return { path: out, spec };
  const png = path.join(workDir, 'panel_' + key + '.png');
  (compose || composePanel)(spec.lines, png);
  const info = await probe(input);
  const w = info.width || 1280; const h = info.height || 720;
  const args = ['-y', '-i', input, '-loop', '1', '-i', png, '-filter_complex', panelFilter(spec, w, h), '-map', '[v]', '-map', '0:a?', '-shortest', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'copy', out];
  await run(args);
  return { path: out, spec };
}

export function composePanel(lines, out, { python = process.env.IC_RIG_PYTHON || 'python', script = path.join(ROOT, 'tools', 'ui_master', 'compose_ui.py') } = {}) {
  execFileSync(python, ['-X', 'utf8', script, 'panel_float', out, ...lines], { stdio: 'ignore', timeout: 60000, windowsHide: true });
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
