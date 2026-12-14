import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
globalThis.__icReviewBatchDriver = globalThis.__icReviewBatchDriver || 1;   // 测试里不起后台节拍
import { addToBatch, tickBatch, chapterBusy, successorOf, resumeBatches, BATCH_TYPE, START_RETRY_MS, RESUME_GRACE_MS } from '../lib/agent/review-batch.js';

// 内存版 Jobs
function fakeJobs() {
  const rows = new Map(); let n = 0;
  return {
    rows,
    create({ projectId, type, checkpoint }) { const id = 'j' + (++n) + '-xxxxxxxx'; rows.set(id, { id, projectId, type, status: 'running', checkpoint, startedAt: n }); return rows.get(id); },
    update(id, f) { const j = rows.get(id); if (!j) return null; Object.assign(j, Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined))); return j; },
    get(id) { return rows.get(id) || null; },
    list(pid) { return [...rows.values()].filter((j) => !pid || j.projectId === pid).reverse(); },
  };
}
const shots = [
  { id: 's21', chapter: '第2章', idx: 1 }, { id: 's215', chapter: '第2章', idx: 15 }, { id: 's231', chapter: '第2章', idx: 31 },
  { id: 's81', chapter: '第8章', idx: 11 }, { id: 's813', chapter: '第8章', idx: 13 },
  { id: 's121', chapter: '第12章', idx: 17 },
];
function env() {
  const J = fakeJobs(); let t = 1_000_000; const started = [];
  const deps = { Jobs: J, shots, Shots: { get: (id) => shots.find((s) => s.id === id) }, now: () => t, window: () => null, concurrency: 1,
    start: (a) => { started.push(a); return { job: J.create({ projectId: 'p', type: 'review-fix', checkpoint: { chapter: a.chapter, subject: a.chapter } }) }; } };
  return { J, deps, started, adv: (ms) => { t += ms; }, setStart: (f) => { deps.start = f; } };
}
const batchOf = (J) => [...J.rows.values()].find((j) => j.type === BATCH_TYPE);

test('A1 按章串行：一章跑完才起下一章；中途重启跟着续接链走，不起重复任务', () => {
  const { J, deps, started, adv } = env();
  addToBatch('p', [{ chapter: '第2章', idxs: [15, 31] }, { chapter: '第8章', idxs: [11, 13] }, { chapter: '第12章', idxs: [17] }], { deps });
  const b = batchOf(J);
  assert.equal(tickBatch(b, deps), 'started');
  assert.deepEqual(started[0].shotIds, ['s215', 's231']);
  assert.equal(started[0].ruleOnly, true); assert.equal(started[0].exportAfter, true);
  assert.equal(tickBatch(b, deps), 'wait-job');
  // 重启：本章任务被打断，续接任务接手
  const first = b.checkpoint.items[0].job;
  J.update(first, { status: 'interrupted', finishedAt: 1_000_000 });
  assert.equal(tickBatch(b, deps), 'wait-resume');
  const succ = J.create({ projectId: 'p', type: 'review-fix', checkpoint: { chapter: '第2章', resume: { from: first, count: 1 } } });
  assert.equal(tickBatch(b, deps), 'follow');
  assert.equal(b.checkpoint.items[0].job, succ.id);
  assert.equal(started.length, 1, '没有再起第二个第2章');
  J.update(succ.id, { status: 'done', detail: '15 选用；31 选用；已导出' });
  assert.equal(tickBatch(b, deps), 'item-done');
  assert.equal(tickBatch(b, deps), 'started');
  assert.equal(started[1].chapter, '第8章');
  J.update(b.checkpoint.items[1].job, { status: 'done' });
  tickBatch(b, deps); tickBatch(b, deps);
  J.update(b.checkpoint.items[2].job, { status: 'failed', error: 'x' });
  tickBatch(b, deps);
  assert.equal(tickBatch(b, deps), 'finished');
  assert.equal(b.status, 'done');
  assert.match(b.detail, /完成 2 章，没跑成 1 章/);
  adv(0);
});

