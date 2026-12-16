// 多章批量重出队列（总导 12-14：今晚光幕串行脚本挂在 IC 外面，上一次线断一次，后台也点不到）。
//   给一组「章 + 镜」，每章起一个 review-fix，同时最多跑 2 章（设置 review_batch_concurrency，12-14）；状态全在 jobs 表一条 review-batch 任务的 checkpoint 里，
//   每走一步落一次盘；开机把上次在跑的接回来，正在跑的那章被重启打断的，跟着续接链（新任务 checkpoint.resume.from）等接手的任务。
//   入口：审片意见页、问题表、验收不过的镜单勾镜加进来（review-notes action:'batch'）。
//   本任务不出片、不占 GPU，只是调度；上线空档检查、项目忙判定都不算它（只算它起的 review-fix）。
import { Jobs, Shots, ShotVideos, logger, projectDir, loadConfig } from '../core/index.js';
import fs from 'node:fs';
import path from 'node:path';
import { deployWindow } from '../core/deploy-window.js';
import { listPending } from './review-fix.js';
import { planCutSplit } from '../core/shot-split.js';

export const BATCH_TYPE = 'review-batch';
export const START_RETRY_MS = 10 * 60 * 1000;   // 起不来（接口不通、重启中）最多重试 10 分钟
export const RESUME_GRACE_MS = 5 * 60 * 1000;   // 被重启打断后等续接任务接手的时间
const ACTIVE = new Set(['running', 'queued', 'adopted']);
const ITEM_DONE = new Set(['done', 'failed', 'cancelled', 'nothing', 'start_failed', 'interrupted', 'stopped', 'unwritten']);
const uidOf = () => Math.random().toString(36).slice(2, 10);

export function activeBatch(projectId, deps = {}) {
  const J = deps.Jobs || Jobs;
  return J.list(projectId).find((j) => j.type === BATCH_TYPE && j.status === 'running') || null;
}
export function latestBatches(projectId, n = 3, deps = {}) {
  const J = deps.Jobs || Jobs;
  return J.list(projectId).filter((j) => j.type === BATCH_TYPE).slice(0, n);
}

