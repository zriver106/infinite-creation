import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDialogueInD } from '../lib/core/dialogue-d-gate.js';
import { includesNumberAware } from '../lib/core/number-reading.js';
import { digitsInDialogue } from '../lib/core/prompt-lints.js';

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

test('E-012 与 DIALOGUE_NOT_IN_D 消除死锁：时钟时间 10:00 与千分位金额 1,000,000.00元（fix-1227-e012-dialogue-gate）', () => {
  // 1) EP15 第 15 镜真实用例：周三 10:00 过户
  const diaTime = '江澈（打字）：周三 10:00 过户';
  for (const d of ['周三上午十点过户', '周三十点过户', '周三十点整过户', '周三早上十点钟过户']) {
    const prompt = 'Jiang Che speaks <d>[Chinese] ' + d + '</d>';
    assert.deepEqual(digitsInDialogue(prompt), [], 'E-012 应放行中文口语读法：' + d);
    const res = checkDialogueInD(diaTime, prompt);
    assert.deepEqual(res.errors.map((e) => e.code), [], 'DIALOGUE_NOT_IN_D 应放行：' + d);
    assert.equal(res.warnings.filter((w) => /对不上/.test(w.msg)).length, 0, '不应误报孤立 <d>：' + d);
  }
  assert.deepEqual(codes(diaTime, '周三下午三点过户'), ['DIALOGUE_NOT_IN_D'], '错时间照拦');
  assert.deepEqual(codes(diaTime, '周三十点半过户'), ['DIALOGUE_NOT_IN_D'], '错分钟照拦');
  assert.deepEqual(codes('江澈：明天 09:30 开会', '明天上午九点半开会'), []);
  assert.deepEqual(codes('江澈：14:05 准时到', '下午两点零五分准时到'), []);
  assert.deepEqual(codes('江澈：14:05 准时到', '十四点零五准时到'), []);

  // 2) EP15 第 2 镜真实用例：到账 1,000,000.00元（千分位 + .00 + 7位数额）
  const diaMoney = '顾闻山（念）：到账 1,000,000.00元';
  for (const d of ['到账一百万', '到账一百万元', '到账一百万块', '到账一百万块钱', '到账一百万点零零元']) {
    const prompt = 'Gu reads <d>[Chinese] ' + d + '</d>';
    assert.deepEqual(digitsInDialogue(prompt), [], 'E-012 应放行：' + d);
    const res = checkDialogueInD(diaMoney, prompt);
    assert.deepEqual(res.errors.map((e) => e.code), [], 'DIALOGUE_NOT_IN_D 应放行：' + d);
    assert.equal(res.warnings.filter((w) => /对不上/.test(w.msg)).length, 0, '不应误报孤立 <d>：' + d);
  }
  assert.deepEqual(codes('顾闻山（念）：到账 1,000,000元', '到账一百万元'), [], '7位带千分位+元不误判为号码');
  assert.deepEqual(codes('顾闻山（念）：到账 ¥1,000,000.00', '到账一百万'), [], '带货币符号千分位金额放行');
  assert.deepEqual(codes(diaMoney, '到账十万元'), ['DIALOGUE_NOT_IN_D'], '错金额照拦');
  assert.deepEqual(codes(diaMoney, '到账两百万'), ['DIALOGUE_NOT_IN_D'], '错金额照拦');
  assert.deepEqual(codes('顾闻山（念）：到账 1,000,000元', '到账一零零零零零零元'), ['DIALOGUE_NOT_IN_D'], '带元金额不认逐位念');
});
