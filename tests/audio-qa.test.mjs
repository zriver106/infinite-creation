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
