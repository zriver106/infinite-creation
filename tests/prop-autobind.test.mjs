import { test } from 'node:test';
import assert from 'node:assert/strict';
import { propsToBind } from '../lib/core/prop-autobind.js';

const A = (id, name, category = 'prop', extra = {}) => ({ id, name, category, status: 'done', image_path: 'x.png', ...extra });
const assets = [
  A('c1', '韩子骁', 'character'), A('c2', '许曼宁', 'character'), A('c3', '江澈', 'character'),
  A('sc', '梅园国际酒店·正门门前·夜', 'scene'), A('in', '韩子骁的白色奥迪A4·车内·后排·夜', 'scene'),
  A('car', '白色奥迪A6'), A('ph', '韩子骁的手机'), A('ph2', '许曼宁的手机', 'prop', { status: 'pending', image_path: '' }),
  A('ui', '韩子骁的手机·屏幕·爸的消息·正视UI母版'),
];
const shot = (idx, visual, o = {}) => ({ id: 's' + idx, idx, chapter: '第22章', status: 'pending', scene_ids: ['sc'], character_ids: ['c3'], prop_ids: [], visual, ...o });
const names = (r) => r.map((x) => x.name);

test('物主道具：本人把自己的东西拿在手里才绑；UI 母版、没图的不绑', () => {
  const s = shot(22, '韩子骁把手机扣在腿上。许曼宁侧过身。', { scene_ids: ['in'], character_ids: ['c1', 'c2'] });
  assert.deepEqual(names(propsToBind(s, [s], assets)), ['韩子骁的手机']);
  const s2 = shot(15, '许曼宁低头从小包里摸出手机。', { character_ids: ['c2'] });
  assert.deepEqual(names(propsToBind(s2, [s2], assets)), [], '许曼宁的手机还没图，不绑');
});

test('物主道具：别人的那部、亲属、中间夹别人都不算', () => {
  const s = shot(3, '韩子骁盯着江澈桌边那部手机。', { character_ids: ['c1', 'c3'] });
  assert.deepEqual(names(propsToBind(s, [s], assets)), []);
});

test('同场车辆：同场别镜绑了车，本镜写到车门、上车就绑；已有车、另一辆车开进来、车内场景不绑', () => {
  const s14 = shot(14, '江澈拉开车门。', { prop_ids: ['car'] });
  const s10 = shot(10, '江澈走下台阶，拉开后车门，请周明远上车。');
  const s18 = shot(18, '又一辆白色奥迪开进来，停在台阶前。是A4。韩子骁拉开后车门。');
  const s22 = shot(22, '韩子骁坐进后座，关上车门。', { scene_ids: ['in'] });
  const ch = [s14, s10, s18, s22];
  assert.deepEqual(names(propsToBind(s10, ch, assets)), ['白色奥迪A6']);
  assert.deepEqual(names(propsToBind(s18, ch, assets)), []);
  assert.deepEqual(names(propsToBind(s22, ch, assets)), []);
  assert.deepEqual(names(propsToBind(s14, ch, assets)), []);
});

test('同场车辆：嘴上说临牌不算，盯着临牌算', () => {
  const s14 = shot(14, '车停在门前。', { prop_ids: ['car'] });
  const say = shot(9, '夏宁打电话，说保险临牌办妥了。');
  const look = shot(9, '许曼宁眼睛盯着那块临牌。');
  assert.deepEqual(names(propsToBind(say, [s14, say], assets)), []);
  assert.deepEqual(names(propsToBind(look, [s14, look], assets)), ['白色奥迪A6']);
});
