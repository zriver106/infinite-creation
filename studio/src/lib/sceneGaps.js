// 出片提醒：哪些镜没有场景图（后端 lib/agent/scene-ref-gaps.js 写进任务记录 checkpoint.sceneRefGaps）。只提醒，不拦。
/** [1,2,3,7] → '1–3、7' */
export function idxRanges(list) {
  const a = [...new Set(list || [])].sort((x, y) => x - y); const out = [];
  for (let i = 0; i < a.length; i++) { let j = i; while (a[j + 1] === a[j] + 1) j++; out.push(i === j ? String(a[i]) : a[i] + '–' + a[j]); i = j; }
  return out.join('、');
}
export function sceneGapsOf(job) { const g = job && job.checkpoint && job.checkpoint.sceneRefGaps; return g && g.count ? g : null; }
/** 点出片后弹的提醒文字；没有返回空串。 */
export function sceneGapText(job) {
  const g = sceneGapsOf(job); if (!g) return '';
  return ['这 ' + g.count + ' 镜没有场景图，空间只靠文字（照常出片）：', ...g.groups.map((x) => '第 ' + idxRanges(x.idx) + ' 镜 · ' + x.place + ' · ' + x.reason)].join('\n');
}
