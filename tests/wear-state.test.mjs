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

test('否定句不算摘下、资产写「不戴」不算戴着（总导 12-12 5-1「off-white」「no glasses」误建两槽）', async () => {
  const { itemsOffIn, wearConflicts } = await import('../lib/core/wear-state.js');
  const p51 = '__MINIMAX_H3_REF_1__ is Jiang Che: grey-blue T-shirt, worn off-white low-top lace-up shoes, short fluffy black hair, no glasses. Both keep the same face, no glasses';
  assert.deepEqual(itemsOffIn(p51), []);
  for (const t of ['He has no glasses.', 'She is without glasses.', 'He is not wearing a mask.', 'She wears an off-white coat and glasses.', '他不戴眼镜。'])
    assert.deepEqual(itemsOffIn(t), [], t);
  for (const [t, zh] of [['He took off his glasses.', '眼镜'], ['She removed the face mask earlier.', '口罩'], ['His baseball cap is off now.', '帽'], ['The mask is pulled down to his chin.', '口罩'],
    ['His jacket is off, draped over the chair.', '外套'], ['his face mask is off and in his pocket', '口罩'], ['He is no longer wearing the mask.', '口罩'], ['他摘下眼镜放在桌上。', '眼镜']])
    assert.deepEqual(itemsOffIn(t).map((x) => x.zh), [zh], t);
  assert.deepEqual(itemsOffIn('He lifts his right hand and tugs his tie knot straight.'), [], '整理领带不是摘');
  assert.deepEqual(itemsOffIn('Jiang Che, light-blue face mask. He shuts the door, pulls off his face mask and stuffs it in his pocket. Final frame: mask off'), [], '本镜里正在摘：开场还戴着，参考图不换');
  assert.deepEqual(itemsOffIn('Jiang Che: light blue medical mask over nose and mouth. At 9s the mask is pulled down under his chin.'), [], '镜中途才摘，开场还戴着');
  const noGlasses = { id: 'g', category: 'costume', name: '唐知夏·海鲜自助那天', description: '白色短袖圆领T恤、浅蓝色修身牛仔裤；不背包；不戴眼镜。' };
  assert.equal(wearConflicts({ costume_ids: ['g'], video_prompt: 'She took off her glasses.' }, [noGlasses]).length, 0, '原服装本来不戴，不换绑');
  const withGlasses = { id: 'h', category: 'costume', name: '江澈·西装', description: '黑框眼镜、深灰西装' };
  assert.equal(wearConflicts({ costume_ids: ['h'], video_prompt: 'He took off his glasses.' }, [withGlasses]).length, 1);
});
