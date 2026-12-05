// 背对镜头的人又被写成转头 / 侧脸 / 露嘴说话 → BACK_TALK（12-05 跟进2：V3 两个江澈）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backTalkMismatches } from '../lib/core/scene-mv.js';

const F = [{ role: '郑莉', kind: 'back' }, { role: '王哥', kind: 'front' }];
const N = { 郑莉: ['Zheng Li'], 王哥: ['Wang Ge'] };

test('背对＋同句转三分之四对镜头说话：报（写了 back to the camera 也报）', () => {
  const t = 'Zheng Li stands with her back to the camera, then turns her face three-quarter to the camera and says the line.';
  assert.equal(backTalkMismatches(t, F, N).length, 1);
  assert.match(backTalkMismatches(t, F, N)[0], /郑莉.*画外音或背影说话/);
});

test('背对＋回头露嘴：报（8-14 实发片段）', () => {
  const t = 'Zheng Li is beside the desk, back to the camera. 0-3s: Zheng Li turns her head over her left shoulder toward screen-left, her face and mouth in clear profile to the camera.';
  assert.equal(backTalkMismatches(t, F, N).length, 1);
});

test('背影说话、不转头：不报；正面的人转头：不报', () => {
  assert.deepEqual(backTalkMismatches('Zheng Li speaks with her back to the camera, her head still, voice only.', F, N), []);
  assert.deepEqual(backTalkMismatches('Wang Ge turns his head to Zheng Li and speaks, facing the camera.', F, N), []);
});
