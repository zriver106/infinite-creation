// 说台词的人不能背对机位（12-05 站位：背对机位＋提示词补「转三分之四对镜头」→ 出两个同一人）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateRig } from '../lib/core/camera-rig.js';

const M = { room: { x0: 0, y0: 0, x1: 10, y1: 10, h: 3 }, items: [] };
const cam = { pos: [5, 2], eye: 1.5, yaw: 0, pitch: 0, lens_mm: 28 };   // 机位在南边朝北拍
const rig = (pyaw) => ({ first: cam, last: null, people: [{ role: '江澈', x: 5, y: 5, yaw: pyaw, pose: 'stand' }] });
const back = (v) => v.errors.some((e) => /说台词的 江澈 背对镜头/.test(e));

test('说话人背对机位（朝北、和机位同向）报错；正面、侧面不报', () => {
  assert.ok(back(validateRig(M, rig(0), { speakers: ['江澈'] })));
  assert.ok(back(validateRig(M, rig(40), { speakers: ['江澈'] })));
  assert.ok(!back(validateRig(M, rig(180), { speakers: ['江澈'] })));
  assert.ok(!back(validateRig(M, rig(90), { speakers: ['江澈'] })));
});

test('不说话的人背对不报；不传 speakers 的老调用不受影响', () => {
  assert.ok(!back(validateRig(M, rig(0), { speakers: ['许曼宁'] })));
  assert.ok(!back(validateRig(M, rig(0))));
  assert.equal(validateRig(M, rig(0)).ok, true);
});
