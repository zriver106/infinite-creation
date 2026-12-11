// 12-11 门岗 _MV：三张机位图都是两次自审没过后的兜底图，任务结果却写「3/3 过」。兜底图单列「兜底·未过审」，不算过。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('机位图过审数不含兜底图，兜底单列', () => {
  const src = fs.readFileSync(new URL('../lib/agent/scene-mv.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /filter\(\(s\) => s\.ok\)\.length \+ '\/'/);
  assert.match(src, /rep\.shots\.filter\(\(s\) => s\.ok && !s\.fallback\)\.length/);
  assert.match(src, /兜底·未过审/);
});
test('兜底图不标 pass、不标站位通过（出片只送 site_ok 的）', () => {
  const src = fs.readFileSync(new URL('../lib/agent/scene-mv.js', import.meta.url), 'utf8');
  assert.match(src, /review: r\.fallback \? 'fallback' : 'pass'/);
  assert.match(src, /autoSite && !r\.fallback/);
});
