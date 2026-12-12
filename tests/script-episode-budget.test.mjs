import test from 'node:test';
import assert from 'node:assert/strict';
import { checkScriptW } from '../lib/agent/stage-guards.js';

const head = '【第1场｜夜｜酒店门前】\n在场：甲、乙\n服装：甲·西装\n道具：钥匙\n情绪：冷→热\n';
test('【打脸】单独一行不算说明行', () => {
  const r = checkScriptW(head + '[画面：甲走出门。]\n【打脸】\n[画面：车停下。]\n甲：走吧。\n【衔接→下一集】换地\n', {});
  assert.ok(!r.some((x) => x.code === 'EXTRA_LINES'), JSON.stringify(r));
});
test('整集估时超过 3 分钟提醒（画面行×2 秒＋台词字数÷4）', () => {
  const many = Array.from({ length: 80 }, (_, i) => '[画面：甲看了乙一眼' + i + '。]\n乙：这件事我们明天再说吧好不好。').join('\n');
  const r = checkScriptW(head + many + '\n【衔接→下一集】换地\n', {});
  const e = r.find((x) => x.code === 'EPISODE_LONG');
  assert.ok(e && /估时约 \d+ 秒/.test(e.detail), JSON.stringify(r.map((x) => x.code)));
  const short = checkScriptW(head + '[画面：甲走出门。]\n甲：走吧。\n【衔接→下一集】换地\n', {});
  assert.ok(!short.some((x) => x.code === 'EPISODE_LONG'));
});

test('必见屏幕字和暗屏矛盾、落在回忆里：剧本自检报 MUST_SCREEN_CONFLICT；屏幕亮起或写成回忆插入镜就不报', async () => {
  const { checkScriptW } = await import('../lib/agent/stage-guards.js');
  const has = (t) => checkScriptW(t, {}).some((x) => x.code === 'MUST_SCREEN_CONFLICT');
  assert.equal(has('[画面：她摸出手机，屏幕暗着，她盯着黑屏。]\n【必见：「江澈 来电」】\n'), true);
  assert.equal(has('[画面：她想起当年那通电话。]\n【必见：「江澈 来电」】\n'), true);
  assert.equal(has('[画面：她摸出手机，屏幕亮起。]\n【必见：「江澈 来电」】\n'), false);
  assert.equal(has('[画面：她看着暗着的手机。]\n[画面：回忆插入：几年前，她的手机屏幕亮起。]\n【必见：「江澈 来电」】\n'), false);
});
