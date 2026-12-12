import test from 'node:test';
import assert from 'node:assert/strict';
import { screenPlaceholderOf } from '../lib/core/ui-master-compose.js';

test('屏幕字占位写法：xx、问号、括号口语换算都认出来', () => {
  assert.ok(screenPlaceholderOf('余额 4,7xx,xxx.xx元（四百七十多万）'));
  assert.ok(screenPlaceholderOf('转账 ??? 元'));
  assert.ok(screenPlaceholderOf('余额 4,736,218.50元（四百七十多万）'));
});
test('写死的数字和正常屏幕字不报', () => {
  assert.equal(screenPlaceholderOf('扣款成功 -550,000.00'), '');
  assert.equal(screenPlaceholderOf('【交易系统】【祛病丸已解锁】'), '');
  assert.equal(screenPlaceholderOf('BBA 4S店 A6L'), '');
});
