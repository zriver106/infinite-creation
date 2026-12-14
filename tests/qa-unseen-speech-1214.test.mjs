// 12-14：没台词时段写人在说话 → 存稿退回（8-2、8-30）；验收看不到的位置不算空着（23-2）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const { speechWithoutLine } = await import('../lib/core/cut-type.js');

test('无台词镜写 chattering：命中', () => {
  assert.deepEqual(speechWithoutLine('Cheng Xiaotang slips her arm through his, she still chattering happily with her hands. A silent shot.'), ['chattering']);
});
test('有台词镜里无台词时段写 lectures：命中', () => {
  const p = '4-6s: he says <d>[Chinese] 旧的顺手。</d>\n6-10s: nobody speaks in this window. With her lips pressed together she lectures with one finger.';
  assert.deepEqual(speechWithoutLine(p), ['lectures']);
});
test('讲某句台词的概述句、否定句、人物定义、Mood、lines 不算', () => {
  const p = 'Summary: he murmurs to himself in the voice of REF_9. REF_4 is the gossipy guest. Mood: love disguised as nagging. Only his whispered lines. Nobody is chattering.\n0-3s: he says <d>[Chinese] 走吧。</d>';
  assert.deepEqual(speechWithoutLine(p), []);
});
test('有 <d> 的时段里写 mutters 不算', () => {
  assert.deepEqual(speechWithoutLine('2-5s: he mutters <d>[Chinese] 算了。</d> and looks away.'), []);
});
test('存稿检查接上了 E-013', () => {
  const src = fs.readFileSync(new URL('../lib/agent/prompt-write-mcp.js', import.meta.url), 'utf8');
  assert.match(src, /speechWithoutLine\(args\.video_prompt\)/);
  assert.match(src, /SPEECH_WITHOUT_LINE/);
});
test('验收审片意见：按机位拍不到的位置不算空着', () => {
  const src = fs.readFileSync(new URL('../lib/agent/clip-qa.js', import.meta.url), 'utf8');
  assert.match(src, /看不到不算还在/);
});
