// 多章批量重出队列（总导 12-14：今晚光幕串行脚本挂在 IC 外面，上一次线断一次，后台也点不到）。
//   给一组「章 + 镜」，按章串行起 review-fix（每章一个，跑完再起下一章）；状态全在 jobs 表一条 review-batch 任务的 checkpoint 里，
//   每走一步落一次盘；开机把上次在跑的接回来，正在跑的那章被重启打断的，跟着续接链（新任务 checkpoint.resume.from）等接手的任务。
//   入口：审片意见页、问题表、验收不过的镜单勾镜加进来（review-notes action:'batch'）。
//   本任务不出片、不占 GPU，只是调度；上线空档检查、项目忙判定都不算它（只算它起的 review-fix）。
import { Jobs, Shots, ShotVideos, logger, projectDir } from '../core/index.js';
import fs from 'node:fs';
import path from 'node:path';
import { deployWindow } from '../core/deploy-window.js';

export const BATCH_TYPE = 'review-batch';
export const START_RETRY_MS = 10 * 60 * 1000;   // 起不来（接口不通、重启中）最多重试 10 分钟
export const RESUME_GRACE_MS = 5 * 60 * 1000;   // 被重启打断后等续接任务接手的时间
const ACTIVE = new Set(['running', 'queued', 'adopted']);
const ITEM_DONE = new Set(['done', 'failed', 'cancelled', 'nothing', 'start_failed', 'interrupted', 'stopped']);
const uidOf = () => Math.random().toString(36).slice(2, 10);

export function activeBatch(projectId, deps = {}) {
  const J = deps.Jobs || Jobs;
  return J.list(projectId).find((j) => j.type === BATCH_TYPE && j.status === 'running') || null;
}
export function latestBatches(projectId, n = 3, deps = {}) {
  const J = deps.Jobs || Jobs;
  return J.list(projectId).filter((j) => j.type === BATCH_TYPE).slice(0, n);
}

function itemKey(it) { return it.chapter + '|' + (it.rule_only ? 1 : 0) + (it.export ? 1 : 0); }
/** 镜号 → 镜 id（本章现役镜）。 */
export function shotIdsOf(projectId, chapter, { idxs = [], shotIds = [] } = {}, deps = {}) {
  const all = (deps.shots || Shots.list(projectId)).filter((s) => s.chapter === chapter && s.status !== 'obsolete' && s.status !== 'deleted');
  if (shotIds.length) { const want = new Set(shotIds.map(String)); return all.filter((s) => want.has(String(s.id))).map((s) => s.id); }
  const want = new Set(idxs.map(Number).filter((x) => Number.isFinite(x) && x > 0));
  return all.filter((s) => want.has(Number(s.idx))).map((s) => s.id);
}

/**
 * 把一组条目并进本项目在跑的队列（没有就新建）。
 * items：[{ chapter, idxs?|shot_ids?, rule_only?, export? }]；不给镜号 = 本章待处理意见。
 * 同一章同一参数、还没开始的条目合并镜号；镜都已经在里面的算重复。返回 { job, added, merged, duplicate, bad }。
 */
export function addToBatch(projectId, items, { source = '', deps = {} } = {}) {
  const J = deps.Jobs || Jobs;
  let job = activeBatch(projectId, deps);
  const cp = job ? { ...job.checkpoint, items: [...(job.checkpoint.items || [])] } : { subject: BATCH_TYPE, items: [], stop: false, created_by: source };
  const out = { added: 0, merged: 0, duplicate: 0, bad: [] };
  const all = deps.shots || Shots.list(projectId);
  const idxsOf = (ids) => ids.map((id) => (all.find((s) => s.id === id) || {}).idx).filter((x) => x != null).sort((a, b) => a - b);
  for (const raw of items || []) {
    const chapter = String(raw.chapter || '');
    if (!chapter) { out.bad.push('缺章'); continue; }
    const hasPick = (Array.isArray(raw.idxs) && raw.idxs.length) || (Array.isArray(raw.shot_ids) && raw.shot_ids.length);
    const ids = hasPick ? shotIdsOf(projectId, chapter, { idxs: raw.idxs || [], shotIds: raw.shot_ids || [] }, { ...deps, shots: all }) : [];
    if (hasPick && !ids.length) { out.bad.push(chapter + '：没有这些镜'); continue; }
    const it = { chapter, shot_ids: ids, rule_only: raw.rule_only !== false, export: raw.export !== false };
    const same = cp.items.find((x) => x.state === 'pending' && itemKey(x) === itemKey(it));
    if (same) {
      // 空镜单 = 整章意见，包含一切
      if (!same.shot_ids.length) { out.duplicate++; continue; }
      if (!it.shot_ids.length) { same.shot_ids = []; same.idxs = []; out.merged++; continue; }
      const add = it.shot_ids.filter((id) => !same.shot_ids.includes(id));
      if (!add.length) { out.duplicate++; continue; }
      same.shot_ids = [...same.shot_ids, ...add]; same.idxs = idxsOf(same.shot_ids); out.merged++; continue;
    }
    cp.items.push({ id: uidOf(), ...it, idxs: idxsOf(it.shot_ids), state: 'pending', jobs: [], source, added_at: Date.now() });
    out.added++;
  }
  if (!out.added && !out.merged) return { ...out, job };
  if (job) job = J.update(job.id, { checkpoint: cp });
  else {
    job = J.create({ projectId, type: BATCH_TYPE, checkpoint: cp });
    job = J.update(job.id, { phase: '排队', detail: '批量重出：' + cp.items.length + ' 章' });
  }
  ensureDriver();
  return { ...out, job };
}

