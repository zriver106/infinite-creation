import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotReviewFix, isChildOf, shotsLeft, resumeReviewFixes, MAX_RF_RESUME } from '../lib/agent/review-fix-resume.js';

function fakeJobs(list) {
  const m = new Map(list.map((j) => [j.id, { ...j }]));
  return { list: () => [...m.values()], get: (id) => m.get(id), update: (id, p) => Object.assign(m.get(id), p), m };
}
const S = { get: (id) => ({ id, idx: Number(id.slice(1)), status: 'active' }) };
const SV = (sel) => ({ selectedForShot: (id) => sel[id] || null });

test('只记正在跑的 review-fix', () => {
  const J = fakeJobs([{ id: 'a', type: 'review-fix', status: 'running', checkpoint: { chapter: '第3章' } }, { id: 'b', type: 'regenerate', status: 'running', checkpoint: {} }, { id: 'c', type: 'review-fix', status: 'done', checkpoint: { chapter: '第4章' } }]);
  assert.deepEqual(snapshotReviewFix({ Jobs: J }).map((j) => j.id), ['a']);
});

test('子出片认父任务', () => {
  assert.equal(isChildOf({ checkpoint: { parent: 'a' } }, new Set(['a'])), true);
  assert.equal(isChildOf({ checkpoint: {} }, new Set(['a'])), false);
  assert.equal(isChildOf({ checkpoint: { parent: 'z' } }, new Set(['a'])), false);
});

test('点名镜：本任务开始后已换上新片的不再做', () => {
  const job = { startedAt: 1000, checkpoint: { shot_ids: ['s1', 's2', 's3'] } };
  const left = shotsLeft(job, { Shots: S, ShotVideos: SV({ s1: { created_at: 1500 }, s2: { created_at: 500 } }) });
  assert.deepEqual(left, ['s2', 's3']);
});

test('按原参数续起、带续接次数；剩下的镜才点名', () => {
  const J = fakeJobs([{ id: 'a', type: 'review-fix', status: 'interrupted', projectId: 'p', startedAt: 1000, checkpoint: { chapter: '第8章', rule_only: true, export: false, shot_ids: ['s20', 's22'] } }]);
  const calls = [];
  const out = resumeReviewFixes([J.get('a')], { start: (o) => { calls.push(o); return { job: { id: 'n1' } }; }, deps: { Jobs: J, Shots: S, ShotVideos: SV({ s20: { created_at: 2000 } }), staleOf: () => [] } });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].shotIds, ['s22']);
  assert.equal(calls[0].ruleOnly, true); assert.equal(calls[0].chapter, '第8章'); assert.deepEqual(calls[0].resume, { count: 1, deploys: 0, from: 'a' });
  assert.equal(out[0].to, 'n1'); assert.match(J.get('a').error, /自动接着跑：n1/);
});

test('点名的都做完了：不续，记完成', () => {
  const J = fakeJobs([{ id: 'a', type: 'review-fix', status: 'interrupted', projectId: 'p', startedAt: 1000, checkpoint: { chapter: '第3章', shot_ids: ['s4'] } }]);
  let n = 0;
  resumeReviewFixes([J.get('a')], { start: () => { n++; return { job: { id: 'x' } }; }, deps: { Jobs: J, Shots: S, ShotVideos: SV({ s4: { created_at: 1200 } }), staleOf: () => [] } });
  assert.equal(n, 0); assert.equal(J.get('a').status, 'done');
});

test('按意见的（没点名）：不带 shotIds，交给意见状态自己接', () => {
  const J = fakeJobs([{ id: 'a', type: 'review-fix', status: 'interrupted', projectId: 'p', checkpoint: { chapter: '第5章', notes: ['n1'], export: true } }]);
  const calls = [];
  resumeReviewFixes([J.get('a')], { start: (o) => { calls.push(o); return { job: { id: 'y' } }; }, deps: { Jobs: J, Shots: S, ShotVideos: SV({}) } });
  assert.equal(calls[0].shotIds, undefined); assert.equal(calls[0].exportAfter, true); assert.equal(calls[0].ruleOnly, false);
});

test('续过两次又断：不再续', () => {
  const J = fakeJobs([{ id: 'a', type: 'review-fix', status: 'interrupted', projectId: 'p', checkpoint: { chapter: '第5章', resume: { count: MAX_RF_RESUME } } }]);
  let n = 0;
  const out = resumeReviewFixes([J.get('a')], { start: () => { n++; return { job: { id: 'y' } }; }, deps: { Jobs: J, Shots: S, ShotVideos: SV({}) } });
  assert.equal(n, 0); assert.equal(out[0].skipped, 'max');
});

test('不是 interrupted（已被别处收尾）不续；本章没有待处理的记完成', () => {
  const J = fakeJobs([{ id: 'a', type: 'review-fix', status: 'cancelled', checkpoint: { chapter: '第5章' } }, { id: 'b', type: 'review-fix', status: 'interrupted', projectId: 'p', checkpoint: { chapter: '第6章' } }]);
  const out = resumeReviewFixes([J.get('a'), J.get('b')], { start: () => { throw Object.assign(new Error('没有待处理的审片意见'), { code: 'NOTHING' }); }, deps: { Jobs: J, Shots: S, ShotVideos: SV({}) } });
  assert.match(out[0].skipped, /cancelled/); assert.equal(out[1].skipped, 'nothing'); assert.equal(J.get('b').status, 'done');
});

