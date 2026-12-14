// 兜底选最轻候选时，不选接上一镜旧尾帧的候选（12-14 3-2）
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { leadInFresh } = await import('../lib/agent/review-fix.js');

const vids = { old1: { id: 'old1', shot_id: 'S1' }, new1: { id: 'new1', shot_id: 'S1' } };
const deps = { getVideo: (id) => vids[id] || null, selectedOf: (sid) => (sid === 'S1' ? vids.new1 : null) };

test('接上一镜现选片的候选可选', () => {
  assert.equal(leadInFresh({ id: 'a', lead_in_frames: 22, lead_in_from: 'new1' }, deps), true);
});
test('接上一镜已换下旧片的候选不可选', () => {
  assert.equal(leadInFresh({ id: 'b', lead_in_frames: 22, lead_in_from: 'old1' }, deps), false);
});
test('硬切候选（没钉尾帧）照常可选', () => {
  assert.equal(leadInFresh({ id: 'c', lead_in_frames: 0, lead_in_from: 'old1' }, deps), true);
  assert.equal(leadInFresh({ id: 'd' }, deps), true);
});
test('承接来源候选已删：不可选', () => {
  assert.equal(leadInFresh({ id: 'e', lead_in_frames: 22, lead_in_from: 'gone' }, deps), false);
});
