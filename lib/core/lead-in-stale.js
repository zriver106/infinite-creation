// 承接已过期（总导 12-12）：承接镜的选用片开头钉的是上一镜某条候选的尾帧（lead_in_from）。
// 上一镜后来换了选用片，这条承接镜还接着旧片的尾帧，成片衔接处会跳（1-14 换了新片，1-15 仍指向旧候选）。
// 按意见重出时这些镜自动列入重出；章节行提示「承接已过期」；导出时报出来。
import { Shots, ShotVideos } from './index.js';

export const LEAD_IN_STALE_TEXT = '承接已过期';

/**
 * 本章承接已过期的镜。chapterShots：本章的镜。返回 [{ shot, from, current, prevShotId }]（按镜号）。
 * deps.selectedOf(shotId) → 选用候选；deps.getVideo(id) → 候选；deps.getShot(id) → 镜。只看真正钉了上一镜尾帧的（lead_in_frames > 0）。
 * cross：接的是上一章末镜（一章一集，集间本来断开）——只提醒，不自动重出（总导 12-12）。
 */
export function staleLeadIns(chapterShots, deps = {}) {
  const selectedOf = deps.selectedOf || ((id) => ShotVideos.selectedForShot(id));
  const getVideo = deps.getVideo || ((id) => ShotVideos.get(id));
  const getShot = deps.getShot || ((id) => Shots.get(id));
  const out = [];
  for (const s of [...(chapterShots || [])].filter((x) => x && x.status !== 'obsolete').sort((a, b) => a.idx - b.idx)) {
    const sel = selectedOf(s.id);
    if (!sel || !(Number(sel.lead_in_frames) > 0) || !sel.lead_in_from) continue;
    const from = getVideo(sel.lead_in_from);
    if (!from) { out.push({ shot: s, from: sel.lead_in_from, current: null, prevShotId: null, cross: false }); continue; }
    const cur = selectedOf(from.shot_id);
    if (cur && cur.id === sel.lead_in_from) continue;
    const prev = getShot(from.shot_id);
    out.push({ shot: s, from: sel.lead_in_from, current: cur ? cur.id : null, prevShotId: from.shot_id, cross: !!(prev && prev.chapter && s.chapter && prev.chapter !== s.chapter) });
  }
  return out;
}

/** 按章节名取（章节列表、导出用）。 */
export function staleLeadInsOfChapter(projectId, chapter, deps = {}) {
  const shots = (deps.listShots || ((pid) => Shots.list(pid)))(projectId).filter((s) => s.chapter === chapter);
  return staleLeadIns(shots, deps);
}
