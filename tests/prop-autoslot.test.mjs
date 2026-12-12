// 手持道具没绑资产（12-12 审片类 7：第22章 15、17 手机没画出来）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heldPropsOf, heldPropGaps } from '../lib/core/prop-autoslot.js';

test('画面里有人拿着的手持物：主人取同句最近的人名或「某某的」', () => {
  assert.deepEqual(heldPropsOf('许曼宁低下头，从小包里摸出手机握在手里，屏幕暗着。', ['许曼宁']).map((x) => x.name), ['许曼宁的手机']);
  assert.deepEqual(heldPropsOf('江澈接过许曼宁的车钥匙。', ['江澈', '许曼宁']).map((x) => x.name), ['许曼宁的车钥匙']);
  assert.deepEqual(heldPropsOf('桌上放着一部手机。', ['江澈']), []);
});

test('缺口：绑的道具名里没有这件东西（UI 母版不算）；插入镜不查', () => {
  const byId = new Map([
    ['c1', { id: 'c1', name: '许曼宁' }], ['p1', { id: 'p1', name: '许曼宁的小包' }],
    ['u1', { id: 'u1', name: '许曼宁的手机·屏幕·江澈来电·正视UI母版' }], ['p2', { id: 'p2', name: '许曼宁的手机' }],
  ]);
  const shot = { character_ids: ['c1'], prop_ids: ['p1', 'u1'], visual: '许曼宁左手握着暗着屏的手机，右手拎着小包。' };
  assert.deepEqual(heldPropGaps(shot, byId).map((x) => x.name), ['许曼宁的手机']);
  assert.deepEqual(heldPropGaps({ ...shot, prop_ids: ['p1', 'p2'] }, byId), []);
  assert.deepEqual(heldPropGaps({ ...shot, mode: 'ui_insert' }, byId), []);
});
