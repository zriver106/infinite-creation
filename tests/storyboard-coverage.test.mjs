import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storyboardCoverage } from '../lib/core/storyboard-coverage.js';
import { validateSegments } from '../lib/core/segment-pack.js';

const script = ['【第1场｜入夜｜酒店门前】', '在场：甲、乙', '[画面：甲走出来。]', '甲：今天这事，我记住了。', '乙（小声）：那记全点。', '【必见：车钥匙】',
  '【第2场｜入夜｜车内】', '乙：还没定。', '甲：明天再说吧。', '【衔接→下一集】换地'].join('\n');

test('拆镜验收：缺场、台词覆盖不到八成判没拆完（第 22 章只剩 1 镜）', () => {
  const one = storyboardCoverage(script, [{ scene_name: '第1场｜入夜｜酒店门前', dialogue: '甲：今天这事，我记住了。', status: 'pending' },
    { scene_name: '第2场｜入夜｜车内', dialogue: '乙：还没定。', status: 'obsolete' }]);
  assert.equal(one.ok, false);
  assert.match(one.reason, /缺 第2场/);
  assert.match(one.reason, /台词 4 句，分镜里只有 1 句/);
  const full = storyboardCoverage(script, [{ scene_name: '第1场｜入夜｜酒店门前', dialogue: '甲：今天这事，我记住了\n乙：那记全点！' },
    { scene_name: '第2场｜入夜｜车内', dialogue: '乙：还没定。\n甲：明天再说吧。' }]);
  assert.equal(full.ok, true, full.reason);
  assert.equal(full.scenes, 2); assert.equal(full.lines, 4);
});

// 12-13 对账：插入镜开关（screenInsert.split）默认关后，屏幕字叠在人物镜头上、台词同时刻说出来（G-005），不再拦；开关打开时才拦
test('屏幕字必见的时刻带台词：插入镜开关关着时不拦', () => {
  const errs = validateSegments([{ no: 5, scene_name: '第1场', scene: '酒店门前', moments: [
    { seconds: 6, visual: '手机亮起', must_see: '江澈 来电', must_see_kind: 'screen', dialogue: ['江澈：喂，老师，您到家了吗？'] }] }]);
  assert.ok(!errs.some((e) => /屏幕字必见/.test(e)), errs.join('；'));
});
