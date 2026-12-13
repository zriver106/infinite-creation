// 上线窗口（总导 12-10）：新任务先不开始、正在跑的跑完、到点自动恢复；窗口里重启按原参数重排。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-window-'));
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
process.env.IC_DATA_DIR = tmp;
process.env.IC_DEPLOY_WINDOW_POLL_MS = '30';
const { installGpuGuard, writeTempIcConfig } = await import('./helpers/gpu-guard.mjs');
installGpuGuard(); writeTempIcConfig(tmp);
const core = await import('../lib/core/index.js');
const g = await import('../lib/core/render-gate.js');
const dw = await import('../lib/core/deploy-window.js');
const wr = await import('../lib/agent/window-resubmit.js');
const oj = await import('../lib/agent/orphan-jobs.js');
const runner = await import('../lib/agent/job-runner.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const open = (ms = 60000) => { fs.writeFileSync(dw.deployWindowFile(), JSON.stringify({ by: 't', until: Date.now() + ms })); };
const close = () => fs.rmSync(dw.deployWindowFile(), { force: true });
const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };
after(close);

test('窗口文件坏了、缺到点时间、过期、时间过长 → 当没开', () => {
  const w = (s) => fs.writeFileSync(dw.deployWindowFile(), s);
  for (const s of ['{', '{}', JSON.stringify({ until: Date.now() - 1 }), JSON.stringify({ until: Date.now() + 9e9 })]) { w(s); assert.equal(dw.deployWindow(), null, s); }
  open(); assert.ok(dw.deployWindow()); assert.equal(dw.deployWindowFinal(), false, '等整章出片时出图照常');
  w(JSON.stringify({ until: Date.now() + 60000, final: true })); assert.equal(dw.deployWindowFinal(), true);
  close(); assert.equal(dw.deployWindowFinal(), false); assert.equal(dw.deployWindow(), null);
});

test('窗口打开：在跑的跑完、排着的不开始；别的任务和借显卡不受影响；关掉后按原顺序跑', async () => {
  const order = []; const d = deferred();
  const a = g.runExclusiveVideo(async () => { await d.p; order.push('a'); }, () => false, { jobId: 'a', hold: true });
  const b = g.runExclusiveVideo(async () => { order.push('b'); }, () => false, { jobId: 'b', hold: true });
  open();
  const c = g.runExclusiveVideo(async () => { order.push('c'); }, () => false, { jobId: 'c', hold: true });
  d.resolve(); await a; await sleep(100);
  assert.deepEqual(order, ['a']);
  await g.runExclusiveVideo(async () => { order.push('free'); }, () => false, { jobId: 'f' });
  await g.runParallelText(() => g.withGpuAccess(async () => { order.push('borrow'); }), () => false, { jobId: 't', gateKey: 'prompt' });
  assert.deepEqual(order, ['a', 'free', 'borrow']);
  close();
  await Promise.all([b, c]);
  assert.deepEqual(order, ['a', 'free', 'borrow', 'b', 'c']);
});

test('到点自动恢复；窗口里的等待不算排队超时；排着的能取消', async () => {
  open(250); let ran = false; const t0 = Date.now();
  const p = g.runExclusiveVideo(async () => { ran = true; }, () => false, { jobId: 'x', hold: true, queueTimeoutMs: 120 });
  const q = g.runExclusiveVideo(async () => {}, () => false, { jobId: 'y', hold: true });
  g.cancelQueuedJob('y'); await assert.rejects(q, /已停止/);
  await sleep(150); assert.equal(ran, false);
  await p; assert.ok(Date.now() - t0 >= 240);
});

test('窗口里重启：排队任务按原参数、原顺序重排；没开窗口照旧作废', async () => {
  const { Jobs, Projects, Shots } = core;
  const pr = Projects.create({ name: 'win' });
  const s1 = Shots.create(pr.id, { idx: 1, chapter: '第1章', video_prompt: 'x' });   // 有提示词：不走「先写提示词」
  open();
  const j1 = runner.startRegenerateJob({ projectId: pr.id, shotId: s1.id, feedback: '换个机位', append: true }); await sleep(5);
  const j2 = runner.startChapterVideoJob({ projectId: pr.id, chapter: '第2章' });
  assert.equal(Jobs.get(j1.id).status, 'queued'); assert.equal(Jobs.get(j2.id).status, 'queued');
  const boot = () => { for (const j of Jobs.list()) globalThis.__icLiveJobIds.delete(j.id); return Date.now() + 10000; };   // 旧进程没了
  const taken = wr.takeWindowJobs({ since: boot() });
  assert.deepEqual(taken.map((j) => j.id), [j1.id, j2.id]);
  assert.equal(Jobs.get(j1.id).status, 'cancelled');
  const r = wr.resubmitWindowJobs(taken);
  assert.ok(r.every((x) => x.to && !x.error), JSON.stringify(r));
  const n1 = Jobs.get(r[0].to); const n2 = Jobs.get(r[1].to);
  assert.equal(n1.status, 'queued'); assert.equal(n2.status, 'queued');
  assert.deepEqual(n1.checkpoint.resubmit, { kind: 'regenerate', shotId: s1.id, feedback: '换个机位', append: true });
  assert.equal(n2.checkpoint.chapter, '第2章');
  assert.match(Jobs.get(j1.id).error, new RegExp(n1.id));
  for (const id of [j1.id, j2.id, n1.id, n2.id]) g.cancelQueuedJob(id);
  Jobs.update(n1.id, { status: 'queued', finishedAt: null }); close();
  const since = boot();
  assert.deepEqual(wr.takeWindowJobs({ since }), []);
  assert.ok(oj.settleOrphanQueuedJobs({ since }).some((x) => x.jobId === n1.id && x.action === 'cancelled'));
});
