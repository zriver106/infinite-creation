// 12-12 审片类 5：没绑场景的镜按场头地点自动绑母本
import test from 'node:test';
import assert from 'node:assert/strict';
import { planSceneBinds, placeOf, segsOf } from '../lib/core/scene-autobind.js';

const A = (id, name) => ({ id, name, category: 'scene', status: '', params: {} });
const assets = [A('kt', '别墅·一楼客厅·白天'), A('hy', '别墅·后院·杂草·白天'), A('hyn', '别墅·后院·已清理·夜'), A('road', '城市道路·市区街道·白天')];
const locations = { rows: [
  { id: 'L1', name: '别墅', aliases: ['前院', '院子'], variants: [{ name: '别墅·一楼客厅·白天', asset_id: 'kt' }, { name: '别墅·后院·杂草·白天', asset_id: 'hy' }, { name: '别墅·后院·已清理·夜', asset_id: 'hyn' }, { name: '别墅·前院·白天' }] },
  { id: 'L2', name: '城市道路（行车过场·通用）', aliases: ['城市道路'], variants: [{ name: '城市道路·市区街道·白天', asset_id: 'road' }] },
] };
const S = (id, chapter, idx, scene_name, scene_ids = [], mode = '') => ({ id, chapter, idx, scene_name, scene_ids, mode, status: 'done' });

test('场头解析：括号里的「·」不分段', () => {
  assert.equal(placeOf('【第2场｜白天｜城市道路（行车过场·通用）】'), '城市道路（行车过场·通用）');
  assert.deepEqual(segsOf('城市道路（行车过场·通用）'), ['城市道路（行车过场通用）']);
});

test('同场已绑的先用；地点表按子地点和时段挑变体，不拿别的房间凑；屏幕插入镜只照同场已绑的绑、已绑的不动', () => {
  const shots = [
    S('a', '第1章', 1, '【第1场｜白天｜别墅·一楼客厅】', ['kt']),
    S('b', '第1章', 2, '【第1场｜白天｜别墅·一楼客厅】'),
    S('c', '第1章', 3, '【第2场｜夜｜别墅·后院】'),
    S('d', '第1章', 4, '【第3场｜白天｜城市道路（行车过场·通用）】'),
    S('e', '第1章', 5, '【第3场｜白天｜别墅·二楼书房】'),
    S('f', '第1章', 6, '【第4场｜白天｜别墅·前院】'),
    S('g', '第1章', 7, '【第4场｜白天｜别墅·前院】', [], 'ui_insert'),
    S('h', '第1章', 8, '【第1场｜白天｜别墅·一楼客厅】', [], 'ui_insert'),
  ];
  const r = planSceneBinds('p', {}, { shots, assets, locations });
  const got = Object.fromEntries(r.plan.map((p) => [p.shot.id, p.ids[0]]));
  assert.deepEqual(got, { b: 'kt', c: 'hyn', d: 'road', h: 'kt' });   // 插入镜只照同场已绑的绑（垫底用），不进缺图单
  const miss = Object.fromEntries(r.missing.map((m) => [m.place, m.shots.map((s) => s.id)]));
  assert.deepEqual(miss, { '别墅·二楼书房': ['e'], '别墅·前院·白天': ['f'] });   // 地点表写了变体还没出图：缺图单用变体名
});
