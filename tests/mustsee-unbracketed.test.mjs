// 12-12 5-24：分镜写「必见：刚录的视频 已删除。」没加【】，验收没拿它比，相册页没字也判过。
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('mustSeeOfShot：不带【】的「必见：」也取；带【】的不重复', async () => {
  const Q = await import('../lib/agent/clip-qa.js');
  assert.deepEqual(Q.mustSeeOfShot({ visual: '插入他的手机相册：缩略图消失。必见：刚录的视频 已删除。特写唐知夏松手。' }), ['刚录的视频 已删除']);
  assert.deepEqual(Q.mustSeeOfShot({ visual: '【必见：到账 二百三十万】' }), ['到账 二百三十万']);
  assert.deepEqual(Q.mustSeeOfShot({ visual: '【必见：「到账 2,300,000 元」】' }), ['到账 2,300,000 元']);
  assert.deepEqual(Q.mustSeeOfShot({ visual: '他看了一眼手机。' }), []);
});
