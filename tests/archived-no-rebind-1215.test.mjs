import test from 'node:test';
import assert from 'node:assert/strict';
import { bindScenePlates, platesOfPlace } from '../lib/core/scene-plates.js';
import { presencePlan } from '../lib/agent/presence-autobind.js';

// 总导 12-15：金店三张和 _MV 冲突的空场图作废（记在项目 archived_asset_ids）后，缺场景图自动补、在场补绑都不能再绑回镜上
const plate = (id, name) => ({ id, category: 'scene', name, image_path: 'x.png', status: 'done' });
const assets = [plate('mv', 'L02_MV·五缘金店·店内·多视角定义图'), plate('old', '五缘金店·店内·空场·客人侧'), plate('ok', '五缘金店·店内·空场·正向')];

test('作废的空场图：按地点找不到，点名绑也不绑', () => {
  const archived = new Set(['old']);
  assert.deepEqual(platesOfPlace(assets, '五缘金店·店内', archived).map((a) => a.id), ['ok']);
  const m = new Map(assets.map((a) => [a.id, a]));
  const shots = [{ id: 's1', chapter: '第2章', idx: 20, scene_ids: ['mv'] }]; const upd = [];
  const S = { list: () => shots, update: (id, f) => upd.push([id, f]) };
  assert.throws(() => bindScenePlates('p', { plate_ids: ['old'], scene_asset_id: 'mv' }, { Assets: { get: (id) => m.get(id) }, Shots: S, archived }));
  const r = bindScenePlates('p', { plate_ids: ['old', 'ok'], scene_asset_id: 'mv' }, { Assets: { get: (id) => m.get(id) }, Shots: S, archived });
  assert.equal(r.changed.length, 1); assert.deepEqual(upd[0][1].scene_ids, ['mv', 'ok']);
});

test('在场补绑：前面镜绑着的作废人物、服装不补过来', () => {
  const as = [{ id: 'c1', category: 'character', name: '女同事' }, { id: 'c2', category: 'character', name: '〔作废〕男同事' }, { id: 'k1', category: 'costume', name: '女同事·上班', parent_id: 'c1' }, { id: 'k0', category: 'costume', name: '女同事·旧', parent_id: 'c1' }];
  const sh = [
    { id: 'a', chapter: '第1章', idx: 1, scene_name: '第1场', visual: '女同事和男同事在工位', character_ids: ['c1', 'c2'], costume_ids: ['k1', 'k0'], scene_ids: [] },
    { id: 'b', chapter: '第1章', idx: 2, scene_name: '第1场', visual: '女同事抬头，男同事也抬头', character_ids: [], costume_ids: [], scene_ids: [] },
  ];
  const plan = presencePlan(sh, as, ['b'], null, new Set(['k0']));
  const add = (plan[0] && plan[0].add) || [];
  assert.deepEqual(add.map((x) => x.charId), ['c1']);
  assert.deepEqual(add[0].costumeIds, ['k1']);
});