function itemKey(it) { return it.chapter + '|' + (it.rule_only ? 1 : 0) + (it.export ? 1 : 0) + (it.no_fallback ? 1 : 0) + (it.split_cuts ? 1 : 0); }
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
  // 点过停止的队列再加新的（12-14：停了 7cad5a4d 等第7章收尾，新加的会跟着记「停掉」）：停之前排着的照停，新加的照常跑
  if (cp.stop) { const now = (deps.now || Date.now)(); cp.items = cp.items.map((x) => (x.state === 'pending' ? { ...x, state: 'stopped', finished_at: now } : x)); cp.stop = false; }
  const out = { added: 0, merged: 0, duplicate: 0, bad: [] };
  const all = deps.shots || Shots.list(projectId);
  const idxsOf = (ids) => ids.map((id) => (all.find((s) => s.id === id) || {}).idx).filter((x) => x != null).sort((a, b) => a - b);
  for (const raw of items || []) {
    const chapter = String(raw.chapter || '');
    if (!chapter) { out.bad.push('缺章'); continue; }
    const hasPick = (Array.isArray(raw.idxs) && raw.idxs.length) || (Array.isArray(raw.shot_ids) && raw.shot_ids.length);
    const ids = hasPick ? shotIdsOf(projectId, chapter, { idxs: raw.idxs || [], shotIds: raw.shot_ids || [] }, { ...deps, shots: all }) : [];
    if (hasPick && !ids.length) { out.bad.push(chapter + '：没有这些镜'); continue; }
    const it = { chapter, shot_ids: ids, rule_only: raw.rule_only !== false, export: raw.export !== false, ...(raw.no_fallback ? { no_fallback: true, round: 1 } : {}), ...(raw.split_cuts ? { split_cuts: true } : {}) };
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

/**
 * 改排队中的条目（总导 12-14：后台要能移出某章、调先后）。只动 state=pending 的条目；op：remove / up / down / first。
 * 返回更新后的队列任务；找不到、不在排队或挪不动抛错（code NOT_FOUND / NOT_PENDING / NO_MOVE）。
 */
export function editBatch(projectId, { item, op } = {}, deps = {}) {
  const J = deps.Jobs || Jobs;
  const job = activeBatch(projectId, deps);
  if (!job) throw Object.assign(new Error('没有在跑的批量重出'), { code: 'NOT_FOUND' });
  const items = (job.checkpoint.items || []).map((x) => ({ ...x }));
  const i = items.findIndex((x) => x.id === item);
  if (i < 0) throw Object.assign(new Error('队列里没有这一条'), { code: 'NOT_FOUND' });
  const it = items[i];
  if (it.state !== 'pending') throw Object.assign(new Error('「' + it.chapter + '」已经' + (it.state === 'running' ? '在跑' : '不在排队') + '，只能改排队中的'), { code: 'NOT_PENDING' });
  const pend = items.map((x, k) => (x.state === 'pending' ? k : -1)).filter((k) => k >= 0);
  const p = pend.indexOf(i);
  let text;
  if (op === 'remove') { it.state = 'removed'; it.finished_at = (deps.now || Date.now)(); it.note = '移出队列'; text = '移出「' + it.chapter + '」'; }
  else {
    const to = op === 'up' ? p - 1 : op === 'down' ? p + 1 : op === 'first' ? 0 : -9;
    if (to === -9) throw Object.assign(new Error('op 只能是 remove / up / down / first'), { code: 'BAD_OP' });
    if (to < 0 || to >= pend.length || to === p) throw Object.assign(new Error('「' + it.chapter + '」挪不动了'), { code: 'NO_MOVE' });
    const order = pend.map((k) => items[k]); order.splice(p, 1); order.splice(to, 0, it);
    pend.forEach((k, n) => { items[k] = order[n]; });
    text = '「' + it.chapter + '」挪到排队第 ' + (to + 1) + ' 位';
  }
  logger.info('批量重出队列：' + text, { job: job.id });
  return J.update(job.id, { checkpoint: { ...job.checkpoint, items } });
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

export const MAX_ROUNDS = 3;
// 每镜 24 小时内最多出几次（Andy 12-16「不要反反复复的去修复了，给自己一个限制」：每镜最多 3 次，还不行剪辑解决）。
// 自动排下一轮前按本镜近 24 小时的候选数算，不按轮次算：承接过期跟着重出、上一批出过的都算进去（12-16 第3章第26镜一天出了 6 次）。
// 设置 review_batch_max_tries_per_shot 可改，0 = 不限。
export const MAX_TRIES_PER_SHOT = 3;
export function triesToday(shotId, now, deps = {}) {
  const list = (deps.listVideos || ((id) => ShotVideos.listByShot(id)))(shotId) || [];
  return list.filter((v) => Number(v.created_at) > now - 24 * 3600 * 1000).length;
}
function maxTries(deps) {
  let n = deps.maxTries; if (n == null) { try { n = (deps.loadConfig || loadConfig)().review_batch_max_tries_per_shot; } catch { n = null; } }
  n = Number(n); return Number.isFinite(n) && n >= 0 ? n : MAX_TRIES_PER_SHOT;
}
export const ROUND3_FILE = 'round3_fail.jsonl';
/** 本条目这几个任务记进待定清单的镜 id（不兜底重出还没过的）。deps.pendingLines 测试注入。 */
export function pendingShotsOfItem(projectId, it, deps = {}) {
  let lines = [];
  try { lines = deps.pendingLines ? deps.pendingLines(projectId) : fs.readFileSync(path.join(projectDir(projectId), 'pending_decision.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch { lines = []; }
  const jobs = new Set(it.jobs || []);
  const ids = [...new Set(lines.filter((x) => x && jobs.has(x.job)).map((x) => x.shot_id))];
  // 记过待定、后来同一任务里又重出选上且验收过了的，不再排下一轮（12-14 3-23：两条没过记了待定，后面又过了，仍被排进第 2 轮）
  const still = deps.stillPending ? deps.stillPending(projectId) : (deps.pendingLines ? null : new Set(listPending(projectId).map((x) => x.shot_id)));
  return still ? ids.filter((id) => still.has(id)) : ids;
}
// 质检因「镜内切景别」退回（总导 12-16 第1章第25镜：分镜本身写了中景直接切近景，连着三轮没勾按切点拆，每轮都判不过）
export const FRAMING_FAIL_RE = /景别|切景|镜内[^，。]{0,6}切|本镜里不切|一种景别/;
/** 本条目各镜最近一条待定原因：Map(镜 id → why)。 */
function pendingWhyOfItem(projectId, it, deps = {}) {
  let lines = [];
  try { lines = deps.pendingLines ? deps.pendingLines(projectId) : fs.readFileSync(path.join(projectDir(projectId), 'pending_decision.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch { lines = []; }
  const jobs = new Set(it.jobs || []); const m = new Map();
  for (const x of lines) if (x && jobs.has(x.job)) m.set(x.shot_id, String(x.why || ''));
  return m;
}
/**
 * 不兜底的条目跑完（总导 12-14「重出后还不过的继续重出；连续 3 轮不过的单独报我镜号」）：还没过的镜再排一轮（紧跟在排队最前），
 * 第 3 轮还不过的记 round3_fail.jsonl，不再排。返回 { requeued, escalated }。
 */
export function nextRound(projectId, cp, it, now, deps = {}) {
  if (!it.no_fallback || it.state !== 'done') return null;
  const all = pendingShotsOfItem(projectId, it, deps);
  if (!all.length) return null;
  const round = Number(it.round) || 1;
  const S = deps.Shots || Shots;
  const cap = maxTries(deps);
  const spent = cap ? all.filter((id) => triesToday(id, now, deps) >= cap) : [];
  if (spent.length) it.note = (it.note ? it.note + '；' : '') + '镜 ' + spent.map((id) => (S.get(id) || {}).idx).join('、') + ' 近 24 小时已出 ' + cap + ' 次，不再自动排，剪辑处理';
  const ids = all.filter((id) => !spent.includes(id));
  if (!ids.length) return { escalated: spent };
  if (round >= MAX_ROUNDS) {
    try { const f = path.join(projectDir(projectId), ROUND3_FILE); fs.mkdirSync(path.dirname(f), { recursive: true });
      for (const id of ids) fs.appendFileSync(f, JSON.stringify({ at: now, chapter: it.chapter, idx: (S.get(id) || {}).idx, shot_id: id, rounds: round, jobs: it.jobs || [] }) + '\n'); } catch (e) { logger.warn('写三轮不过清单失败：' + e.message); }
    it.note = (it.note ? it.note + '；' : '') + '连续 ' + round + ' 轮没过，待定：镜 ' + ids.map((id) => (S.get(id) || {}).idx).join('、');
    return { escalated: ids };
  }
  // 自动按切点拆（总导 12-16）：分镜里带直接切、又因为镜内切景别被退回的，下一轮按切点拆；同一批只拆一次（拆过或这条本来就勾了拆，后面各轮不再拆）
  const splitDone = !!(it.split_cuts || it.auto_split_done);
  let autoSplit = false;
  if (!splitDone) {
    const why = pendingWhyOfItem(projectId, it, deps); const plan = deps.planCutSplit || planCutSplit;
    autoSplit = ids.some((id) => { const s = S.get(id); return s && FRAMING_FAIL_RE.test(why.get(id) || '') && !!plan(s); });
  }
  const next = { id: uidOf(), chapter: it.chapter, shot_ids: ids, ...(autoSplit ? { split_cuts: true } : {}), ...(splitDone || autoSplit ? { auto_split_done: true } : {}), idxs: ids.map((id) => (S.get(id) || {}).idx).filter((x) => x != null).sort((a, b) => a - b), rule_only: it.rule_only, export: it.export, no_fallback: true, round: round + 1, state: 'pending', jobs: [], source: '第 ' + (round + 1) + ' 轮（上一轮没过）', added_at: now };
  const firstPending = cp.items.findIndex((x) => x.state === 'pending');
  if (firstPending < 0) cp.items.push(next); else cp.items.splice(firstPending, 0, next);
  it.note = (it.note ? it.note + '；' : '') + '没过的镜 ' + next.idxs.join('、') + ' 排第 ' + (round + 1) + ' 轮' + (autoSplit ? '（镜内切景别，按切点拆）' : '');
  return { requeued: ids };
}

function summaryOf(j) { return String((j && ((j.status === 'failed' && j.error) || j.detail || j.error)) || '').slice(0, 300); }
function idxText(projectId, it, deps) {
  if (!it.shot_ids.length) return '本章待处理意见';
  const S = deps.Shots || Shots;
  return '镜 ' + it.shot_ids.map((id) => (S.get(id) || {}).idx).filter((x) => x != null).join('、');
}

export const DEFAULT_CONCURRENCY = 2;
/** 同时跑几章（设置 review_batch_concurrency，1–3，默认 2；总导 12-14：一次一章，写稿那几分钟 GPU 空着）。 */
export function batchConcurrency(deps = {}) {
  let n = deps.concurrency;
  if (n == null) { try { n = (deps.loadConfig || loadConfig)().review_batch_concurrency; } catch { n = null; } }
  n = Number(n); if (!Number.isFinite(n) || n < 1) n = DEFAULT_CONCURRENCY;
  return Math.min(3, Math.max(1, Math.floor(n)));
}

/** 跟一条在跑的条目一步：返回动作名；条目状态就地改。 */
function followItem(pid, cur, now, deps, J) {
  const j = J.get(cur.job);
  if (!j) { cur.state = 'failed'; cur.note = '任务记录不见了'; cur.finished_at = now; return 'lost'; }
  if (ACTIVE.has(j.status)) { cur.live = (j.phase || '') + ' ' + summaryOf(j); return 'wait-job'; }
  if (j.status === 'interrupted') {
    const next = successorOf(pid, j.id, deps);
    if (next) { cur.job = next.id; cur.jobs = [...(cur.jobs || []), next.id]; cur.live = '重启打断，续接任务 ' + next.id.slice(0, 8) + ' 接着跑'; return 'follow'; }
    const since = Number(j.finishedAt || j.updatedAt || now);
    if (now - since < RESUME_GRACE_MS) { cur.live = '重启打断，等续接接手'; return 'wait-resume'; }
    cur.state = 'interrupted'; cur.note = '重启打断，没有续接任务接手：' + summaryOf(j); cur.finished_at = now; return 'interrupted';
  }
  const unw = (j.status === 'done' && j.checkpoint && Array.isArray(j.checkpoint.unwritten_idxs)) ? j.checkpoint.unwritten_idxs : [];
  cur.state = unw.length ? 'unwritten' : j.status === 'done' ? 'done' : j.status === 'cancelled' ? 'cancelled' : 'failed';
  cur.note = (unw.length ? '第' + unw.join('、') + '镜没写成、没出片：' : '') + summaryOf(j); cur.finished_at = now; delete cur.live;
  cur.round_check = true;
  return 'item-' + cur.state;
}

/**
 * 推进一个队列一步（同步，读改写一次落盘）。deps.start = startReviewFix。返回做了什么（测试用）。
 * 同时最多跑 batchConcurrency() 章，同一章不并发；每章起之前看本章有没有别的任务在跑。
 */
export function tickBatch(batchJob, deps = {}) {
  const J = deps.Jobs || Jobs;
  const now = (deps.now || Date.now)();
  const job = J.get(batchJob.id);
  if (!job || job.status !== 'running') return 'gone';
  const pid = job.projectId;
  const cp = { ...job.checkpoint, items: (job.checkpoint.items || []).map((x) => ({ ...x })) };
  const liveText = () => cp.items.filter((x) => x.state === 'running').map((x) => x.chapter + '（' + idxText(pid, x, deps) + '）：' + String(x.live || '')).join('；');
  const save = (fields = {}) => J.update(job.id, { checkpoint: cp, ...fields });
  let act = '';
  for (const cur of cp.items.filter((x) => x.state === 'running')) { const a = followItem(pid, cur, now, deps, J); if (!act || a !== 'wait-job') act = a; }
  for (const cur of cp.items.filter((x) => x.round_check)) { delete cur.round_check; try { nextRound(pid, cp, cur, now, deps); } catch (e) { logger.warn('批量重出排下一轮出错：' + e.message); } }
  const running = () => cp.items.filter((x) => x.state === 'running');
  const pending = cp.items.filter((x) => x.state === 'pending');
  if (act && act !== 'wait-job' && act !== 'follow' && act !== 'wait-resume') { save({ phase: '重出中', detail: liveText() }); return act; }   // 有章刚跑完：先落盘，下一拍再收尾或起新章
  if (!running().length && (cp.stop || !pending.length)) {
    for (const x of pending) { x.state = 'stopped'; x.finished_at = now; }
    const n = (s) => cp.items.filter((x) => x.state === s).length;
    save({ status: 'done', phase: '完成', finishedAt: now, detail: (cp.stop ? '已停止。' : '') + '完成 ' + n('done') + ' 章' + (n('failed') + n('start_failed') + n('interrupted') ? '，没跑成 ' + (n('failed') + n('start_failed') + n('interrupted')) + ' 章' : '') + (n('unwritten') ? '，有镜没写成 ' + n('unwritten') + ' 章' : '') + (n('nothing') ? '，没有要做的 ' + n('nothing') + ' 章' : '') + (n('stopped') ? '，停掉 ' + n('stopped') + ' 章' : '') + (n('removed') ? '，移出 ' + n('removed') + ' 章' : '') });
    return 'finished';
  }
  const conc = batchConcurrency(deps);
  if (cp.stop || running().length >= conc) { save({ phase: '重出中', detail: liveText() }); return act || 'wait-job'; }
  if ((deps.window || deployWindow)()) { save({ phase: '等上线', detail: '上线窗口中：重启后再起「' + pending[0].chapter + '」' + (running().length ? '；' + liveText() : '') }); return 'wait-window'; }
  const runningCh = new Set(running().map((x) => x.chapter));
  const waits = [];
  for (const it of pending) {
    if (running().length >= conc) break;
    if (runningCh.has(it.chapter)) continue;
    const busy = chapterBusy(pid, it.chapter, deps);
    if (busy) { waits.push('「' + it.chapter + '」有任务在跑（' + busy.type + ' ' + busy.id.slice(0, 8) + '）'); runningCh.add(it.chapter); continue; }
    try {
      // 同一章后面还有排着的条目：这一条先不导出，等本章最后一条跑完再导（总导 12-14「每集全部镜过了再导出」；21:36 EP2 只修了 1 镜就覆盖了交付）
      const laterSame = cp.items.some((x) => x !== it && x.chapter === it.chapter && x.state === 'pending');
      const r = deps.start({ projectId: pid, chapter: it.chapter, ruleOnly: !!it.rule_only, exportAfter: !!it.export && !laterSame, noFallback: !!it.no_fallback, splitCuts: !!it.split_cuts, ...(it.shot_ids.length ? { shotIds: it.shot_ids } : {}) });
      it.state = 'running'; it.job = r.job.id; it.jobs = [...(it.jobs || []), r.job.id]; it.started_at = now; it.live = '已起 ' + r.job.id.slice(0, 8); delete it.first_fail_at;
      runningCh.add(it.chapter); act = 'started';
    } catch (e) {
      const why = (e && e.message) || String(e);
      if (e && e.code === 'NOTHING') { it.state = 'nothing'; it.note = why; it.finished_at = now; act = act === 'started' ? act : 'nothing'; continue; }
      if (e && e.code === 'NO_CHAPTER') { it.state = 'failed'; it.note = why; it.finished_at = now; act = act === 'started' ? act : 'no-chapter'; continue; }
      if (e && e.code === 'BUSY') { waits.push('「' + it.chapter + '」' + why); runningCh.add(it.chapter); continue; }
      it.first_fail_at = it.first_fail_at || now; it.last_error = why;
      if (now - it.first_fail_at >= START_RETRY_MS) { it.state = 'start_failed'; it.note = '起不来（重试 10 分钟）：' + why; it.finished_at = now; act = act === 'started' ? act : 'start-failed'; continue; }
      waits.push('「' + it.chapter + '」起不来，每分钟重试：' + why); act = act === 'started' ? act : 'retry';
      break;
    }
  }
  if (act === 'started' || running().length) save({ phase: '重出中', detail: [liveText(), ...waits].filter(Boolean).join('；') });
  else save({ phase: waits.length ? '等本章空' : '排队', detail: waits.join('；') + (waits.length ? '，等它跑完' : '') });
  return act || (waits.length ? 'wait-busy' : 'wait-job');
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
