// Rule 19（EP13 串嘴/串音 + EP18 干张嘴/无声动嘴）：
//   19A: silentMouthOpenRisks（E-015）
//   19B: h3LipSyncTimingRisks 静默段吸气/喘气拦截（E-016）
//   19C: pitchWordsBeforeDialogue 扩展 lowers voice + 明亮声线防压低（E-014）
//   19D: speakerCutLipSwapRisks（H1-008）+ crossSpeakerLeadInWarning / leadInContext
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-rule19-'));
process.env.IC_DATA_DIR = TMP;

const {
  silentMouthOpenRisks,
  h3LipSyncTimingRisks,
  pitchWordsBeforeDialogue,
  speakerCutLipSwapRisks,
} = await import('../lib/core/prompt-lints.js');
const { crossSpeakerLeadInWarning, leadInContext } = await import('../lib/agent/lead-in-ctx.js');
const core = await import('../lib/core/index.js');

test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

test('Rule 19A (E-015): 无 <d> 镜与静音窗拦截张嘴/欲言又止，放行否定句与闭唇对照', () => {
  // EP18 #25 无 <d> 镜
  const ep18_25 = "Han Zixiao points with his mouth open but can't get a word out; his mouth hangs half open as if to retort, then he closes it and opens it again.";
  const h25 = silentMouthOpenRisks(ep18_25);
  assert.ok(h25.some((x) => /mouth hangs half open/i.test(x)), JSON.stringify(h25));
  assert.ok(h25.some((x) => /as if to retort/i.test(x)), JSON.stringify(h25));
  assert.ok(h25.some((x) => /opens it again/i.test(x)), JSON.stringify(h25));

  // EP18 #23 有 <d> 镜但静音窗内出现 lips part halfway
  const ep18_23 = [
    '[Shot 1] 0-3s: Silence: nobody speaks; her lips part halfway, then she presses them shut without a sound.',
    '[Shot 2] 3-8s: Han Zixiao (S1), annoyed, in his usual voice, says <d>[Chinese] 别插嘴。</d>',
  ].join('\n');
  assert.deepEqual(silentMouthOpenRisks(ep18_23), ['lips part halfway']);

  // 同行 </d> 后的静音窗也能抓到
  const inline = '0-4s: He (S1) says <d>[Chinese] 好。</d> 4-6s: no dialogue; her lips part slightly.';
  assert.deepEqual(silentMouthOpenRisks(inline), ['lips part slightly']);

  // 否定句与 EP18 #18 闭唇黄金正例放行
  assert.deepEqual(silentMouthOpenRisks('She bites lower lip tightly, jaw clenched, lips pressed tightly shut; he never opens his mouth again and is not trying to speak.'), []);
});

test('Rule 19B (E-016): 对白镜静默/邻近窗口拦截吸气喘气，放行裤子 pants 与自然呼吸', () => {
  const ep18_15_16 = [
    '1-2s: still silence; nobody speaks; he draws a slow breath through his nose, lips closed.',
    '2-5s: He (S1), angry, fast, in his usual voice, says <d>[Chinese] 你说什么？</d> 4.5-5s: no dialogue; he huffs once, lips closed.',
    '13-14s: silence: nobody speaks; he holds both hands open, breathing hard through his nose.',
  ].join('\n');
  const hits = h3LipSyncTimingRisks(ep18_15_16, { duration: 14 });
  const e16 = hits.find((x) => x.startsWith('E-016：'));
  assert.ok(e16, JSON.stringify(hits));
  assert.match(e16, /draws a slow breath/);
  assert.match(e16, /huffs/);
  assert.match(e16, /breathing hard/);

  // 裤子 pants、natural breathing、否定句放行
  const ok = [
    '0-3s: He stands in dark navy pants and cargo pants, still breathing naturally without gasping.',
    '3-6s: He (S1), calm, in his usual voice, says <d>[Chinese] 好的。</d>',
  ].join('\n');
  assert.equal(h3LipSyncTimingRisks(ok, { duration: 6 }).filter((x) => x.startsWith('E-016：')).length, 0);
});

test('Rule 19C (E-014): 拦截 lowers voice / voice drops 与明亮声线 hushed/softer/subdued/sheepish trailing off', () => {
  const ep13_24 = [
    'He lowers his voice to share the owner background.',
    'Xiao Meng (S1), calm, in his usual voice, says <d>[Chinese] 业主急售。</d>',
  ].join('\n');
  assert.ok(pitchWordsBeforeDialogue(ep13_24).includes('lowers his voice'));
  assert.ok(pitchWordsBeforeDialogue('He speaks with a lowered voice; voice drops. A (S1) says <d>[Chinese] 嗯。</d>').includes('lowered voice'));
  assert.ok(pitchWordsBeforeDialogue('His voice drops. A (S1) says <d>[Chinese] 嗯。</d>').includes('voice drops'));

  const brightVoices = [{ speaker: '小孟', voice_desc: '青年男性，嗓音明亮清脆、中高音，热情外放' }];
  const namesEn = { 小孟: 'Xiao Meng' };
  assert.ok(pitchWordsBeforeDialogue('Xiao Meng (S1), hushed and polite, in his usual voice, says <d>[Chinese] 您稍等。</d>', { speakerVoices: brightVoices, namesEn }).some((x) => /hushed/.test(x)));
  assert.ok(pitchWordsBeforeDialogue('Xiao Meng (S1), sheepish, trailing off, in his usual voice, says <d>[Chinese] 没拿钥匙。</d>', { speakerVoices: brightVoices, namesEn }).some((x) => /sheepish, trailing off/.test(x)));

  // overall_soundscape 里的 hushed 与普通声线、sheepish grimace 不误伤
  const ok = [
    '0-3s: His eyes squeeze in a sheepish grimace. Xiao Meng (S1), polite, in his usual voice, says <d>[Chinese] 您好。</d>',
    'overall_soundscape: the hushed banquet hall.',
  ].join('\n');
  assert.deepEqual(pitchWordsBeforeDialogue(ok, { speakerVoices: brightVoices, namesEn }), []);
  assert.deepEqual(pitchWordsBeforeDialogue('She (S1), hushed, in her usual voice, says <d>[Chinese] 小声点。</d>', { speakerVoices: [{ speaker: '林', voice_desc: '低沉稳重' }] }), []);
});

