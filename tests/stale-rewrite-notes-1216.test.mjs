// 总导 12-16 第4章第34镜：补绑后标过期，出片前自动重写没带还没出完的审片意见，人又被写成不入画
import { test } from 'node:test';
import assert from 'node:assert/strict';

const notes = [
  { shot_id: 'a', status: 'rendering', text: '唐知夏坐在江澈正对面' },
  { shot_id: 'a', status: 'selected', text: '旧意见，已出过' },
  { shot_id: 'a', status: 'closed', text: '关掉的意见' },
  { shot_id: 'b', status: 'open', text: 'b 的意见' },
];
const fmt = (t) => 'REQ:' + t.join('|');

test('rewriteStaleShots：重写时带上本镜打开的、正在出的审片意见，出过／关掉的不带', async () => {
  const S = await import('../lib/agent/stale-rewrite.js');
  const shots = { a: { id: 'a', idx: 34, plan_stale: '' }, c: { id: 'c', idx: 35, plan_stale: '' } };
  const sub = [];
  await S.rewriteStaleShots('p', '第4章', ['a', 'c'], { deps: {
    submit: async (x) => { sub.push(x); return { job: { id: 'j' } }; }, getJob: () => ({ status: 'done' }),
    getShot: (id) => shots[id], sleep: async () => {}, loadNotes: () => notes, formatReq: fmt,
  } });
  assert.deepEqual(sub[0].requirements, { a: 'REQ:唐知夏坐在江澈正对面' });
});

test('rewriteStaleShots：没有活意见时不传 requirements', async () => {
  const S = await import('../lib/agent/stale-rewrite.js');
  const sub = [];
  await S.rewriteStaleShots('p', '第4章', ['c'], { deps: {
    submit: async (x) => { sub.push(x); return { job: { id: 'j' } }; }, getJob: () => ({ status: 'done' }),
    getShot: (id) => ({ id, idx: 1, plan_stale: '' }), sleep: async () => {}, loadNotes: () => notes, formatReq: fmt,
  } });
  assert.equal(sub[0].requirements, undefined);
});
