import test from 'node:test';
import assert from 'node:assert/strict';
import { shotYawGuess } from '../lib/core/mv-migrate.js';

test('机位朝向：先看 camera_rig，没有就读分时段机位的朝向（12-15 孤儿图迁移）', () => {
  assert.equal(shotYawGuess({ camera_rig: JSON.stringify({ first: { yaw: 203 } }) }), 203);
  assert.equal(shotYawGuess({ sub_shots: '0-3s：江澈坐着｜近景，江澈工位前方，朝南对着江澈，平视｜' }), 180);
  assert.equal(shotYawGuess({ sub_shots: '0-3s：x｜中景，小过道西侧，朝东北，平视' }), 45);
  assert.equal(shotYawGuess({ sub_shots: '0-3s：黑场｜黑场，固定\n3-5s：x｜中景，朝西北对着他' }), 315);
  assert.equal(shotYawGuess({ sub_shots: '0-3s：x｜特写，固定' }), null);
});
