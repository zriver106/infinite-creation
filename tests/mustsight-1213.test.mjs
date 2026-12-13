// 12-13 22-4：【必见：车钥匙上的四个圈】是要看清的车标，不是要读的字；验收按「画面字」逐字比，拍到四环也判没过。
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('必见分字和东西：物件、车标只要求看清；带引号、数字、写在屏幕纸面上的照旧逐字比', async () => {
  const { mustSeeOfShot, mustSightOfShot, qaPrompt } = await import('../lib/agent/clip-qa.js');
  const key = { visual: '江澈把车钥匙往顾闻山手里一放。', sub_shots: '0-6s：江澈摸出手机要叫代驾。｜顾闻山：钥匙给我 10-14s：江澈把车钥匙往顾闻山手里一放。钥匙在灯下一晃。｜【必见：车钥匙上的四个圈】特写' };
  assert.deepEqual(mustSeeOfShot(key), []);
  assert.deepEqual(mustSightOfShot(key), ['车钥匙上的四个圈'], '前一段的「手机」不把这一段算成写字的地方');
  assert.deepEqual(mustSeeOfShot({ visual: '[画面：插入手机短信] 【必见：到账 二百三十万】' }), ['到账 二百三十万']);
  assert.deepEqual(mustSeeOfShot({ visual: '他翻开合同。【必见：「乙方 江澈」】' }), ['乙方 江澈']);
  assert.deepEqual(mustSeeOfShot({ visual: '相册页：必见：刚录的视频 已删除。' }), ['刚录的视频 已删除'], '写在相册页面上：算字');
  assert.deepEqual(mustSightOfShot({ visual: '他撸起袖子。【必见：手腕上那道旧疤】' }), ['手腕上那道旧疤']);
  if (typeof qaPrompt === 'function') {
    const p = qaPrompt({ mustSight: ['车钥匙上的四个圈'], mustSee: [], frameTimes: [1], cast: [] }, ['text']);
    const t = typeof p === 'string' ? p : JSON.stringify(p);
    assert.match(t, /看得清就过，不要求画面上有这几个汉字/);
    assert.doesNotMatch(t, /必须逐字是：「车钥匙上的四个圈」/);
  }
});
