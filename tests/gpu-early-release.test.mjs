// 总导 12-10：出片阶段结束就让出视频槽位，字幕/合成/导出不占 GPU 队列；排队超时不放弃健康推进中的前置任务。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runExclusiveVideo, releaseVideoSlotEarly, postRenderActive, markPostRender, setGateHealthProbe } from '../lib/core/render-gate.js';
import { jobQueueOf } from '../lib/agent/queue-lane.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('提前让出：第一个任务出片结束后，排队的第二个任务马上开始；第一个任务后续算「出片后」；槽位只还一次', async () => {
  const order = [];
  let releaseA; const aCanEnd = new Promise((r) => { releaseA = r; });
  const a = runExclusiveVideo(async () => {
    order.push('A出片');
    await sleep(10);
    assert.equal(postRenderActive(), false);
    assert.equal(releaseVideoSlotEarly('job-a'), true);
    assert.equal(releaseVideoSlotEarly('job-a'), false, '只让一次');
    assert.equal(postRenderActive(), true, '让出后本任务的调用认得出是出片后');
    await sleep(30);
    order.push('A字幕');
    await aCanEnd;
    order.push('A结束');
  }, () => false, { jobId: 'job-a' });
  const b = runExclusiveVideo(async () => { order.push('B出片'); assert.equal(postRenderActive(), false); }, () => false, { jobId: 'job-b' });
  const c = runExclusiveVideo(async () => { order.push('C出片'); }, () => false, { jobId: 'job-c' });
  await b;
  assert.deepEqual(order.slice(0, 2), ['A出片', 'B出片'], 'B 在 A 让出后立即开始，不等 A 的字幕');
  await c;
  releaseA(); await a;
  assert.ok(order.indexOf('C出片') < order.indexOf('A结束'));
  // 结束后标记清掉，槽位没有多还（下一个任务照常独占）
  let inside = 0; let maxInside = 0;
  await Promise.all([1, 2].map((i) => runExclusiveVideo(async () => { inside++; maxInside = Math.max(maxInside, inside); await sleep(5); inside--; }, () => false, { jobId: 'j' + i })));
  assert.equal(maxInside, 1);
});

test('markPostRender 按 MCP 子进程环境里的任务号认', () => {
  const old = process.env.IC_MCP_JOB_ID;
  process.env.IC_MCP_JOB_ID = 'sub-1';
  try {
    assert.equal(postRenderActive(), false);
    markPostRender();
    assert.equal(postRenderActive(), true);
  } finally { if (old === undefined) delete process.env.IC_MCP_JOB_ID; else process.env.IC_MCP_JOB_ID = old; }
});

test('队列分栏：出片结束的任务算 post，不算视频队列忙', () => {
  assert.equal(jobQueueOf({ checkpoint: { queue: 'gpu' } }), 'gpu');
  assert.equal(jobQueueOf({ checkpoint: { queue: 'gpu', renderDoneAt: 1 } }), 'post');
  assert.equal(jobQueueOf({ checkpoint: { queue: 'text' } }), 'text');
});

test('排队超时：前置任务还在健康推进就接着等，不放弃', async () => {
  setGateHealthProbe(() => true);
  let endA; const aEnd = new Promise((r) => { endA = r; });
  const a = runExclusiveVideo(async () => { await aEnd; }, () => false, { jobId: 'h-a' });
  const b = runExclusiveVideo(async () => 'B跑了', () => false, { jobId: 'h-b', queueTimeoutMs: 20 });
  await sleep(80);
  endA(); await a;
  assert.equal(await b, 'B跑了');
  setGateHealthProbe(() => false);
  let endC; const cEnd = new Promise((r) => { endC = r; });
  const cc = runExclusiveVideo(async () => { await cEnd; }, () => false, { jobId: 'h-c' });
  await assert.rejects(runExclusiveVideo(async () => 1, () => false, { jobId: 'h-d', queueTimeoutMs: 20 }), /超时/);
  endC(); await cc;
  setGateHealthProbe(null);
});
