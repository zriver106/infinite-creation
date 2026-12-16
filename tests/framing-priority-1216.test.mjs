// 总导 12-16 裁决 FX-001 / FX-024：分镜景别优先；取景装不下的人不要求出现；只因在场才绑、取景外的人解绑；近景画边邻座（J-016）照绑
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { castToUnbind, rigView, outOfFraming, EDGE_DEG } from '../lib/core/cast-autobind.js';

const rig = (people, cam = { pos: [0, 0], yaw: 0, lens_mm: 50 }) => JSON.stringify({ first: cam, people });
const assets = [{ id: 'a', name: '江澈', category: 'character' }, { id: 'b', name: '青年', category: 'character' }, { id: 'cb', name: '青年·便装', category: 'costume', parent_id: 'b' }, { id: 'c', name: '邻座', category: 'character' }];

test('站位表算出在取景外、分镜没提：解绑人和他的服装；取景内、画边（J-016）、分镜写到的都不动', () => {
  const shot = { id: 's', camera: '中近景', visual: '江澈低头看手机。', character_ids: ['a', 'b', 'c'], costume_ids: ['cb'],
    camera_rig: rig([{ role: '江澈', x: 0, y: 3 }, { role: '青年', x: 0, y: -3 }, { role: '邻座', x: Math.tan((20 + EDGE_DEG - 2) * Math.PI / 180) * 3, y: 3 }]) };
  assert.equal(rigView(shot, '江澈'), 'in'); assert.equal(rigView(shot, '青年'), 'out'); assert.equal(rigView(shot, '邻座'), 'in');
  const r = castToUnbind(shot, assets);
  assert.deepEqual(r.map((x) => x.name), ['青年']); assert.deepEqual(r[0].costume_ids, ['cb']);
  assert.deepEqual(castToUnbind({ ...shot, visual: '江澈低头看手机，青年在他身后举着支架。' }, assets), []);
});
test('没落机位：近景、特写、画里一人且分镜没提才算取景外；有全景段、写到了名字的照旧要交代', () => {
  assert.equal(outOfFraming({ camera: '近景，画里一人', visual: '江澈喝汤。' }, '青年'), true);
  assert.equal(outOfFraming({ camera: '近景，画里一人', visual: '江澈看向青年。' }, '青年'), false);
  assert.equal(outOfFraming({ camera: '全景，缓慢横移扫过各桌；近景', visual: '江澈喝汤。' }, '青年'), false);
  assert.equal(outOfFraming({ camera: '中景，固定', visual: '江澈喝汤。' }, '青年'), false);
  assert.equal(outOfFraming({ camera: '近景' }, ''), false);
});
