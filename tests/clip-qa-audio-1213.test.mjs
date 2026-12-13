import { test } from 'node:test';
import assert from 'node:assert/strict';
const C = await import('../lib/agent/clip-qa.js');

test('声音类审片意见改由听写核对判，不再看图判（12-13 26-33）', async () => {
  assert.ok(C.isSoundNote('6:25–6:30 多出来一句英文人声'));
  assert.ok(C.isSoundNote('台词重复念了两遍'));
  assert.ok(!C.isSoundNote('两人左右互换，跳轴'));
  const shot = { idx: 33, dialogue: '江澈：你先回去吧。', video_prompt: '' };
  const clean = await C.audioItem('x.mp4', shot, ['多出来一句英文人声'], { asr: async () => [{ start: 1, end: 2.5, text: '你先回去吧' }] });
  assert.equal(clean.ok, true);
  const eng = await C.audioItem('x.mp4', shot, ['多出来一句英文人声'], { asr: async () => [{ start: 1, end: 2.5, text: '你先回去吧' }, { start: 5, end: 6, text: 'okay let us go' }] });
  assert.equal(eng.ok, false); assert.match(eng.note, /英文人声/);
});

test('审片意见去掉整集时间码，按整条片判（12-13 17-23）', () => {
  assert.equal(C.stripEpisodeTc('（4:20–4:24）江澈说话时嘴没动'), '江澈说话时嘴没动');
  assert.equal(C.stripEpisodeTc('(0:54-5:39)背景白T'), '背景白T');
  assert.equal(C.stripEpisodeTc('（4:28.5–4:30）口型'), '口型');
  assert.equal(C.stripEpisodeTc('第 3 秒左右互换'), '第 3 秒左右互换');
});

test('兜底不选听写没过的候选：缺台词和硬伤一样排除；全被排除就不选（总导 12-13 22-7）', async () => {
  const { rankCandidates } = await import('../lib/agent/review-fix.js');
  const qa = (bad) => ({ items: [{ key: 'blocking', ok: true }, ...bad.map((k) => ({ key: k, ok: false }))] });
  const r = rankCandidates([
    { id: 'miss', idx: 4, qa: qa(['audio']) },
    { id: 'dup', idx: 2, qa: qa(['blocking', 'duplicates']) },
  ]);
  assert.deepEqual(r.map((x) => x.c.id), ['dup'], '少问题的那条缺台词，也不能选');
  assert.deepEqual(rankCandidates([{ id: 'miss', idx: 4, qa: qa(['audio']) }]), []);
});

test('有台词的镜，没有声音类意见也听写：缺一句就不过（总导 12-13 22-7「子骁，走吧。」）', async () => {
  const shot = { idx: 7, dialogue: '韩子骁：你——\n许曼宁（拉住他）：子骁，走吧。', video_prompt: '' };
  const miss = await C.audioItem('x.mp4', shot, [], { asr: async () => [{ start: 1, end: 2, text: '你' }] });
  assert.equal(miss.ok, false); assert.match(miss.note, /子骁/);
  const ok = await C.audioItem('x.mp4', shot, [], { asr: async () => [{ start: 1, end: 2, text: '你' }, { start: 4, end: 6, text: '子骁，走吧' }] });
  assert.equal(ok.ok, true);
});
