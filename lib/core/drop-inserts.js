// 撤掉全屏插入镜（Andy 12-13「类似的镜头都要不得」：全屏系统面板、手机界面、纸面插入镜）。
// 本章每个插入镜作废（可恢复，行和视频都留着），它前后的人物镜交 IC 按现行规则重写提示词（不带意见）：
// 光幕改成人物侧头看身边（后期合成），手机在人物手里拍，字靠台词和系统声。keep 里的插入镜不撤（金额、数字转折的全屏特写，每集最多 3 个）。
import { Shots } from './db.js';

export const INSERT_KEEP_MAX = 3;
const isInsert = (s) => s && s.status !== 'obsolete' && (s.mode === 'ui_insert' || /^\s*插入[：:]/.test(String(s.visual || '')));

/** { drop: [插入镜], neighbors: [前后人物镜 id], keep: [留下的插入镜 id] }，镜按 idx 排 */
export function planDropInserts(chapterShots, { keep = [] } = {}) {
  const list = (chapterShots || []).filter((s) => s && s.status !== 'obsolete').sort((a, b) => Number(a.idx) - Number(b.idx));
  const keepSet = new Set((keep || []).map(String));
  if (keepSet.size > INSERT_KEEP_MAX) throw Object.assign(new Error('全屏特写每集最多 ' + INSERT_KEEP_MAX + ' 个'), { code: 'KEEP_TOO_MANY' });
  const kept = list.filter((s) => isInsert(s) && keepSet.has(String(s.id)));
  for (let i = 1; i < kept.length; i++) {
    const between = list.filter((s) => Number(s.idx) > Number(kept[i - 1].idx) && Number(s.idx) < Number(kept[i].idx) && !isInsert(s));
    if (!between.length) throw Object.assign(new Error('留下的全屏特写不能连着出（第 ' + kept[i - 1].idx + '、' + kept[i].idx + ' 镜）'), { code: 'KEEP_ADJACENT' });
  }
  const drop = list.filter((s) => isInsert(s) && !keepSet.has(String(s.id)));
  const nb = new Set();
  for (const d of drop) {
    const k = list.indexOf(d);
    for (let j = k - 1; j >= 0; j--) if (!isInsert(list[j])) { nb.add(list[j].id); break; }
    for (let j = k + 1; j < list.length; j++) if (!isInsert(list[j])) { nb.add(list[j].id); break; }
  }
  return { drop, neighbors: [...nb], keep: kept.map((s) => s.id) };
}

export function dropInserts(projectId, chapterTitle, { keep = [], dryRun = false } = {}) {
  const shots = Shots.list(projectId).filter((s) => s.chapter === chapterTitle);
  const plan = planDropInserts(shots, { keep });
  if (!dryRun) for (const s of plan.drop) Shots.retire(s.id, { reason: '全屏插入镜撤掉（全屏界面不要了，改在人物镜头里交代）' });
  return { dropped: plan.drop.map((s) => ({ id: s.id, idx: s.idx, duration: s.duration, visual: String(s.visual || '').slice(0, 40) })), neighbors: plan.neighbors, keep: plan.keep, dry_run: !!dryRun };
}
