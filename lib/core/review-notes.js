// 审片意见（12-12 Andy：「一定不要自己去做视频，要走 ic 工作流，这些问题要解决」）。
// 审片看到的问题以「镜号＋现象」进 IC，存档可追溯：<项目>/review_notes.json。
// 一条意见 = { id, chapter, idx, shot_id, text, level(A/B/C), category, source, at, status, history[], result }
// status：open 待处理 → rewriting 重写中 → rendering 出片中 → selected 已选用新片（意见关闭）
//         / qa_fail 新片验收没过（等人看） / blocked 上一镜没过、承接镜没出 / stale_shot 镜已作废 / closed 人工关闭
//         / waiting_master 屏幕插入镜的 UI 母版待审（出图工作台审过后再点一次重出）
//         / waiting_prev 承接的上一镜还要重做，这一镜先不出，等上一镜出了新片再出（12-12 5-24）
// 只写现象，不写修法：修法由写稿按现行规则书自己定（requirement 只放现象原文）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { projectDir } from './config.js';
import { noteAssetConflicts, conflictMessage } from './note-asset-conflict.js';

export const REVIEW_STATUSES = ['open', 'rewriting', 'rendering', 'selected', 'qa_fail', 'blocked', 'waiting_master', 'waiting_prev', 'stale_shot', 'fallback', 'closed'];
export const REVIEW_OPEN = new Set(['open', 'qa_fail', 'blocked', 'waiting_master', 'waiting_prev']);
/** 已经按意见重写过、只是在等（母版、图、上一镜）的状态：下一轮不再重写，只出片 */
export const REVIEW_WAITING = new Set(['waiting_master', 'waiting_prev']);

const fileOf = (projectId) => path.join(projectDir(projectId), 'review_notes.json');

export function loadReviewNotes(projectId) {
  try { const j = JSON.parse(fs.readFileSync(fileOf(projectId), 'utf8')); return Array.isArray(j.notes) ? j.notes : []; } catch { return []; }
}
export function saveReviewNotes(projectId, notes) {
  const f = fileOf(projectId);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ notes }, null, 1));
  fs.renameSync(tmp, f);
}

const chapterNo = (x) => { const m = String(x == null ? '' : x).match(/\d+/); return m ? Number(m[0]) : NaN; };
export const chapterTitleOf = (x) => (/^第\d+章$/.test(String(x || '').trim()) ? String(x).trim() : (Number.isFinite(chapterNo(x)) ? '第' + chapterNo(x) + '章' : ''));

/**
 * 加意见。items: [{ chapter, idx | shot_id, text, level?, category?, source? }]。
 * 按 chapter+idx 找本章没作废的镜定 shot_id；同一镜同一现象原文已有就不重复加（返回 skipped）。
 * shots：本项目全部镜（含作废也行，这里只取没作废的）。
 */
// assets：全项目资产 [{ id, name, category, description }]；给了就查意见和本镜绑定人物、服装的颜色冲突，冲突的挂不上（总导 12-15 第 3 章第 29 镜）。
export function addReviewNotes(projectId, items, shots, { now = Date.now(), assets = null } = {}) {
  const notes = loadReviewNotes(projectId);
  const added = []; const skipped = []; const errors = [];
  for (const raw of items || []) {
    const chapter = chapterTitleOf(raw && raw.chapter);
    const text = String((raw && raw.text) || '').trim();
    if (!text) { errors.push({ item: raw, error: '没有现象原文' }); continue; }
    const live = (shots || []).filter((s) => s && s.status !== 'obsolete');
    const shot = raw.shot_id ? live.find((s) => s.id === raw.shot_id) : live.find((s) => s.chapter === chapter && Number(s.idx) === Number(raw.idx));
    if (!shot) { errors.push({ item: raw, error: '找不到' + chapter + '第' + raw.idx + '镜（没有或已作废）' }); continue; }
    if (notes.some((n) => n.shot_id === shot.id && n.text === text)) { skipped.push({ shot_id: shot.id, idx: shot.idx, text }); continue; }
    if (Array.isArray(assets) && !raw.allow_asset_conflict) {
      const ids = new Set([...(idList(shot.character_ids)), ...(idList(shot.costume_ids))]);
      const bound = assets.filter((a) => a && ids.has(a.id));
      const c = noteAssetConflicts(text, bound, assets.filter((a) => a && a.category === 'character').map((a) => a.name));
      if (c.length) { errors.push({ item: raw, error: conflictMessage(c), conflicts: c }); continue; }
    }
    const n = { id: crypto.randomUUID(), chapter: shot.chapter, idx: shot.idx, shot_id: shot.id, text, level: String(raw.level || '').toUpperCase().slice(0, 1), category: String(raw.category || ''), source: String(raw.source || ''), ...(raw.neighbor_of ? { neighbor_of: String(raw.neighbor_of) } : {}), at: now, status: 'open', history: [{ at: now, action: 'add', source: String(raw.source || '') }], result: null };
    notes.push(n); added.push(n);
  }
  if (added.length) saveReviewNotes(projectId, notes);
  return { added, skipped, errors };
}

