// 总导 12-12：12-28 直接起重出第五次撞「绑定改过」。所有出片入口先重写再出；按意见重出还有等图 / 没片的镜不导出。
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('rewriteStaleShots：起重写、等它结束、回报仍过期的镜', async () => {
  const S = await import('../lib/agent/stale-rewrite.js');
  const shots = { a: { id: 'a', idx: 28, plan_stale: JSON.stringify({ at: 1, what: ['绑定'] }) } };
  let n = 0; const sub = [];
  const r = await S.rewriteStaleShots('p', '第12章', ['a'], { deps: {
    submit: async (x) => { sub.push(x); return { job: { id: 'j' } }; },
    getJob: () => (++n < 3 ? { status: 'running' } : (shots.a.plan_stale = '', { status: 'done' })),
    getShot: (id) => shots[id], sleep: async () => {},
  } });
  assert.deepEqual(sub[0].shotIds, ['a']); assert.equal(sub[0].chapter.title, '第12章');
  assert.deepEqual(r.rewritten, ['a']); assert.deepEqual(r.still, []);
  assert.ok(S.isPlanStaleError({ code: 'PLAN_STALE' }));
  assert.ok(S.isPlanStaleError(new Error('第28镜的绑定改过，提示词和首尾帧要按新的重出（重写提示词后才能出片）')));
});

test('unfinishedShots：等图、等母版、没片的现役镜算没好', async () => {
  const R = await import('../lib/agent/review-fix.js');
  const u = R.unfinishedShots([
    { idx: 1, status: 'done', video_path: 'a.mp4', error: '' },
    { idx: 2, status: 'done', video_path: 'b.mp4', error: '待审图：UI 母版…' },
    { idx: 3, status: 'pending', video_path: '', error: '' },
    { idx: 4, status: 'obsolete', video_path: '', error: '' },
  ]);
  assert.deepEqual(u.map((s) => s.idx), [2, 3]);
});
