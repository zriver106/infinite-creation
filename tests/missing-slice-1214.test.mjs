import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyMissingBySlices, expectedLines, clipTimeline } from '../lib/core/audio-qa.js';

const shots = [{ idx: 1, dialogue: '甲：你好啊朋友。' }, { idx: 2, dialogue: '系统：叮——检测到宿主累计完成十次交易，' }, { idx: 3, dialogue: '甲：对，唐知夏。' }];
const lines = expectedLines(shots);
const rows = clipTimeline([{ idx: 1, duration: 5 }, { idx: 2, duration: 6, lead: 1 }, { idx: 3, duration: 4 }]);
const missing = [{ idx: 2, speaker: '系统', text: '叮——检测到宿主累计完成十次交易，' }, { idx: 3, speaker: '甲', text: '对，唐知夏。' }];
const base = { missing, reasons: ['听不到的台词 2 句（…）', '分镜外的人声 3.0 秒（…）'], block: true };

test('整集漏识别的句子，截这一镜单独识别听到了就不算缺；同音字听错的照旧缺', async () => {
  const calls = [];
  const slice = async (st, dur) => { calls.push([st, dur]); return st < 8 ? [{ start: 0.6, end: 4, text: '盯测到宿主累计完成10次交易' }] : [{ start: 0.6, end: 2, text: '对 唐之下' }]; };
  const r = await verifyMissingBySlices(base, rows, slice, lines);
  assert.deepEqual(r.missing.map((m) => m.idx), [3]);
  assert.equal(r.missing_heard[0].idx, 2);
  assert.ok(r.reasons.some((x) => x.startsWith('听不到的台词 1 句')));
  assert.ok(r.reasons.some((x) => x.startsWith('分镜外的人声')));
  assert.equal(r.block, true);
  assert.deepEqual(calls[0], [4.5, 6]);   // 第 2 镜 5–10 秒（剪掉 1 秒承接），前后各留 0.5 秒
});

test('都听到了：不再拦（别的原因也没有时）', async () => {
  const r = await verifyMissingBySlices({ missing: [missing[0]], reasons: ['听不到的台词 1 句（…）'], block: true }, rows, async () => [{ start: 0, end: 3, text: '叮 检测到宿主累计完成十次交易' }], lines);
  assert.equal(r.block, false); assert.deepEqual(r.reasons, []);
});

test('识别失败、对不上镜、只听到编出来的片尾语：照旧算缺', async () => {
  const r1 = await verifyMissingBySlices(base, rows, async () => { throw new Error('asr down'); }, lines);
  assert.equal(r1.missing.length, 2);
  const r2 = await verifyMissingBySlices(base, [], async () => [], lines);
  assert.equal(r2.missing.length, 2);
  const r3 = await verifyMissingBySlices({ ...base, missing: [missing[0]] }, rows, async () => [{ start: 0, end: 3, text: '请不吝点赞 订阅 转发' }], lines);
  assert.equal(r3.missing.length, 1);
});

test('没听到的也记下复核听写（missing_slice），方便查为什么没解开', async () => {
  const r = await verifyMissingBySlices({ ...base, missing: [missing[1]] }, rows, async () => [{ start: 0.6, end: 2, text: '对 唐之下' }], lines);
  assert.equal(r.missing.length, 1);
  assert.deepEqual(r.missing_slice, [{ idx: 3, text: '对，唐知夏。', try: 0, asr: '对 唐之下', heard: false }]);
});

test('同音算一致：字对不上、拼音对上的算听到（via=pinyin）；拼音也对不上照样缺；拿不到拼音只按字比', async () => {
  const PY = { 对: 'dui', 唐: 'tang', 知: 'zhi', 之: 'zhi', 夏: 'xia', 下: 'xia', 走: 'zou', 吧: 'ba' };
  const toPinyin = async (texts) => texts.map((t) => [...t].map((c) => PY[c] || c));
  const ok = await verifyMissingBySlices({ ...base, missing: [missing[1]] }, rows, async () => [{ start: 0.6, end: 2, text: '对 唐之下' }], lines, { toPinyin });
  assert.equal(ok.missing.length, 0); assert.equal(ok.missing_heard.at(-1).via, 'pinyin');
  const no = await verifyMissingBySlices({ ...base, missing: [missing[1]] }, rows, async () => [{ start: 0.6, end: 2, text: '走吧走吧' }], lines, { toPinyin });
  assert.equal(no.missing.length, 1);
  const off = await verifyMissingBySlices({ ...base, missing: [missing[1]] }, rows, async () => [{ start: 0.6, end: 2, text: '对 唐之下' }], lines, { toPinyin: async () => null });
  assert.equal(off.missing.length, 1);
});

test('几种听法依次试：第一种没听到、第二种听到就算听到', async () => {
  const r = await verifyMissingBySlices({ ...base, missing: [missing[1]] }, rows, [async () => [{ start: 0.6, end: 2, text: '请不吝点赞 订阅 转发' }], async () => [{ start: 0.6, end: 2, text: '对，唐知夏' }]], lines);
  assert.equal(r.missing.length, 0); assert.deepEqual(r.missing_slice.map((x) => [x.try, x.heard]), [[0, false], [1, true]]);
});
