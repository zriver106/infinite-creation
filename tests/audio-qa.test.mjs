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

// 12-10 第2章：59.2–62.4s 跨第6镜尾（音效）和第7镜头（无台词镜）
const ch2 = (clipWords, over = {}) => {
  const asr = [{ start: 4, end: 8, text: '总得时间久了才看得出来嘛' }, { start: 10, end: 13.2, text: '成了新不是吧' }];
  const asked = [];
  return { asked, args: { projectId: 'x', chapterTitle: 'c', srcAbs: 'x.mp4', deps: {
    cfg: { delivery: { audioQa: 'block' } }, shots: [{ idx: 6, status: 'done', dialogue: '江澈：总得时间久了才看得出来嘛。' }, { idx: 7, status: 'done', dialogue: '' }],
    asr: async () => asr, sliceAsr: async () => asr, durationSec: 17, dropSilent: async (_s, g) => g,
    clips: [{ idx: 6, abs: 'a', duration: 12, lead: 1 }, { idx: 7, abs: 'b', duration: 6, lead: 0 }],
    clipAsr: async (r) => { asked.push(r.idx); return clipWords[r.idx] || []; }, ...over } } };
};
const line6 = { start: 5, end: 9, text: '总得时间久了才看得出来吗' };
test('分镜外人声：碰到的每一镜原片都没识别出人声 → 放行，记疑似音效', async () => {
  const { runAudioQa } = await import('../lib/core/audio-qa.js');
  const c = ch2({ 6: [{ start: 0, end: 0.8, text: '承接上一镜的话' }, line6] });
  const r = await runAudioQa(c.args);
  assert.deepEqual(c.asked, [6, 7]);
  assert.equal(r.block, false, r.reasons.join('；')); assert.equal(r.report.extraSec, 0);
  assert.match(r.report.sfx_suspect[0].note, /疑似音效/); assert.deepEqual(r.report.sfx_suspect[0].shots, [6, 7]);
});
test('分镜外人声：只要有一镜原片也听到（跨镜时在后一镜）→ 照旧拦，秒数不缩短', async () => {
  const { runAudioQa } = await import('../lib/core/audio-qa.js');
  const r = await runAudioQa(ch2({ 6: [line6], 7: [{ start: 0, end: 1.6, text: '崇射清不是吧' }] }).args);
  assert.equal(r.block, true); assert.equal(r.report.extraSec, 3.2); assert.match(r.reasons[0], /分镜外的人声 3\.2 秒/);
});
test('分镜外人声：单镜识别失败、时长对不上成片 → 不放行', async () => {
  const { runAudioQa } = await import('../lib/core/audio-qa.js');
  const a = await runAudioQa(ch2({}, { clipAsr: async () => { throw new Error('起不来'); } }).args); assert.equal(a.block, true);
  const b = await runAudioQa(ch2({}, { durationSec: 25 }).args); assert.equal(b.block, true); assert.match(b.report.extra_check_error, /对不上/);
});
test('分镜外人声单镜复核不动缺句、重复', async () => {
  const { verifyExtraByClips, clipTimeline } = await import('../lib/core/audio-qa.js');
  const cmp = { missing: [{ idx: 1, text: '甲' }], dup: [{ idx: 2, text: '乙', at: [1, 9] }], extra: [{ start: 1, end: 5, text: 'x' }], extraSec: 4, block: true, reasons: ['重复 1 句', '分镜外的人声 4.0 秒（）'] };
  const r = await verifyExtraByClips(cmp, clipTimeline([{ idx: 1, duration: 10 }]), async () => [], []);
  assert.deepEqual([r.missing, r.dup, r.reasons, r.block], [cmp.missing, cmp.dup, ['重复 1 句'], true]);
});