test('server.js 接线：快照在 startupCleanup 之前、子出片不重排', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(src.indexOf('snapshotReviewFix()') < src.indexOf('startupCleanup({'));
  assert.match(src, /windowJobs = windowJobs\.filter\(notRfChild\); queuedJobs = queuedJobs\.filter\(notRfChild\);/);
  assert.match(src, /interrupted = interrupted\.filter\(\(x\) => notRfChild\(x\.job\)\)/);
});

test('review-fix：写手没写成的镜记根因清单、摘要带原因（12-14 10-11）', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../lib/agent/review-fix.js', import.meta.url), 'utf8');
  assert.match(src, /rootCauseQueue\(projectId, now, '写稿没写成，没出片/);
  assert.match(src, /没重写成，未出片' \+ \(why \? /);
});

test('点名的做完了、但本章还有承接过期的镜（重启时正在跟着重出）：续，点名这些镜（12-14 7-16）', () => {
  const J = fakeJobs([{ id: 'a', type: 'review-fix', status: 'interrupted', projectId: 'p', startedAt: 1000, checkpoint: { chapter: '第7章', rule_only: true, shot_ids: ['s13'] } }]);
  const calls = [];
  resumeReviewFixes([J.get('a')], { start: (o) => { calls.push(o); return { job: { id: 'z' } }; }, deps: { Jobs: J, Shots: S, ShotVideos: SV({ s13: { created_at: 1200 } }), staleOf: (pid, ch) => (pid === 'p' && ch === '第7章' ? [{ shot: { id: 's16' } }] : []) } });
  assert.equal(calls.length, 1); assert.deepEqual(calls[0].shotIds, ['s16']); assert.equal(calls[0].ruleOnly, true);
});

test('上线重启（planned）不计次：已续满 2 次的链照样接上，计数不涨', () => {
  const J = fakeJobs([{ id: 'a', type: 'review-fix', status: 'interrupted', projectId: 'p', checkpoint: { chapter: '第1章', notes: ['n1'], resume: { count: 2, deploys: 1 } } }]);
  const calls = [];
  const out = resumeReviewFixes([J.get('a')], { planned: true, start: (o) => { calls.push(o); return { job: { id: 'z' } }; }, deps: { Jobs: J, Shots: S, ShotVideos: SV({}) } });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].resume, { count: 2, deploys: 2, from: 'a' });
  assert.equal(out[0].to, 'z'); assert.match(J.get('a').error, /上线重启，不计次/);
});

test('意外重启照常计次：续满 2 次再断就不续', () => {
  const J = fakeJobs([{ id: 'a', type: 'review-fix', status: 'interrupted', projectId: 'p', checkpoint: { chapter: '第1章', notes: ['n1'], resume: { count: 2, deploys: 3 } } }]);
  let n = 0;
  const out = resumeReviewFixes([J.get('a')], { start: () => { n++; return { job: { id: 'z' } }; }, deps: { Jobs: J, Shots: S, ShotVideos: SV({}) } });
  assert.equal(n, 0); assert.equal(out[0].skipped, 'max');
});

test('上线重启前已写完的镜：续接时带上 written_ids，不再整章重写（12-15 01:25）', () => {
  const J = fakeJobs([{ id: 'a', type: 'review-fix', status: 'interrupted', projectId: 'p', startedAt: 1000, checkpoint: { chapter: '第1章', rule_only: false, export: true, no_fallback: true, shot_ids: ['s1', 's2'], written_ids: ['s1', 's2'] } }]);
  const calls = [];
  resumeReviewFixes([J.get('a')], { planned: true, start: (o) => { calls.push(o); return { job: { id: 'n1' } }; }, deps: { Jobs: J, Shots: S, ShotVideos: SV({}), staleOf: () => [], historyLines: () => [] } });
  assert.deepEqual(calls[0].writtenIds, ['s1', 's2']);
  assert.equal(calls[0].noFallback, true);
});

test('没记 written_ids 的旧任务：按写稿记录找本章、任务开始后写过的镜', async () => {
  const { writtenSince } = await import('../lib/agent/review-fix-resume.js');
  const job = { projectId: 'p', startedAt: 1000, checkpoint: { chapter: '第1章' } };
  const hist = [{ action: 'rewrite', chapter: '第1章', ts: 1500, shot_id: 's1' }, { action: 'rewrite', chapter: '第1章', ts: 500, shot_id: 's2' }, { action: 'rewrite_visual', chapter: '第1章', ts: 1600, shot_id: 's3' }, { action: 'rewrite', chapter: '第2章', ts: 1600, shot_id: 's4' }];
  assert.deepEqual(writtenSince(job, { historyLines: () => hist }), ['s1']);
  assert.deepEqual(writtenSince({ ...job, checkpoint: { chapter: '第1章', written_ids: ['x'] } }, { historyLines: () => hist }), ['x']);
});
