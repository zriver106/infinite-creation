import test from 'node:test';
import assert from 'node:assert/strict';
import { promptCraftWarnings } from '../lib/core/prompt-craft-warn.js';

test('群演只写否定句、玻璃没写倒影：存盘提醒；写了正面颜色和倒影就不提醒', () => {
  const bad = promptCraftWarnings('[Shot 1] Wide. Adults in everyday summer clothes stand around; every background guest wears other colours. Jiang Che stands by the glass wall.');
  assert.equal(bad.length, 2); assert.match(bad[0], /否定句/); assert.match(bad[1], /FX-022/);
  const good = promptCraftWarnings('[Shot 1] Wide. Background guests: a man in a navy polo, a woman in a beige dress; every background guest wears other colours. The glass wall shows only the dark garden; no person is reflected.');
  assert.deepEqual(good, []);
});

test('否定句点名衣服又写窗外、玻璃：提醒', () => {
  const w = promptCraftWarnings('[Shot 1] The window glass is clear; no second white T-shirt or light-blue shirt ever appears outside or on any surface.');
  assert.ok(w.some((x) => /点名了衣服/.test(x)), JSON.stringify(w));
  assert.ok(!promptCraftWarnings('[Shot 1] Jiang Che in a white T-shirt sits by the wall. The window shows only the grey courtyard; no person is reflected.').some((x) => /点名了衣服/.test(x)));
});

test('never a second <Name> 降为非阻断 warn_craft 提醒（FX-039）', () => {
  const w = promptCraftWarnings('[Shot 1] There is never a second Jiang Che in the room.');
  assert.ok(w.some((x) => /FX-039/.test(x) && /never a second Jiang/.test(x)), JSON.stringify(w));
  assert.ok(!promptCraftWarnings('[Shot 1] Only Jiang Che stands in the center of the room.').some((x) => /FX-039/.test(x)));
});
