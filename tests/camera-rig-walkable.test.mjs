// 人能站上去的铺地、台阶不算挡机位（站位 12-05：L03 门前铺地 0.15 米被当成家具）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solidBoxes } from '../lib/core/camera-rig.js';

test('铺地、台阶（低而大）不算障碍；标 walkable 的照标；矮而小的花坛、标 walkable:false 的照样算', () => {
  const M = { items: [
    { id: 'PAVE', box: [-17, 3, 0, 31, 20, 0.15] },
    { id: 'STEP3', box: [-6, 16.65, 0.15, 6, 17, 0.36] },
    { id: 'BENCH', box: [0, 0, 0, 1.5, 0.5, 0.45] },
    { id: 'PLANTER', box: [2, 2, 0, 3, 3, 0.3] },
    { id: 'BED', box: [5, 5, 0, 8, 8, 0.35], walkable: false },
    { id: 'STAGE', box: [10, 10, 0, 12, 11, 0.6], walkable: true },
  ] };
  const ids = solidBoxes(M).map((b) => b.id).sort();
  assert.deepEqual(ids, ['BED', 'BENCH', 'PLANTER']);
});
