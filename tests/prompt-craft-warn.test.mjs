import test from 'node:test';
import assert from 'node:assert/strict';
import { promptCraftWarnings } from '../lib/core/prompt-craft-warn.js';

test('群演只写否定句、玻璃没写倒影：存盘提醒；写了正面颜色和倒影就不提醒', () => {
  const bad = promptCraftWarnings('[Shot 1] Wide. Adults in everyday summer clothes stand around; every background guest wears other colours. Jiang Che stands by the glass wall.');
  assert.equal(bad.length, 2); assert.match(bad[0], /否定句/); assert.match(bad[1], /FX-022/);
  const good = promptCraftWarnings('[Shot 1] Wide. Background guests: a man in a navy polo, a woman in a beige dress; every background guest wears other colours. The glass wall shows only the dark garden; no person is reflected.');
  assert.deepEqual(good, []);
});