test('Rule 19D (H1-008): 单说话人先切非说话人单人拦截、双说话人长镜 >=4 子镜拦截与跨说话人承接告警', () => {
  // EP13 #16 模式：仅小孟开口，但 [Shot 1] 只拍江澈
  const ep13_16 = [
    '[Shot 1] 0-2s: Camera fixed. Only one person in the frame: Jiang Che in the driver seat.',
    '[Shot 2] 2-10s: Hard cut. Only Xiao Meng is in frame. Xiao Meng (S1), warm, in his usual voice, says <d>[Chinese] 这片是学村。</d>',
  ].join('\n');
  const h16 = speakerCutLipSwapRisks(ep13_16, { dialogue: '小孟：这片是学村。', duration: 10, namesEn: { 小孟: 'Xiao Meng', 江澈: 'Jiang Che' } });
  assert.ok(h16.some((x) => /单说话人镜.*Jiang Che/.test(x)), JSON.stringify(h16));

  // 小写词（only part of the / only water）不误伤；[Shot 1] 已是说话人不误伤
  const okSolo = [
    '[Shot 1] 0-2s: Only part of the desk shows; only water sits on the tray. Only Xiao Meng is in frame.',
    '[Shot 2] 2-6s: Xiao Meng (S1), warm, in his usual voice, says <d>[Chinese] 这片是学村。</d>',
  ].join('\n');
  assert.deepEqual(speakerCutLipSwapRisks(okSolo, { dialogue: '小孟：这片是学村。', duration: 6, namesEn: { 小孟: 'Xiao Meng' } }), []);

  // 双说话人 >=10s 且 4 个 [Shot N] 拦截；2 个 [Shot N] 放行（哪怕 retention_analysis 提及）
  const multi4 = [
    '[Shot 1] 0-2s: Wide walk.',
    '[Shot 2] 2-5s: A (S1), calm, in his usual voice, says <d>[Chinese] 你好。</d>',
    '[Shot 3] 5-8s: B (S2), calm, in his usual voice, says <d>[Chinese] 欢迎。</d>',
    '[Shot 4] 8-12s: Reaction.',
  ].join('\n');
  assert.ok(speakerCutLipSwapRisks(multi4, { dialogue: '甲：你好。\n乙：欢迎。', duration: 12 }).some((x) => /内部塞了 4 个 \[Shot\]/.test(x)));
  const multi2 = [
    'retention_analysis: __MINIMAX_H3_REF_1__ (appears in [Shot 1])',
    '[Shot 1] 0-5s: A (S1), calm, in his usual voice, says <d>[Chinese] 你好。</d>',
    '[Shot 2] 5-12s: B (S2), calm, in his usual voice, says <d>[Chinese] 欢迎。</d>',
  ].join('\n');
  assert.deepEqual(speakerCutLipSwapRisks(multi2, { dialogue: '甲：你好。\n乙：欢迎。', duration: 12 }), []);

  // crossSpeakerLeadInWarning 与 leadInContext
  assert.match(crossSpeakerLeadInWarning({ dialogue: '小孟：你好。' }, { dialogue: '江澈：嗯。' }), /跨说话人承接/);
  assert.equal(crossSpeakerLeadInWarning({ dialogue: '小孟（画外）：你好。' }, { dialogue: '小孟：等等。' }), '');
  const p = core.Projects.create({ name: 'r19-leadin' });
  const sc = core.withWriteContext('t', () => core.Assets.create(p.id, { category: 'scene', name: '车内' }));
  const s1 = core.Shots.create(p.id, { chapter: '第13章', idx: 1, scene_ids: [sc.id], dialogue: '江澈：好。', duration: 5 });
  const s2 = core.Shots.create(p.id, { chapter: '第13章', idx: 2, scene_ids: [sc.id], dialogue: '小孟：走吧。', duration: 5 });
  core.Shots.setCutIn(s2.id, { state: 'head', reason: '连续' });
  const ctxOn = leadInContext(p.id, core.Shots.get(s2.id), { narrative: [core.Shots.get(s1.id), core.Shots.get(s2.id)], assets: [sc] });
  assert.equal(ctxOn.decision.on, true);
  assert.ok(ctxOn.risk_warnings.some((x) => /跨说话人承接/.test(x)));
  const s3 = core.Shots.create(p.id, { chapter: '第13章', idx: 3, scene_ids: [sc.id], dialogue: '江澈：停。', duration: 5 });
  core.Shots.setCutIn(s3.id, { state: 'none', reason: '硬切' });
  const ctxOff = leadInContext(p.id, core.Shots.get(s3.id), { narrative: [core.Shots.get(s2.id), core.Shots.get(s3.id)], assets: [sc] });
  assert.equal(ctxOff.decision.on, false);
  assert.deepEqual(ctxOff.risk_warnings, []);
});
