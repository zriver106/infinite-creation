import test from 'node:test';
import assert from 'node:assert/strict';
import { promptRequest } from '../lib/core/h3-thread.js';

test('露出躯干的人物图：躯干照派单的分寸写（没写的普通身材、写了自然线条的写 natural light muscle tone），禁 six-pack 和点名腹肌；穿着衣服的不带', () => {
  const bare = promptRequest('【要画什么】状态设定板：上身赤膊，腰间围白色毛巾浴巾到膝上', { kind: 'character', images: 1 });
  assert.match(bare, /ordinary everyday build/);
  assert.match(bare, /natural light muscle tone/);
  assert.match(bare, /不写 defined、ripped、six-pack/);
  const dressed = promptRequest('【要画什么】设定板：灰蓝 T 恤、深灰长裤', { kind: 'character', images: 1 });
  assert.doesNotMatch(dressed, /ordinary everyday build/);
  assert.doesNotMatch(promptRequest('上身赤膊', { kind: 'scene', images: 1 }), /ordinary everyday build/);
});
