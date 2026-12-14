import test from 'node:test';
import assert from 'node:assert/strict';
import { dropVocabEcho, expectedLines } from '../lib/core/audio-qa.js';
import { audioItem } from '../lib/agent/clip-qa.js';

const V = '洗筋伐髓丹、唐知夏、江澈、系统。';
test('名词表回声：全是名词表里的词的段去掉；和台词一模一样的、混着别的字的留下', () => {
  const lines = expectedLines([{ idx: 1, dialogue: '甲：江澈！\n乙：对，唐知夏。' }]);
  const segs = [{ text: '江澈、系统。' }, { text: '江澈！' }, { text: '对,唐知夏。' }, { text: '唐知夏' }, { text: '去找江澈吧' }];
  assert.deepEqual(dropVocabEcho(segs, V, lines).map((x) => x.text), ['江澈！', '对,唐知夏。', '去找江澈吧']);
  assert.equal(dropVocabEcho(segs, '', lines).length, 5);
});

test('单条候选听写：先不带名词表听，听齐了不再带；带名词表吐回声的不算多出来的人声', async () => {
  const shot = { idx: 2, dialogue: '江澈：车是我的。你问过我没有？' };
  const calls = [];
  const asr = async (_abs, prompt) => { calls.push(prompt); return prompt ? [{ start: 0, end: 7, text: '江澈、系统。' }] : [{ start: 0.5, end: 3, text: '车是我的,你问过我没有?' }]; };
  const r = await audioItem('x.mp4', shot, [], { asr, vocab: V, duration: 7 });
  assert.equal(r.ok, true); assert.deepEqual(calls, ['']);
  const asr2 = async (_abs, prompt) => { calls.push(prompt); return prompt ? [{ start: 0, end: 1, text: '江澈、系统。' }, { start: 1, end: 3, text: '车是我的,你问过我没有?' }] : [{ start: 1, end: 3, text: '车是我滴' }]; };
  const r2 = await audioItem('x.mp4', shot, [], { asr: asr2, vocab: V, duration: 7 });
  assert.equal(r2.ok, true, r2.note);
});
