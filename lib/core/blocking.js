// 站位表（总导 11-28：站位表进 IC，作为人物位置的唯一数据来源；数据由站位会话出，经 PUT /api/projects/:id/blocking 导入）。
// 按章存：<项目>/blocking/<章名>.json
//   { chapter, updated_at, scenes: [
//       { no: 1, scene_id: 'L09-牡丹厅', shots: [1, 4], note,
//         people: [ { role: '江澈', seat: 'T7-S4' | at: [x, y], yaw?, pose?: 'sit'|'stand', shots?: [a, b], to?: { seat|at, yaw?, pose? }, note } ],
//         empty: ['T1-S3', 'T1-S4'],                 // 空座（提示词写「空着」）
//         crowd: { per_table: 7, tables: { T1: 0 } } // 背景人：每桌几人（有名人物另算），个别桌另写
//       } ] }
// 座位号对母本 seats（坐标、朝向取母本，表里写了 yaw 以表为准）；站位点直接写 at 坐标。people.shots 写了就只在这些镜生效（人物换座按区间切换）。
// to：本镜里走到哪（尾帧位置），落机位时作为 only:'last' 的那一条。
import fs from 'node:fs';
import path from 'node:path';
import { projectDir } from './index.js';
import { getSceneMaster } from './scene-master.js';
import { screenSide, hfovOf, yawDelta, bearing } from './camera-rig.js';

const arr = (x) => (Array.isArray(x) ? x : []);
const safe = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '_').trim();
export const blockingDir = (projectId) => path.join(projectDir(projectId), 'blocking');
export const blockingFile = (projectId, chapter) => path.join(blockingDir(projectId), safe(chapter) + '.json');
const chNo = (c) => { const m = String(c || '').match(/\d+/); return m ? Number(m[0]) : NaN; };

/** 校验、规整一章站位表。返回 { doc, errors }；有错不存。 */
export function normalizeBlocking(projectId, input) {
  const errors = [];
  const chapter = String((input && input.chapter) || '').trim();
  if (!chapter) errors.push('缺 chapter（例：第17章）');
  const scenes = [];
  arr(input && input.scenes).forEach((s0, i) => {
    const s = s0 || {}; const tag = '第' + (i + 1) + '个场';
    const sm = getSceneMaster(projectId, s.scene_id);
    if (!sm) { errors.push(tag + '：场景母本不存在 ' + s.scene_id); return; }
    const seats = new Map(arr(sm.master.seats).map((x) => [x.id, x]));
    const range = (r, where) => { if (r == null) return null; if (!Array.isArray(r) || r.length !== 2 || !r.every(Number.isInteger) || r[0] > r[1]) { errors.push(where + '：shots 要写 [起镜, 止镜]'); return null; } return r; };
    const pos = (p, where) => {
      if (p.seat) { if (!seats.has(p.seat)) errors.push(where + '：母本没有座位 ' + p.seat); return { seat: p.seat }; }
      if (Array.isArray(p.at) && p.at.length === 2 && p.at.every((v) => typeof v === 'number')) return { at: p.at };
      errors.push(where + '：要写 seat（座位号）或 at:[x,y]'); return {};
    };
    const people = arr(s.people).map((p0, k) => {
      const p = p0 || {}; const where = tag + ' ' + (p.role || '第' + (k + 1) + '人');
      if (!p.role) errors.push(where + '：缺 role');
      const out = { role: String(p.role || ''), ...pos(p, where), ...(p.yaw != null ? { yaw: Number(p.yaw) } : {}), pose: p.pose === 'stand' || p.pose === 'sit' ? p.pose : (p.seat ? 'sit' : 'stand'), ...(p.note ? { note: String(p.note) } : {}) };
      const r = range(p.shots, where); if (r) out.shots = r;
      if (p.to) out.to = { ...pos(p.to, where + ' 的 to'), ...(p.to.yaw != null ? { yaw: Number(p.to.yaw) } : {}), pose: p.to.pose === 'sit' || p.to.pose === 'stand' ? p.to.pose : (p.to.seat ? 'sit' : 'stand') };
      return out;
    });
    // 空座：写座位号字符串（整场都空），或 { seat, shots:[起,止] }（只在这几镜空）
    const empty = arr(s.empty).map((e) => (typeof e === 'string' ? { seat: e } : { seat: String((e && e.seat) || ''), ...(e && e.shots ? { shots: range(e.shots, tag + ' 空座 ' + e.seat) } : {}) }));
    for (const e of empty) if (!seats.has(e.seat)) errors.push(tag + '：空座 ' + e.seat + ' 母本里没有');
    const r = range(s.shots, tag);
    if (!r) errors.push(tag + '：缺 shots 区间');
    // 背景人：per_table（每桌几人，不含有名人物）+ tables（个别桌）；或 seated_per_table（每桌总人数，含有名人物，算的时候扣掉）；没有桌的地点写 total（例「6-10」）
    const c = s.crowd && typeof s.crowd === 'object' ? s.crowd : null;
    const crowd = c ? {
      per_table: Number(c.per_table) || 0,
      tables: c.tables && typeof c.tables === 'object' ? c.tables : {},
      ...(c.seated_per_table && typeof c.seated_per_table === 'object' ? { seated_per_table: c.seated_per_table } : {}),
      ...(c.total != null ? { total: String(c.total) } : {}),
      ...(c.note ? { note: String(c.note) } : {}),
    } : null;
    scenes.push({ no: s.no != null ? s.no : i + 1, scene_id: s.scene_id, shots: r, ...(s.note ? { note: String(s.note) } : {}), people, empty, crowd });
  });
  return { doc: { chapter, updated_at: Date.now(), scenes }, errors };
}

