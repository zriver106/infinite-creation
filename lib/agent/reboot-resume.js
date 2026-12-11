// 电脑 / 后端意外重启后自动接着出（总导 12-11：02:29 Windows 更新重启，第21章停在 16/29，后面三章排着，生产停了一夜）。
//   1. 启动清理之前记下：哪些出片任务正在跑、哪几镜正出到一半；
//   2. 核对文件：中断那一镜的半截文件、断电前刚写完却解不开的片，挪到 shots/interrupted/（留着，不当成片用）；
//   3. 中断的任务放最前、按原顺序续接：整章只补没出的镜，已出且提示词没变的不重出；同一任务最多自动续 2 次；
//   4. 还没开始的排队任务按原参数、原顺序重新排队。
// type=create 的中断任务归 restart-recovery.js（要先等外部 Agent 退出），这里等它判完再排后面的。
// 只在线上后端启用：4610 端口 + 正式数据目录（没设 IC_DATA_DIR）。副本库、测试服务重启不会自己出片；IC_REBOOT_RESUME=1 / 0 可强制开 / 关。
import fs from 'node:fs';
import path from 'node:path';
import { Jobs, Shots, ShotVideos, logger, projectDir, DATA_DIR } from '../core/index.js';
import { runFfmpegCapture } from '../core/ffmpeg.js';
import { resubmitJob } from './window-resubmit.js';

export const MAX_RESUME = 2;
export const INTERRUPTED_DIR = 'shots/interrupted';
const KINDS = new Set(['chapter-video', 'regenerate']);
const FRESH_MS = 15 * 60 * 1000;   // 断电前这么久之内写完的片再解一遍：数据可能还没真正落盘

export function rebootResumeOn(env = process.env) { return env.IC_REBOOT_RESUME ? env.IC_REBOOT_RESUME === '1' : env.PORT === '4610' && !env.IC_DATA_DIR; }

function log(entry) {
  try {
    const f = path.join(DATA_DIR, 'logs', 'reboot-resume.jsonl');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8');
  } catch { /* 日志写不了不影响 */ }
}

/** startupCleanup 之前调：它会把 running 标中断、把出到一半的镜复位，之后就认不出来了。 */
export function snapshotInterrupted() {
  return Jobs.list().filter((j) => j.status === 'running' && j.checkpoint && j.checkpoint.resubmit && KINDS.has(j.checkpoint.resubmit.kind)).reverse().map((job) => {
    const r = job.checkpoint.resubmit;
    const shots = r.kind === 'regenerate' ? [Shots.get(r.shotId)].filter(Boolean) : Shots.list(job.projectId).filter((s) => s.chapter === r.chapter);
    return { job, shotIds: shots.map((s) => s.id), halfway: shots.filter((s) => s.status === 'generating').map((s) => s.id) };
  });
}

/** 整段能不能解完。 */
export async function decodes(abs) {
  try {
    const st = fs.statSync(abs);
    if (!st.size) return false;
    const err = await runFfmpegCapture(['-v', 'error', '-xerror', '-i', abs, '-f', 'null', '-'], { captureStderr: true, timeoutMs: 5 * 60 * 1000 });
    return !String(err || '').trim();
  } catch { return false; }
}

function moveAside(projectId, abs, why) {
  const dir = path.join(projectDir(projectId), INTERRUPTED_DIR);
  fs.mkdirSync(dir, { recursive: true });
  let to = path.join(dir, path.basename(abs));
  if (fs.existsSync(to)) to = path.join(dir, Date.now() + '_' + path.basename(abs));
  fs.renameSync(abs, to);
  log({ event: 'moved-aside', projectId, from: path.relative(projectDir(projectId), abs), to: path.relative(projectDir(projectId), to), why });
  logger.warn('重启续接：' + why + '，挪到 ' + INTERRUPTED_DIR, { file: path.basename(abs) });
}
const MEDIA = /\.(mp4|webm|mov|mkv|png|jpe?g|webp|wav)(\.part)?$/i;
const filesIn = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && MEDIA.test(e.name)).map((e) => path.join(dir, e.name)); } catch { return []; } };
const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

