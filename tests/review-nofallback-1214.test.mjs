// 不兜底（总导 12-14「这次再重出还不过的，不要再按最轻放行，标成待定」）：no_fallback 的任务第二轮又没过不选最轻、记待定清单、不导出。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-nofb-'));
let RN; let RF; let RB;
before(async () => {
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
  process.env.IC_DATA_DIR = path.join(tmp, 'data');
  process.env.IC_CONFIG = cfgPath;
  RN = await import('../lib/core/review-notes.js');
  RF = await import('../lib/agent/review-fix.js');
  RB = await import('../lib/agent/review-batch.js');
});

test('no_fallback：两轮都没过不选最轻，记待定、不导出；默认仍兜底', async () => {
  const core = await import('../lib/core/index.js');
  const W = new Set();
  const mk = (name) => {
    const p = core.Projects.create({ name, auto_script: false });
    core.Chapters.create(p.id, { title: '第11章', script: 'x' });
    const a = core.Shots.create(p.id, { chapter: '第11章', idx: 10, visual: '近景。', video_prompt: 'x', video_path: 'shots/old.mp4' });
    RN.addReviewNotes(p.id, [{ chapter: '第11章', idx: 10, text: '人数跳变', level: 'B' }], core.Shots.list(p.id));
    const qaDir = path.join(tmp, 'qa-' + name); fs.mkdirSync(qaDir, { recursive: true });
    const st = { n: 0, exported: 0 };
    const deps = {
      rewrittenIds: async () => [...W],
      submitPromptWrite: async (o) => { for (const id of o.shotIds || []) { core.Shots.update(id, { video_prompt: '新稿 ' + id }); W.add(id); } return { job: { id: 'w' } }; },
      startRegenerate: async ({ shotId }) => { st.n += 1; const v = core.ShotVideos.create(p.id, shotId, { idx: st.n, video_path: 'shots/n' + st.n + '.mp4' });
        fs.writeFileSync(path.join(qaDir, v.id + '.json'), JSON.stringify({ verdict: 'fail', items: [{ key: 'crowd', ok: false }], failed: ['crowd'] })); return { id: 'r' + st.n }; },
      getJob: () => ({ status: 'done' }), wait: async () => {}, qaFile: (_p, cand) => path.join(qaDir, cand + '.json'),
      unavailable: async () => '', qa: async () => null, exportChapter: async () => { st.exported += 1; return {}; }, staleLeadIns: () => [],
    };
    const run = async (noFallback) => { const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第11章', exportAfter: true, noFallback, deps }); for (let i = 0; i < 300 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10)); return core.Jobs.get(job.id); };
    return { p, a, st, run };
  };
  const x = mk('不兜底');
  await x.run(true);
  const j = await x.run(true);
  assert.equal(j.status, 'done');
  assert.equal(j.checkpoint.no_fallback, true, '检查点记 no_fallback，重启续接照旧');
  assert.match(j.detail, /待定/);
  const note = RN.loadReviewNotes(x.p.id)[0];
  assert.equal(note.status, 'qa_fail'); assert.equal(note.result.pending, '待定');
  assert.ok(!core.ShotVideos.listByShot(x.a.id).some((v) => v.selected), '没选任何新候选');
  assert.equal(x.st.exported, 0, '不导出');
  const pend = RF.listPending(x.p.id);
  assert.equal(pend.length, 1, '同镜两次只留一条'); assert.equal(pend[0].idx, 10);
  const y = mk('默认兜底');
  await y.run(false); await y.run(false);
  assert.equal(RN.loadReviewNotes(y.p.id)[0].status, 'fallback', '不加开关照旧兜底');
  assert.equal(RF.listPending(y.p.id).length, 0);
});

test('批量队列：no_fallback 带进 review-fix，且不和不带的条目合并', () => {
  const J = new Map(); let k = 0;
  const Jobs = { create: (o) => { const j = { id: 'j' + (++k), status: 'running', ...o }; J.set(j.id, j); return j; }, get: (id) => J.get(id), update: (id, f) => { const j = { ...J.get(id), ...f }; J.set(id, j); return j; }, list: () => [...J.values()] };
  const shots = [{ id: 's1', chapter: '第1章', idx: 1, status: 'done' }, { id: 's2', chapter: '第1章', idx: 2, status: 'done' }];
  const started = [];
  const deps = { Jobs, shots, Shots: { get: (id) => shots.find((s) => s.id === id) }, concurrency: 3, window: () => false, now: () => 1,
    start: (a) => { started.push(a); return { job: Jobs.create({ projectId: 'p', type: 'review-fix', checkpoint: { chapter: a.chapter } }) }; } };
  globalThis.__icReviewBatchDriver = globalThis.__icReviewBatchDriver || 1;
  const r1 = RB.addToBatch('p', [{ chapter: '第1章', idxs: [1], no_fallback: true }], { deps });
  const r2 = RB.addToBatch('p', [{ chapter: '第1章', idxs: [2] }], { deps });
  assert.equal(r1.added + r2.added, 2, '参数不同不合并');
  RB.tickBatch(r2.job, deps);
  assert.equal(started.length, 1, '同章不并发');
  assert.equal(started[0].noFallback, true);
});

test('待定后选用片只有提醒（软项没过）也算过，不再列待定', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const rf = await import('../lib/agent/review-fix.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-'));
  const qa = path.join(dir, 'c1.json'); fs.writeFileSync(qa, JSON.stringify({ verdict: 'fail', items: [{ key: 'cutback', ok: false, note: '花束不见' }], failed: ['切回同地点：花束不见'] }));
  const f = path.join(dir, 'pending_decision.jsonl'); fs.writeFileSync(f, JSON.stringify({ at: 1, shot_id: 's1', chapter: '第3章', idx: 23 }) + '\n');
  const got = rf.listPending('p', { pendingFile: f, selectedOf: () => ({ id: 'c1', created_at: 2 }), qaFile: () => qa });
  assert.deepEqual(got, []);
  fs.writeFileSync(qa, JSON.stringify({ verdict: 'fail', items: [{ key: 'crowd', ok: false, note: '多一人' }], failed: ['人数：多一人'] }));
  assert.equal(rf.listPending('p', { pendingFile: f, selectedOf: () => ({ id: 'c1', created_at: 2 }), qaFile: () => qa }).length, 1);
});