/**
 * 站位会话的草案格式 → 本格式（总导 11-28：站位已按草案出了第 16、17 章，不让它重出）。
 * 草案：一章一个数组，每场 { chapter, scene:'第1场', scene_master, shots, entries:[{ role, kind:'seat'|'point', ref, pos, yaw, pose, shots, note }],
 *        moves:[{ role, shot, from_ref, to_ref, path }], empty_seats:[{ ref:'T1 除 S9、S10' | 'T1 全部 S1-S10' | 'T1-S9、S10', shots }],
 *        crowd:{ seated_per_table | total, standing, note } }。
 * 走位：那一镜单列一条（起点 = 同角色同 ref 的条目坐标 / 方括号坐标 / 上一条，终点 = 座位号 / 同名点位 / 路线最后一点），同镜的其他条目让位。
 */
export function fromDraftFormat(projectId, list) {
  const scenesIn = arr(list); if (!scenesIn.length) return null;
  const chapter = String(scenesIn[0].chapter || '');
  const out = [];
  for (const s of scenesIn) {
    const sm = getSceneMaster(projectId, s.scene_master); const M = sm ? sm.master : { seats: [] };
    const seatIds = new Set(arr(M.seats).map((x) => x.id));
    const refPos = new Map();   // 本章各点位 ref → 坐标
    for (const x of scenesIn) for (const e of arr(x.entries)) if (e.kind === 'point' && Array.isArray(e.pos)) refPos.set(e.ref, { at: e.pos, yaw: e.yaw });
    const where = (ref, fallback) => {
      const t = String(ref || '');
      if (seatIds.has(t)) return { seat: t };
      const b = t.match(/\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]/); if (b) return { at: [Number(b[1]), Number(b[2])] };
      if (refPos.has(t)) return { at: refPos.get(t).at, yaw: refPos.get(t).yaw };
      return fallback || null;
    };
    const people = [];
    for (const e of arr(s.entries)) {
      if (!e.role) continue;
      const p = e.kind === 'seat' && seatIds.has(e.ref) ? { seat: e.ref } : Array.isArray(e.pos) ? { at: e.pos } : where(e.ref);
      if (!p) continue;
      people.push({ role: e.role, ...p, ...(e.yaw != null ? { yaw: e.yaw } : {}), pose: e.pose || (p.seat ? 'sit' : 'stand'), ...(Array.isArray(e.shots) ? { shots: e.shots } : {}), ...(e.note ? { note: e.note } : {}) });
    }
    for (const m of arr(s.moves)) {
      const prevE = people.filter((p) => p.role === m.role && (!p.shots || p.shots[0] <= m.shot)).sort((a, b) => ((a.shots || [0])[0]) - ((b.shots || [0])[0])).pop();
      const from = where(m.from_ref, prevE ? (prevE.seat ? { seat: prevE.seat } : { at: prevE.at, yaw: prevE.yaw }) : null);
      const last = arr(m.path).slice(-1)[0];
      const to = where(m.to_ref, Array.isArray(last) ? { at: last } : null);
      if (!from || !to) continue;
      people.push({ role: m.role, ...from, pose: from.seat ? 'sit' : 'stand', shots: [m.shot, m.shot], to: { ...to, pose: to.seat ? 'sit' : 'stand' }, move: true, ...(m.note ? { note: m.note } : {}) });
    }
    const empty = [];
    for (const e of arr(s.empty_seats)) {
      const t = String(e.ref || ''); const tm = t.match(/^(T\d+)/); if (!tm) continue;
      const table = tm[1]; const all = arr(M.seats).filter((x) => x.table === table).map((x) => x.id);
      const nums = [...t.replace(/^T\d+(-S\d+)?/, (m0) => m0.replace(/^T\d+/, '')).matchAll(/S(\d+)/g)].map((m) => table + '-S' + m[1]);
      const first = t.match(/^T\d+-S\d+/); if (first) nums.unshift(first[0]);
      let ids;
      if (/除/.test(t)) ids = all.filter((id) => !nums.includes(id));
      else if (/全部|全空/.test(t)) ids = all;
      else { const rg = t.match(/S(\d+)\s*-\s*S(\d+)/); ids = rg ? all.filter((id) => { const n = Number(id.split('-S')[1]); return n >= Number(rg[1]) && n <= Number(rg[2]); }) : [...new Set(nums)]; }
      for (const id of ids) empty.push({ seat: id, ...(Array.isArray(e.shots) ? { shots: e.shots } : {}) });
    }
    const c = s.crowd || null;
    out.push({ no: s.scene || out.length + 1, scene_id: s.scene_master, shots: s.shots, ...(s.note ? { note: s.note } : {}), people, empty, crowd: c ? { ...(c.seated_per_table ? { seated_per_table: c.seated_per_table } : {}), ...(c.total != null ? { total: c.total } : {}), ...(c.note ? { note: c.note } : {}) } : null });
  }
  return { chapter, scenes: out };
}

