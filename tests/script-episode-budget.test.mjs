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
