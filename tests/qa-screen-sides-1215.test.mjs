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

test('景别：分镜写近景或「只取某某」、成片是全景，站位判不过；差一级不算（12-15 第 1 章第 2 镜）', async () => {
  const QA = await import('../lib/agent/clip-qa.js');
  const t = QA.qaPrompt({ visual: '近景，只取男同事胸口以上', subShots: '6-7s：近景，只取男同事胸口以上' });
  assert.match(t, /景别差一级/);
  assert.match(t, /只取某某（胸口以上）」，成片那一段却是中景以上/);
  assert.match(t, /不能当成「拉开的过渡」判过/);
  assert.match(t, /「只取某人」或某人在画外/);
  assert.match(t, /离这一段起止不到 1 秒的抽帧可能还是上一段，不拿它判景别/);
});
