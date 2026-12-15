// 重启续接 review-fix（总导 12-14：每次上线都把在跑的按意见重出打断，又不会自己接上，每次都得手工补起）。
//   1. startupCleanup 之前记下正在跑的 review-fix；
//   2. 启动收尾后按原参数（章、rule_only、export、rewrite）重起一个，从检查点接着做：
//      点名镜里本任务开始后已经换上新选用片的不再做；按意见的镜由意见状态自己接（selected / fallback 的不会再捡，rewriting / rendering 的接着做）；
//   3. 它派生的子出片（checkpoint.parent 是这些任务的）不按原参数重排，由续起的 review-fix 自己出，免得一镜出两份；
//   4. 同一条链最多自动续 2 次，再断就不续、记原因。上线重启（开机时上线窗口开着）不计次：上限只防任务自己出错反复重来（总导 12-14，连上三次线把第 1 章续断）。
import fs from 'node:fs';
import path from 'node:path';
import { Jobs, ShotVideos, Shots, logger, projectDir } from '../core/index.js';
import { staleLeadInsOfChapter } from '../core/lead-in-stale.js';

export const MAX_RF_RESUME = 2;
const TYPE = 'review-fix';

/** startupCleanup 之前调：正在跑的 review-fix。 */
export function snapshotReviewFix(deps = {}) {
  const J = deps.Jobs || Jobs;
  return J.list().filter((j) => j.type === TYPE && j.status === 'running' && j.checkpoint && j.checkpoint.chapter);
}

/** 子出片是不是这些 review-fix 派生的（它们由续起的 review-fix 重出，不按原参数重排）。 */
export function isChildOf(job, parentIds) {
  const p = job && job.checkpoint && job.checkpoint.parent;
  return !!p && parentIds.has(String(p));
}

/** 点名镜里还没做完的：本任务开始后没换上新选用片的。 */
export function shotsLeft(job, deps = {}) {
  const SV = deps.ShotVideos || ShotVideos; const S = deps.Shots || Shots;
  const ids = (job.checkpoint && job.checkpoint.shot_ids) || [];
  const t0 = Number(job.startedAt || job.started_at || job.createdAt || job.created_at || 0);
  return ids.filter((id) => {
    const s = S.get(id); if (!s || s.status === 'obsolete') return false;
    const sel = SV.selectedForShot(id);
    return !(sel && Number(sel.created_at) >= t0);
  });
}

/** 本章承接过期的镜（上一镜换了新片、本镜还接着旧片尾帧）：review-fix 点名镜出完后会跟着重出它们，重启时正在出的就是这些（12-14 7-16：点名的 7-13 已换片，续接判「不用续」，7-16 没出成）。 */
export function staleLeft(job, deps = {}) {
  const cp = job.checkpoint || {};
  try { return (deps.staleOf || ((pid, ch) => staleLeadInsOfChapter(pid, ch)))(job.projectId || job.project_id, cp.chapter).map((x) => x.shot.id); } catch { return []; }
}

/**
 * 这一任务开始后本章已经写过提示词的镜（续接时不再重写）。checkpoint 记了 written_ids 就用它；
 * 没记的（12-15 前起的任务）按写稿记录 prompt_history.jsonl：本章、任务开始之后、action=rewrite 的镜。
 */
export function writtenSince(job, deps = {}) {
  const cp = job.checkpoint || {};
  if (Array.isArray(cp.written_ids) && cp.written_ids.length) return cp.written_ids.map(String);
  const since = Number(job.startedAt || job.started_at || 0); if (!since) return [];
  let lines = [];
  try {
    lines = deps.historyLines ? deps.historyLines(job.projectId || job.project_id)
      : fs.readFileSync(path.join(projectDir(job.projectId || job.project_id), 'prompt_history.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } });
  } catch { return []; }
  return [...new Set(lines.filter((x) => x && x.action === 'rewrite' && x.chapter === cp.chapter && Number(x.ts) >= since && x.shot_id).map((x) => String(x.shot_id)))];
}

/** 启动收尾后调。start = startReviewFix。返回每个任务的结果。 */
export function resumeReviewFixes(snaps, { start, deps = {}, planned = false } = {}) {
  const J = deps.Jobs || Jobs;
  const out = [];
  for (const job of snaps) {
    const cur = J.get(job.id);
    if (!cur || cur.status !== 'interrupted') { out.push({ from: job.id, skipped: '状态是 ' + (cur && cur.status) }); continue; }
    const cp = job.checkpoint || {};
    const prev = cp.resume || {};
    const count = (Number(prev.count) || 0) + (planned ? 0 : 1);
    const deploys = (Number(prev.deploys) || 0) + (planned ? 1 : 0);
    const say = (text, extra = {}) => { try { J.update(job.id, { error: text }); } catch { /* 记不上不影响 */ } out.push({ from: job.id, chapter: cp.chapter, ...extra, text }); };
    if (count > MAX_RF_RESUME) { say('重启中断；已自动续过 ' + MAX_RF_RESUME + ' 次又中断，不再自动续，请人工看', { skipped: 'max' }); continue; }
    let shotIds = null;
    if (Array.isArray(cp.shot_ids) && cp.shot_ids.length) {
      shotIds = [...new Set([...shotsLeft(job, deps), ...staleLeft(job, deps)])];
      if (!shotIds.length) { try { J.update(job.id, { status: 'done', phase: '完成' }); } catch { /* noop */ } say('重启前点名的镜都已换上新片、本章也没有承接过期的镜，不用续', { skipped: 'finished' }); continue; }
    }
    try {
      const r = start({ projectId: job.projectId, chapter: cp.chapter, rewrite: cp.rewrite !== false, exportAfter: !!cp.export, ruleOnly: !!cp.rule_only, noFallback: !!cp.no_fallback, splitCuts: !!cp.split_cuts, writtenIds: writtenSince(job, deps), ...(shotIds ? { shotIds } : {}), resume: { count, deploys, from: job.id } });
      say('重启中断，已自动接着跑：' + r.job.id + (planned ? '（上线重启，不计次；已计 ' + count + ' 次）' : '（第 ' + count + ' 次）') + (shotIds ? '，剩第 ' + shotIds.map((id) => ((deps.Shots || Shots).get(id) || {}).idx).join('、') + ' 镜' : ''), { to: r.job.id, count });
    } catch (e) {
      const why = (e && e.message) || String(e);
      if (e && e.code === 'NOTHING') { try { J.update(job.id, { status: 'done', phase: '完成' }); } catch { /* noop */ } say('重启中断；本章已没有待处理的，不用续：' + why, { skipped: 'nothing' }); continue; }
      logger.error('重启续接 review-fix 失败', { jobId: job.id, error: why });
      say('重启中断，自动续接失败：' + why, { error: why });
    }
  }
  if (out.length) logger.info('重启续接 review-fix：接上 ' + out.filter((x) => x.to).length + ' / ' + out.length + ' 个', { jobs: out });
  return out;
}