export function stopBatch(projectId, deps = {}) {
  const J = deps.Jobs || Jobs;
  const job = activeBatch(projectId, deps);
  if (!job) return null;
  return J.update(job.id, { checkpoint: { ...job.checkpoint, stop: true }, detail: '已点停止：正在跑的这章跑完就停，后面的不再起' });
}

/** 本章有没有别的任务在跑（review-fix、整章出片、单镜重出……）。 */
export function chapterBusy(projectId, chapter, deps = {}) {
  const J = deps.Jobs || Jobs;
  const ids = new Set((deps.shots || Shots.list(projectId)).filter((s) => s.chapter === chapter).map((s) => s.id));
  return J.list(projectId).find((j) => j.type !== BATCH_TYPE && ACTIVE.has(j.status) && j.checkpoint
    && (j.checkpoint.chapter === chapter || j.checkpoint.subject === chapter || ids.has(j.checkpoint.subject))) || null;
}

/** 被打断的 review-fix 由谁接手了（续接链：新任务 checkpoint.resume.from）。 */
export function successorOf(projectId, jobId, deps = {}) {
  const J = deps.Jobs || Jobs;
  return J.list(projectId).find((j) => j.id !== jobId && j.checkpoint && j.checkpoint.resume && j.checkpoint.resume.from === jobId) || null;
}

function summaryOf(j) { return String((j && ((j.status === 'failed' && j.error) || j.detail || j.error)) || '').slice(0, 300); }
function idxText(projectId, it, deps) {
  if (!it.shot_ids.length) return '本章待处理意见';
  const S = deps.Shots || Shots;
  return '镜 ' + it.shot_ids.map((id) => (S.get(id) || {}).idx).filter((x) => x != null).join('、');
}

/**
 * 推进一个队列一步（同步，读改写一次落盘）。deps.start = startReviewFix。返回做了什么（测试用）。
 */
export function tickBatch(batchJob, deps = {}) {
  const J = deps.Jobs || Jobs;
  const now = (deps.now || Date.now)();
  const job = J.get(batchJob.id);
  if (!job || job.status !== 'running') return 'gone';
  const pid = job.projectId;
  const cp = { ...job.checkpoint, items: (job.checkpoint.items || []).map((x) => ({ ...x })) };
  const save = (fields = {}) => J.update(job.id, { checkpoint: cp, ...fields });
  const cur = cp.items.find((x) => x.state === 'running');
  if (cur) {
    const j = J.get(cur.job);
    if (!j) { cur.state = 'failed'; cur.note = '任务记录不见了'; cur.finished_at = now; save(); return 'lost'; }
    if (ACTIVE.has(j.status)) { save({ phase: '重出中', detail: cur.chapter + '（' + idxText(pid, cur, deps) + '）：' + (j.phase || '') + ' ' + summaryOf(j) }); return 'wait-job'; }
    if (j.status === 'interrupted') {
      const next = successorOf(pid, j.id, deps);
      if (next) { cur.job = next.id; cur.jobs = [...(cur.jobs || []), next.id]; save({ detail: cur.chapter + '：重启打断，续接任务 ' + next.id.slice(0, 8) + ' 接着跑' }); return 'follow'; }
      const since = Number(j.finishedAt || j.updatedAt || now);
      if (now - since < RESUME_GRACE_MS) { save({ detail: cur.chapter + '：重启打断，等续接接手' }); return 'wait-resume'; }
      cur.state = 'interrupted'; cur.note = '重启打断，没有续接任务接手：' + summaryOf(j); cur.finished_at = now; save(); return 'interrupted';
    }
    cur.state = j.status === 'done' ? 'done' : j.status === 'cancelled' ? 'cancelled' : 'failed';
    cur.note = summaryOf(j); cur.finished_at = now;
    save(); return 'item-' + cur.state;
  }
  const pending = cp.items.filter((x) => x.state === 'pending');
  if (cp.stop || !pending.length) {
    for (const x of pending) { x.state = 'stopped'; x.finished_at = now; }
    const n = (s) => cp.items.filter((x) => x.state === s).length;
    save({ status: 'done', phase: '完成', finishedAt: now, detail: (cp.stop ? '已停止。' : '') + '完成 ' + n('done') + ' 章' + (n('failed') + n('start_failed') + n('interrupted') ? '，没跑成 ' + (n('failed') + n('start_failed') + n('interrupted')) + ' 章' : '') + (n('nothing') ? '，没有要做的 ' + n('nothing') + ' 章' : '') + (n('stopped') ? '，停掉 ' + n('stopped') + ' 章' : '') });
    return 'finished';
  }
  const it = pending[0];
  if ((deps.window || deployWindow)()) { save({ phase: '等上线', detail: '上线窗口中：重启后再起「' + it.chapter + '」' }); return 'wait-window'; }
  const busy = chapterBusy(pid, it.chapter, deps);
  if (busy) { save({ phase: '等本章空', detail: '「' + it.chapter + '」有任务在跑（' + busy.type + ' ' + busy.id.slice(0, 8) + '），等它跑完' }); return 'wait-busy'; }
  try {
    const r = deps.start({ projectId: pid, chapter: it.chapter, ruleOnly: !!it.rule_only, exportAfter: !!it.export, ...(it.shot_ids.length ? { shotIds: it.shot_ids } : {}) });
    it.state = 'running'; it.job = r.job.id; it.jobs = [...(it.jobs || []), r.job.id]; it.started_at = now; delete it.first_fail_at;
    save({ phase: '重出中', detail: it.chapter + '（' + idxText(pid, it, deps) + '）已起 ' + r.job.id.slice(0, 8) });
    return 'started';
  } catch (e) {
    const why = (e && e.message) || String(e);
    if (e && e.code === 'NOTHING') { it.state = 'nothing'; it.note = why; it.finished_at = now; save(); return 'nothing'; }
    if (e && e.code === 'NO_CHAPTER') { it.state = 'failed'; it.note = why; it.finished_at = now; save(); return 'no-chapter'; }
    if (e && e.code === 'BUSY') { save({ detail: '「' + it.chapter + '」' + why + '，等它跑完' }); return 'wait-busy'; }
    it.first_fail_at = it.first_fail_at || now; it.last_error = why;
    if (now - it.first_fail_at >= START_RETRY_MS) { it.state = 'start_failed'; it.note = '起不来（重试 10 分钟）：' + why; it.finished_at = now; save(); return 'start-failed'; }
    save({ detail: '「' + it.chapter + '」起不来，每分钟重试：' + why }); return 'retry';
  }
}

