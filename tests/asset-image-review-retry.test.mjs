// 审图没交结论自动重审（总导 12-10：10f2fa2b「Claude Code 未安装或不在 PATH 中」、许曼宁来电那单卡在 review_failed）；where 偶发失败用找到过的路径。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-aimg-rr-'));
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' }, agent: { runtime: 'claude' }, assetImage: { h3: false } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = cfgPath;
let core; let W; let AI;
before(async () => {
  core = await import('../lib/core/index.js');
  W = await import('../lib/core/asset-image-work.js');
  AI = await import('../lib/agent/asset-image.js');
});
const MIN = 60000;
function setupItem(note, failedAt) {
  const p = core.Projects.create({ name: 'rr', auto_script: false });
  const a = core.Assets.create(p.id, { category: 'scene', name: '急诊走廊' });
  const file = path.join(tmp, 'img_' + a.id + '.png'); fs.writeFileSync(file, 'x');
  const w = W.loadWork(p.id);
  w.items[a.id] = { name: '急诊走廊', lane: 'scene', thread: '场景1', status: 'review_failed', step: 'main', round: 3, file, note, review_failed_at: failedAt, history: [] };
  w.threads = {};
  return { p, a, w };
}
const deps = () => { const calls = []; return { calls, agentId: 'claude', runReview: async (o) => { calls.push(o.jobId); throw new Error('还是起不来'); } }; };

test('偶发失败：2 分钟后自动重审同一格同一轮；不到时间不动', () => {
  const now = Date.now();
  const { w, a } = setupItem('审图任务没交结论：Claude Code 未安装或不在 PATH 中', now - 1 * MIN);
  const d = deps();
  assert.deepEqual(AI.retryFailedReviews('x', w, d, now), []);
  const { p, w: w2, a: a2 } = setupItem('审图任务没交结论：Claude Code 未安装或不在 PATH 中', now - 3 * MIN);
  assert.deepEqual(AI.retryFailedReviews(p.id, w2, d, now), ['急诊走廊']);
  const it = w2.items[a2.id];
  assert.equal(it.status, 'reviewing'); assert.equal(it.round, 3); assert.equal(it.review_retry.n, 1);
  assert.ok(it.history.some((h) => h.action === 'review_retry'));
});

test('额度类：30 分钟起才重审；连续 3 次都不行标需人工；重审（rereview）里挂的不跑', () => {
  const now = Date.now();
  const { p, w, a } = setupItem('审图任务没交结论：You have hit your weekly limit', now - 10 * MIN);
  assert.deepEqual(AI.retryFailedReviews(p.id, w, deps(), now), []);
  w.items[a.id].review_retry = { k: 'main|3', n: 3 };
  AI.retryFailedReviews(p.id, w, deps(), now + 200 * MIN);
  assert.equal(w.items[a.id].status, 'needs_human');
  const s = setupItem('审图任务没交结论：x', 0); s.w.items[s.a.id].review_failed_rereview = true;
  assert.deepEqual(AI.retryFailedReviews(s.p.id, s.w, deps(), now), []);
});

test('where 偶发失败：用上次找到、文件还在的路径', async () => {
  const D = await import('../lib/agent/external/detect.js');
  D._resetWhichCache();
  const bin = process.platform === 'win32' ? 'node' : 'node';
  const first = await D.resolveBin({ bin });
  assert.ok(first && fs.existsSync(first));
  // 把 PATH 弄坏，where 找不到 → 用缓存
  const old = process.env.PATH; process.env.PATH = '';
  try { assert.equal(await D.resolveBin({ bin }), first); } finally { process.env.PATH = old; }
  assert.equal(await D.resolveBin({ bin: 'definitely-not-a-bin-xyz' }), null);
});