test('A1b 重启后没人接手：等 5 分钟再记「重启打断」，接着下一章', () => {
  const { J, deps, adv } = env();
  addToBatch('p', [{ chapter: '第2章', idxs: [1] }, { chapter: '第8章', idxs: [11] }], { deps });
  const b = batchOf(J); tickBatch(b, deps);
  J.update(b.checkpoint.items[0].job, { status: 'interrupted', finishedAt: 1_000_000, error: '已自动续过 2 次' });
  assert.equal(tickBatch(b, deps), 'wait-resume');
  adv(RESUME_GRACE_MS);
  assert.equal(tickBatch(b, deps), 'interrupted');
  assert.equal(tickBatch(b, deps), 'started');
});

test('A2 起不来每分钟重试，不当成跑完；超过 10 分钟记「起不来」；本章有任务在跑就等', () => {
  // 本章有单镜重出在跑：跳过它，先起下一章（12-14 并发）
  { const { J, deps, started } = env();
    addToBatch('p', [{ chapter: '第8章', idxs: [11] }, { chapter: '第12章', idxs: [17] }], { deps });
    J.create({ projectId: 'p', type: 'regenerate', checkpoint: { subject: 's813' } });
    assert.equal(tickBatch(batchOf(J), deps), 'started'); assert.deepEqual(started.map((a) => a.chapter), ['第12章']); }
  const { J, deps, adv, setStart } = env();
  addToBatch('p', [{ chapter: '第8章', idxs: [11] }], { deps });
  const b = batchOf(J);
  const other = J.create({ projectId: 'p', type: 'regenerate', checkpoint: { subject: 's813' } });
  assert.equal(tickBatch(b, deps), 'wait-busy');
  J.update(other.id, { status: 'done' });
  setStart(() => { throw new Error('connect ECONNREFUSED'); });
  assert.equal(tickBatch(b, deps), 'retry');
  assert.equal(b.checkpoint.items[0].state, 'pending');
  adv(START_RETRY_MS - 1); assert.equal(tickBatch(b, deps), 'retry');
  adv(1); assert.equal(tickBatch(b, deps), 'start-failed');
  setStart((a) => ({ job: J.create({ projectId: 'p', type: 'review-fix', checkpoint: { chapter: a.chapter } }) }));
  addToBatch('p', [{ chapter: '第12章', idxs: [17] }], { deps });
  assert.equal(tickBatch(b, deps), 'started');
  // BUSY（本章已有 review-fix）等，不算失败；NOTHING 记「没有要做的」
  const { J: J2, deps: d2, setStart: ss2 } = env();
  addToBatch('p', [{ chapter: '第2章', idxs: [1] }], { deps: d2 });
  ss2(() => { throw Object.assign(new Error('正在按审片意见重出'), { code: 'BUSY' }); });
  assert.equal(tickBatch(batchOf(J2), d2), 'wait-busy');
  ss2(() => { throw Object.assign(new Error('没有点名的镜'), { code: 'NOTHING' }); });
  assert.equal(tickBatch(batchOf(J2), d2), 'nothing');
});

test('A3 上线窗口开着不起新的一章；正在跑的照常跟', () => {
  const { J, deps } = env();
  addToBatch('p', [{ chapter: '第2章', idxs: [1] }], { deps });
  deps.window = () => ({ final: true });
  assert.equal(tickBatch(batchOf(J), deps), 'wait-window');
  deps.window = () => null;
  assert.equal(tickBatch(batchOf(J), deps), 'started');
});

test('A4 同一章重复加：没开始的合并镜号，镜都在就算重复；已开始的章另排一条', () => {
  const { J, deps } = env();
  let r = addToBatch('p', [{ chapter: '第2章', idxs: [15] }], { deps });
  assert.equal(r.added, 1);
  r = addToBatch('p', [{ chapter: '第2章', idxs: [15] }], { deps });
  assert.equal(r.duplicate, 1); assert.equal(r.added + r.merged, 0);
  r = addToBatch('p', [{ chapter: '第2章', idxs: [31] }], { deps });
  assert.equal(r.merged, 1);
  assert.deepEqual(batchOf(J).checkpoint.items[0].shot_ids, ['s215', 's231']);
  assert.deepEqual(batchOf(J).checkpoint.items[0].idxs, [15, 31]);
  tickBatch(batchOf(J), deps);
  r = addToBatch('p', [{ chapter: '第2章', idxs: [1] }], { deps });
  assert.equal(r.added, 1, '第2章已在跑，新镜另排一条');
  r = addToBatch('p', [{ chapter: '第2章', idxs: [99] }], { deps });
  assert.equal(r.bad.length, 1);
  assert.equal(J.list('p').filter((j) => j.type === BATCH_TYPE).length, 1, '一个项目只有一条在跑的队列');
});

