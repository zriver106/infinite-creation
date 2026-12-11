// 12-11：本机 Claude 登录到期后，出片后的成片验收不排队等、不拦出片，记「未验收」；重新登录后补验。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeUnavailable, pendingClipQa, recheckClipQa } from '../lib/agent/clip-qa.js';

const cfg = { agent: { runtime: 'claude' } };
test('走本机登录且登录失效 / API 暂停 → 调不到；不是 claude 运行时 → 不管', async () => {
  assert.equal(await claudeUnavailable(cfg, { routeView: () => ({ mode: 'cc' }), loginExpired: async () => ({ expired: true }) }), '本机 Claude 登录失效');
  assert.equal(await claudeUnavailable(cfg, { routeView: () => ({ mode: 'cc' }), loginExpired: async () => ({ expired: false }) }), '');
  assert.match(await claudeUnavailable(cfg, { routeView: () => ({ mode: 'paused', kind: '额度不足' }) }), /额度不足/);
  assert.equal(await claudeUnavailable({ agent: { runtime: 'openclaude' } }, { routeView: () => ({ mode: 'paused' }) }), '');
});
const shots = [{ id: 's1', chapter: '第1章', idx: 1 }, { id: 's2', chapter: '第1章', idx: 2 }, { id: 's3', chapter: '第2章', idx: 1 }, { id: 's4', chapter: '第1章', idx: 4, status: 'obsolete' }];
const sel = { s1: { id: 'v1', video_path: 'a.mp4' }, s2: { id: 'v2', video_path: 'b.mp4' }, s3: { id: 'v3', video_path: 'c.mp4' }, s4: { id: 'v4', video_path: 'd.mp4' } };
const deps = { shots, selectedForShot: (id) => sel[id], has: (c) => c === 'v1' };
test('未验收 = 选用片没有验收文件；按章过滤、跳过作废', () => {
  assert.deepEqual(pendingClipQa('p', '第1章', deps).map((x) => x.idx), [2]);
  assert.deepEqual(pendingClipQa('p', '', deps).map((x) => x.cand), ['v2', 'v3']);
});
test('补验：调不到不起；调得到逐镜补', async () => {
  const r0 = await recheckClipQa({ projectId: 'p1', cfg }, '', { ...deps, unavailable: async () => '本机 Claude 登录失效' });
  assert.match(r0.error, /登录失效/);
  const done = [];
  const r = await recheckClipQa({ projectId: 'p2', cfg }, '', { ...deps, unavailable: async () => '', getShot: (id) => ({ id }), qa: async (ctx, s, v, cand) => { done.push(cand); } });
  assert.deepEqual(r, { started: true, count: 2 });
  await new Promise((res) => setTimeout(res, 20));
  assert.deepEqual(done, ['v2', 'v3']);
});
