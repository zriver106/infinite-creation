import { test } from 'node:test';
import assert from 'node:assert/strict';

test('承接镜接的不是上一镜当前选用片：列为承接已过期（1-14 换片，1-15 仍指旧候选）', async () => {
  const { staleLeadIns } = await import('../lib/core/lead-in-stale.js');
  const vids = {
    old14: { id: 'old14', shot_id: 's14' }, new14: { id: 'new14', shot_id: 's14' },
    v15: { id: 'v15', shot_id: 's15', lead_in_frames: 22, lead_in_from: 'old14' },
    v16: { id: 'v16', shot_id: 's16', lead_in_frames: 22, lead_in_from: 'v15' },
    v17: { id: 'v17', shot_id: 's17', lead_in_frames: 0, lead_in_from: '' },
  };
  const sel = { s14: 'new14', s15: 'v15', s16: 'v16', s17: 'v17' };
  const deps = { selectedOf: (id) => vids[sel[id]] || null, getVideo: (id) => vids[id] || null };
  const shots = [14, 15, 16, 17].map((i) => ({ id: 's' + i, idx: i, status: 'done' }));
  const out = staleLeadIns(shots, deps);
  assert.deepEqual(out.map((x) => x.shot.idx), [15]);
  assert.equal(out[0].current, 'new14');
});

test('跨章承接（第 1 镜接上一章末镜）标 cross，只提醒', async () => {
  const { staleLeadIns } = await import('../lib/core/lead-in-stale.js');
  const vids = { old: { id: 'old', shot_id: 'last1' }, nw: { id: 'nw', shot_id: 'last1' }, v: { id: 'v', shot_id: 'f2', lead_in_frames: 22, lead_in_from: 'old' } };
  const sel = { last1: 'nw', f2: 'v' };
  const shots = { last1: { id: 'last1', chapter: '第1章', idx: 30 }, f2: { id: 'f2', chapter: '第2章', idx: 1, status: 'done' } };
  const out = staleLeadIns([shots.f2], { selectedOf: (id) => vids[sel[id]] || null, getVideo: (id) => vids[id] || null, getShot: (id) => shots[id] });
  assert.equal(out.length, 1); assert.equal(out[0].cross, true);
});
