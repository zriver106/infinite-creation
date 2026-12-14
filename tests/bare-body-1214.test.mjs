import test from 'node:test';
import assert from 'node:assert/strict';
import { promptRequest } from '../lib/core/h3-thread.js';

test('露出躯干的人物图：躯干照派单的分寸写（没写的普通身材、写了自然线条的写 natural light muscle tone），禁 six-pack 和点名腹肌；穿着衣服的不带', () => {
  const bare = promptRequest('【要画什么】状态设定板：上身赤膊，腰间围白色毛巾浴巾到膝上', { kind: 'character', images: 1 });
  assert.match(bare, /ordinary everyday build/);
  assert.match(bare, /natural light muscle tone on a slim build/);
  assert.match(bare, /不写「if any」/);
  assert.match(bare, /不写 defined、ripped、six-pack/);
  const dressed = promptRequest('【要画什么】设定板：灰蓝 T 恤、深灰长裤', { kind: 'character', images: 1 });
  assert.doesNotMatch(dressed, /ordinary everyday build/);
  assert.doesNotMatch(promptRequest('上身赤膊', { kind: 'scene', images: 1 }), /ordinary everyday build/);
});

test('偏瘦平坦的只写 slim/flat，不带 lean、muscle；派单没写眼镜的提示词不提 glasses', () => {
  const t = promptRequest('上身赤膊，腰间围白色毛巾浴巾；身材匀称偏瘦、腹部平坦；这是同一个人的已审主图：脸、发型、发色、眼镜、体型一律照底图', { kind: 'character', images: 1 });
  assert.match(t, /整段不出现 lean、muscle、tone/);
  assert.match(t, /不提 glasses/);
  assert.doesNotMatch(promptRequest('戴黑框眼镜的中年男人，灰夹克', { kind: 'character', images: 1 }), /不提 glasses/);
});
