// 总导 12-10：MCP 子进程写 checkpoint.renderDoneAt → 后端 watchRenderDone 看到就让出视频槽位。临时 IC_DATA_DIR，不碰真实库。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-early-release-'));
process.env.IC_DATA_DIR = TMP;
const { Jobs } = await import('../lib/core/index.js');
const { watchRenderDone } = await import('../lib/agent/job-runner.js');
const { runExclusiveVideo } = await import('../lib/core/render-gate.js');
test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('库里打了出片结束标记 → 让出槽位，排队的下一章开始；进度报「出片结束」', async () => {
  const ja = Jobs.create({ projectId: 'p', type: 'create', checkpoint: { queue: 'gpu' } });
  Jobs.update(ja.id, { status: 'running' });
  const order = []; const phases = [];
  let endA; const aEnd = new Promise((r) => { endA = r; });
  const a = runExclusiveVideo(async () => {
    const stop = watchRenderDone(ja.id, (p) => phases.push(p.phase), { intervalMs: 10 });
    try {
      order.push('A出片');
      const j = Jobs.get(ja.id);
      Jobs.update(ja.id, { checkpoint: { ...j.checkpoint, renderDoneAt: Date.now() } });   // 子进程那边的出片工具写的
      await aEnd; order.push('A结束');
    } finally { stop(); }
  }, () => false, { jobId: ja.id });
  const b = runExclusiveVideo(async () => { order.push('B出片'); }, () => false, { jobId: 'b' });
  await b;
  assert.deepEqual(order, ['A出片', 'B出片']);
  assert.ok(phases.includes('出片结束'));
  endA(); await a;
});
