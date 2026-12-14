import test from 'node:test';
import assert from 'node:assert/strict';
import { negNamedObjects, stripNegNamed, fixNegNamed, jobSeed } from '../lib/core/h3-thread.js';

test('否定句点名具体物件：查得到眼镜、腹肌、帽子、logo；人、文字、喝酒的杯子、「眼镜以外」不算', () => {
  assert.deepEqual(negNamedObjects('Keep his face as in <Picture 1>, no glasses, no visible abdominal segmentation.'), ['no glasses', 'no visible abdominal']);
  assert.deepEqual(negNamedObjects('A plain cap-free head, no hat. No brand logo on the body.'), ['no hat', 'No brand']);
  assert.deepEqual(negNamedObjects('no other people, no readable text, no alcohol glasses, no accessories beyond the glasses, not a mall jewelry store'), []);
});

test('兜底删半句：只删那一段，换行和其余内容不动，句尾逗号补成句号', () => {
  const t = 'Charcoal suit jacket, worn open.\n- Light blue shirt, top button undone, no necktie.\n- Charcoal trousers.';
  assert.equal(stripNegNamed(t), 'Charcoal suit jacket, worn open.\n- Light blue shirt, top button undone.\n- Charcoal trousers.');
});

test('命中先让改写员重写一次；重写后还在就删半句送图', async () => {
  const p = 'Slim build, flat stomach, no visible abs. White towel.';
  const ok = await fixNegNamed(p, async () => ({ content: 'Slim build, flat smooth stomach. White towel.' }));
  assert.equal(ok, 'Slim build, flat smooth stomach. White towel.');
  const still = await fixNegNamed(p, async () => ({ content: p }));
  assert.equal(still, 'Slim build, flat stomach. White towel.');
  let called = 0;
  assert.equal(await fixNegNamed('Slim build. White towel.', async () => { called++; return { content: '' }; }), 'Slim build. White towel.');
  assert.equal(called, 0);
});

test('出图种子按文件名算：同一资产不同轮次种子不同，同一轮稳定；给了 seed 照用', () => {
  const a = jobSeed({ outFile: 'D:/x/73df92d5_main_r8_浴巾.png' }); const b = jobSeed({ outFile: 'D:/x/73df92d5_main_r9_浴巾.png' });
  assert.notEqual(a, b); assert.equal(a, jobSeed({ outFile: 'E:/y/73df92d5_main_r8_浴巾.png' }));
  assert.equal(jobSeed({ seed: 42, outFile: 'a.png' }), 42); assert.equal(jobSeed({}), 7);
});