test('停止：正在跑的这章跑完就收，后面的记「停掉」', async () => {
  const { stopBatch } = await import('../lib/agent/review-batch.js');
  const { J, deps } = env();
  addToBatch('p', [{ chapter: '第2章', idxs: [1] }, { chapter: '第8章', idxs: [11] }], { deps });
  const b = batchOf(J); tickBatch(b, deps);
  stopBatch('p', deps);
  J.update(b.checkpoint.items[0].job, { status: 'done' });
  tickBatch(b, deps);
  assert.equal(tickBatch(b, deps), 'finished');
  assert.equal(b.checkpoint.items[1].state, 'stopped');
});

test('开机：被 startupCleanup 标 interrupted 的队列恢复成 running，同一条接着走', () => {
  const { J, deps } = env();
  addToBatch('p', [{ chapter: '第2章', idxs: [1] }], { deps });
  const b = batchOf(J); J.update(b.id, { status: 'interrupted', finishedAt: 5 });
  globalThis.__icReviewBatchDriver = globalThis.__icReviewBatchDriver || 1;   // 测试里不起节拍
  assert.deepEqual(resumeBatches([b.id], deps), [b.id]);
  assert.equal(b.status, 'running'); assert.equal(b.finishedAt, null);
});

test('chapterBusy / successorOf 只认本章、只认续接链', () => {
  const { J, deps } = env();
  J.create({ projectId: 'p', type: 'regenerate', checkpoint: { subject: 's121' } });
  assert.ok(chapterBusy('p', '第12章', deps)); assert.equal(chapterBusy('p', '第2章', deps), null);
  const a = J.create({ projectId: 'p', type: 'review-fix', checkpoint: { chapter: '第2章' } });
  const s = J.create({ projectId: 'p', type: 'review-fix', checkpoint: { chapter: '第2章', resume: { from: a.id } } });
  assert.equal(successorOf('p', a.id, deps).id, s.id);
});