export function saveBlocking(projectId, doc) {
  const f = blockingFile(projectId, doc.chapter);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (fs.existsSync(f)) { const h = path.join(blockingDir(projectId), 'history'); fs.mkdirSync(h, { recursive: true }); fs.copyFileSync(f, path.join(h, safe(doc.chapter) + '_' + Date.now() + '.json')); }
  fs.writeFileSync(f, JSON.stringify(doc, null, 1));
  return f;
}
export function loadBlocking(projectId, chapter) {
  try { return JSON.parse(fs.readFileSync(blockingFile(projectId, chapter), 'utf8')); } catch { return null; }
}

/** 母本座位 → 坐标；座位不在母本时返回 null。 */
function resolvePos(M, p) {
  if (p.seat) { const s = arr(M.seats).find((x) => x.id === p.seat); if (!s) return null; return { x: s.at[0], y: s.at[1], yaw: p.yaw != null ? p.yaw : s.yaw, seat: s.id, table: s.table }; }
  if (Array.isArray(p.at)) return { x: p.at[0], y: p.at[1], yaw: p.yaw != null ? p.yaw : 0 };
  return null;
}

/**
 * 某一镜的站位：{ scene, scene_id, people:[{ role, x, y, yaw, pose, seat?, table?, to? }], empty:[{ seat, table, x, y }], crowd } 或 null（没表 / 镜号不在任何场里）。
 * sceneId 给了就只认这个地点的场。
 */
