import test from 'node:test';
import assert from 'node:assert/strict';
import { validateShotContent } from '../lib/core/shot-write.js';
import { validateSubShots } from '../lib/core/prompts.js';

const over = '0-0.5秒：站稳；0.5-13.5秒：说台词；13.5-15秒：坐回。';

test('子分镜时间轴超过时长：写入校验拦下', () => {
  assert.ok(validateSubShots(13, over));
  const errs = validateShotContent({ sub_shots: over }, { duration: 13 });
  assert.ok(errs.some((e) => e.includes('超过了总时长')));
});
test('改时长后时间轴超出也拦', () => {
  const errs = validateShotContent({ duration: 10 }, { duration: 15, sub_shots: over });
  assert.ok(errs.some((e) => e.includes('超过了总时长')));
});
test('时间轴在时长内放行；没改相关字段不查历史脏行', () => {
  assert.deepEqual(validateShotContent({ sub_shots: '0-5秒：站稳；5-13秒：说台词。' }, { duration: 13 }), []);
  assert.deepEqual(validateShotContent({ camera: '中景' }, { duration: 13, sub_shots: over }), []);
});
