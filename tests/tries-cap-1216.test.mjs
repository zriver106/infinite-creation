import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-triescap-'));
const RB = await import('../lib/agent/review-batch.js');

const H = 3600 * 1000; const now = 100 * H;
const shots = [{ id: 'a', idx: 26 }, { id: 'b', idx: 27 }];
const vids = { a: [now - 1 * H, now - 2 * H, now - 3 * H], b: [now - 30 * H, now - 1 * H] };
const deps = { Shots: { get: (id) => shots.find((s) => s.id === id) }, pendingLines: () => [{ job: 'j1', shot_id: 'a' }, { job: 'j1', shot_id: 'b' }],
  listVideos: (id) => (vids[id] || []).map((t) => ({ created_at: t })), maxTries: 3 };
test('12-16 第3章第26镜：近 24 小时出满 3 次的不再自动排下一轮，其余照排', () => {
  const cp = { items: [{ id: 'i1', chapter: '第3章', state: 'done', no_fallback: true, round: 1, jobs: ['j1'] }] };
  const r = RB.nextRound('p', cp, cp.items[0], now, deps);
  assert.deepEqual(r.requeued, ['b']);
  assert.deepEqual(cp.items[1].idxs, [27]);
  assert.match(cp.items[0].note, /镜 26 近 24 小时已出 3 次，不再自动排/);
});
test('全都出满：不排新一轮，返回 escalated', () => {
  const cp = { items: [{ id: 'i1', chapter: '第3章', state: 'done', no_fallback: true, round: 1, jobs: ['j1'] }] };
  const r = RB.nextRound('p', cp, cp.items[0], now, { ...deps, pendingLines: () => [{ job: 'j1', shot_id: 'a' }] });
  assert.deepEqual(r.escalated, ['a']); assert.equal(cp.items.length, 1);
});
test('设成 0 不限', () => {
  const cp = { items: [{ id: 'i1', chapter: '第3章', state: 'done', no_fallback: true, round: 1, jobs: ['j1'] }] };
  assert.deepEqual(RB.nextRound('p', cp, cp.items[0], now, { ...deps, maxTries: 0 }).requeued, ['a', 'b']);
});
