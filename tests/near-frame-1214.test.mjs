import test from 'node:test';
import assert from 'node:assert/strict';
import { nearFrameNeighbor } from '../lib/core/prompt-lints.js';

test('画里一人的镜，提示词把旁人写在紧挨画框外就拦；写在机位后面、或分镜没有画里一人的不拦', () => {
  const sb = '0-3s：｜近景，江澈这侧，朝男同事，平视，画里一人，固定｜';
  assert.deepEqual(nearFrameNeighbor(sb, 'the male colleague sits just off screen-right in the aisle'), ['just off screen-right']);
  assert.deepEqual(nearFrameNeighbor(sb, 'Xiao Meng stands just past the frame edge'), ['just past the frame edge']);
  assert.deepEqual(nearFrameNeighbor(sb, 'eyes on Gu Wenshan just past the right frame edge'), ['just past the right frame edge']);
  assert.deepEqual(nearFrameNeighbor(sb, 'Jiang Che is behind the camera and does not appear; his eyes go toward screen-right'), []);
  assert.deepEqual(nearFrameNeighbor('两人并排坐着说话', 'the male colleague sits just off screen-right'), []);
});

test('「just outside this framing」也算贴画框写人（12-14 第 1 章 4 镜：写了这句，男同事露在画右）', async () => {
  const { nearFrameNeighbor } = await import('../lib/core/prompt-lints.js');
  const r = nearFrameNeighbor('近景｜画里一人', 'only one person in the frame: Jiang Che; the male colleague sits just outside this framing toward screen-right and does not appear.');
  assert.deepEqual(r, ['just outside this framing']);
});
