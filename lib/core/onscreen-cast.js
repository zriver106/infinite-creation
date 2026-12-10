// 入画名单（总导 12-10：出图计划把只出声、不入画的人物也算进来了——银行客服、买家、路人甲到丁派给 am 出了图，审图又判冲突卡在人工）。
// 分镜时刻里 characters＝入画、offscreen＝画外；装成子镜头后两者合进 character_ids，入画信息就丢了。
// 这里按章记一份名单：<项目>/storyboard/cast_<章>.json { onscreen:[名], offscreen:[名] }，写分镜（segments）成功时写。
// 没有名单文件的旧章按分镜推：本镜台词里这个人只以画外（电话那头 / 心声 / 广播）说话、画面描述里没写到他 → 画外；其余算入画（宁可多派）。
// 出图计划只给「在任何一段画面里入画过」的独立人物派图；只在画外出现过的不派（只挂音色）。没进过任何分镜的人物照缺图单走（资产分析早于分镜）。
import fs from 'node:fs';
import path from 'node:path';
import { projectDir } from './config.js';
import { parseDialogue } from './offscreen-lines.js';

export const norm = (s) => String(s || '').replace(/[\s·・\-—_（）()【】\[\]]/g, '').toLowerCase();
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => String(x || '').trim()).filter(Boolean);
const fileName = (chapter) => 'cast_' + (String(chapter || '未分章').replace(/[\\/:*?"<>|\s]+/g, '_') || '未分章') + '.json';
const castDir = (projectId) => path.join(projectDir(projectId), 'storyboard');

/** 一章分镜（segments → moments）里的入画 / 画外名单。同一人在某一刻入画就算入画。 */
export function castOfSegments(segments) {
  const on = new Set(); const off = new Set();
  for (const sg of segments || []) for (const m of (sg && sg.moments) || []) {
    for (const n of arr(m && m.characters)) on.add(n);
    for (const n of arr(m && m.offscreen)) off.add(n);
  }
  return { onscreen: [...on], offscreen: [...off].filter((n) => !on.has(n)) };
}

export function writeChapterCast(projectId, chapter, segments, { merge = false } = {}) {
  let c = castOfSegments(segments);
  const prev = merge ? readChapterCast(projectId, chapter) : null;
  if (prev) {
    const on = new Set([...(prev.onscreen || []), ...c.onscreen]);
    c = { onscreen: [...on], offscreen: [...new Set([...(prev.offscreen || []), ...c.offscreen])].filter((n) => !on.has(n)) };
  }
  const d = castDir(projectId); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, fileName(chapter)), JSON.stringify({ chapter, updated_at: Date.now(), ...c }, null, 2));
  return c;
}

export function readChapterCast(projectId, chapter) {
  try { const f = path.join(castDir(projectId), fileName(chapter)); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; } catch { return null; }
}

/** 旧章没有名单：按分镜推。nameOf(asset_id) → 名字。 */
export function castOfShots(shots, nameOf) {
  const on = new Set(); const off = new Set();
  for (const s of shots || []) {
    const lines = parseDialogue(s.dialogue);
    const offSp = new Set(lines.filter((l) => l.speaker && l.kind && l.source !== 'name').map((l) => norm(l.speaker)));
    const onSp = new Set(lines.filter((l) => l.speaker && !l.kind).map((l) => norm(l.speaker)));
    const text = norm([s.visual, s.sub_shots, s.camera].join(' '));
    for (const id of s.character_ids || []) {
      const n = nameOf(id); if (!n) continue;
      const k = norm(n);
      if (offSp.has(k) && !onSp.has(k) && !text.includes(k)) off.add(n); else on.add(n);
    }
  }
  return { onscreen: [...on], offscreen: [...off].filter((n) => !on.has(n)) };
}

/** 全项目：入画过的名字集合、只在画外出现过的名字集合（都按 norm）。 */
export function projectCast(projectId, { shots = [], nameOf = () => '' } = {}) {
  const on = new Set(); const off = new Set();
  const byChapter = new Map();
  for (const s of shots) { if (s.status === 'obsolete') continue; const k = String(s.chapter || ''); if (!byChapter.has(k)) byChapter.set(k, []); byChapter.get(k).push(s); }
  for (const [chapter, list] of byChapter) {
    const c = readChapterCast(projectId, chapter) || castOfShots(list, nameOf);
    for (const n of c.onscreen || []) on.add(norm(n));
    for (const n of c.offscreen || []) off.add(norm(n));
  }
  for (const n of on) off.delete(n);
  return { onscreen: on, offscreen: off };
}

/** 缺图单这一行是不是「只在画外出现过的独立人物」。「角色·…」变体（服装、系统光幕版式这类 UI 母版）不按这个判：光幕是入画的画面元素。 */
export function offscreenOnlyRow(row, cast) {
  if (String((row && row.kind) || '').trim().toLowerCase() !== 'character') return false;
  const name = String(row.name || '');
  if (name.includes('·')) return false;
  const k = norm(name);
  return !!k && cast.offscreen.has(k) && !cast.onscreen.has(k);
}
