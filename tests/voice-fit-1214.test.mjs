import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spokenChars, voiceNeedSec, isVoiceOverrun, VOICE_LINE_RE, voiceFit, stretchSubShots } from '../lib/core/insert-convert.js';
import { needsVisual } from '../lib/agent/review-fix.js';

const PANEL = ['交易系统', '当前可交易物品：黄金、祛病丸', '交易所需物品：面粉', '累计交易200次，便可解锁新的物品！', '当前累计交易次数：100', '交易冷却时间：23小时59分'].map((t) => '江澈（念）：' + t).join('\n');

test('实念字数去说话人和标点；念完秒数按 4.5 字/秒＋1', () => {
  assert.equal(spokenChars('江澈（念）：交易系统\n韩子骁：走吧。'), 6);
  assert.equal(voiceNeedSec('江澈（念）：交易系统'), 2);
  assert.equal(voiceNeedSec(''), 0);
  assert.ok(VOICE_LINE_RE.test('江澈（念）：交易系统')); assert.ok(!VOICE_LINE_RE.test('江澈（心声）：完了'));
});

test('转过的镜念白放到 8 秒还排不下才要重写画面（12-14 29-33：3 秒 6 行）', () => {
  const s = { status: 'active', duration: 3, dialogue: PANEL, visual: '江澈看着光幕念。' };
  assert.equal(isVoiceOverrun(s), true); assert.equal(needsVisual(s), true);
  assert.equal(isVoiceOverrun({ ...s, duration: 15 }), false);
  // 没有念白行的普通台词不算（台词速度另有分镜门）
  assert.equal(isVoiceOverrun({ ...s, dialogue: PANEL.replace(/（念）/g, '') }), false);
  // 3 秒念「交易系统」排得下
  assert.equal(isVoiceOverrun({ ...s, dialogue: '江澈（念）：交易系统' }), false);
});

test('存稿：念白要放长时长、sub_shots 排到念完、系统面板不逐行念、超 15 秒退回', () => {
  const src = fs.readFileSync(new URL('../lib/agent/prompt-write-mcp.js', import.meta.url), 'utf8');
  assert.match(src, /classifyInsert\(srcVisual\) !== 'panel'/);
  assert.match(src, /if \(fit\.reject\)/);
  assert.match(src, /patch\.sub_shots = st;/);
  assert.match(src, /if \(durNow > \(Number\(fresh\.duration\) \|\| 0\)\) patch\.duration = durNow;/);
  assert.match(src, /filter\(\(l\) => !VOICE_LINE_RE\.test\(l\.trim\(\)\)\)/);
});

test('两档：超 4.5 字/秒自动放长（念字镜最长 8 秒），放到 8 秒还超 5.5 字/秒才退回', () => {
  assert.deepEqual(voiceFit('江澈（念）：交易系统', 3), { chars: 4, sec: 3, reject: false });
  const f = voiceFit('韩志成（短信）：同学那边订了多少礼盒？明天仓里要备货', 3);
  assert.equal(f.reject, false); assert.equal(f.sec, 5);
  assert.equal(voiceFit(PANEL, 3).reject, true); assert.equal(voiceFit(PANEL, 3).sec, 8);
  assert.equal(stretchSubShots('0-2s：拿起手机。\n2-3s：皱眉。', 6), '0-2s：拿起手机。\n2-6s：皱眉。');
  assert.equal(stretchSubShots('0-3s：看。', 2), '0-3s：看。');
  assert.equal(stretchSubShots('看手机', 6), null);
});
