import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDialogueInD } from '../lib/core/dialogue-d-gate.js';
import { compareAsr, spokenSpeakerNames, normLine } from '../lib/core/audio-qa.js';

test('<d> 开头写了说话人名和冒号：拒存', () => {
  const g = checkDialogueInD('江澈：这帮人……一个没变。', 'He says <d>[Chinese] 江澈：这帮人……一个没变。</d>');
  assert.ok(g.errors.some((e) => e.code === 'DIALOGUE_SPEAKER_IN_D'));
});
test('<d> 只放原话：不报；台词里正常叫名字也不报', () => {
  assert.ok(!checkDialogueInD('江澈：这帮人……一个没变。', 'He says <d>[Chinese] 这帮人……一个没变。</d>').errors.length);
  assert.ok(!checkDialogueInD('小孟：江澈，你来了。', 'says <d>[Chinese] 江澈，你来了。</d>').errors.length);
});
test('识别里多出说话人名：列出并拦；台词本来就叫名字的不算', () => {
  const lines = [{ idx: 1, speaker: '顾闻山', text: '不是不还，我今天就在处理。', n: normLine('不是不还，我今天就在处理。') },
    { idx: 2, speaker: '小孟', text: '核过了，我这就转。', n: normLine('核过了，我这就转。') },
    { idx: 3, speaker: '江澈', text: '小孟，辛苦。', n: normLine('小孟，辛苦。') }];
  const segs = [{ start: 1, end: 3, text: '顾闻山不是不还我今天就在处理' }, { start: 5, end: 7, text: '小孟核过了我这就转' }, { start: 8, end: 9, text: '小孟辛苦' }];
  const named = spokenSpeakerNames(segs.map((s) => ({ ...s, n: normLine(s.text) })), lines);
  assert.deepEqual(named.map((x) => x.name), ['顾闻山', '小孟']);
  const r = compareAsr(segs, lines);
  assert.equal(r.block, true);
  assert.match(r.reasons.join(''), /说话人名字被念出来 2 处/);
});
