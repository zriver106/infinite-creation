import { test } from 'node:test';
import assert from 'node:assert/strict';
const W = await import('../lib/core/asset-image-work.js');

test('脸部状态图不画成大块色块：伤肿只画形状，脏污脸红写真实质感（12-13 总导）', () => {
  assert.match(W.faceStateLine({ name: '韩子骁·聚会装（右脸微肿）', requirement: '' }, true), /只画形状/);
  assert.match(W.faceStateLine({ name: '江澈·工地装', requirement: '脸上沾着灰和汗' }, true), /平涂/);
  assert.match(W.faceStateLine({ name: '夏宁·醉酒', requirement: '脸红' }, true), /平涂/);
  assert.equal(W.faceStateLine({ name: '夏宁·通勤装', requirement: '白衬衫' }, true), '');
  assert.equal(W.faceStateLine({ name: '酒店大堂', requirement: '地面脏' }, false), '');
});

test('衣服上的污渍、汗衫不算脸部状态', () => {
  assert.equal(W.faceStateLine({ name: '江澈·汗衫', requirement: '白色汗衫，下摆有油污渍' }, true), '');
});

test('整张脸晒黑不算脸部状态（是肤色，不是局部色块）', () => {
  assert.equal(W.faceStateLine({ name: '江澈·18岁', requirement: '同一张脸更青涩、更瘦、晒黑' }, true), '');
});