/** 开机：上次在跑的队列（startupCleanup 已标 interrupted）接回来，同一条任务接着推进。 */
export function snapshotBatches(deps = {}) {
  const J = deps.Jobs || Jobs;
  return J.list().filter((j) => j.type === BATCH_TYPE && j.status === 'running').map((j) => j.id);
}
export function resumeBatches(ids, deps = {}) {
  const J = deps.Jobs || Jobs;
  const out = [];
  for (const id of ids || []) {
    const j = J.get(id);
    if (!j || j.status !== 'interrupted') continue;
    J.update(id, { status: 'running', finishedAt: null, error: '', detail: '重启后接着跑' });
    out.push(id);
  }
  if (out.length) { logger.info('开机续跑批量重出', { batches: out }); ensureDriver(); }
  return out;
}

/** 后台节拍：每 20 秒推进所有在跑的队列。server.js 和 Next 路由各有一份模块，用 globalThis 只起一个。 */
export function ensureDriver({ every = 20000 } = {}) {
  if (globalThis.__icReviewBatchDriver) return;
  const tick = async () => {
    const list = Jobs.list().filter((j) => j.type === BATCH_TYPE && j.status === 'running');
    if (!list.length) return;
    const { startReviewFix } = await import('./review-fix.js');
    for (const b of list) {
      try { tickBatch(b, { start: startReviewFix }); } catch (e) { logger.warn('批量重出推进出错：' + e.message, { batch: b.id }); }
    }
  };
  globalThis.__icReviewBatchDriver = setInterval(() => { tick().catch(() => {}); }, every);
  if (globalThis.__icReviewBatchDriver.unref) globalThis.__icReviewBatchDriver.unref();
  setTimeout(() => { tick().catch(() => {}); }, 1000);
}

/** 验收不过的镜单：选用片验收结论是不通过的（硬项），给页面勾选。 */
export function qaFailShots(projectId, deps = {}) {
  const keys = new Set(deps.hardKeys || []);
  const order = (deps.shots || Shots.listInNarrativeOrder(projectId)).filter((s) => s.status !== 'obsolete' && s.status !== 'deleted');
  const sel = deps.selectedForShot || ((id) => ShotVideos.selectedForShot(id));
  const dir = path.join(projectDir(projectId), 'frames', 'qa');
  const out = [];
  for (const s of order) {
    const v = sel(s.id); if (!v) continue;
    let q = null; try { q = JSON.parse(fs.readFileSync(path.join(dir, v.id + '.json'), 'utf8')); } catch { continue; }
    const bad = (q.items || []).filter((x) => !x.ok && (deps.isHard ? deps.isHard(x) : (!keys.size || keys.has(x.key))));
    if (!bad.length) continue;
    out.push({ chapter: s.chapter, idx: s.idx, shot_id: s.id, cand: v.id, failed: bad.map((x) => (x.key + '：' + String(x.note || '')).slice(0, 160)) });
  }
  return out;
}
