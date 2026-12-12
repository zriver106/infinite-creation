import { test } from 'node:test';
import assert from 'node:assert/strict';

test('上一镜是屏幕插入镜：prev_shot 给它前面的实拍镜，并说明插入镜不是机位（14-10 接 14-9）', async () => {
  const { prevStates } = await import('../lib/agent/brief-context.js');
  const list = [
    { id: 'a', chapter: '第14章', idx: 8, visual: '江澈坐在沙发上看手机。', video_prompt: '', scene_ids: [], costume_ids: [], character_ids: [] },
    { id: 'b', chapter: '第14章', idx: 9, mode: 'ui_insert', visual: '插入：手机屏幕特写', video_prompt: '', scene_ids: [], costume_ids: [], character_ids: [] },
    { id: 'c', chapter: '第14章', idx: 10, visual: '直接切。江澈手指点膝盖。', video_prompt: '', scene_ids: [], costume_ids: [], character_ids: [] },
  ];
  const out = prevStates('p', list[2], [], list);
  assert.equal(out.prev_shot.idx, 8);
  assert.match(out.prev_insert_note, /第9镜/);
  const plain = prevStates('p', list[1], [], list);
  assert.equal(plain.prev_shot.idx, 8);
  assert.equal(plain.prev_insert_note, undefined);
});
