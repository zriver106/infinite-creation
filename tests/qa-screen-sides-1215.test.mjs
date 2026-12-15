import test from 'node:test';
import assert from 'node:assert/strict';
import { screenSidesOf, qaPrompt } from '../lib/agent/clip-qa.js';

test('验收站位按提示词的画面左右判，分镜里的左右是人物自己的（12-15 1-26 三轮误判）', () => {
  const vp = 'Medium shot. The female colleague (__MINIMAX_H3_REF_3__) sits at screen-left behind the partition. Jiang Che talks. The male colleague sits at screen-right across the aisle.';
  const s = screenSidesOf(vp);
  assert.equal(s.length, 2); assert.ok(!/MINIMAX/.test(s.join('')));
  const p = qaPrompt({ visual: '左边隔着小过道男同事，右边女同事', screenSides: s });
  assert.match(p, /人物自己的左右/); assert.match(p, /female colleague sits at screen-left/);
  assert.ok(!/人物自己的左右/.test(qaPrompt({ visual: 'x' })), '提示词没写画面左右就不加');
});
