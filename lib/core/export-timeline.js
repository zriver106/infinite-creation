// 导出时间线（总导 12-15：审片给的成片时间点一律以交付\EPn.mp4 当前这一版为准对镜号；
// 以前意见按旧片时间折算镜号，重出后时长变了，意见挂到了前后一镜上，重写和验收都没起作用）。
// 每次导出在成片旁边写一份 <成片>.timeline.json：每镜在成片里的起止秒。按时间挂意见时读交付记录里当前这一版的时间线。
import fs from 'node:fs';
import path from 'node:path';
import { projectDir } from './config.js';

export const timelineRelOf = (exportRel) => String(exportRel || '').replace(/\.[^.\/\\]+$/, '') + '.timeline.json';

/** 由各镜合成用的片段时长算时间线。shots 与 durations 一一对应。 */
export function buildTimeline(shots, durations) {
  const out = []; let t = 0;
  for (let i = 0; i < (shots || []).length; i++) {
    const d = Number(durations[i]) || 0;
    out.push({ idx: shots[i].idx, shot_id: shots[i].id, start: Math.round(t * 1000) / 1000, end: Math.round((t + d) * 1000) / 1000 });
    t += d;
  }
  return out;
}

/** 导出时调用：probe 每个合成片段的时长写时间线；写不成不挡导出（返回 null）。 */
export async function writeExportTimeline({ projectId, chapter, exportRel, shots, inputs, probe }) {
  try {
    if (!exportRel || !Array.isArray(shots) || !Array.isArray(inputs) || shots.length !== inputs.length) return null;
    const durs = [];
    for (const f of inputs) { const info = await probe(f); durs.push(Number(info && info.duration) || 0); }
    const doc = { chapter: chapter || '', export: exportRel, at: Date.now(), shots: buildTimeline(shots, durs) };
    const abs = path.join(projectDir(projectId), timelineRelOf(exportRel));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify(doc, null, 1));
    return doc;
  } catch { return null; }
}

/** 交付记录里本章当前这一版（最后一条成功交付）的导出路径。 */
export function deliveredExportOf(projectId, chapter, { read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  let lines = [];
  try { lines = read(path.join(projectDir(projectId), 'logs', 'delivery.jsonl')).split(/\r?\n/).filter(Boolean); } catch { return ''; }
  for (let i = lines.length - 1; i >= 0; i--) {
    try { const d = JSON.parse(lines[i]); if (d.chapter === chapter && d.status === 'ok' && d.exportRel) return d.exportRel; } catch { /* 坏行跳过 */ }
  }
  return '';
}

/** 当前交付版的时间线；没有（旧导出没写）返回 null。 */
export function deliveredTimeline(projectId, chapter, deps = {}) {
  const rel = deliveredExportOf(projectId, chapter, deps);
  if (!rel) return null;
  try { return JSON.parse((deps.read || ((f) => fs.readFileSync(f, 'utf8')))(path.join(projectDir(projectId), timelineRelOf(rel)))); } catch { return null; }
}

/** 「3:13.5」「03:13.5」「193.5」「1:02:03」→ 秒；不认识返回 NaN */
export function parseTimecode(s) {
  const t = String(s || '').trim().replace(/[：]/g, ':');
  if (!t) return NaN;
  const parts = t.split(':').map(Number);
  if (parts.some((x) => !Number.isFinite(x))) return NaN;
  return parts.reduce((a, x) => a * 60 + x, 0);
}
/** 「3:13.5–3:15」「3:13.5」→ [a, b] */
export function parseTimeRange(s) {
  const m = String(s || '').split(/\s*[–\-~～—至到]\s*/).filter(Boolean);
  const a = parseTimecode(m[0]); const b = m.length > 1 ? parseTimecode(m[1]) : a;
  return Number.isFinite(a) && Number.isFinite(b) ? [Math.min(a, b), Math.max(a, b)] : null;
}

/** 时间段 [a,b] 落在哪几镜（主镜），再带上前后各 1 镜（邻镜）。返回 { main:[行], neighbors:[行] } */
export function shotsForTime(timeline, a, b) {
  const rows = (timeline && timeline.shots) || [];
  const hit = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.start < b + 1e-6 && r.end > a - 1e-6 && !(r.end <= a && b > a));
  if (!hit.length) return { main: [], neighbors: [] };
  // 时间段两头只压进一镜不到 1 秒（看片时按秒估的误差）：那一镜算邻镜，不算问题镜（12-15 第1章 02:34.5 压到第14镜结尾 0.08 秒）
  const ov = (r) => Math.min(r.end, b) - Math.max(r.start, a);
  while (b - a > 1 && hit.length > 1 && ov(hit[0].r) < 1) hit.shift();
  while (b - a > 1 && hit.length > 1 && ov(hit[hit.length - 1].r) < 1) hit.pop();
  const lo = hit[0].i; const hi = hit[hit.length - 1].i;
  const neighbors = [rows[lo - 1], rows[hi + 1]].filter(Boolean);
  return { main: hit.map((x) => x.r), neighbors };
}

