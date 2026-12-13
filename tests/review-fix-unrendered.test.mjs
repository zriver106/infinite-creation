// 12-12 5-24：拆镜出来的新镜第一次出片超时，没挂意见、没选用片；按意见重出不带它，整章永远缺这一镜。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const rf = fs.readFileSync(new URL('../lib/agent/review-fix.js', import.meta.url), 'utf8');
test('按意见重出：没出过片、不在等图的现役镜也作为目标重写出片', () => {
  assert.match(rf, /const unrenderedAtStart = Shots\.list\(projectId\)\.filter\(\(s\) => s\.chapter === chapter && s\.status !== 'obsolete' && !String\(s\.video_path/);
  assert.match(rf, /\.\.\.unrenderedAtStart\.map\(\(s\) => s\.id\)[^\n]*\]\)\]\.filter\(\(sid\) => liveIds\.has\(sid\)\)/);
  assert.match(rf, /!planStaleAtStart\.length && !unrenderedAtStart\.length[^\n]*\) throw/);
});
