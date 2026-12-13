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
