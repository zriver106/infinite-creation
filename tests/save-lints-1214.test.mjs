import test from 'node:test';
import assert from 'node:assert/strict';
import {
  digitsInDialogue,
  timeDigitsInDialogue,
  pitchWordsBeforeDialogue,
  speakerIdProblems,
  voiceRefProblems,
  pinkElephantRisks,
  multiViewPropOnSingleShot,
  charAttrDriftInPrompt,
  h3LipSyncTimingRisks,
  unboundNamedCharInDefs,
} from '../lib/core/prompt-lints.js';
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

test('Rule 1 (E-012): timeDigitsInDialogue 精准拦截 <d> 内 16:52 / 18：26，放行中文口语与画面时间', () => {
  assert.deepEqual(timeDigitsInDialogue('He (S1) says <d>[Chinese] 现在 16:52 了。</d>'), ['16:52']);
  assert.deepEqual(timeDigitsInDialogue('He (S1) says <d>[Chinese] 约好18：26见</d>'), ['18：26']);
  assert.deepEqual(timeDigitsInDialogue('Phone screen shows 16:52. He (S1) says <d>[Chinese] 现在四点五十二了。</d>'), []);
});

test('Rule 2 (B-002): 多说话人/多台词镜缺失 (S1)/(S2) 标签必拦，齐备放行', () => {
  const missTag = speakerIdProblems('Jiang Che (S1) says <d>[Chinese] 你好</d> Clerk replies <d>[Chinese] 欢迎</d>');
  assert.ok(missTag.some((x) => /第 2 条 <d> 前缺少显式声纹标签/.test(x)));

  const missDef = speakerIdProblems([
    "__MINIMAX_H3_REF_3__ is Jiang Che's voice (S1).",
    "__MINIMAX_H3_REF_4__ is Clerk's voice.",
    'Jiang Che (S1) says <d>[Chinese] 你好</d>',
    'Clerk (S2) replies <d>[Chinese] 欢迎</d>',
  ].join('\n'));
  assert.ok(missDef.some((x) => /音色句缺少显式声纹标签/.test(x)));

  const missFromDialogue = speakerIdProblems('He says <d>[Chinese] 你好</d>', { dialogue: '江澈：你好\n店员：欢迎' });
  assert.ok(missFromDialogue.some((x) => /第 1 条 <d> 前缺少显式声纹标签/.test(x)));

  const ok = speakerIdProblems([
    "__MINIMAX_H3_REF_3__ is Jiang Che's voice (S1).",
    "__MINIMAX_H3_REF_4__ is Clerk's voice (S2).",
    'Jiang Che (S1) says <d>[Chinese] 你好</d>',
    'Clerk (S2) replies <d>[Chinese] 欢迎</d>',
  ].join('\n'), { dialogue: '江澈：你好\n店员：欢迎' });
  assert.deepEqual(ok, []);
});

test('Rule 3 (FX-039): 反粉红大象检查拦截画外角色详写外貌、负向畸形解剖与 automatic sliding glass doors（never a second <Name> 已降为 warn_craft）', () => {
  const bad = [
    'subject_definitions:',
    '__MINIMAX_H3_REF_1__ is Jiang Che: white T-shirt, blue shorts, short black hair; in this shot he never appears in frame.',
    'detailed_description:',
    'He walks through automatic sliding glass doors; no four smaller toes, no finger-like sleeves.',
  ].join('\n');
  const hits = pinkElephantRisks(bad);
  assert.ok(hits.some((x) => /subject_definitions/.test(x)));
  assert.ok(hits.some((x) => /负向畸形解剖细节/.test(x)));
  assert.ok(hits.some((x) => /sliding glass doors/i.test(x)));
  // never a second <Name> 不再触发 pinkAsked 回退
  assert.deepEqual(pinkElephantRisks('There is never a second Jiang Che in the room.'), []);

  const good = [
    'subject_definitions:',
    '__MINIMAX_H3_REF_1__ is the clerk: dark navy shirt, seated at the desk.',
    '__MINIMAX_H3_REF_2__ is the manager: stays behind the camera.',
    'detailed_description:',
    'She enters through hinged glass double doors latched wide open at 90 degrees; both hands show clear natural anatomy.',
  ].join('\n');
  assert.deepEqual(pinkElephantRisks(good), []);
});

