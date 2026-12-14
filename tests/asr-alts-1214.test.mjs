import test from 'node:test';
import assert from 'node:assert/strict';
import { expectedLines, compareAsr } from '../lib/core/audio-qa.js';

const shot = {
  idx: 33,
  dialogue: ['交易系统', '当前可交易物品：黄金、祛病丸', '交易所需物品：面粉'].map((t) => '江澈（念）：' + t).join('\n'),
  video_prompt: '<d>[Chinese] 交易系统</d> … <d>[Chinese] 当前可交易物品：黄金、祛病丸</d> … <d>[Chinese] 交易所需物品：面粉</d>',
};

test('每句只认自己那句 <d>：一句念两遍不让别的句借到（12-14 29-33）', () => {
  const lines = expectedLines([shot]);
  assert.deepEqual(lines.map((l) => l.alts.length), [1, 1, 1]);
  const r = compareAsr([{ start: 0, end: 1, text: '交易系统' }, { start: 1, end: 2.7, text: '交易系统' }], lines);
  assert.equal(r.missing.length, 2); assert.equal(r.block, true);
});

test('<d> 句数对不上：只认和这句像的说法（谐音缩写「我cy」→「我去」照样认）', () => {
  const s = { idx: 1, dialogue: '江澈：我cy\n江澈：这也太多了吧', video_prompt: '<d>[Chinese] 我去</d>' };
  const [a, b] = expectedLines([s]);
  assert.deepEqual(a.alts, ['我去']); assert.deepEqual(b.alts, []);
});