test('分镜外人声单镜复核：固定间隔重复的编造不算；第二个识别也听到才拦，起不来照旧拦', async () => {
  const { verifyExtraByClips, dropLoops } = await import('../lib/core/audio-qa.js');
  const loop = Array.from({ length: 6 }, (_, i) => ({ start: i * 2, end: i * 2 + 2, text: '我可以做的' }));
  assert.equal(dropLoops(loop).length, 0);
  assert.equal(dropLoops(loop.slice(0, 2)).length, 2, '只重复两次的可能是真喊');
  assert.equal(dropLoops([{ start: 0, text: '快走' }, { start: 1, text: '快走' }, { start: 3, text: '快走' }]).length, 3, '间隔不固定的留着');
  const cmp = { extra: [{ start: 0, end: 4, text: '我去找你啊' }], extraSec: 4, reasons: ['分镜外的人声 4.0 秒'], block: true, missing: [], dup: [] };
  const rows = [{ idx: 1, start: 0, end: 12, lead: 0 }]; const one = [{ start: 0, end: 4, text: '我去找你啊' }];
  const run = (clip, second) => verifyExtraByClips(cmp, rows, async () => clip, [], second ? { second } : {});
  assert.equal((await run(loop)).block, false);
  assert.equal((await run(one)).block, true);
  assert.equal((await run(one, async () => one)).block, true);
  const r = await run(one, async () => loop); assert.equal(r.block, false); assert.match(r.sfx_suspect[0].note, /只有一个识别/);
  assert.equal((await run(one, async () => { throw new Error('起不来'); })).block, true);
});

test('音轨核对：阿拉伯时间 10:00 与千分位金额 1,000,000.00元 等价匹配中文口语读法（fix-1227-e012-dialogue-gate）', () => {
  const ep15Shots = [
    { idx: 2, dialogue: '顾闻山（念）：到账 1,000,000.00元', video_prompt: 'Gu reads <d>[Chinese] 到账一百万</d>' },
    { idx: 15, dialogue: '江澈（打字）：周三 10:00 过户', video_prompt: 'Jiang types <d>[Chinese] 周三上午十点过户</d>' },
  ];
  const lines = expectedLines(ep15Shots);

  // 1) Whisper 识别出口语读法（含带「上午」与省略「元」）→ 零缺句、零分镜外人声
  const r1 = compareAsr([
    { start: 1, end: 3, text: '到账一百万' },
    { start: 5, end: 8, text: '周三上午十点过户' },
  ], lines);
  assert.equal(r1.block, false, r1.reasons.join('；'));
  assert.equal(r1.missing.length, 0);
  assert.equal(r1.extra.length, 0);

  // 2) Whisper 识别出「到账一百万元」+ 拆段的「周三上午」/「十点过户」→ 零误报
  const r2 = compareAsr([
    { start: 1, end: 3, text: '到账一百万元' },
    { start: 5, end: 6.5, text: '周三上午' },
    { start: 6.6, end: 8.5, text: '十点过户' },
  ], lines);
  assert.equal(r2.block, false, r2.reasons.join('；'));
  assert.equal(r2.missing.length, 0);
  assert.equal(r2.extra.length, 0);

  // 3) 即使无 video_prompt（纯比 dialogue 归一化），时间与千分位金额同样能匹配中文读法
  const noPromptLines = expectedLines([
    { idx: 2, dialogue: '顾闻山（念）：到账 1,000,000.00元' },
    { idx: 15, dialogue: '江澈（打字）：周三 10:00 过户' },
  ]);
  const r3 = compareAsr([
    { start: 1, end: 3, text: '到账一百万' },
    { start: 5, end: 8, text: '周三上午十点过户' },
  ], noPromptLines);
  assert.equal(r3.block, false, r3.reasons.join('；'));
  assert.equal(r3.missing.length, 0);
  assert.equal(r3.extra.length, 0);
});

