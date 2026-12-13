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

test('伤肿类派单：要画什么里的泛红、红肿去掉颜色（12-13 韩子骁右脸微肿 4 轮连退）', () => {
  const t = W.stripFaceColour('本人右脸颊比左脸略鼓、微微泛红，不青紫、无血；左脸红肿');
  assert.ok(!/泛红|红肿/.test(t)); assert.match(t, /略鼓/); assert.match(t, /左脸肿/);
  const txt = W.buildDispatchText({ kind: 'costume', name: '韩子骁·聚会装（右脸微肿）', requirement: '右脸颊略鼓、微微泛红。黑色polo' }, { step: 'main', round: 5 });
  assert.ok(!/微微泛红/.test(txt)); assert.match(txt, /只画形状/);
});

test('伤肿去颜色词：走派单模板时也生效（12-13 对账发现只加在无模板分支）', () => {
  const tpl = '【{名称}】{轮}\n{要画什么}\n{画风}';
  const txt = W.buildDispatchText({ kind: 'costume', name: '韩子骁·聚会装（右脸微肿）', requirement: '右脸颊略鼓、微微泛红。黑色polo' }, { step: 'main', round: 5, template: tpl });
  assert.ok(!/泛红/.test(txt)); assert.match(txt, /略鼓/); assert.match(txt, /同一种自然肤色/);
});
