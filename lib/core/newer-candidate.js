// 「新片出了，选用的还是旧片」（总导 12-05：一次查出 8 镜，只靠人记着）：
// 同一镜最近一次重出、追加候选之后，选用的仍是更早的候选 → 导出前和出片预检报 WARN「有更新的候选未选用」。只报不拦。
import { ShotVideos } from './db.js';

/** shots → [{ shot_id, chapter, idx, selected_at, newest_at, newer }]；newer 是比选用片新的候选数。 */
export function newerUnselected(shots, { listByShot = (id) => ShotVideos.listByShot(id) } = {}) {
  const out = [];
  for (const s of shots || []) {
    if (!s || !s.id) continue;
    const vids = listByShot(s.id) || [];
    const sel = vids.find((v) => v.selected);
    if (!sel) continue;
    const newer = vids.filter((v) => !v.selected && Number(v.created_at) > Number(sel.created_at));
    if (newer.length) out.push({ shot_id: s.id, chapter: s.chapter || '', idx: s.idx, selected_at: Number(sel.created_at), newest_at: Math.max(...newer.map((v) => Number(v.created_at))), newer: newer.length });
  }
  return out;
}

export function newerUnselectedText(list) {
  return '有更新的候选未选用（' + list.length + ' 镜，选用的仍是更早的片）：' + list.map((x) => (x.chapter || '?') + ' 第' + x.idx + '镜').join('、') + '；确认要用新片就改选用，旧片更好就忽略';
}