export function blockingForShot(projectId, shot, { sceneId = '' } = {}) {
  const doc = loadBlocking(projectId, shot.chapter);
  if (!doc) return null;
  const idx = Number(shot.idx);
  const sc = arr(doc.scenes).find((s) => Array.isArray(s.shots) && idx >= s.shots[0] && idx <= s.shots[1] && (!sceneId || s.scene_id === sceneId));
  if (!sc) return null;
  const sm = getSceneMaster(projectId, sc.scene_id); if (!sm) return null;
  const M = sm.master;
  const here = arr(sc.people).filter((p) => !p.shots || (idx >= p.shots[0] && idx <= p.shots[1]));
  // 同一人这一镜有走位条目（带 to）时，以走位那条为准，同镜的其他条目让位
  const moving = new Set(here.filter((p) => p.to).map((p) => p.role));
  const people = [];
  for (const p of here) {
    if (moving.has(p.role) && !p.to) continue;
    const a = resolvePos(M, p); if (!a) continue;
    const to = p.to ? resolvePos(M, p.to) : null;
    people.push({ role: p.role, ...a, pose: p.pose || 'sit', ...(to ? { to: { ...to, pose: p.to.pose || 'stand' } } : {}) });
  }
  const empty = arr(sc.empty).map((e) => (typeof e === 'string' ? { seat: e } : e))
    .filter((e) => !e.shots || (idx >= e.shots[0] && idx <= e.shots[1]))
    .map((e) => { const s = arr(M.seats).find((x) => x.id === e.seat); return s ? { seat: s.id, table: s.table, x: s.at[0], y: s.at[1] } : null; }).filter(Boolean);
  return { scene: sc.no, scene_id: sc.scene_id, shots: sc.shots, people, empty, crowd: sc.crowd || null, master: M };
}

/** 在这个机位的横向视场里（含边缘）：0 完全在画里，1 在画边（frame_fill 之外、视场之内），-1 不在画里。 */
export function inView(cam, x, y) {
  const s = screenSide({ pos: cam.pos, yaw: cam.yaw, lens_mm: cam.lens_mm }, [x, y]);
  if (s.inFrame) return 0;
  const hf = hfovOf(cam.lens_mm || 28) / 2; const d = yawDelta(cam.yaw, bearing(cam.pos, [x, y]));
  return Math.abs(d) <= hf ? 1 : -1;
}

/**
 * 站位表 → camera_rig.people（总导 11-28：视野里已经定座 / 定站位的有名人物全部列入，不只列有戏的）。
 * 首帧机位视野里的人列一条；有 to（本镜走位）的，尾帧位置另列一条 only:'last'。画边上的人标 edge + offscreen（校验不按「必须拍全」卡）。
 */
export function rigPeopleFromBlocking(bk, rig) {
  if (!bk || !rig || !rig.first) return [];
  const out = [];
  const camF = rig.first; const camL = rig.last || null;
  for (const p of bk.people) {
    const base = { x: p.x, y: p.y, yaw: p.yaw, pose: p.pose, role: p.role, ...(p.seat ? { seat: p.seat, table: p.table } : {}) };
    const vF = inView(camF, p.x, p.y);
    if (p.to) {
      if (vF >= 0) out.push({ ...base, only: 'first', ...(vF === 1 ? { edge: true, offscreen: true } : {}) });
      const camT = camL || camF; const t = p.to; const vT = inView(camT, t.x, t.y);
      if (vT >= 0) out.push({ x: t.x, y: t.y, yaw: t.yaw, pose: t.pose, role: p.role, only: 'last', ...(t.seat ? { seat: t.seat, table: t.table } : {}), ...(vT === 1 ? { edge: true, offscreen: true } : {}) });
      continue;
    }
    const vL = camL ? inView(camL, p.x, p.y) : -1;
    if (vF < 0 && vL < 0) continue;
    // 机位运动让人只在一头的画里（站位 12-04 第1章第6镜：首帧在画里、尾帧摇出画，整条不标 offscreen，校验报「尾帧不在画里」，
    // 落机位 LLM 写了 offscreen 也被按表重填覆盖）：拆成 only:first ＋ only:last，出画的那一头标 offscreen
    if (camL && (vF < 0) !== (vL < 0)) {
      out.push({ ...base, only: 'first', ...(vF !== 0 ? { edge: true, offscreen: true } : {}) });
      out.push({ ...base, only: 'last', ...(vL !== 0 ? { edge: true, offscreen: true } : {}) });
      continue;
    }
    out.push({ ...base, ...(vF === 1 || (vF < 0 && vL >= 0) ? { edge: true, offscreen: true } : {}) });
  }
  return out;
}