test('Rule 4 (FX-039): 单件落袋镜误绑 2x2 多物道具参考与角色年龄/光头帽子属性漂移检查', () => {
  const multiProp = { id: 'p1', category: 'prop', name: '金条特写拼板', description: '2×2四格特写，四条金条多角度展示' };
  const singleProp = { id: 'p2', category: 'prop', name: '金条·单根', description: '一根标准金条干净图' };
  assert.equal(multiViewPropOnSingleShot('他把一根金条塞进口袋。', [multiProp]).length, 1);
  assert.deepEqual(multiViewPropOnSingleShot('他把一根金条塞进口袋。', [singleProp]), []);
  assert.deepEqual(multiViewPropOnSingleShot('他把四条金条摆成一排。', [multiProp]), []);

  const guardB = { id: 'c1', category: 'character', name: '保安B', description: '20出头的年轻保安，光头，不戴帽。' };
  const refs = [{ type: 'image', label: '保安B（全身）' }];
  const shot = { character_ids: ['c1'] };
  const badPrompt = 'subject_definitions:\n__MINIMAX_H3_REF_1__ is Guard B, middle-aged late 40s, wearing a cap.\ndetailed_description:\nHe stands.';
  const drift = charAttrDriftInPrompt(badPrompt, shot, [guardB], refs);
  assert.equal(drift.length, 2);
  const okPrompt = 'subject_definitions:\n__MINIMAX_H3_REF_1__ is Guard B, young man in his early twenties, bald head, bare-headed.\ndetailed_description:\nHe stands.';
  assert.deepEqual(charAttrDriftInPrompt(okPrompt, shot, [guardB], refs), []);
});

test('Rule 5 (H1-007): H3 口型律拦截子秒开口/短停顿、双人静默全景前戏、对白尾拍留空 >2.0s', () => {
  const bad = [
    '0-3s: wide establishing shot of the plaza, nobody speaks.',
    '3-5s: At 0.25s he begins speaking, brief 0.3s composed pause. Jiang Che (S1) says <d>[Chinese] 你好</d>',
    '5-9s: He stands silent with lips closed.',
  ].join('\n');
  const hits = h3LipSyncTimingRisks(bad, { duration: 9, isTwoSpeaker: true });
  assert.ok(hits.some((x) => /子秒级开口/.test(x)));
  assert.ok(hits.some((x) => /静默全景建场/.test(x)));
  assert.ok(hits.some((x) => /尾部留空 4\.0s/.test(x)));

  const ok = [
    '0-4s: Medium close-up. Jiang Che (S1) says <d>[Chinese] 你好</d>',
    '4-6s: Clerk (S2) replies <d>[Chinese] 欢迎</d>',
    '6-7s: Both nod calmly.',
  ].join('\n');
  assert.deepEqual(h3LipSyncTimingRisks(ok, { duration: 7, isTwoSpeaker: true }), []);

  // 规则 9c (EP14 #14): 10s 内双人短对白（<=50 字）拆近景硬切 → 提示改单镜双人固定中景
  const cutTwo = [
    '0-4s: Close-up on Xiao Meng. Xiao Meng (S1) says <d>[Chinese] 顾太太周三能来。</d>',
    '4-9s: Hard cut to close-up on Gu Wenshan. Gu Wenshan (S2) says <d>[Chinese] 把付款时点写清楚。</d>',
  ].join('\n');
  assert.ok(h3LipSyncTimingRisks(cutTwo, { duration: 10, isTwoSpeaker: true }).some((x) => /单镜双人固定中景/.test(x)));
  // 改为单镜双人固定中景（无硬切）→ 放行
  const fixedTwo = [
    '0-4s: Fixed medium two-shot. Xiao Meng (S1) says <d>[Chinese] 顾太太周三能来。</d>',
    '4-9s: Gu Wenshan (S2) replies <d>[Chinese] 把付款时点写清楚。</d>',
  ].join('\n');
  assert.deepEqual(h3LipSyncTimingRisks(fixedTwo, { duration: 10, isTwoSpeaker: true }), []);
});

