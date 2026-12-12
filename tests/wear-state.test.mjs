import { test } from 'node:test';
import assert from 'node:assert/strict';

test('提示词写明此刻不戴、绑的服装还带着：要换绑到「…·口罩已摘下」（12-28）', async () => {
  const { itemsOffIn, wearConflicts } = await import('../lib/core/wear-state.js');
  const p = '__MINIMAX_H3_REF_1__ is Jiang Che: plain black baseball cap, white T-shirt; his face mask is off and in his pocket.';
  assert.deepEqual(itemsOffIn(p).map((x) => x.zh), ['口罩']);
  assert.equal(itemsOffIn('He turns the engine off.').length, 0);
  const masked = { id: 'm', category: 'costume', name: '江澈·戴鸭舌帽和口罩匿名变现', description: '黑色鸭舌帽、浅蓝色医用口罩' };
  const off = { id: 'o', category: 'costume', name: '江澈·戴鸭舌帽和口罩匿名变现·口罩已摘下', image_path: 'x.png' };
  const shot = { costume_ids: ['m'], video_prompt: p };
  const c = wearConflicts(shot, [masked]);
  assert.equal(c.length, 1); assert.equal(c[0].target, off.name); assert.equal(c[0].have, null);
  assert.equal(wearConflicts(shot, [masked, off])[0].have.id, 'o');
  assert.equal(wearConflicts({ costume_ids: ['o'], video_prompt: p }, [masked, off]).length, 0, '已经是摘下状态不再换');
  assert.equal(wearConflicts({ costume_ids: ['m'], video_prompt: 'He wears the cap and the mask.' }, [masked]).length, 0);
});
