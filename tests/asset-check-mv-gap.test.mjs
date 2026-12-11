// 12-11：多人镜地点缺 _MV 只在出片口缺绑检查里提示，资产缺口不报，第 26、28 章出片时才发现。
// 资产缺口和出片口共用 mvGapOfShot，分镜写完就进缺件单。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mvGapOfShot } from '../lib/agent/binding-check.js';

const list = [
  { id: 'c1', category: 'character', name: '甲' }, { id: 'c2', category: 'character', name: '乙' },
  { id: 's1', category: 'scene', name: '小区·大门门岗·白天' },
  { id: 's2', category: 'scene', name: '物业·大厅' }, { id: 's2mv', category: 'scene', name: '物业·大厅_MV' },
];
const P = 'no-such-project';

test('两人镜、地点没有 _MV → 报地点名', () => {
  assert.equal(mvGapOfShot({ character_ids: ['c1', 'c2'], scene_ids: ['s1'] }, { list, projectId: P }), '小区·大门门岗·白天');
});
test('地点已有 _MV、单人镜、没绑场景 → 不报', () => {
  assert.equal(mvGapOfShot({ character_ids: ['c1', 'c2'], scene_ids: ['s2'] }, { list, projectId: P }), '');
  assert.equal(mvGapOfShot({ character_ids: ['c1'], scene_ids: ['s1'] }, { list, projectId: P }), '');
  assert.equal(mvGapOfShot({ character_ids: ['c1', 'c2'], scene_ids: [] }, { list, projectId: P }), '');
});
test('资产缺口用同一判断，缺件进 missing（类型 scene_mv）', () => {
  const src = fs.readFileSync(new URL('../lib/agent/asset-check.js', import.meta.url), 'utf8');
  assert.match(src, /import \{ mvGapOfShot \} from '\.\/binding-check\.js'/);
  assert.match(src, /type: 'scene_mv'/);
  assert.match(src, /reason: 'mv_missing'/);
});
