// 章节重拆后机位场景图自动迁移（总导 12-15）：旧镜作废后，它站位验收过的机位场景图还挂在旧镜 id 上，新镜一张没有，
// 出片时整个地点不送场景图，工位排法每镜各画各的（第1章 29 张挂在作废镜上）。
// 按镜头内容迁：落过机位的镜按机位朝向和位置（2.5 米内），没落的读分时段机位里的「朝南」「朝东北」，对上同地点旧镜验收过的图，朝向差 30° 以内、只取本章旧镜。
// 看不出朝向的不猜（12-15 空跑：按画面描述相似度配，一半配错），留给站位落机位。迁过去的记成借用（reused_from、migrated），和站位手工借用同一格式。
import fs from 'node:fs';
import path from 'node:path';
import { listSceneMasters, sceneMasterForAsset, sceneMasterDir } from './scene-master.js';
import { loadAccepted, saveAccepted } from './scene-mv.js';
import { rigOf } from './camera-rig.js';

const DIR_YAW = { 东北: 45, 东南: 135, 西南: 225, 西北: 315, 北: 0, 东: 90, 南: 180, 西: 270 };
const arr = (x) => (Array.isArray(x) ? x : []);
const yawDiff = (a, b) => Math.abs(((Number(a) - Number(b)) + 540) % 360 - 180);

/** 本镜首段机位朝向（度，北 0 顺时针）；看不出返回 null */
export function shotYawGuess(shot) {
  try { const r = rigOf(shot); const c = r && (r.first || r.cam || r); if (c && Number.isFinite(Number(c.yaw))) return Number(c.yaw); } catch {}
  const segs = String((shot && shot.sub_shots) || '').split('\n').map((x) => x.trim()).filter(Boolean);
  // 只认开场那一段（跳过黑场）：后面几段机位换了方向，拿来配开场的空场图会配错
  const first = segs.map((seg) => seg.split('｜')[1] || '').find((cam) => cam && !/^黑场/.test(cam.trim()));
  const m = first ? /朝(东北|东南|西北|西南|东|南|西|北)/.exec(first) : null;
  return m ? DIR_YAW[m[1]] : null;
}

/** 落过机位的镜的开场机位位置 [x, y]；没有返回 null */
export function shotPosOf(shot) {
  try { const r = rigOf(shot); const c = r && (r.first || r.cam || r); if (c && Array.isArray(c.pos) && c.pos.length >= 2 && c.pos.every((v) => Number.isFinite(Number(v)))) return c.pos.map(Number); } catch {}
  return null;
}

/** 本镜属于哪些母本地点（camera_rig.scene_id、绑定场景所属母本） */
function scenesOfShot(projectId, shot) {
  const ids = [];
  try { const r = rigOf(shot); if (r && r.scene_id) ids.push(r.scene_id); } catch {}
  for (const id of arr(shot.scene_ids)) { const m = sceneMasterForAsset(projectId, id); if (m && !ids.includes(m.scene_id)) ids.push(m.scene_id); }
  return ids;
}

const stillOk = (projectId, e) => { if (!e || !e.file || e.site_ok !== true || !e.cam) return false; try { return fs.statSync(path.join(sceneMasterDir(projectId), '..', e.file)).size === e.size; } catch { return false; } };

/**
 * 一个地点：给没有机位场景图的活镜从孤儿图（挂在作废 / 已删镜上的验收图）或锚点里挑同朝向的一张。
 * allShots：本项目全部镜（含作废，用来认孤儿属于哪章）。返回 { migrated:[], skipped:[] }；dry 只算不写。
 */
export function migrateSceneOrphans(projectId, sceneId, allShots, { chapters = null, shotIds = null, dry = false, now = Date.now(), getAsset = null } = {}) {
  const rec = loadAccepted(projectId, sceneId); rec.shots = rec.shots || {};
  const byId = new Map(arr(allShots).map((s) => [s.id, s]));
  const live = arr(allShots).filter((s) => s.status !== 'obsolete' && (!chapters || chapters.includes(s.chapter)) && (!shotIds || shotIds.includes(s.id)) && scenesOfShot(projectId, s).includes(sceneId));
  const liveAll = new Set(arr(allShots).filter((s) => s.status !== 'obsolete').map((s) => s.id));
  const orphans = Object.entries(rec.shots).filter(([k, e]) => !liveAll.has(k) && !e.migrated && stillOk(projectId, e)).map(([k, e]) => ({ id: k, e, chapter: (byId.get(k) || {}).chapter || '' }));
  // 只迁孤儿图：没有孤儿的地点不借锚点（借锚点会让整章改走锚点送图，那是另一件事，站位手工借）
  if (!orphans.length) return { scene_id: sceneId, orphans: 0, migrated: [], skipped: [] };
  const anchors = [];
  const migrated = []; const skipped = [];
  for (const s of live) {
    if (stillOk(projectId, rec.shots[s.id])) continue;
    const yaw = shotYawGuess(s);
    if (yaw == null) { skipped.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, why: '看不出机位朝向' }); continue; }
    const score = (c) => yawDiff(c.e.cam.yaw, yaw) + (c.chapter === s.chapter ? 0 : 10) + (c.anchor ? 20 : 0);
    // 只从本章旧镜（或旧镜已删、认不出章）里挑，朝向差 30° 以内：别章的图是别的戏，同地点也可能在门外
    // 落过机位的镜（camera_rig 有位置）还要位置对得上：机位相距 2.5 米以内（12-15 空跑：只比朝向会把店外的图迁进店内）
    const pos = shotPosOf(s);
    const near = (c) => !pos || (Array.isArray(c.e.cam.pos) && Math.hypot(c.e.cam.pos[0] - pos[0], c.e.cam.pos[1] - pos[1]) <= 2.5);
    const pool = [...orphans, ...anchors].filter((c) => (!c.chapter || c.chapter === s.chapter) && yawDiff(c.e.cam.yaw, yaw) <= 30 && near(c)).sort((a, b) => score(a) - score(b));
    const c = pool[0];
    if (!c) { skipped.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, yaw, why: '本章旧镜里没有同朝向（30° 内）、机位相近的验收图' }); continue; }
    migrated.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, yaw, from: c.id, from_chapter: c.chapter, anchor: !!c.anchor, diff: yawDiff(c.e.cam.yaw, yaw) });
    if (!dry) rec.shots[s.id] = { file: c.e.file, size: c.e.size, cam: c.e.cam, site_ok: true, site_at: now, reused_from: c.id, migrated: true, site_note: '重拆后按机位朝向自动迁移（' + (c.anchor ? '锚点 ' : '旧镜 ') + c.id.slice(0, 8) + '，朝向差 ' + yawDiff(c.e.cam.yaw, yaw) + '°）' };
  }
  if (!dry && migrated.length) saveAccepted(projectId, sceneId, rec);
  return { scene_id: sceneId, orphans: orphans.length, migrated, skipped };
}

/** 全项目（或指定章 / 镜）所有地点跑一遍 */
export function migrateOrphansAll(projectId, allShots, opts = {}) {
  const out = [];
  for (const m of listSceneMasters(projectId)) {
    const sid = m.scene_id || m.id; if (!sid) continue;
    const rec = loadAccepted(projectId, sid);
    if (!Object.keys(rec.shots || {}).length && !Object.keys(rec.anchors || {}).length) continue;
    const r = migrateSceneOrphans(projectId, sid, allShots, opts);
    if (r.migrated.length || r.skipped.length) out.push(r);
  }
  return out;
}
