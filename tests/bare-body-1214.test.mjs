import test from 'node:test';
import assert from 'node:assert/strict';
import { promptRequest } from '../lib/core/h3-thread.js';

test('露出躯干的人物图：改写要求带普通身材正面写法、禁 lean/toned 和点名腹肌；穿着衣服的不带', () => {
  const bare = promptRequest('【要画什么】状态设定板：上身赤膊，腰间围白色毛巾浴巾到膝上', { kind: 'character', images: 1 });
  assert.match(bare, /ordinary office worker who rarely exercises/);
  assert.match(bare, /不写 lean、toned/);
  const dressed = promptRequest('【要画什么】设定板：灰蓝 T 恤、深灰长裤', { kind: 'character', images: 1 });
  assert.doesNotMatch(dressed, /ordinary office worker/);
  assert.doesNotMatch(promptRequest('上身赤膊', { kind: 'scene', images: 1 }), /ordinary office worker/);
});