test('分镜要求的笑声/拟声：EP23 #1「哈哈笑出声」+ ASR「哈哈哈哈」豁免不拦，无笑声描写或含实义词照常拦（fix-1228-audio-qa-laughter）', async () => {
  const { isPureVocalSfxText, shotAllowsVocalSfx, verifyExtraByClips } = await import('../lib/core/audio-qa.js');
  assert.equal(isPureVocalSfxText('哈哈哈哈'), true);
  assert.equal(isPureVocalSfxText('哈哈哈哈 / 哈哈哈哈'), true);
  assert.equal(isPureVocalSfxText('哈哈，嘿嘿！'), true);
  assert.equal(isPureVocalSfxText('哈哈你好啊'), false);
  assert.equal(isPureVocalSfxText('哈哈哈哈 / 你好'), false);
  assert.equal(isPureVocalSfxText('哼，别装了'), false);

  const laughShot = {
    idx: 1,
    visual: '周明远一拍自己大腿，哈哈笑出声；方芸抬手捂着嘴跟着笑。',
    sub_shots: '0-3s：周明远一拍自己大腿，哈哈笑出声；方芸抬手捂着嘴跟着笑。\n3-5s：直接切，笑声延续。',
    dialogue: '周明远：跟你聊天，舒坦。',
  };
  const quietShot = {
    idx: 1,
    visual: '车在夜路上平稳行驶，两人安静看着窗外。',
    sub_shots: '0-3s：车内安静行驶',
    dialogue: '周明远：跟你聊天，舒坦。',
  };
  assert.equal(shotAllowsVocalSfx(laughShot), true);
  assert.equal(shotAllowsVocalSfx(quietShot), false);

  const rows = [{ idx: 1, start: 0, end: 13, lead: 0 }];
  const cmpLaugh = {
    extra: [{ start: 0, end: 3, text: '哈哈哈哈 / 哈哈哈哈' }],
    extraSec: 3,
    reasons: ['分镜外的人声 3.0 秒（0s「哈哈哈哈 / 哈哈哈哈」）'],
    block: true,
    missing: [],
    dup: [],
  };
  // 1) 分镜写了笑声 + 全为纯笑声拟声词 → 豁免移入 sfx_suspect，不拦
  const okRes = await verifyExtraByClips(
    cmpLaugh,
    rows,
    async () => [{ start: 0, end: 3, text: '哈哈哈哈' }],
    [],
    { second: async () => [{ start: 0, end: 3, text: '哈哈哈哈哈哈哈哈' }], shots: [laughShot] },
  );
  assert.equal(okRes.block, false);
  assert.equal(okRes.extra.length, 0);
  assert.equal(okRes.extraSec, 0);
  assert.equal(okRes.sfx_suspect.length, 1);
  assert.match(okRes.sfx_suspect[0].note, /分镜要求的笑声/);

  // 2) 分镜没写笑声 → 照常拦截
  const blockNoScript = await verifyExtraByClips(
    cmpLaugh,
    rows,
    async () => [{ start: 0, end: 3, text: '哈哈哈哈' }],
    [],
    { second: async () => [{ start: 0, end: 3, text: '哈哈哈哈' }], shots: [quietShot] },
  );
  assert.equal(blockNoScript.block, true);
  assert.equal(blockNoScript.extraSec, 3);

  // 3) 分镜写了笑声，但 ASR 或单镜听出实义台词（如「哈哈你好啊」）→ 照常拦截
  const cmpRealWords = {
    ...cmpLaugh,
    extra: [{ start: 0, end: 3, text: '哈哈你好啊 / 哈哈你好啊' }],
    reasons: ['分镜外的人声 3.0 秒（0s「哈哈你好啊 / 哈哈你好啊」）'],
  };
  const blockReal1 = await verifyExtraByClips(
    cmpRealWords,
    rows,
    async () => [{ start: 0, end: 3, text: '哈哈你好啊' }],
    [],
    { second: async () => [{ start: 0, end: 3, text: '哈哈你好啊' }], shots: [laughShot] },
  );
  assert.equal(blockReal1.block, true);

  const blockReal2 = await verifyExtraByClips(
    cmpLaugh,
    rows,
    async () => [{ start: 0, end: 3, text: '哈哈你好啊' }],
    [],
    { second: async () => [{ start: 0, end: 3, text: '哈哈你好啊' }], shots: [laughShot] },
  );
  assert.equal(blockReal2.block, true);

  // 4) 单镜 compareAsr 模式同步豁免分镜要求的纯笑声、拦实义台词与无笑声分镜
  const lines = expectedLines([laughShot]);
  const singleOk = compareAsr([
    { start: 0, end: 3, text: '哈哈哈哈' },
    { start: 8, end: 11, text: '跟你聊天舒坦' },
  ], lines, { shot: laughShot });
  assert.equal(singleOk.block, false);
  assert.equal(singleOk.extra.length, 0);

  const singleBlockQuiet = compareAsr([
    { start: 0, end: 3, text: '哈哈哈哈' },
    { start: 8, end: 11, text: '跟你聊天舒坦' },
  ], lines, { shot: quietShot });
  assert.equal(singleBlockQuiet.block, true);

  const singleBlockWords = compareAsr([
    { start: 0, end: 3, text: '哈哈你好啊' },
    { start: 8, end: 11, text: '跟你聊天舒坦' },
  ], lines, { shot: laughShot });
  assert.equal(singleBlockWords.block, true);
});

