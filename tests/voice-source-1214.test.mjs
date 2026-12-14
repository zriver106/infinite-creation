import test from 'node:test';
import assert from 'node:assert/strict';
import { echoLineWords, visualDualSource, visualPrecheck } from '../lib/agent/prompt-write-mcp.js';

test('提示词：一句台词写成两处 / 两遍出来就拦（12-14 2-12）', () => {
  const bad = "the rider's voice (S1) comes through the phone's earpiece, and at the same moment the same words echo faintly from the corridor; it is the same voice in the corridor and through the phone receiver: <d>[Chinese] 你好，你的餐到了……</d>";
  assert.ok(echoLineWords(bad).length >= 1);
});

test('提示词：脚步、警笛的环境回声不算；E-002 那句不算；否定句不算', () => {
  assert.deepEqual(echoLineWords('only his quick footsteps echo up the stairwell, fading.'), []);
  assert.deepEqual(echoLineWords('the last echo of the siren dies away.'), []);
  assert.deepEqual(echoLineWords('It is the same voice in the room and through the phone receiver.'), []);
  assert.deepEqual(echoLineWords('The line is said once, with no echo of the words anywhere.'), []);
});

test('画面：同一句也从走廊传过来就拦；普通电话戏不拦', () => {
  assert.equal(visualDualSource('电话那头外卖骑手的声音从听筒里传出来，同一句话也从走廊南头（画面左外）隐约传过来；江澈听着').length, 1);
  assert.deepEqual(visualDualSource('电话那头外卖骑手的声音从听筒里传出来；江澈听着，嘴唇合着'), []);
  assert.deepEqual(visualDualSource('江澈挂了电话，骑手当面笑着说话'), []);
});

test('画面预检带上这一条（无意见重写会先改画面）', () => {
  const out = visualPrecheck('p-none', { id: 'x', idx: 12, chapter: '第2章', visual: '同一镜头。骑手的声音从听筒里传出来，同一句话也从走廊南头隐约传过来。', character_ids: [] }, { origins: new Map() });
  assert.ok(out.some((x) => /两处听到/.test(x)), JSON.stringify(out));
});
