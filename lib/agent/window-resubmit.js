// 上线窗口里重启：排队中的任务没有执行者了，按原参数重新排队（平时重启仍按孤儿任务作废，见 orphan-jobs.js）。
// 只认 checkpoint.resubmit（job-runner / auto-chain 建任务时写的原始参数），这些任务一次都没跑过，重排不会重复出片。
import fs from 'node:fs';
import path from 'node:path';
import { Jobs, Shots, logger, DATA_DIR } from '../core/index.js';
import { deployWindow } from '../core/deploy-window.js';
import { isOrphanQueued, settleOrphanJob } from './orphan-jobs.js';
import { activeJobOfChapter, startChapterVideoJob, startRegenerateJob } from './job-runner.js';
import { startSingleChapterRun } from './auto-chain.js';

function log(entry) {
  try {
    const f = path.join(DATA_DIR, 'logs', 'deploy-window.jsonl');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8');
  } catch { /* 日志写不了不影响 */ }
}

/** 启动时、孤儿任务收尾之前调：窗口开着才取，返回按提交先后排好的旧任务（旧记录已落 cancelled）。 */
export function takeWindowJobs({ since }) {
  if (!deployWindow()) return [];
  const jobs = Jobs.list().filter((j) => j.checkpoint && j.checkpoint.resubmit && isOrphanQueued(j, { since })).reverse();   // list 是新的在前
  const out = [];
  for (const j of jobs) {
    log({ event: 'taken', jobId: j.id, projectId: j.projectId, resubmit: j.checkpoint.resubmit });   // 先记参数再作废：中途出事还能照着补
    if (settleOrphanJob(j, { reason: '上线重启：本任务还没开始，按原参数重新排队', source: 'deploy-window' }).action === 'cancelled') out.push(j);
  }
  return out;
}

function submit(j, onProgress) {
  const { kind, ...a } = j.checkpoint.resubmit; const projectId = j.projectId;
  if (kind === 'chapter-run') return startSingleChapterRun({ projectId, chapter: a.chapter, onProgress });
  if (kind === 'chapter-video') {
    const busy = activeJobOfChapter(projectId, a.chapter);
    return busy ? { job: busy, deduped: true } : { job: startChapterVideoJob({ projectId, chapter: a.chapter, onProgress }) };
  }
  if (kind === 'regenerate') {
    if (!Shots.get(a.shotId)) throw new Error('分镜已不在');
    return { job: startRegenerateJob({ projectId, ...a, onProgress }) };
  }
  throw new Error('不认识的任务类型：' + kind);
}

/** 启动收尾都做完后调：按原顺序重新排队。 */
export function resubmitWindowJobs(jobs, { onProgress } = {}) {
  return (jobs || []).map((j) => {
    let r;
    try { const s = submit(j, onProgress); r = { from: j.id, to: s.job.id, deduped: !!s.deduped }; } catch (e) { r = { from: j.id, error: e.message || String(e) }; }
    log({ event: r.error ? 'failed' : 'resubmitted', projectId: j.projectId, resubmit: j.checkpoint.resubmit, ...r });
    if (r.error) logger.error('上线重启：任务重新排队失败', { ...r, projectId: j.projectId });
    else Jobs.update(j.id, { error: '上线重启，已重新排队为 ' + r.to });
    return r;
  });
}