test('接线：路由 batch / batch_stop / ?batch=1 / ?qa_fails=1，开机续跑，activeJobOf 不算队列', () => {
  const route = fs.readFileSync(new URL('../app/api/projects/[id]/review-notes/route.js', import.meta.url), 'utf8');
  assert.match(route, /action === 'batch'/); assert.match(route, /action === 'batch_stop'/);
  assert.match(route, /searchParams\.get\('qa_fails'\) === '1'/);
  const srv = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(srv, /batchSnaps = snapshotBatches\(\)/); assert.match(srv, /resumeBatches\(batchSnaps\)/);
  assert.ok(srv.indexOf('snapshotBatches()') < srv.indexOf('startupCleanup('), '要在 startupCleanup 之前记');
  assert.match(fs.readFileSync(new URL('../lib/agent/job-runner.js', import.meta.url), 'utf8'), /j\.type !== 'review-batch' && \(j\.status === 'running'/);
});

test('并发：同时跑 2 章（默认），同一章不并发；本章有别的任务就跳过它先起下一章；设置 1–3', async () => {
  const { J, deps, started } = env(); delete deps.concurrency; deps.loadConfig = () => ({});
  addToBatch('p', [{ chapter: '第2章', idxs: [1] }, { chapter: '第8章', idxs: [11] }, { chapter: '第12章', idxs: [17] }], { deps });
  const b = batchOf(J);
  assert.equal(tickBatch(b, deps), 'started');
  assert.deepEqual(started.map((a) => a.chapter), ['第2章', '第8章'], '默认 2 章一起起');
  assert.equal(tickBatch(b, deps), 'wait-job', '满 2 章不再起');
  // 第2章跑完：先落盘，下一拍起第8章
  const it2 = J.get(b.id).checkpoint.items.find((x) => x.chapter === '第2章'); J.update(it2.job, { status: 'done', detail: 'ok' });
  assert.equal(tickBatch(b, deps), 'item-done');
  assert.equal(tickBatch(b, deps), 'started'); assert.equal(started.at(-1).chapter, '第12章');
  // 同一章再加一条：那章还在跑，不并发
  addToBatch('p', [{ chapter: '第8章', idxs: [13], export: false }], { deps });
  const it12 = J.get(b.id).checkpoint.items.find((x) => x.chapter === '第12章'); J.update(it12.job, { status: 'done' });
  tickBatch(b, deps); tickBatch(b, deps);
  assert.equal(started.filter((a) => a.chapter === '第8章').length, 1, '第8章还在跑，同章第二条不起');
  const { batchConcurrency } = await import('../lib/agent/review-batch.js');
  assert.equal(batchConcurrency({ loadConfig: () => ({}) }), 2);
  assert.equal(batchConcurrency({ loadConfig: () => ({ review_batch_concurrency: 3 }) }), 3);
  assert.equal(batchConcurrency({ loadConfig: () => ({ review_batch_concurrency: 9 }) }), 3);
  assert.equal(batchConcurrency({ loadConfig: () => ({ review_batch_concurrency: 0 }) }), 2);
});

test('改排队：移出某章、调先后，只动排队中的；移出的不起', async () => {
  const { editBatch } = await import('../lib/agent/review-batch.js');
  const { J, deps, started } = env();
  addToBatch('p', [{ chapter: '第2章', idxs: [1] }, { chapter: '第8章', idxs: [11] }, { chapter: '第12章', idxs: [17] }], { deps });
  const b = batchOf(J); const id = (ch) => J.get(b.id).checkpoint.items.find((x) => x.chapter === ch).id;
  assert.equal(tickBatch(b, deps), 'started');   // concurrency 1：第2章在跑
  assert.throws(() => editBatch('p', { item: id('第2章'), op: 'remove' }, deps), /在跑/);
  editBatch('p', { item: id('第12章'), op: 'first' }, deps);
  assert.deepEqual(J.get(b.id).checkpoint.items.map((x) => x.chapter), ['第2章', '第12章', '第8章'], '只在排队的里面挪，在跑的不动');
  assert.throws(() => editBatch('p', { item: id('第12章'), op: 'up' }, deps), /挪不动/);
  editBatch('p', { item: id('第8章'), op: 'remove' }, deps);
  J.update(J.get(b.id).checkpoint.items[0].job, { status: 'done' });
  tickBatch(b, deps); tickBatch(b, deps);
  assert.deepEqual(started.map((a) => a.chapter), ['第2章', '第12章']);
  J.update(J.get(b.id).checkpoint.items.find((x) => x.chapter === '第12章').job, { status: 'done' });
  tickBatch(b, deps); assert.equal(tickBatch(b, deps), 'finished');
  assert.match(J.get(b.id).detail, /移出 1 章/);
  assert.equal(started.length, 2, '移出的第8章没起');
});

test('点过停止的队列再加：停之前排着的记停掉，新加的照常起', async () => {
  const { stopBatch } = await import('../lib/agent/review-batch.js');
  const { J, deps, started } = env();
  addToBatch('p', [{ chapter: '第2章', idxs: [1] }, { chapter: '第8章', idxs: [11] }], { deps });
  const b = batchOf(J); tickBatch(b, deps);
  stopBatch('p', deps);
  addToBatch('p', [{ chapter: '第12章', idxs: [17] }], { deps });
  const items = J.get(b.id).checkpoint.items;
  assert.equal(items.find((x) => x.chapter === '第8章').state, 'stopped');
  assert.equal(J.get(b.id).checkpoint.stop, false);
  J.update(items[0].job, { status: 'done' }); tickBatch(b, deps); tickBatch(b, deps);
  assert.deepEqual(started.map((a) => a.chapter), ['第2章', '第12章']);
});
