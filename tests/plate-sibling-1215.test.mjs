import test from 'node:test';
import assert from 'node:assert/strict';
import { plateSiblingOf } from '../lib/core/asset-image-work.js';

test('空场图没登记底图：同地点另一张已审空场图作底，其次同一家别处（12-15 金店）', () => {
  const A = [
    { id: 'own', category: 'scene', name: '五缘金店·店内·空场·老板侧', image_path: 'a.png', status: 'done', updated_at: 2 },
    { id: 'cus', category: 'scene', name: '五缘金店·店内·空场·客人侧', image_path: 'b.png', status: 'done', updated_at: 1 },
    { id: 'mv', category: 'scene', name: 'L02_MV·五缘金店·店门外街边·多视角定义图', image_path: 'c.png', status: 'done', updated_at: 9 },
    { id: 'old', category: 'scene', name: '〔作废〕五缘金店·店内·空场·老板侧', image_path: 'd.png', status: 'done', updated_at: 9 },
    { id: 'gen', category: 'scene', name: '五缘金店·店内·空场·侧面', image_path: '', status: 'generating', updated_at: 9 },
  ];
  assert.equal(plateSiblingOf(A, { asset_id: 'cus', name: '五缘金店·店内·空场·客人侧' }).id, 'own');
  assert.equal(plateSiblingOf(A, { asset_id: 'own', name: '五缘金店·店内·空场·老板侧' }).id, 'cus');
  assert.equal(plateSiblingOf(A, { asset_id: 'x', name: '五缘金店·店门外街边·空场·朝店门' }).id, 'own', '店外没有兄弟，取同一家店里的');
  assert.equal(plateSiblingOf(A, { asset_id: 'y', name: '学生街·奶茶店·空场·正向' }), null);
  assert.equal(plateSiblingOf(A, { asset_id: 'z', name: 'L02_MV·五缘金店·店内·多视角定义图' }), null, '不是空场行不管');
});

test('同地点空场图和旧 _MV 认成同一地点（refs 绑了空场图就不送旧 _MV）', async () => {
  const { placeOfScene } = await import('../lib/core/refs.js');
  assert.equal(placeOfScene('L02_MV·五缘金店·店门外街边·多视角定义图'), '五缘金店·店门外街边');
  assert.equal(placeOfScene('五缘金店·店门外街边·空场·朝店门'), '五缘金店·店门外街边');
  assert.notEqual(placeOfScene('L02_MV·五缘金店·店内·多视角定义图'), placeOfScene('五缘金店·店门外街边·空场·朝店门'));
});
