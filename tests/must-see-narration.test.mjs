import test from 'node:test';
import assert from 'node:assert/strict';
import { mustSeeTextOf, mustSeeNarrationOf } from '../lib/core/ui-master-compose.js';

test('必见：【】里的句号不截断屏幕字', () => {
  assert.equal(mustSeeTextOf({ visual: '插入：【系统】【冷却时间：23小时。】。光幕正面。' }), '【系统】【冷却时间：23小时。】');
  assert.equal(mustSeeTextOf({ visual: '插入：16:00。锁屏时间。' }), '16:00');
  assert.equal(mustSeeTextOf({ visual: '手机特写' }), '');
});

test('必见：多条「」后面混了叙述 → 报出叙述；单条「」嵌在屏幕字里不算', () => {
  assert.equal(mustSeeNarrationOf('「冒个泡！」「班长威武」……一排排熟悉的头像滚过去'), '一排排熟悉的头像滚过去');
  assert.equal(mustSeeNarrationOf('「冒个泡！」「班长威武」'), '');
  assert.equal(mustSeeNarrationOf('程晓棠 邀请你加入了群聊「同学聚会」'), '');
  assert.equal(mustSeeNarrationOf('【祛病丸】服之可消灾除病'), '');
});
