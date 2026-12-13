// 12-12 12-28：重写后的提示词按正面写法写「face is uncovered, nose and mouth fully visible」，没写 removed；
// 换绑纠错把「口罩已摘下」换回戴口罩那版，参考图带口罩、文字说脸露着，口罩又画到腿上。正面写法也算此刻没戴。
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('itemsOffIn：正面写法（脸露着、口鼻可见 / bareheaded）算此刻没戴；戴着的、别的东西不误判', async () => {
  const W = await import('../lib/core/wear-state.js');
  const z = (p) => W.itemsOffIn(p).map((x) => x.zh);
  assert.deepEqual(z('Jiang Che: plain black baseball cap, white T-shirt; his face is uncovered, nose and mouth fully visible the whole shot.'), ['口罩']);
  assert.deepEqual(z('his nose and mouth are clearly visible'), ['口罩']);
  assert.deepEqual(z('Jiang Che, bareheaded, white T-shirt.'), ['帽']);
  assert.deepEqual(z('He wears a face mask over his nose; his eyes are visible.'), []);
  assert.deepEqual(z('his face is uncovered; he is wearing a face mask over his chin'), [], '同一提示词又写着戴着：镜中途，不换');
  assert.deepEqual(z('Xu Manning, no glasses, smiles.'), []);
});
