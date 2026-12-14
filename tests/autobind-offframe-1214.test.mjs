import test from 'node:test';
import assert from 'node:assert/strict';
import { presencePlan, inFrameText } from '../lib/agent/presence-autobind.js';
import { inFrameText as fromMcp } from '../lib/agent/prompt-write-mcp.js';

const A = [{ id: 'xn', name: '夏宁' }, { id: 'zjc', name: '赵景程' }, { id: 'zjc_c', name: '赵景程·4S店这天', parent_id: 'zjc' }];
const sh = (id, idx, visual, chars, costumes = []) => ({ id, idx, status: 'active', scene_name: '第3场 4S店', visual, character_ids: chars, costume_ids: costumes });

test('写明不入画的人不补绑（12-14 10-11）', () => {
  const list = [sh('a', 10, '赵景程起身。', ['zjc', 'xn'], ['zjc_c']), sh('b', 11, '画里只有夏宁一人。赵景程和女友在驾驶门外更西侧，在画框左侧外，这一镜不入画。', ['xn'])];
  assert.deepEqual(presencePlan(list, A, ['b']).flatMap((x) => x.add.map((y) => y.name)), []);
});

test('画面里真写到的人照样补绑', () => {
  const list = [sh('a', 10, '赵景程起身。', ['zjc', 'xn'], ['zjc_c']), sh('b', 11, '夏宁回头，赵景程站在车门边。', ['xn'])];
  const add = presencePlan(list, A, ['b'])[0].add;
  assert.deepEqual(add.map((y) => y.name), ['赵景程']); assert.deepEqual(add[0].costumeIds, ['zjc_c']);
});

test('inFrameText 两处同一份', () => {
  assert.equal(fromMcp, inFrameText);
  assert.equal(inFrameText('赵景程在画外。夏宁笑了。', '赵景程'), '夏宁笑了。');
});