/** 核对中断任务的文件，返回要重出的镜 id（中断在半路的 + 片子解不开的）。 */
export async function checkFiles({ job, shotIds, halfway }, { decode = decodes } = {}) {
  const { projectId } = job; const pdir = projectDir(projectId); const redo = new Set(halfway);
  const used = new Set();
  for (const s of Shots.list(projectId)) { if (s.video_path) used.add(path.basename(s.video_path)); for (const v of ShotVideos.listByShot(s.id)) used.add(path.basename(v.video_path)); }
  for (const id of halfway) {
    const s = Shots.get(id); if (!s) continue;
    // 这一镜在本任务里写出来、又没登记成候选的片：出到一半或没走完检查，不能当成片
    for (const f of filesIn(path.join(pdir, 'shots'))) {
      const n = path.basename(f); const cut = n.replace(/\.(\w+)$/, '_cut.$1');
      if (!n.startsWith('shot' + s.idx + '_') || used.has(n) || used.has(cut) || mtime(f) < Number(job.startedAt || 0)) continue;
      moveAside(projectId, f, '第' + s.idx + '镜中断时留下、没登记成候选的片');
    }
    // 首尾帧图按文件名复用：断电写坏的要挪走，不然续接会拿坏图去锚
    for (const f of filesIn(path.join(pdir, 'frames'))) {
      const n = path.basename(f);
      if (!n.startsWith('shot' + s.idx + '_' + id.slice(0, 8)) || mtime(f) < Number(job.startedAt || 0)) continue;
      if (n.endsWith('.part') || !(await decode(f))) moveAside(projectId, f, '第' + s.idx + '镜的首尾帧图解不开');
    }
  }
  const last = Number(job.updatedAt || 0);
  for (const id of shotIds) {
    const s = Shots.get(id); if (!s || !s.video_path) continue;
    const abs = path.join(pdir, s.video_path); const gone = !fs.existsSync(abs);
    if (!gone && (mtime(abs) < Number(job.startedAt || 0) || mtime(abs) < last - FRESH_MS || await decode(abs))) continue;
    if (!gone) moveAside(projectId, abs, '第' + s.idx + '镜的成片解不开');
    for (const v of ShotVideos.listByShot(id)) if (v.video_path === s.video_path) ShotVideos.remove(v.id);
    const other = ShotVideos.listByShot(id).find((v) => fs.existsSync(path.join(pdir, v.video_path)));
    if (other) ShotVideos.setSelected(id, other.id);
    Shots.update(id, { status: other ? 'done' : 'pending', video_path: other ? other.video_path : '', error: '' });
    redo.add(id); log({ event: 'bad-video', projectId, jobId: job.id, shotId: id, idx: s.idx, missing: gone });
  }
  return [...redo];
}

/** 续接一个中断任务。 */
async function resumeOne(snap, { onProgress, decode }) {
  const { job } = snap; const cur = Jobs.get(job.id);
  if (!cur || cur.status !== 'interrupted') return { from: job.id, skipped: '状态是 ' + (cur && cur.status) };
  const say = (text, extra) => { Jobs.update(job.id, { error: text }); const r = { from: job.id, ...extra }; log({ event: extra.to ? 'resumed' : 'not-resumed', projectId: job.projectId, resubmit: job.checkpoint.resubmit, text, ...r }); return r; };
  const redo = await checkFiles(snap, { decode });
  const prev = job.checkpoint.resume || {};
  const count = (Number(prev.count) || 0) + 1;
  if (count > MAX_RESUME) { logger.error('重启续接：同一任务已自动续过 ' + MAX_RESUME + ' 次，不再续', { jobId: job.id }); return say('重启中断；已自动续过 ' + MAX_RESUME + ' 次又中断，不再自动续，请人工看', { skipped: 'max' }); }
  const r = job.checkpoint.resubmit;
  if (r.kind === 'regenerate') {
    const s = Shots.get(r.shotId); if (!s) return say('重启中断；分镜已不在，不续', { skipped: 'gone' });
    const made = ShotVideos.listByShot(s.id).some((v) => Number(v.created_at) >= Number(job.startedAt || 0));
    if (made && !redo.includes(s.id)) { Jobs.update(job.id, { status: 'done', phase: '完成' }); return say('重启前这一镜已经出完，不重出', { skipped: 'finished' }); }
  }
  const keep = (prev.redoShots || []).filter((id) => { const s = Shots.get(id); return s && !ShotVideos.listByShot(id).some((v) => Number(v.created_at) >= Number(job.startedAt || 0)); });
  // 带意见重写的单镜：中断时已经在出片，说明提示词改好存下了，续接不再改第二遍
  const resubmit = r.kind === 'regenerate' && snap.halfway.length ? { ...r, feedback: undefined } : r;
  const s = resubmitJob({ ...job, checkpoint: { ...job.checkpoint, resubmit } }, { onProgress, resume: { count, from: job.id, redoShots: [...new Set([...redo, ...keep])] } });
  return say('重启中断，已自动接着出：' + s.job.id + '（第 ' + count + ' 次）', { to: s.job.id, count, redo: redo.length });
}

/**
 * 启动收尾都做完后调。
 * @param {{ interrupted: object[], queued: object[], recovery?: Promise<any>[], onProgress?: Function }} o
 */
export async function resumeAfterReboot({ interrupted = [], queued = [], recovery = [], onProgress, decode, recoveryWaitMs = 20_000 } = {}) {
  if (recovery.length) await Promise.race([Promise.allSettled(recovery), new Promise((r) => setTimeout(r, recoveryWaitMs))]);
  const out = [];
  for (const snap of interrupted) {
    try { out.push(await resumeOne(snap, { onProgress, decode })); } catch (e) {
      const error = (e && e.message) || String(e);
      logger.error('重启续接失败', { jobId: snap.job.id, error }); log({ event: 'failed', jobId: snap.job.id, error });
      try { Jobs.update(snap.job.id, { error: '重启中断，自动续接失败：' + error }); } catch { /* noop */ }
      out.push({ from: snap.job.id, error });
    }
  }
  for (const j of queued) {
    try { const s = resubmitJob(j, { onProgress }); Jobs.update(j.id, { error: '重启，已重新排队为 ' + s.job.id }); out.push({ from: j.id, to: s.job.id }); log({ event: 'requeued', jobId: j.id, to: s.job.id, resubmit: j.checkpoint.resubmit }); } catch (e) {
      const error = (e && e.message) || String(e);
      logger.error('重启续接：排队任务重新排队失败', { jobId: j.id, error }); log({ event: 'failed', jobId: j.id, error }); out.push({ from: j.id, error });
    }
  }
  if (out.length) logger.info('重启续接：接上 ' + out.filter((x) => x.to).length + ' / ' + out.length + ' 个任务', { jobs: out });
  return out;
}
