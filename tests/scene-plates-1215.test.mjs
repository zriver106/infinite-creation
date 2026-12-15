import test from 'node:test';
import assert from 'node:assert/strict';
import { addScenePlateRows, bindScenePlates } from '../lib/core/scene-plates.js';

const mkA = () => { const m = new Map([['mv', { id: 'mv', category: 'scene', name: 'L02_MV' }]]); let n = 0;
  return { m, list: () => [...m.values()], get: (id) => m.get(id), create: (_p, o) => { const a = { id: 'n' + (++n), ...o }; m.set(a.id, a); return a; } }; };

test('空场图行：建槽、进缺图单；名字不含空场、要求太短都拒', () => {
  const A = mkA(); let merged = null;
  const r = addScenePlateRows('p', [{ name: '金店·店内·空场·老板侧', requirement: '旧墙、价目板、小柜台，老板侧朝向，不出现人' }], { deps: { Assets: A, mergeGapList: (_p, d) => { merged = d; } } });
  assert.equal(r[0].created, true); assert.equal(merged.items[0].asset_id, r[0].asset_id); assert.equal(merged.items[0].kind, 'scene');
  const again = addScenePlateRows('p', [{ name: '金店·店内·空场·老板侧', requirement: '旧墙、价目板、小柜台，老板侧朝向，不出现人' }], { deps: { Assets: A, mergeGapList: () => {} } });
  assert.equal(again[0].asset_id, r[0].asset_id); assert.equal(again[0].created, false);
  assert.throws(() => addScenePlateRows('p', [{ name: '金店·老板侧', requirement: '旧墙、价目板、小柜台，老板侧朝向，不出现人' }], { deps: { Assets: A, mergeGapList: () => {} } }));
});

test('绑空场图：只绑同地点现役镜、只加不删；没审过不绑', () => {
  const A = mkA(); A.m.set('pl', { id: 'pl', category: 'scene', name: 'x·空场', image_path: 'a.png', status: 'done' }); A.m.set('raw', { id: 'raw', name: 'y·空场', status: 'pending' });
  const shots = [{ id: 's1', chapter: '第2章', idx: 20, status: 'done', scene_ids: ['mv'] }, { id: 's2', chapter: '第2章', idx: 21, status: 'obsolete', scene_ids: ['mv'] }, { id: 's3', chapter: '第2章', idx: 30, status: 'done', scene_ids: ['out'] }, { id: 's4', chapter: '第2章', idx: 22, status: 'done', scene_ids: ['mv', 'pl'] }];
  const ups = []; const S = { list: () => shots, update: (id, p) => ups.push([id, p]) };
  const r = bindScenePlates('p', { plate_ids: ['pl'], scene_asset_id: 'mv' }, { Assets: A, Shots: S });
  assert.deepEqual(r.changed.map((x) => x.idx), [20]); assert.deepEqual(ups, [['s1', { scene_ids: ['mv', 'pl'] }]]);
  assert.throws(() => bindScenePlates('p', { plate_ids: ['raw'], scene_asset_id: 'mv' }, { Assets: A, Shots: S }));
});

test('自动补：没有场景图的镜 → 本地点建正向、反向两张空场图并绑到本地点每一镜（没图也绑）；有场景图的不动', async () => {
  const { ensureScenePlates, placeNameOf } = await import('../lib/core/scene-plates.js');
  assert.equal(placeNameOf('L02_MV·五缘金店·店内·多视角定义图'), '五缘金店·店内');
  assert.equal(placeNameOf('梅园国际酒店·大堂·多视角总图'), '梅园国际酒店·大堂');
  assert.equal(placeNameOf('五缘金店·店内·空场·老板侧'), '五缘金店·店内');
  const A = mkA(); A.m.get('mv').name = 'L02_MV·五缘金店·店内·多视角定义图';
  const shots = [{ id: 's1', chapter: '第2章', idx: 20, status: 'done', scene_ids: ['mv'] }, { id: 's2', chapter: '第2章', idx: 21, status: 'done', scene_ids: ['mv'] }];
  const ups = []; const S = { list: () => shots, update: (id, p) => { ups.push(id); Object.assign(shots.find((x) => x.id === id), p); } };
  let rows = null;
  const r = await ensureScenePlates('p', shots[0], { deps: { Assets: A, Shots: S, refsOf: async () => [{ type: 'image', label: '江澈（人物形象）' }], masterOf: () => ({ master: { finish: { wall: '旧米灰抹灰墙' }, items: [{ name: '长玻璃柜台' }] } }), mergeGapList: (_p, d) => { rows = d.items; } } });
  assert.equal(r.place, '五缘金店·店内'); assert.deepEqual(r.created.map((c) => c.name), ['五缘金店·店内·空场·正向', '五缘金店·店内·空场·反向']);
  assert.match(rows[0].requirement, /旧米灰抹灰墙/); assert.match(rows[0].requirement, /长玻璃柜台/);
  assert.deepEqual(ups, ['s1', 's2']); assert.equal(shots[0].scene_ids.length, 3);
  const again = await ensureScenePlates('p', shots[1], { deps: { Assets: A, Shots: S, refsOf: async () => [], mergeGapList: () => { throw new Error('不该再建'); } } });
  assert.equal(again.created.length, 0); assert.equal(again.bound.length, 0);
  assert.equal(await ensureScenePlates('p', shots[0], { deps: { Assets: A, Shots: S, refsOf: async () => [{ type: 'image', label: '五缘金店（场景背景）' }] } }), null);
});
