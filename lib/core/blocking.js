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
    const empty = arr(s.empty).map(String);
    for (const e of empty) if (!seats.has(e)) errors.push(tag + '：空座 ' + e + ' 母本里没有');
    const r = range(s.shots, tag);
    if (!r) errors.push(tag + '：缺 shots 区间');
    scenes.push({ no: s.no != null ? Number(s.no) : i + 1, scene_id: s.scene_id, shots: r, ...(s.note ? { note: String(s.note) } : {}), people, empty, crowd: s.crowd && typeof s.crowd === 'object' ? { per_table: Number(s.crowd.per_table) || 0, tables: s.crowd.tables && typeof s.crowd.tables === 'object' ? s.crowd.tables : {} } : null });
  });
  return { doc: { chapter, updated_at: Date.now(), scenes }, errors };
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
  const people = [];
  for (const p of arr(sc.people)) {
    if (p.shots && (idx < p.shots[0] || idx > p.shots[1])) continue;
    const a = resolvePos(M, p); if (!a) continue;
    const to = p.to ? resolvePos(M, p.to) : null;
    people.push({ role: p.role, ...a, pose: p.pose || 'sit', ...(to ? { to: { ...to, pose: p.to.pose || 'stand' } } : {}) });
  }
  const empty = arr(sc.empty).map((id) => { const s = arr(M.seats).find((x) => x.id === id); return s ? { seat: s.id, table: s.table, x: s.at[0], y: s.at[1] } : null; }).filter(Boolean);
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
