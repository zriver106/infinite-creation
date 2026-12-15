import test from 'node:test';
import assert from 'node:assert/strict';
import { camDirectionMissing } from '../lib/core/cam-direction.js';

test('分时段机位要写朝向，接上段、黑场、物件特写免写（12-15 第1集座位跳）', () => {
  const ok = ['0-3s：x｜近景，江澈工位前方，朝南对着江澈，平视', '3-5s：x｜同一机位，缓推', '5-6s：x｜黑场，固定', '6-8s：x｜特写，茶几上合同，俯拍，固定', '8-9s：x｜全景，车内过道中部，朝车尾方向，平视', '9-10s：x｜同一近景，固定'].join('\n');
  assert.deepEqual(camDirectionMissing(ok), []);
  const bad = ['0-3s：x｜中近景，江澈这边，朝唐知夏，平视', '3-5s：x｜中景，朝东北，平视', '5-7s：x｜近景，接待台外朝物业经理，平视'].join('\n');
  assert.deepEqual(camDirectionMissing(bad), [1, 3]);
});
