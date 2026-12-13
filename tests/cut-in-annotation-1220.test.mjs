// 12-12 20-23：画面以「【表现】谐音｜配音替换：…。直接切。」开头，没认出是切镜，接了上一镜（韩子骁近景）的尾帧当首帧。
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { cutsIn } = await import('../lib/core/cut-type.js');
const { chainDecision } = await import('../lib/agent/continuity.js');

test('开头标注带整句说明，后面直接切：算切镜', () => {
  assert.equal(cutsIn({ visual: '【表现】谐音｜配音替换：「卧c」读作「我去」。直接切。同学丙盯着画面左。' }), true);
  assert.equal(cutsIn({ visual: '【表现】特效 直接切。江澈低头看卡。' }), true);
  assert.equal(cutsIn({ visual: '【表现】特效 江澈低头看卡。直接切到他。' }), false);
  assert.equal(cutsIn({ visual: '【表现】心声 江澈看着卡，心里一动。' }), false);
  const prev = { chapter: '第20章', idx: 22, segment_no: 9, visual: 'x' };
  const shot = { chapter: '第20章', idx: 23, segment_no: 9, visual: '【表现】谐音｜配音替换：「卧c」读作「我去」。直接切。同学丙盯着画面左。' };
  assert.equal(chainDecision(shot, prev).on, false);
});
