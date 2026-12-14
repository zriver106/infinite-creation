// 续出去重（总导 12-13：14-27、15-19 按意见重写在跑，同一镜的等图续出又排着，跑完会再出一份）。
// 只管「没有父任务的 regenerate」（等图续出、单镜重出）；按意见重写自己派的子任务（checkpoint.parent）不动。
// 作废只在续出自己的检查点生效（出片前、等章的每次轮询），正在出片的不打断。
import { Jobs, Shots } from '../core/index.js';

const flags = globalThis.__icRegenDrop || (globalThis.__icRegenDrop = new Map());
const ACTIVE = new Set(['running', 'queued']);
const ids = (v) => { if (Array.isArray(v)) return v.map(String); try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };

const isLooseRegen = (j) => j && j.type === 'regenerate' && ACTIVE.has(j.status) && !(j.checkpoint && j.checkpoint.parent);
const shotOf = (j) => String((j.checkpoint && (j.checkpoint.subject || (j.checkpoint.resubmit && j.checkpoint.resubmit.shotId))) || '');

/** 本续出该不该作废：被标了作废，或同一镜有按意见重写（review-fix）在跑／排队。返回原因，不该作废返回 ''。 */
export function supersededReason(job, { list = null } = {}) {
  if (!job) return '';
  if (flags.has(job.id)) return flags.get(job.id);
  if (job.checkpoint && job.checkpoint.parent) return '';
  const sid = shotOf(job);
  if (!sid) return '';
  const all = list || Jobs.list(job.projectId);
  const rf = all.find((j) => j.id !== job.id && j.type === 'review-fix' && ACTIVE.has(j.status) && ids(j.checkpoint && j.checkpoint.shot_ids).includes(sid));
  return rf ? '同一镜已由按意见重写 ' + rf.id.slice(0, 8) + ' 接手，本续出作废' : '';
}

/** 作废这些镜上还挂着的续出（资产关单、回滚时调）。返回被标作废的任务。 */
export function dropPendingRegenerates(projectId, shotIds, reason, { list = null } = {}) {
  const want = new Set((shotIds || []).map(String).filter(Boolean));
  if (!want.size) return [];
  const hit = (list || Jobs.list(projectId)).filter((j) => isLooseRegen(j) && want.has(shotOf(j)));
  for (const j of hit) { flags.set(j.id, reason); try { Jobs.update(j.id, { detail: '待作废：' + reason }); } catch { /* 任务已收尾 */ } }
  return hit.map((j) => j.id);
}

/** 资产关单时：绑着它、或等图名单里有它的镜。 */
export function shotsWaitingOnAsset(projectId, asset) {
  if (!asset) return [];
  const id = String(asset.id || ''), name = String(asset.name || '');
  return Shots.list(projectId).filter((s) => ['character_ids', 'scene_ids', 'prop_ids', 'costume_ids', 'age_ids'].some((k) => ids(s[k]).includes(id))
    || (name && String(s.error || '').includes(name)) || (name && ids(s.pending_names).includes(name))).map((s) => s.id);
}

export function clearSuperseded(jobId) { flags.delete(jobId); }
