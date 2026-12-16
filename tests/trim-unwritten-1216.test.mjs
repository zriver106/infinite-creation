import test from 'node:test';
import assert from 'node:assert/strict';
import { trimImageRefs } from '../lib/core/refs.js';

const ch = (n) => ({ type: 'image', label: n + '（人物形象；人物三视图设定板）' });
test('12-16 第3章第28镜：7 人＋2 锚点＋定义图＋站位图 能删到 9 张', () => {
  const refs = [ch('围观者戊'), ch('大厦保安甲'), ch('江澈'), ch('韩子骁'), ch('许曼宁'), ch('大厦保安乙'), ch('大厦保安丙'),
    { type: 'image', sceneMv: 'anchor', label: '本地点照片（朝南）' }, { type: 'image', sceneMv: 'anchor', label: '本地点照片（朝北）' },
    { type: 'image', label: 'L03_MV·门前广场·多视角定义图（场景多视角空间定义图）' }, { type: 'image', sceneMv: 'blocking', label: '本镜人物站位图' },
    { type: 'audio', label: '声音' }];
  const { dropped } = trimImageRefs(refs);
  assert.equal(refs.filter((r) => r.type === 'image').length, 9);
  assert.deepEqual(dropped.map((d) => d.why), ['本地点照片', '场景多视角定义图（已有本地点照片）']);
  assert.ok(refs.some((r) => r.sceneMv === 'blocking'));
  assert.equal(refs.filter((r) => /保安/.test(r.label)).length, 3);
});
test('同类配角只在前面都删完还超时才删，留第一张', () => {
  const refs = ['甲', '乙', '丙', '丁'].map((x) => ch('保安' + x)).concat(['A', 'B', 'C', 'D', 'E', 'F'].map((x) => ch('主角' + x)));
  trimImageRefs(refs);
  assert.equal(refs.length, 9);
  assert.ok(refs.some((r) => r.label.startsWith('保安甲')));
  assert.ok(!refs.some((r) => r.label.startsWith('保安丁')));
});
test('没有本地点照片时定义图不删', () => {
  const refs = Array.from({ length: 9 }, (_, i) => ch('人' + 'ABCDEFGHI'[i])).concat([{ type: 'image', label: 'X_MV·多视角定义图' }]);
  trimImageRefs(refs);
  assert.equal(refs.length, 10);
});
