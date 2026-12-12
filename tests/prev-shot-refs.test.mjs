import test from 'node:test';
import assert from 'node:assert/strict';
import { prevShotRefs } from '../lib/core/cut-type.js';

test('不衔接的镜写了接上一镜 → 命中；衔接首帧的镜不查；普通 picks up 不误报', () => {
  assert.deepEqual(prevShotRefs('0-2s: the frozen moment of the previous shot releases', {}), ['previous shot']);
  assert.deepEqual(prevShotRefs('continuing from the last frame', {}), ['continuing from the last']);
  assert.deepEqual(prevShotRefs('previous shot', { isHead: true }), []);
  assert.deepEqual(prevShotRefs('He picks up a cup and drinks', {}), []);
  assert.deepEqual(prevShotRefs('直接切。延续上一镜的动作', {}), ['延续上一镜']);
});
