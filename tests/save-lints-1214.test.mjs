import test from 'node:test';
import assert from 'node:assert/strict';
import { digitsInDialogue, pitchWordsBeforeDialogue, speakerIdProblems, voiceRefProblems } from '../lib/core/prompt-lints.js';
import { digitsToCn, normLine, coverage } from '../lib/core/audio-qa.js';

test('E-012: <d> 里阿拉伯数字、货币符号被找出，汉字读法放过', () => {
  assert.deepEqual(digitsInDialogue('A (S1), flat, says <d>[Chinese] 月薪才三千五。</d>'), []);
  assert.equal(digitsInDialogue('A (S1) says <d>[Chinese] 鞋子 3200元</d>').length, 1);
  assert.equal(digitsInDialogue('A (S1) says <d>一台A6而已</d> then <d>转账 ¥六百</d>').length, 2);
  assert.deepEqual(digitsInDialogue('The screen shows 3200 in white. A (S1) says <d>三千二</d>'), []);   // 画面里的数字不管
});

test('E-014: 台词前音高音色词拦，音量、心情词放过，系统声固定句除外', () => {
  assert.deepEqual(pitchWordsBeforeDialogue('She (S2), annoyed, fast, in her usual voice, says <d>…</d>'), []);
  assert.deepEqual(pitchWordsBeforeDialogue('He (S1), smug, in a quick low whisper, in his usual voice, says <d>…</d>'), []);
  assert.deepEqual(pitchWordsBeforeDialogue('She (S1), in a hushed low-volume voice, in her usual voice, says <d>…</d>'), []);
  assert.ok(pitchWordsBeforeDialogue('He (S1), angry, in a low husky voice, says <d>…</d>').includes('husky'));
  assert.deepEqual(pitchWordsBeforeDialogue('Xiao Meng (S1), eager and bright, brisk, in his usual voice, says <d>…</d>'), ['bright']);
  assert.deepEqual(pitchWordsBeforeDialogue('The bright showroom glows. He (S1), calm, in his usual voice, says <d>…</d>'), []);
  assert.deepEqual(pitchWordsBeforeDialogue('An unseen system voice (S1), a clear bright female system voice, says <d>…</d>'), []);
});

test('B-002: 第一个开口是 S1，新声音依次编号；音色句编号要在台词里出现', () => {
  assert.deepEqual(speakerIdProblems('__MINIMAX_H3_REF_3__ is Jiang Che\'s voice (S1). Jiang Che (S1) says <d>甲</d> Li (S2) says <d>乙</d> Jiang Che (S1) says <d>丙</d>'), []);
  const p = speakerIdProblems('__MINIMAX_H3_REF_3__ is Jiang Che\'s voice (S1). A navigation voice (S2) says <d>前方右转</d>');
  assert.ok(p.some((x) => x.includes('应为 (S1)')));
  assert.ok(p.some((x) => x.includes('音色句用了 (S1)')));
  assert.deepEqual(speakerIdProblems('No lines here.'), []);
});

test('E-008: 图片参考当音色、音色参考没用上都拦；各种明确写法都认', () => {
  const refs = [{ type: 'image', label: '江澈（衣着）' }, { type: 'image', label: '客厅' }, { type: 'audio', label: '江澈的声音' }];
  assert.deepEqual(voiceRefProblems('__MINIMAX_H3_REF_1__ is Jiang Che. __MINIMAX_H3_REF_2__ is the room. __MINIMAX_H3_REF_3__ is Jiang Che\'s voice (S1).', refs), []);
  assert.deepEqual(voiceRefProblems('Voice of Jiang Che: __MINIMAX_H3_REF_3__, voice reference for Jiang Che only.', refs), []);
  assert.deepEqual(voiceRefProblems('He says <d>好</d> in the voice of __MINIMAX_H3_REF_3__.', refs), []);
  assert.deepEqual(voiceRefProblems('__MINIMAX_H3_REF_3__ is the system voice reference.', refs), []);
  const bad = voiceRefProblems('__MINIMAX_H3_REF_2__ is Jiang Che\'s voice (S1). __MINIMAX_H3_REF_3__ is the living room.', refs);
  assert.equal(bad.length, 2);
  // 图片定义句里顺带出现 voice（来电页面、只作身份参考）不算当音色用
  assert.deepEqual(voiceRefProblems('__MINIMAX_H3_REF_1__ is the incoming voice-call page. __MINIMAX_H3_REF_3__ is Jiang Che\'s voice (S1).', refs), []);
});

test('E-012 对侧：音轨核对把数字转成汉字再比', () => {
  assert.equal(digitsToCn('3200'), '三千二百');
  assert.equal(digitsToCn('1,000,000.00元'), '一百万元');
  assert.equal(digitsToCn('108000'), '十万八千');
  assert.equal(digitsToCn('13012345678'), '一三零一二三四五六七八');
  assert.equal(digitsToCn('2026年'), '二零二六年');
  assert.equal(digitsToCn('3.5%'), '百分之三点五');
  assert.equal(normLine('6樓'), normLine('六楼'));
  assert.equal(normLine('两百'), normLine('二百'));
  // 原来数字整个删掉不比：「三两百」和「三千二」都剩「三」，现在对不上
  assert.ok(coverage(normLine('月薪三两百'), normLine('月薪3200')) < 1);
  assert.equal(coverage(normLine('月薪三千二百'), normLine('月薪3200')), 1);
  assert.equal(normLine('三千二'), normLine('3200'));
  assert.equal(normLine('十万八'), normLine('108000'));
  assert.notEqual(normLine('一千三百零一'), normLine('一千三'));
});
