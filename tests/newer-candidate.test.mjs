// 新片出了、选用还是旧片 → WARN（总导 12-05：一次查出 8 镜）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newerUnselected, newerUnselectedText } from '../lib/core/newer-candidate.js';

const V = { a: [{ created_at: 1, selected: true }, { created_at: 5, selected: false }], b: [{ created_at: 1, selected: false }, { created_at: 5, selected: true }], c: [{ created_at: 3, selected: false }] };
const listByShot = (id) => V[id] || [];

test('选用片之后还有更新的候选 → 报；选的是最新的、没有选用的 → 不报', () => {
  const r = newerUnselected([{ id: 'a', chapter: '第8章', idx: 7 }, { id: 'b', chapter: '第8章', idx: 14 }, { id: 'c', chapter: '第8章', idx: 15 }], { listByShot });
  assert.deepEqual(r.map((x) => x.shot_id), ['a']);
  assert.match(newerUnselectedText(r), /第8章 第7镜/);
});
