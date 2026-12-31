// 11-28 跟进2 报第 10 镜被 DIALOGUE_NOT_IN_D 拒：谐音句 dialogue 写显示字「我cy！」，<d> 按规范写配音「我去！」，
// 台词门以前不读 visual 里的「配音替换：「X」读作「Y」」，规范写法也一律拒。现在按替换关系先换再比。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDialogueInD, parseVoiceSubs, applyVoiceSubs, shotVoiceText, assertDialogueInD, checkAdjacentDialogueDuplicates, findAdjacentDialogueDuplicates } from '../lib/core/dialogue-d-gate.js';
import { validateShotContent } from '../lib/core/shot-write.js';

const DLG = '江澈（OS）：我cy！这车……\n江澈：走吧。';
const PR = 'close-up <d>[Chinese] 我去！这车……</d> then <d>[Chinese] 走吧。</d>';
const STD = '【表现】L1｜谐音｜配音替换：「我cy！」读作「我去！」\n江澈愣住';
const codes = (r) => r.errors.map((e) => e.code);

test('解析替换关系：标准标签和【配音】变体都认；没有「配音」二字的行不认', () => {
  assert.deepEqual(parseVoiceSubs(STD), [{ from: '我cy！', to: '我去！' }]);
  assert.deepEqual(parseVoiceSubs('【配音】江澈心声「我cy」读作「我去」'), [{ from: '我cy', to: '我去' }]);
  assert.deepEqual(parseVoiceSubs('他把「甲」读作「乙」'), []);
  assert.equal(applyVoiceSubs('我cy！这车……', [{ from: '我cy', to: '我去' }]), '我去！这车……');
});

test('台词门：按 visual 的替换关系比；没写替换关系按内置缩写对照比（12-11 台词栏改写实念字，旧镜兼容）；<d> 里念显示字也拒', () => {
  assert.deepEqual(codes(checkDialogueInD(DLG, PR)), []);
  assert.deepEqual(codes(checkDialogueInD(DLG, PR.replace('我去', '我cy'))), ['DIALOGUE_NOT_IN_D']);
  assert.deepEqual(codes(checkDialogueInD('江澈：哈喽啊！', 'x <d>[Chinese] 你好啊！</d>')), ['DIALOGUE_NOT_IN_D']);
  assert.deepEqual(codes(checkDialogueInD(DLG, PR, STD)), []);
  assert.deepEqual(codes(checkDialogueInD(DLG, PR, '【配音】江澈心声「我cy」读作「我去」')), []);
  assert.deepEqual(codes(checkDialogueInD(DLG, PR.replace('我去', '我cy'), STD)), ['DIALOGUE_NOT_IN_D']);
});

test('各入口都把 visual / sub_shots 带给台词门：渲染前硬拦、写分镜', () => {
  assert.equal(shotVoiceText({ visual: 'a', sub_shots: [{ t: 'b' }] }), 'a\n[{"t":"b"}]');
  assert.doesNotThrow(() => assertDialogueInD({ idx: 10, dialogue: DLG, visual: STD }, PR));
  assert.doesNotThrow(() => assertDialogueInD({ idx: 10, dialogue: DLG, visual: 'x', sub_shots: JSON.stringify([{ visual: STD }]) }, PR));
  assert.doesNotThrow(() => assertDialogueInD({ idx: 10, dialogue: DLG, visual: 'x' }, PR));   // 内置对照兼容
  assert.throws(() => assertDialogueInD({ idx: 10, dialogue: DLG, visual: 'x' }, PR.replace('我去', '我cy')), /DIALOGUE_NOT_IN_D/);
  const ok = validateShotContent({ video_prompt: PR }, { dialogue: DLG, visual: STD, duration: 8 });
  assert.ok(!ok.some((e) => /DIALOGUE_NOT_IN_D/.test(e)), JSON.stringify(ok));   // 返回的是错误数组
  const bad = validateShotContent({ video_prompt: PR.replace('我去', '我cy') }, { dialogue: DLG, visual: 'x', duration: 8 });
  assert.ok(bad.some((e) => /DIALOGUE_NOT_IN_D/.test(e)));
});

test('Rule 13: 重复多余 <d>（EP26 #34 / EP9 #10）报 DIALOGUE_D_DUPLICATE；dialogue 本身重复两次则放行', () => {
  const dup = checkDialogueInD('江澈：嗯，还没呢。', 'a <d>[Chinese] 嗯，还没呢。</d> b <d>[Chinese] 嗯，还没呢。</d>');
  assert.deepEqual(codes(dup), ['DIALOGUE_D_DUPLICATE']);
  assert.match(dup.errors[0].msg, /重复的多余 <d>/);

  const okRepeat = checkDialogueInD('甲：好。\n乙：好。', 'a <d>[Chinese] 好。</d> b <d>[Chinese] 好。</d>');
  assert.deepEqual(codes(okRepeat), []);

  const okSplit = checkDialogueInD('江澈：今天风真大，我们进去坐吧。', 'a <d>[Chinese] 今天风真大，</d> b <d>[Chinese] 我们进去坐吧。</d>');
  assert.deepEqual(codes(okSplit), []);
});

test('Rule 15B: 相邻跨镜台词子句重复检测（EP26 #33/#34 院门锁换了没有）', () => {
  const s33 = { id: 'a', chapter: '第26章', idx: 33, dialogue: '江澈母亲：哎哟，这么大的冰箱……\n江澈父亲：窗户漏不漏水？院门锁换了没有？' };
  const s34 = { id: 'b', chapter: '第26章', idx: 34, dialogue: '江澈：还没呢。\n江澈父亲：窗户密不密？院门锁换了没有？\n江澈：爸，我刚进门啊。' };
  const hits = checkAdjacentDialogueDuplicates(s33, s34);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].speaker, '江澈父亲');
  assert.equal(hits[0].clause, '院门锁换了没有');

  // 不同说话人不误报；短于 6 字不误报；ui_insert 与作废镜跳过
  const diffSpk = { ...s34, dialogue: '江澈母亲：院门锁换了没有？' };
  assert.deepEqual(checkAdjacentDialogueDuplicates(s33, diffSpk), []);
  assert.deepEqual(checkAdjacentDialogueDuplicates({ idx: 1, dialogue: '甲：知道了。' }, { idx: 2, dialogue: '甲：知道了。' }), []);
  const all = findAdjacentDialogueDuplicates([s33, { id: 'ins', chapter: '第26章', idx: 33.5, mode: 'ui_insert', dialogue: '系统：提示' }, s34]);
  assert.equal(all.length, 1);
});

test('Rule 17B: <d> 连续气口免标点停顿直过 DIALOGUE_NOT_IN_D；漏字仍拦截', () => {
  assert.deepEqual(codes(checkDialogueInD('江澈：等一下，你先别走？', 'a <d>[Chinese] 等一下你先别走</d>')), []);
  assert.deepEqual(codes(checkDialogueInD('江澈：行。我马上办。', 'a <d>[Chinese] 行我马上办</d>')), []);
  assert.deepEqual(codes(checkDialogueInD('江澈：等一下，你先别走？', 'a <d>[Chinese] 等一下</d>')), ['DIALOGUE_NOT_IN_D']);
});
