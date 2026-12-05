// 预检朝向、左右的误报（12-05 问题修复&&推进报 8-14、7-14：提示词其实是对的，预检按整句判，把别人的朝向、视线方向算到了这个人头上）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { facingMismatches, attributeToPeople } from '../lib/core/scene-mv.js';
import { sideMismatches } from '../lib/agent/blocking-precheck.js';

const F = [{ role: '郑莉', kind: 'back', whereEn: 'on the right of the frame' }, { role: '王哥', kind: 'front', whereEn: 'in the middle of the frame' }, { role: '江澈', kind: 'front', whereEn: 'on the left of the frame' }];
const N = { 郑莉: ['Zheng Li'], 王哥: ['Wang Ge'], 江澈: ['Jiang Che'] };

test('宾语里的人名不抢主语；转头、视线方向不算站位朝向（8-14 实发提示词片段）', () => {
  const t = 'Zheng Li is beside the desk, facing Wang Ge, back to the camera, on the right of the frame. Wang Ge is beside the walkway, facing Zheng Li, facing the camera, in the middle of the frame. Jiang Che is in the passage, facing Zheng Li, facing the camera, on the left of the frame. 0-3s: Zheng Li turns her head over her left shoulder toward screen-left, her face and mouth in clear profile to the camera.';
  assert.deepEqual(facingMismatches(t, F, N), []);
  assert.deepEqual(sideMismatches(t, F, N), []);
  assert.ok(attributeToPeople(t, F, N)['王哥'].some((c) => /facing the camera/.test(c)));
});

test('真写反了照样报', () => {
  const bad = 'Zheng Li stands facing the camera on screen-left. Wang Ge, with his back to the camera, waits near the door.';
  assert.equal(facingMismatches(bad, F, N).length, 2);
  assert.match(sideMismatches(bad, F, N)[0], /郑莉.*右侧.*左侧/);
});

test('「eyes on X off to screen-left」是视线，不算 X 在画左以外的人站位（7-14）', () => {
  const f = [{ role: '江澈', kind: 'side', whereEn: 'on the left of the frame' }, { role: '邵廷岳', kind: 'front', whereEn: 'on the right of the frame' }];
  const n = { 江澈: ['Jiang Che'], 邵廷岳: ['Shao Tingyue'] };
  const t = 'Jiang Che is in the aisle, in profile, face turned to frame right, on the left of the frame. Shao Tingyue is in the aisle, facing the camera, on the right of the frame. Facing the camera three-quarter, eyes on Jiang Che off to screen-left, he laughs.';
  assert.deepEqual(sideMismatches(t, f, n), []);
});
