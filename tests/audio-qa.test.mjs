import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareAsr, expectedLines, parseSrtSegments } from '../lib/core/audio-qa.js';

const shots = [
  { idx: 1, dialogue: '江澈：原来我还该谢谢你。' },
  { idx: 2, dialogue: '许曼宁：你就是个穷鬼，一辈子都翻不了身！' },
  { idx: 3, dialogue: '系统：叮，交易完成。' },
];
const L = expectedLines(shots);

test('音轨核对：正常成片不报', () => {
  const segs = [{ start: 1, end: 3, text: '原来我还该谢谢你' }, { start: 4, end: 7, text: '你就是个穷鬼一辈子都翻不了身' }, { start: 8, end: 10, text: '叮交易完成' }];
  const r = compareAsr(segs, L);
  assert.equal(r.block, false, r.reasons.join('；'));
});
test('音轨核对：整段重复（EP19）拦', () => {
  const segs = [{ start: 1, end: 3, text: '原来我还该谢谢你' }, { start: 4, end: 7, text: '你就是个穷鬼一辈子都翻不了身' }, { start: 8, end: 10, text: '叮交易完成' },
    { start: 280, end: 282, text: '原来我还该谢谢你' }, { start: 283, end: 286, text: '你就是个穷鬼，一辈子都翻不了身' }];
  const r = compareAsr(segs, L);
  assert.equal(r.block, true); assert.equal(r.dup.length, 2);
});
test('音轨核对：系统音缺失（EP29）＋模型自带人声', () => {
  const segs = [{ start: 1, end: 3, text: '原来我还该谢谢你' }, { start: 4, end: 7, text: '你就是个穷鬼一辈子都翻不了身' }, { start: 20, end: 24, text: '干什么呢你们在这儿' }];
  const r = compareAsr(segs, L);
  assert.equal(r.missing.length, 1); assert.match(r.missing[0].text, /交易完成/);
  assert.ok(r.extraSec >= 3); assert.equal(r.block, true);
});
test('SRT 解析', () => {
  const s = parseSrtSegments('1\n00:00:01,000 --> 00:00:03,500\n原来\n\n2\n00:01:00,000 --> 00:01:02,000\n你好\n');
  assert.deepEqual(s.map((x) => [x.start, x.end, x.text]), [[1, 3.5, '原来'], [60, 62, '你好']]);
});

// 12-10 第4、9章误报回归
test('重复：别的台词已认领的识别段不拿来凑（第4章第1镜「我，我报的警」+「怎么回事儿」）', () => {
  const L4 = expectedLines([{ idx: 1, dialogue: '民警甲：谁报的警？怎么回事？\n许曼宁：我，我报的警！\n民警甲：怎么回事儿？', video_prompt: 'says <d>[Chinese] 谁报的警？怎么回事？</d> says <d>[Chinese] 我，我报的警！</d> says <d>[Chinese] 怎么回事儿？</d>' }, { idx: 2, dialogue: '许曼宁：他动手打人！' }]);
  const segs = [{ start: 0, end: 6.5, text: '谁报的警' }, { start: 6.5, end: 7.8, text: '怎么回事' }, { start: 7.8, end: 10.3, text: '我 我报的警' }, { start: 10.3, end: 13.9, text: '怎么回事' }, { start: 13.9, end: 19.2, text: '他动手打人' }];
  const r = compareAsr(segs, L4);
  assert.equal(r.dup.length, 0, r.reasons.join('；'));
});
test('两遍取交集：整集识别编出的重复/人声，分段复核没有 → 不拦；两遍都有 → 拦', async () => {
  const { runAudioQa, intersectQa } = await import('../lib/core/audio-qa.js');
  const sh = [{ idx: 28, chapter: 'c', status: 'done', dialogue: '江澈：三个人早就是一伙的……我还当这六百块，是请人替我说好话。' }];
  const full = [{ start: 234.6, end: 242.8, text: '三个人早就是一伙的' }, { start: 242.8, end: 249.6, text: '我还当这六百块是请人替我说好话' },
    { start: 249.6, end: 257.9, text: '三个人早就是一伙的' }, { start: 257.9, end: 261.6, text: '我还当这六百块是请人替我说好话' }, { start: 97, end: 115.2, text: 'sympath' }];
  const clean = (start) => (start <= 250 && start + 60 > 250 ? [{ start: 250 - start, end: 261.6 - start, text: '三个人早就是一伙的我还当这六百块是请人替我说好话' }] : []);
  const cfg = { delivery: { audioQa: 'block' } };
  const r = await runAudioQa({ projectId: 'x', chapterTitle: 'c', srcAbs: 'x.mp4', deps: { cfg, shots: sh, asr: async () => full, sliceAsr: async (s) => clean(s), durationSec: 300, dropSilent: async (_s, g) => g } });
  assert.equal(r.block, false, (r.reasons || []).join('；'));
  assert.ok(r.report.recheck && r.report.first_pass.reasons.length >= 1);
  const a = { missing: [], dup: [{ idx: 1, text: '甲', at: [1, 9] }], extra: [{ start: 10, end: 20, text: 'x' }] };
  const b = { missing: [], dup: [{ idx: 1, text: '甲', at: [1, 9] }], extra: [{ start: 15, end: 25, text: 'y' }] };
  const k = intersectQa(a, b);
  assert.equal(k.dup.length, 1); assert.equal(k.extraSec, 5); assert.equal(k.block, true);
});
test('分段识别：重叠区按中点只算一次、时间换成整片时间', async () => {
  const { chunkedAsr } = await import('../lib/core/audio-qa.js');
  const said = [{ t: 5, text: 'a' }, { t: 52, text: 'b' }, { t: 55, text: 'c' }, { t: 100, text: 'd' }];
  const segs = await chunkedAsr(110, async (s0, d) => said.filter((x) => x.t >= s0 && x.t + 1 <= s0 + d).map((x) => ({ start: x.t - s0, end: x.t - s0 + 1, text: x.text })));
  assert.deepEqual(segs.map((x) => x.text + '@' + x.start), ['a@5', 'b@52', 'c@55', 'd@100']);
});

test('多出的人声：whisper 已知幻听短语（优优独播剧场、字幕由…提供等）不算', () => {
  const L1 = expectedLines([{ idx: 1, dialogue: '江澈：原来我还该谢谢你。' }]);
  const r = compareAsr([{ start: 1, end: 3, text: '原来我还该谢谢你' }, { start: 300, end: 310, text: '优优独播剧场——YoYo Television Series Exclusive' }, { start: 320, end: 330, text: '请不吝点赞 订阅 转发 打赏支持明镜与点点栏目' }], L1);
  assert.equal(r.extra.length, 0); assert.equal(r.block, false);
});

test('交集计秒：重叠区间合并后再算（片尾 2 秒乱码被两边各切几段，不累加成 4 秒）', async () => {
  const { intersectQa } = await import('../lib/core/audio-qa.js');
  const a = { missing: [], dup: [], extra: [{ start: 328.7, end: 332, text: 'x' }] };
  const b = { missing: [], dup: [], extra: [{ start: 330, end: 332, text: 'y' }, { start: 330.1, end: 332, text: 'z' }] };
  const k = intersectQa(a, b);
  assert.equal(k.extraSec, 2); assert.equal(k.block, false);
});
