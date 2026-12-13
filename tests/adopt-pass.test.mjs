// 跟进2 12-12 第30章 26、28：等图续出追加的新候选验收过了，选用的还是缺图时出的旧片。验收过就换成选用。
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('adoptCandidate：新候选换成选用并回写 video_path；已是选用、不存在的不动', async () => {
  const Q = await import('../lib/agent/clip-qa.js');
  const vids = [{ id: 'old', video_path: 'a.mp4' }, { id: 'new', video_path: 'b.mp4' }];
  let sel = 'old'; const shot = { id: 's', idx: 26, video_path: 'a.mp4' };
  const deps = {
    ShotVideos: { listByShot: () => vids, selectedForShot: () => vids.find((v) => v.id === sel), setSelected: (_s, id) => { sel = id; } },
    Shots: { update: (_id, p) => Object.assign(shot, p), get: () => shot },
    staleAfterSelect: () => [{ idx: 27 }],
  };
  const r = Q.adoptCandidate('p', 's', 'new', deps);
  assert.equal(sel, 'new'); assert.equal(shot.video_path, 'b.mp4'); assert.deepEqual(r.stale.map((x) => x.idx), [27]);
  assert.equal(Q.adoptCandidate('p', 's', 'new', deps), null);
  assert.equal(Q.adoptCandidate('p', 's', 'gone', deps), null);
});

test('等图续出起的追加出片带 adoptIfPass', async () => {
  const W = await import('../lib/agent/wait-resume.js');
  const calls = [];
  const shots = [{ id: 's1', chapter: '第30章', idx: 26, status: 'done', error: '缺图：等「综合楼」出图', prop_ids: '[]' }];
  const assets = [{ id: 'a1', name: '综合楼', image_path: 'x.png', status: 'done' }];
  await W.resumeTick('p', { listShots: () => shots, listAssets: () => assets, notes: () => [], tried: new Map(), now: Date.now(),
    startRegenerate: async (a) => calls.push(a), startReviewFix: async () => { throw new Error('不该走'); } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].adoptIfPass, true);
  assert.equal(calls[0].append, true);
});
