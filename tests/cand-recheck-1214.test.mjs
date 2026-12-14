// 12-14：指定候选重验（没选上的也验），不记审片意见
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const { pendingClipQa } = await import('../lib/agent/clip-qa.js');

const shots = [{ id: 'S2', chapter: '第23章', idx: 2, status: 'done' }, { id: 'S3', chapter: '第23章', idx: 3, status: 'obsolete' }];
const vids = { c1: { id: 'c1', shot_id: 'S2', video_path: 'shots/a.mp4' }, c2: { id: 'c2', shot_id: 'S3', video_path: 'shots/b.mp4' }, c3: { id: 'c3', shot_id: 'S2', video_path: '' } };
const deps = { shots, getVideo: (id) => vids[id], selectedForShot: () => null, has: () => true };

test('没选上的候选也列进重验', () => {
  assert.deepEqual(pendingClipQa('P', '', { ...deps, candIds: ['c1'] }), [{ shot_id: 'S2', chapter: '第23章', idx: 2, cand: 'c1', video: 'shots/a.mp4' }]);
});
test('作废镜的、没视频的、不存在的候选跳过', () => {
  assert.deepEqual(pendingClipQa('P', '', { ...deps, candIds: ['c2', 'c3', 'nope'] }), []);
});
test('接口：cand_ids 走候选重验且不记意见', () => {
  const src = fs.readFileSync(new URL('../app/api/projects/[id]/clip-qa/route.js', import.meta.url), 'utf8');
  assert.match(src, /candIds, notes: false/);
});