test('Rule 20D：Whisper 0–30s 复读 initial_prompt 且 chapterClips 时长对不上时，兜底读取 .timeline.json 走无 prompt 切片复核放行', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { runAudioQa, detectPromptEchoSegments, timelineCandidatesFor } = await import('../lib/core/audio-qa.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-aqa-20d-'));
  try {
    const srcAbs = path.join(tmp, 'ep11_869700e8_1080p.mp4');
    const tlFile = path.join(tmp, 'ep11_869700e8.timeline.json');
    fs.writeFileSync(tlFile, JSON.stringify({
      chapter: '第11章',
      shots: [
        { idx: 1, shot_id: 's1', start: 0, end: 30 },
        { idx: 2, shot_id: 's2', start: 30, end: 40 },
      ],
    }));
    const cands = timelineCandidatesFor(srcAbs);
    assert.ok(cands.includes(tlFile), JSON.stringify(cands));

    const vocab = '销售经理、交车专员、赵景程、江澈、夏宁、罗倩。';
    const fullEcho = [
      { start: 0, end: 30, text: '销售经理、交车专员、赵景程、江澈、夏宁、罗倩。' },
      { start: 31, end: 38, text: '那我就先回去了' },
    ];
    assert.equal(detectPromptEchoSegments(fullEcho, vocab).length, 1);

    const seenPrompts = [];
    const sh = [
      { idx: 1, chapter: '第11章', status: 'done', dialogue: '销售经理：您好，欢迎来提车。' },
      { idx: 2, chapter: '第11章', status: 'done', dialogue: '江澈：那我就先回去了。' },
    ];
    const r = await runAudioQa({
      projectId: 'p11',
      chapterTitle: '第11章',
      srcAbs,
      deps: {
        cfg: { delivery: { audioQa: 'block' } },
        shots: sh,
        vocab,
        durationSec: 40,
        // 故意让单镜原片合计 45s != 成片 40s（模拟后续重选/重剪单镜），迫使走 .timeline.json 兜底
        clips: [
          { idx: 1, abs: 'old1.mp4', duration: 35, lead: 0 },
          { idx: 2, abs: 'old2.mp4', duration: 10, lead: 0 },
        ],
        asr: async () => fullEcho,
        sliceAsr: async (start, dur, opts = {}) => {
          seenPrompts.push(opts.prompt);
          // 模拟 chunkedAsr 整段复核（dur>=35s）仍漏掉第 1 镜，迫使进入缺句单镜切片 + .timeline.json 兜底
          if (dur >= 35) return [{ start: 31, end: 38, text: '那我就先回去了' }];
          if (opts.prompt === '') {
            if (start < 30) return [{ start: 2, end: 5, text: '您好欢迎来提车' }];
            return [{ start: 1, end: 4, text: '那我就先回去了' }];
          }
          // 若误带 vocab prompt，继续模拟复读
          return [{ start: 0, end: 30, text: vocab }];
        },
        dropSilent: async (_s, g) => g,
        toPinyin: null,
      },
    });
    assert.equal(r.block, false, JSON.stringify(r.reasons));
    assert.equal(r.report.timeline_fallback, tlFile);
    assert.equal(r.report.prompt_echo.length, 1);
    assert.ok(seenPrompts.length > 0 && seenPrompts.every((p) => p === ''), JSON.stringify(seenPrompts));
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
});


