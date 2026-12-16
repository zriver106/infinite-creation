// 参考图超过 9 张的删图先后（总导 12-15）：道具、家具先删，本镜人物和本地点场景图最后
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-refcap-'));
const { trimImageRefs } = await import('../lib/core/refs.js');

const img = (label, extra = {}) => ({ type: 'image', filename: label, label, ...extra });
const base = () => [
  img('江澈'), img('韩志成'), img('女同事'),
  img('L01_MV（场景多视角空间定义图）'), img('本镜机位场景图', { sceneMv: 'shot' }), img('本镜人物站位图', { sceneMv: 'blocking' }),
  img('照片-朝北', { sceneMv: 'anchor' }), img('照片-朝东', { sceneMv: 'anchor' }), img('照片-朝南', { sceneMv: 'anchor' }),
  img('家具参考', { sceneMv: 'furniture' }), img('手机（道具）', { refKind: 'prop' }), img('平面图', { sceneView: 'plan' }),
  { type: 'audio', filename: 'v', label: '江澈音色' },
];

test('超 3 张：先删平面图、家具、道具，本地点照片一张不动', () => {
  const r = base(); const { dropped } = trimImageRefs(r);
  assert.deepEqual(dropped.map((d) => d.label), ['平面图', '家具参考', '手机（道具）']);
  assert.equal(r.filter((x) => x.type === 'image').length, 9);
  assert.ok(r.some((x) => x.type === 'audio'));
});

test('还超：本地点照片从最后一张（离朝向最远）删起，至少留 1 张；人物、场景图、机位图、站位图不删', () => {
  const r = [...base(), img('沈总'), img('保安甲')];
  const { dropped } = trimImageRefs(r);
  assert.deepEqual(dropped.map((d) => d.label), ['平面图', '家具参考', '手机（道具）', '照片-朝南', '照片-朝东']);
  assert.ok(r.some((x) => x.label === '照片-朝北'));
  for (const k of ['江澈', '韩志成', '女同事', '沈总', '保安甲', 'L01_MV（场景多视角空间定义图）', '本镜机位场景图', '本镜人物站位图']) assert.ok(r.some((x) => x.label === k), k);
});

test('删到头还超就留给调用方报错，不删人物（12-16 起有本地点照片时先删场景定义图）', () => {
  const r = [...base(), img('甲'), img('乙'), img('丙'), img('丁')];
  trimImageRefs(r);
  assert.equal(r.filter((x) => x.type === 'image').length, 10);
  assert.ok(!r.some((x) => /多视角空间定义图/.test(x.label)));
  assert.ok(['甲', '乙', '丙', '丁', '江澈'].every((k) => r.some((x) => x.label === k)));
});

test('分镜点了名的道具排在多余的本地点照片之后才删', () => {
  const r = base().map((x) => (x.label === '手机（道具）' ? { ...x, named: true } : x));
  const { dropped } = trimImageRefs(r);
  assert.deepEqual(dropped.map((d) => d.label), ['平面图', '家具参考', '照片-朝南']);
  assert.ok(r.some((x) => x.label === '手机（道具）'));
});