/**
 * 带成片时间的意见（item.time = 「3:13.5–3:15」，以交付\EPn.mp4 当前这一版为准）展开成按镜意见：
 * 落到的镜挂原文，前后各 1 镜挂邻镜意见（总导 12-15：时间折算错一镜也能被核到）。
 * 没给 time 的原样返回。当前交付版没有时间线（旧导出）就报错，不按旧片猜镜号。
 */
export function expandTimedNotes(projectId, items, deps = {}) {
  const out = []; const errors = []; const cache = new Map();
  for (const raw of items || []) {
    if (!raw || !raw.time) { out.push(raw); continue; }
    const chapter = String(raw.chapter || '').trim();
    if (!cache.has(chapter)) cache.set(chapter, (deps.timelineOf || ((ch) => deliveredTimeline(projectId, ch)))(chapter));
    const tl = cache.get(chapter);
    if (!tl) { errors.push({ item: raw, error: chapter + '当前交付版没有时间线（旧导出），请按镜号挂，或重新导出后再按时间挂' }); continue; }
    const r = parseTimeRange(raw.time);
    if (!r) { errors.push({ item: raw, error: '时间看不懂：' + raw.time }); continue; }
    const { main, neighbors } = shotsForTime(tl, r[0], r[1]);
    if (!main.length) { errors.push({ item: raw, error: raw.time + ' 超出' + chapter + '当前交付版时长' }); continue; }
    const tag = '（交付版 ' + raw.time + '）';
    const { time, idx, shot_id, ...rest } = raw;   // eslint-disable-line no-unused-vars
    // 交付版里的镜后来按切点拆了（原镜作废）：按时间落到拆出来的现役镜上（总导 12-15：原镜号要能映射到新镜）
    const down = (row, x, y) => {
      const ds = (deps.descendantsOf && deps.descendantsOf(row.shot_id)) || [];
      if (!ds.length) return [row];
      const hit = x == null ? ds : ds.filter((d) => d.start < y - row.start + 0.5 && d.end > x - row.start - 0.5);
      return (hit.length ? hit : ds).map((d) => ({ shot_id: d.shot.id, idx: d.shot.idx }));
    };
    for (const m0 of main) for (const m of down(m0, r[0], r[1])) out.push({ ...rest, shot_id: m.shot_id, idx: m.idx, text: tag + raw.text });
    const at = main.map((m) => m.idx).join('、');
    for (const n0 of neighbors) for (const n of down(n0)) out.push({ ...rest, shot_id: n.shot_id, idx: n.idx, neighbor_of: at, text: '【邻镜意见：成片 ' + raw.time + ' 落在第' + at + '镜，本镜画面涉及同一人物、道具或位置时照改，不涉及就不用改】' + raw.text });
  }
  return { items: out, errors };
}