function idList(v) { if (Array.isArray(v)) return v; try { const j = JSON.parse(v || '[]'); return Array.isArray(j) ? j : []; } catch { return []; } }

export function updateReviewNote(projectId, id, patch = {}, action = '') {
  const notes = loadReviewNotes(projectId);
  const n = notes.find((x) => x.id === id);
  if (!n) return null;
  Object.assign(n, patch);
  if (action) n.history = [...(n.history || []), { at: Date.now(), action, ...(patch.status ? { status: patch.status } : {}), ...(patch.note ? { note: patch.note } : {}) }];
  saveReviewNotes(projectId, notes);
  return n;
}

/** 本镜还没解决的审片现象（成片验收用：新片里这些现象还在就不过）。 */
export function openReviewTextsOfShot(projectId, shotId) {
  return loadReviewNotes(projectId).filter((n) => n.shot_id === shotId && n.status !== 'closed' && n.status !== 'selected' && n.status !== 'stale_shot').map((n) => n.text);
}

/** 按章、状态筛。 */
export function listReviewNotes(projectId, { chapter = '', status = '' } = {}) {
  const ch = chapter ? chapterTitleOf(chapter) : '';
  const st = new Set(String(status || '').split(',').map((x) => x.trim()).filter(Boolean));
  return loadReviewNotes(projectId).filter((n) => (!ch || n.chapter === ch) && (!st.size || st.has(n.status))).sort((a, b) => chapterNo(a.chapter) - chapterNo(b.chapter) || a.idx - b.idx || a.at - b.at);
}

/**
 * 审片明细表（逐集 Markdown：| # | 时间码 | 镜号 | 类别 | 级别 | 现象 | 依据 |）转成意见。镜号可写「8」「23–24」「6 尾–7 头」「16、17、21」：每个镜号各一条。
 * 只取 levels 里的级别（默认 A、B）。依据列不进意见（是审片人的出处，不是现象）。
 */
export function parseReviewTable(md, chapter, { levels = ['A', 'B'], source = '' } = {}) {
  const out = [];
  for (const line of String(md || '').split(/\r?\n/)) {
    if (!/^\|\s*\d+\s*\|/.test(line)) continue;
    const c = line.split('|').slice(1, -1).map((x) => x.trim());
    if (c.length < 6) continue;
    const [, tc, shotsCol, category, level, text] = c;
    if (!levels.includes(String(level || '').toUpperCase())) continue;
    const ids = shotIdxList(shotsCol);
    for (const idx of ids) out.push({ chapter, idx, text: (tc ? '（' + tc + '）' : '') + text, level: String(level).toUpperCase(), category, source });
  }
  return out;
}
export function shotIdxList(col) {
  const s = String(col || '').replace(/[尾头首末]/g, '');
  const out = new Set();
  for (const part of s.split(/[、,，/／]+/)) {
    const m = part.match(/(\d+)\s*[–\-~～—]\s*(\d+)/);
    if (m) { const a = Number(m[1]); const b = Number(m[2]); if (b >= a && b - a <= 20) for (let i = a; i <= b; i++) out.add(i); continue; }
    const k = part.match(/\d+/); if (k) out.add(Number(k[0]));
  }
  return [...out];
}

const sceneSet = (s) => new Set((Array.isArray(s && s.scene_ids) ? s.scene_ids : []).filter(Boolean));
/**
 * 前后相邻镜（同章 idx±1、和本镜绑了同一个场景）挂着、还没解决的审片意见，验收核本镜时一起核（总导 12-15：
 * 第1章意见按旧片时间挂到了前一镜，本镜验收只看本镜挂的，同一个错没人核）。邻镜意见只在本镜画面涉及时才算。
 * 已经是从时间折算来的邻镜副本（neighbor_of）不再往外传。
 */
export function neighborReviewTextsOfShot(projectId, shot, chapterShots = [], { notes } = {}) {
  if (!shot) return [];
  const mine = sceneSet(shot);
  if (!mine.size) return [];
  const near = (chapterShots || []).filter((s) => s && s.id !== shot.id && s.status !== 'obsolete' && s.chapter === shot.chapter
    && Math.abs(Number(s.idx) - Number(shot.idx)) === 1 && [...sceneSet(s)].some((x) => mine.has(x)));
  if (!near.length) return [];
  const byId = new Map(near.map((s) => [s.id, s]));
  const live = new Set([...REVIEW_OPEN, 'rewriting', 'rendering']);
  return (notes || loadReviewNotes(projectId)).filter((n) => byId.has(n.shot_id) && live.has(n.status) && !n.neighbor_of)
    .map((n) => '【邻镜意见：第' + byId.get(n.shot_id).idx + '镜挂的，同一场。本镜画面涉及同一人物、道具或位置时照核，不涉及就算过】' + n.text);
}
