// 重启后：排队中的任务没有执行者了，按原参数重新排队。上线窗口里重启一定走这里；平时重启只在线上后端走（
// 见 reboot-resume.js），别的实例仍按孤儿任务作废（orphan-jobs.js）。
// 只认 checkpoint.resubmit（job-runner / auto-chain 建任务时写的原始参数），这些任务一次都没跑过，重排不会重复出片。
import fs from 'node:fs';
import http from 'node:http';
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
export function takeWindowJobs({ since }) { return deployWindow() ? takeQueuedJobs({ since }) : []; }
/** 取出本次启动前就排着、一次都没跑过的任务，按提交先后排好；旧记录落 cancelled。 */
export function takeQueuedJobs({ since, reason = '上线重启：本任务还没开始，按原参数重新排队', source = 'deploy-window' }) {
  const jobs = Jobs.list().filter((j) => j.checkpoint && j.checkpoint.resubmit && isOrphanQueued(j, { since })).reverse();   // list 是新的在前
  const out = [];
  for (const j of jobs) {
    log({ event: 'taken', jobId: j.id, projectId: j.projectId, resubmit: j.checkpoint.resubmit });   // 先记参数再作废：中途出事还能照着补
    if (settleOrphanJob(j, { reason, source }).action === 'cancelled') out.push(j);
  }
  return out;
}

/** 按 checkpoint.resubmit 重新建任务。resume = 续接信息；排队任务自带的（续接过、还没轮到就又重启）原样带上，不加次数。 */
export function resubmitJob(j, { onProgress, resume = j.checkpoint.resume } = {}) {
  const { kind, ...a } = j.checkpoint.resubmit; const projectId = j.projectId;
  if (kind === 'chapter-run') return startSingleChapterRun({ projectId, chapter: a.chapter, onProgress, resume });
  if (kind === 'chapter-video') {
    const busy = activeJobOfChapter(projectId, a.chapter);
    return busy && busy.type !== 'regenerate' ? { job: busy, deduped: true } : { job: startChapterVideoJob({ projectId, chapter: a.chapter, onProgress, resume }) };
  }
  if (kind === 'regenerate') {
    if (!Shots.get(a.shotId)) throw new Error('分镜已不在');
    return { job: startRegenerateJob({ projectId, ...a, onProgress, resume, resubmitted: true }) };
  }
  // 窗口里点的导出（含 review-fix 带 export:true 的自动导出）：重启后按原参数再导一次（总导 12-14：夜里没人重点）
  if (kind === 'export') { postExportLater(projectId, a.body || { chapter: a.chapter }); return { job: { id: 'export:' + (a.chapter || '整片') } }; }
  throw new Error('不认识的任务类型：' + kind);
}

/** 本机后端起来以后再调导出接口（启动收尾时 HTTP 还没监听）；带 window_resubmit 不再进窗口排队。最多等 10 分钟。 */
export function postExportLater(projectId, body, { tries = 40, gapMs = 15000, post = postJson } = {}) {
  const go = (n) => post('/api/projects/' + projectId + '/export', { ...body, window_resubmit: true })
    .then((r) => log({ event: 'export-resubmitted', projectId, chapter: body.chapter || '', status: r.status }))
    .catch((e) => { if (n > 1) setTimeout(() => go(n - 1), gapMs); else { log({ event: 'export-failed', projectId, chapter: body.chapter || '', error: e.message }); logger.error('上线窗口：导出重排失败', { projectId, chapter: body.chapter, error: e.message }); } });
  setTimeout(() => go(tries), gapMs);
}
function postJson(p, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: Number(process.env.PORT || 4610), path: encodeURI(p), method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } }, (res) => {
      let buf = ''; res.setEncoding('utf8'); res.on('data', (c) => { buf += c; });
      res.on('end', () => (res.statusCode === 409 || res.statusCode < 400 ? resolve({ status: res.statusCode, body: buf.slice(0, 300) }) : reject(new Error('导出 ' + res.statusCode + ' ' + buf.slice(0, 200)))));
    });
    req.setTimeout(0); req.on('error', reject); req.end(data);
  });
}

/** 窗口里排上的导出：窗口没重启就关了（上线中止）时，本进程自己放行。每分钟看一次。 */
export function watchWindowExports({ every = 60000 } = {}) {
  if (globalThis.__icWinExportWatch) return;
  globalThis.__icWinExportWatch = setInterval(() => {
    if (deployWindow()) return;
    for (const j of Jobs.list().filter((x) => x.type === 'export' && x.status === 'queued' && x.checkpoint && x.checkpoint.resubmit && x.checkpoint.resubmit.kind === 'export')) {
      Jobs.update(j.id, { status: 'cancelled', phase: '已放行', error: '上线窗口关了，按原参数导出', finishedAt: Date.now() });
      log({ event: 'export-released', jobId: j.id, projectId: j.projectId });
      postExportLater(j.projectId, j.checkpoint.resubmit.body || { chapter: j.checkpoint.resubmit.chapter }, { gapMs: 1000 });
    }
  }, every);
  if (globalThis.__icWinExportWatch.unref) globalThis.__icWinExportWatch.unref();
}

/** 启动收尾都做完后调：按原顺序重新排队。 */
export function resubmitWindowJobs(jobs, { onProgress } = {}) {
  return (jobs || []).map((j) => {
    let r;
    try { const s = resubmitJob(j, { onProgress }); r = { from: j.id, to: s.job.id, deduped: !!s.deduped }; } catch (e) { r = { from: j.id, error: e.message || String(e) }; }
    log({ event: r.error ? 'failed' : 'resubmitted', projectId: j.projectId, resubmit: j.checkpoint.resubmit, ...r });
    if (r.error) logger.error('上线重启：任务重新排队失败', { ...r, projectId: j.projectId });
    else Jobs.update(j.id, { error: '上线重启，已重新排队为 ' + r.to });
    return r;
  });
}
