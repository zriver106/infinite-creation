// 12-13 总导：承接已断、提示词写于断开之前的镜，上线时一次性标提示词过期
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { brokenLinkStaleShots } = await import('../lib/agent/stale-backfill.js');
function fakeDb(shots, logs) {
  return { prepare: (sql) => ({ all: (...a) => (/FROM shots/.test(sql) ? shots : logs.filter((l) => l.entity_id === a[0] && l.ts >= a[1])) }) };
}
const cut = (at) => JSON.stringify({ state: 'none', reason: '承接断开：开头承接的第8镜尾帧有毛病', at });
test('只挑断开后没重写过提示词、也还没标过期的镜', () => {
  const shots = [
    { id: 'a', chapter: '第10章', idx: 9, cut_in: cut(100), plan_stale: '', video_prompt: 'x' },
    { id: 'b', chapter: '第7章', idx: 19, cut_in: cut(100), plan_stale: '', video_prompt: 'x' },
    { id: 'c', chapter: '第5章', idx: 1, cut_in: cut(100), plan_stale: JSON.stringify({ at: 5, what: ['衔接断开'] }), video_prompt: 'x' },
    { id: 'd', chapter: '第5章', idx: 2, cut_in: cut(100), plan_stale: '', video_prompt: '' },
  ];
  const logs = [{ entity_id: 'b', ts: 200, before: JSON.stringify({ video_prompt: 'old' }), after: JSON.stringify({ video_prompt: 'new' }) },
    { entity_id: 'a', ts: 50, before: JSON.stringify({ video_prompt: 'o' }), after: JSON.stringify({ video_prompt: 'x' }) }];
  assert.deepEqual(brokenLinkStaleShots(fakeDb(shots, logs)).map((s) => s.id), ['a']);
});
