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

test('自动承接：上一镜最后一拍的主语本镜没绑，不接；只是提到的人不算', async () => {
  const names = { a: '韩子骁·同学聚会装', b: '同学丙', c: '江澈' };
  const nameOf = (id) => names[id];
  const prev = { chapter: '第20章', idx: 22, segment_no: 0, scene_name: '【第2场｜入夜｜大堂】', character_ids: ['a', 'c'], visual: '江澈低头看卡。 直接切。韩子骁抬着的下巴僵在半空。' };
  const shot = { chapter: '第20章', idx: 23, segment_no: 0, scene_name: '【第2场｜入夜｜大堂】', character_ids: ['b', 'c'], visual: '同学丙盯着画面左。' };
  const d = chainDecision(shot, prev, { nameOf });
  assert.equal(d.on, false); assert.match(d.why, /韩子骁/);
  const prev2 = { ...prev, visual: '江澈看了韩子骁一眼。' };
  const { tailStrangers } = await import('../lib/agent/continuity.js');
  assert.deepEqual(tailStrangers(shot, prev2, nameOf), []);
});

test('衔接状态标了无需衔接：同分镜连续子镜头也不自动接', () => {
  const prev = { chapter: '第20章', idx: 22, segment_no: 9, scene_name: '【第2场】', visual: 'x' };
  const shot = { chapter: '第20章', idx: 23, segment_no: 9, scene_name: '【第2场】', visual: '同学丙盯着画面左。', cut_in: JSON.stringify({ state: 'none', reason: '手动不承接' }) };
  assert.equal(chainDecision(shot, prev, { nameOf: () => '' }).on, false);
  assert.equal(chainDecision({ ...shot, cut_in: '' }, prev, { nameOf: () => '' }).on, true);
});
