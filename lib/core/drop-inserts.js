// 撤掉全屏插入镜（Andy 12-13「类似的镜头都要不得」：全屏系统面板、手机界面、纸面插入镜，一个都不留）。
// 本章每个插入镜作废（可恢复，行和视频都留着），它前后的人物镜交 IC 按现行规则重写提示词（不带意见）：
// 光幕由后期合成在人物镜头里，手机在人物手里拍，字靠台词和系统声；金额、数字转折用画内手机斜着带过，不出全屏。
import { Shots } from './db.js';

const isInsert = (s) => s && s.status !== 'obsolete' && (s.mode === 'ui_insert' || /^\s*插入[：:]/.test(String(s.visual || '')));

/** { drop: [插入镜], neighbors: [前后人物镜 id] }，镜按 idx 排 */
export function planDropInserts(chapterShots) {
  const list = (chapterShots || []).filter((s) => s && s.status !== 'obsolete').sort((a, b) => Number(a.idx) - Number(b.idx));
  const drop = list.filter(isInsert);
  const nb = new Set();
  for (const d of drop) {
    const k = list.indexOf(d);
    for (let j = k - 1; j >= 0; j--) if (!isInsert(list[j])) { nb.add(list[j].id); break; }
    for (let j = k + 1; j < list.length; j++) if (!isInsert(list[j])) { nb.add(list[j].id); break; }
  }
  return { drop, neighbors: [...nb] };
}

export function dropInserts(projectId, chapterTitle, { dryRun = false } = {}) {
  const shots = Shots.list(projectId).filter((s) => s.chapter === chapterTitle);
  const plan = planDropInserts(shots);
  if (!dryRun) for (const s of plan.drop) Shots.retire(s.id, { reason: '全屏插入镜撤掉（全屏界面不要了，改在人物镜头里交代）' });
  return { dropped: plan.drop.map((s) => ({ id: s.id, idx: s.idx, duration: s.duration, visual: String(s.visual || '').slice(0, 40) })), neighbors: plan.neighbors, dry_run: !!dryRun };
}
