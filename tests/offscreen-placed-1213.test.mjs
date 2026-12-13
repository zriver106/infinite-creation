// 12-13 7-19：分镜写程晓棠、邵廷岳在画外两侧，提示词却写成三人同框，成片开头邵廷岳独占。
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { offscreenPlacedInFrame } = await import('../lib/agent/prompt-write-mcp.js');
const refs = [{ label: '江澈（…）' }, { label: '程晓棠（…）' }, { label: '邵廷岳（…）' }];
const defs = 'subject_definitions:\n__MINIMAX_H3_REF_1__ is Jiang Che, a man\n__MINIMAX_H3_REF_2__ is Cheng Xiaotang, a woman\n__MINIMAX_H3_REF_3__ is Shao Tingyue, a man\n\nsummary:\n';
const sb = '镜头从中景缓推到江澈近景。程晓棠着急、邵廷岳僵着笑在画外两侧。';
test('画外的人被摆进画里：报出来', () => {
  const t = defs + 'Jiang Che stands on screen-left. Cheng Xiaotang stands right of centre. Shao Tingyue stands on screen-right next to her.';
  assert.deepEqual(offscreenPlacedInFrame(sb, t, refs, ['江澈', '程晓棠', '邵廷岳']).map((x) => x.zh).sort(), ['程晓棠', '邵廷岳']);
});
test('写成画外就不报；「江澈看着画外的X」不把江澈算画外', () => {
  const t = defs + 'Jiang Che stands on screen-left. Cheng Xiaotang stands off screen-right, never in frame. Shao Tingyue is off screen-left, never in frame.';
  assert.equal(offscreenPlacedInFrame(sb, t, refs, ['江澈', '程晓棠', '邵廷岳']).length, 0);
  assert.equal(offscreenPlacedInFrame('江澈看着在画外的邵廷岳', defs + 'Jiang Che stands on screen-left.', refs, ['江澈', '邵廷岳']).length, 0);
});
test('不衔接的镜写了「上一镜的近景 from before holds」要报', async () => {
  const { prevShotRefs } = await import('../lib/core/cut-type.js');
  assert.deepEqual(prevShotRefs('0-1s: the close-up of Shao Tingyue from before holds;'), ['from before holds']);
  assert.deepEqual(prevShotRefs('0-1s: the close-up of Shao Tingyue from before holds;', { isHead: true }), []);
});
test('「Guests at the other tables are adults in casual summer clothes; none of them wears …」算没写清背景人衣着', async () => {
  const { unlockedCrowdSentences } = await import('../lib/agent/prompt-write-mcp.js');
  const bad = 'Guests at the other tables are adults in casual summer clothes, blurred in the background, seated, still; none of them wears a white T-shirt, an orange T-shirt or a champagne satin dress.';
  assert.equal(unlockedCrowdSentences(bad).length, 1);
  const good = 'Guests at the other tables: a middle-aged man in a pale yellow polo shirt, a woman in a dark green blouse, an older man in a grey checked shirt, all blurred.';
  assert.equal(unlockedCrowdSentences(good).length, 0);
});
test('脸红：分镜没写不许写；写了也不许 throughout / 开场帧（12-13 19-26～29）', async () => {
  const { flushProblems } = await import('../lib/agent/prompt-write-mcp.js');
  const t = 'summary:\nXu Manning points at him. Throughout, her cheeks are flushed red throughout. She speaks.';
  assert.equal(flushProblems('许曼宁伸手指着江澈连声质问。', t).length, 1);
  assert.equal(flushProblems('许曼宁脸涨得通红。', 'summary:\nAt 7s a faint flush rises in her cheeks.').length, 0);
  assert.equal(flushProblems('许曼宁脸涨得通红。', t).length, 1);
  assert.equal(flushProblems('经理耳根一点点红上来。', 'summary:\nA flush creeps up his ears at 5s.').length, 0);
  assert.equal(flushProblems('', 'summary:\nNormal skin tone, no flush, no redness.').length, 0);
});
test('「carries straight on from the moment before」也算写了接上一镜（12-13 5-28）', async () => {
  const { prevShotRefs } = await import('../lib/core/cut-type.js');
  assert.ok(prevShotRefs('0-1s: the opening second carries straight on from the moment before;').length >= 1);
});
test('分镜里在画里开口的人，提示词人物名单没有他：报（12-13 22-13）；只出声的不报', async () => {
  const { speakerMissingFromCast } = await import('../lib/agent/prompt-write-mcp.js');
  const refs = [{ label: '方芸（…）' }, { label: '江澈（…）' }];
  const t = 'subject_definitions:\n__MINIMAX_H3_REF_1__ is Fang Yun, a woman\n__MINIMAX_H3_REF_2__ is Jiang Che, a man\n\nsummary:\nExactly 1 named person is visible in this shot: Jiang Che (__MINIMAX_H3_REF_2__).';
  const sb = '0-5s：方芸从另一边车门坐进来，隔着车厢看他。｜方芸：那就先睡几个好觉。';
  assert.deepEqual(speakerMissingFromCast(sb, '', t, refs, ['方芸', '江澈']).map((x) => x.zh), ['方芸']);
  assert.equal(speakerMissingFromCast('0-4s：门里传出方芸的声音，江澈侧耳听。｜方芸：两顿！', '', t, refs, ['方芸', '江澈']).length, 0);
});
