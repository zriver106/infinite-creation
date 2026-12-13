import { test } from 'node:test';
import assert from 'node:assert/strict';
const { planDropInserts } = await import('../lib/core/drop-inserts.js');

const S = (id, idx, mode, visual = '') => ({ id, idx, mode, visual, status: 'done' });
test('撤全屏插入镜：插入镜一个不留，前后人物镜进重写（Andy 12-13）', () => {
  const list = [S('a', 11), S('b', 12, 'ui_insert', '插入：【交易系统】'), S('c', 13), S('d', 16, 'ui_insert', '插入：11:00'), S('e', 17), S('f', 18, '', '插入：肥肠盖浇饭 ¥8'), S('g', 19)];
  const r = planDropInserts(list);
  assert.deepEqual(r.drop.map((s) => s.id), ['b', 'd', 'f']);
  assert.deepEqual(r.neighbors.sort(), ['a', 'c', 'e', 'g']);
});
