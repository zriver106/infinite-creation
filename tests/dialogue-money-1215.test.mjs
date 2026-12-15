import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDialogueInD } from '../lib/core/dialogue-d-gate.js';
import { includesNumberAware } from '../lib/core/number-reading.js';

const codes = (dia, d) => checkDialogueInD(dia, 'x <d>[Chinese] ' + d + '</d>').errors.map((e) => e.code);

test('金额 ¥600.00 念成六百元/六百块都算写进 <d>；句中空格和逗号不算两样（12-15 第4章-27 两门互斥）', () => {
  const dia = '江澈（念）：转账 ¥600.00　辛苦了';
  for (const d of ['转账六百元，辛苦了', '转账六百块　辛苦了', '转账六百，辛苦了', '转账 ¥600.00　辛苦了']) assert.deepEqual(codes(dia, d), [], d);
  assert.deepEqual(codes(dia, '转账五百元，辛苦了'), ['DIALOGUE_NOT_IN_D'], '数额不同照拦');
  assert.deepEqual(codes(dia, '转账六百元，辛苦啦'), ['DIALOGUE_NOT_IN_D'], '字不同照拦');
  assert.ok(includesNumberAware('一共六百元', '一共600.00元'));
  assert.ok(includesNumberAware('一共三点五元', '一共3.5元'));
  assert.ok(!includesNumberAware('一共六百元', '一共600.50元'));
});
