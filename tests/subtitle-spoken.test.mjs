import test from 'node:test';
import assert from 'node:assert/strict';
import { spokenTextOf, latinInChinese } from '../lib/core/subtitle-text.js';
import { buildSrt } from '../lib/core/srt.js';

test('字幕写实念字：有读作按读作，没有按内置对照', () => {
  assert.equal(spokenTextOf('卧c，真的假的', { visual: '配音：「卧c」读作「我去」' }), '我去，真的假的');
  assert.equal(spokenTextOf('我cy，这么多人！', { visual: '' }), '我去，这么多人！');
  assert.equal(latinInChinese('我cy，走'), '我cy'); assert.equal(latinInChinese('开A6L去4S店'), '');
});
test('SRT 里不再出现我cy', () => {
  const srt = buildSrt([{ idx: 1, duration: 4, dialogue: '何启航：我cy，这么多人！', visual: '' }]);
  assert.match(srt, /我去，这么多人/); assert.doesNotMatch(srt, /cy/);
});
