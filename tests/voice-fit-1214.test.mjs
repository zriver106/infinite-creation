import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spokenChars, voiceNeedSec, isVoiceOverrun, VOICE_LINE_RE } from '../lib/core/insert-convert.js';
import { needsVisual } from '../lib/agent/review-fix.js';

const PANEL = ['交易系统', '当前可交易物品：黄金、祛病丸', '交易所需物品：面粉', '累计交易200次，便可解锁新的物品！', '当前累计交易次数：100', '交易冷却时间：23小时59分'].map((t) => '江澈（念）：' + t).join('\n');

test('实念字数去说话人和标点；念完秒数按 4.5 字/秒＋1', () => {
  assert.equal(spokenChars('江澈（念）：交易系统\n韩子骁：走吧。'), 6);
  assert.equal(voiceNeedSec('江澈（念）：交易系统'), 2);
  assert.equal(voiceNeedSec(''), 0);
  assert.ok(VOICE_LINE_RE.test('江澈（念）：交易系统')); assert.ok(!VOICE_LINE_RE.test('江澈（心声）：完了'));
});

test('转过的镜念白超速（5.5 字/秒）要重写画面（12-14 29-33：3 秒 6 行）', () => {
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
  assert.match(src, /if \(needSec > 15\)/);
  assert.match(src, /sub_shots 要排到 0–' \+ needSec/);
  assert.match(src, /if \(durNow > \(Number\(fresh\.duration\) \|\| 0\)\) patch\.duration = durNow;/);
  assert.match(src, /filter\(\(l\) => !VOICE_LINE_RE\.test\(l\.trim\(\)\)\)/);
});