/** 给落机位的 LLM 看的站位摘要：谁在哪个座位 / 点位、朝向，本镜走位，空座。 */
export function blockingBrief(bk) {
  if (!bk) return '';
  const pp = bk.people.map((p) => p.role + '：' + (p.seat || '(' + p.x + ',' + p.y + ')') + ' 朝向 ' + p.yaw + (p.pose === 'stand' ? ' 站' : ' 坐') + (p.to ? ' → 本镜走到 ' + (p.to.seat || '(' + p.to.x + ',' + p.to.y + ')') + ' 朝向 ' + p.to.yaw : ''));
  return '站位表（第' + bk.scene + '场，镜 ' + bk.shots.join('–') + '；人物位置以它为准，不许改；机位要把分镜要求的人拍进来）：' + pp.join('；') + (bk.empty.length ? '；空座：' + bk.empty.map((e) => e.seat).join('、') : '');
}

/**
 * 分镜插镜后站位表跟着顺延（站位 12-04：测试项目第2、3章插了屏幕插入镜，后面镜号全挪了，站位表按镜号区间挂人，全错位，
 * 正在跑的 scene-mv 还按挪号前的站位落了机位）。纯函数：区间 [a,b]，a ≥ at 的整体 +n；a < at ≤ b 的（插在区间中间）b +n，
 * 插进来的镜继承它所在区间的人。返回 { doc, changed }。
 */
export function shiftBlockingDoc(doc, at, n = 1) {
  if (!doc || !Array.isArray(doc.scenes)) return { doc, changed: 0 };
  let changed = 0;
  const sh = (r) => {
    if (!Array.isArray(r) || r.length < 2) return r;
    let [a, b] = r.map(Number);
    if (a >= at) { a += n; b += n; } else if (b >= at) b += n; else return r;
    changed++; return [a, b];
  };
  for (const sc of doc.scenes) {
    sc.shots = sh(sc.shots);
    for (const p of sc.people || []) if (p.shots) p.shots = sh(p.shots);
    for (const e of sc.empty || []) if (e.shots) e.shots = sh(e.shots);
  }
  return { doc, changed };
}

/** 插镜后顺延本章站位表并记一笔：blocking/shift_log.jsonl，站位表里挂 review_needed（站位重落、保存新表后自然消失）。 */
export function shiftBlockingForInsert(projectId, chapter, at, { n = 1, why = '' } = {}) {
  const doc = loadBlocking(projectId, chapter);
  if (!doc) return { shifted: false };
  const { changed } = shiftBlockingDoc(doc, Number(at), n);
  if (!changed) return { shifted: false };
  const note = { at: Number(at), n, ts: Date.now(), why: why || '分镜插镜，后面镜号顺延', changed };
  doc.review_needed = [...(Array.isArray(doc.review_needed) ? doc.review_needed : []), note];
  saveBlocking(projectId, doc);
  try { fs.appendFileSync(path.join(blockingDir(projectId), 'shift_log.jsonl'), JSON.stringify({ chapter, ...note }) + '\n'); } catch { /* 日志写不进不影响 */ }
  return { shifted: true, changed };
}