test('Rule 7 (FX-039): 拦截 subject_definitions 中无 REF 手写已建档具名角色（EP03 #28 Xu Manning），放行 Room/画外/音色/已绑 REF', () => {
  const assets = [
    { id: 'c-han', category: 'character', name: '韩子骁' },
    { id: 'c-xu', category: 'character', name: '许曼宁' },
  ];
  const ep3_28 = [
    'subject_definitions:',
    '__MINIMAX_H3_REF_1__ is Han Zixiao: dark green shirt.',
    '__MINIMAX_H3_REF_2__ is Han Zixiao\'s voice (S1).',
    "Xu Manning: light beige shirt, shoulder-length hair, standing at Han Zixiao's side, holding his arm.",
    'summary:',
    'Han Zixiao shouts.',
  ].join('\n');
  const h1 = unboundNamedCharInDefs(ep3_28, { character_ids: ['c-han'] }, assets, [], {});
  assert.equal(h1.length, 1);
  assert.match(h1[0], /Xu Manning/);

  // 通过 namesEn 命中未绑定角色（无冒号裸写也拦）
  const mention = [
    'subject_definitions:',
    '__MINIMAX_H3_REF_1__ is Han Zixiao: dark green shirt.',
    'Standing beside him is Xu Manning in a beige shirt.',
    'detailed_description:',
    'He shouts.',
  ].join('\n');
  const h2 = unboundNamedCharInDefs(mention, { character_ids: ['c-han'] }, assets, [], { 许曼宁: 'Xu Manning', 韩子骁: 'Han Zixiao' });
  assert.equal(h2.length, 1);
  assert.match(h2[0], /许曼宁\/Xu Manning/);

  // 正常 Room 描述、画外声明、音色句与已绑 REF 一律放行
  const ok = [
    'subject_definitions:',
    '__MINIMAX_H3_REF_1__ is Han Zixiao: dark green shirt.',
    "__MINIMAX_H3_REF_2__ is Xu Manning's voice (S2).",
    'Room: deep-red velvet high-backed chairs with gold legs.',
    'Xu Manning: stays behind the camera, never in frame.',
    'detailed_description:',
    'Han Zixiao listens.',
  ].join('\n');
  assert.deepEqual(unboundNamedCharInDefs(ok, { character_ids: ['c-han'] }, assets, [], { 许曼宁: 'Xu Manning' }), []);
});

test('Rule 12 (pinkElephantRisks): 拦截 zero mouth opening before、no ringing/connecting chimes 及负向 door slam/closes；放行正向描述', () => {
  const badMouth = pinkElephantRisks('0-2s: zero mouth opening before 2.5s while he looks at her.');
  assert.ok(badMouth.some((x) => /静音提前大张嘴/.test(x)), JSON.stringify(badMouth));

  const badRing = pinkElephantRisks('overall_soundscape: quiet office, no ringing or connecting chimes.');
  assert.ok(badRing.some((x) => /电信铃声/.test(x)), JSON.stringify(badRing));

  const badDoor1 = pinkElephantRisks('No door slam or sudden sound.');
  const badDoor2 = pinkElephantRisks('The double door leaves never move or close.');
  assert.ok(badDoor1.some((x) => /大门自关/.test(x)), JSON.stringify(badDoor1));
  assert.ok(badDoor2.some((x) => /大门自关/.test(x)), JSON.stringify(badDoor2));

  // 正向描述与无关否定句放行
  assert.deepEqual(pinkElephantRisks('0-2s: lips resting naturally together and still. Both double door leaves rest completely still and wide open. overall_soundscape: quiet serene room tone. (no dialogue: nobody says a word): the ringtone fades.'), []);
});
