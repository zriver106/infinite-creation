// 总导 12-12 6-22 / 12-34：带人场景图里的路人穿主角同款，模型照抄。本镜有名人物时背景改送空场底图。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

test('isCrowdScene / emptyPlateFor：带人变体找底图；_MV 单张不裁、四格取 A；底图带人不用；同地点空场兜底', async () => {
  const E = await import('../lib/core/empty-plate.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plate-')); const f = path.join(tmp, 'x.png'); fs.writeFileSync(f, 'x');
  const crowd = { id: 'c', category: 'scene', name: '公司办公室·上班满员', description: '约 12–15 名成年人坐在工位上' };
  assert.equal(E.isCrowdScene(crowd), true);
  assert.equal(E.isCrowdScene({ category: 'scene', name: '公司办公室·空场主视角', description: '空场不带人' }), false);
  assert.equal(E.isCrowdScene({ category: 'scene', name: 'L01_MV·办公室', description: '20 人' }), false);
  const cells = [];
  const deps = (steps, baseAsset = { id: 'mv', category: 'scene', name: 'L01_MV·办公室' }) => ({
    items: () => [{ asset_id: 'c', status: 'open', requirement: '' }], assets: () => [baseAsset],
    resolveBaseRef: () => ({ asset_id: baseAsset.id, name: baseAsset.name, cell: 'A' }),
    work: () => ({ items: steps ? { [baseAsset.id]: { steps } } : {} }),
    baseRefAbs: (_p, b) => { cells.push(b.cell); return f; },
  });
  assert.ok(E.emptyPlateFor('p', crowd, deps(null))); assert.equal(cells.pop(), '', 'V3 单张 _MV 不裁');
  assert.ok(E.emptyPlateFor('p', crowd, deps(['A', 'B', 'C', 'D']))); assert.equal(cells.pop(), 'A', '四格拼图取 A 格');
  assert.equal(E.emptyPlateFor('p', crowd, deps(null, { id: 'v', category: 'scene', name: '公司·午休人少', description: '约 4–6 人' })), null, '底图自己带人');
});
