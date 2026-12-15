import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedFromName, runSeed, nextRun } from '../lib/core/seed.js';
import { jobSeed } from '../lib/core/h3-thread.js';

test('同一轮算出的种子一样，换一轮就不一样；轮次计数按名字分开', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seedruns-'));
  assert.equal(runSeed('mv:S1:c3', 2), runSeed('mv:S1:c3', 2));
  assert.notEqual(runSeed('mv:S1:c3', 2), runSeed('mv:S1:c3', 3));
  assert.notEqual(runSeed('rig:x', 1, 0), runSeed('rig:x', 1, 1));
  assert.equal(nextRun(dir, 'mv_S1_c3'), 1); assert.equal(nextRun(dir, 'mv_S1_c3'), 2); assert.equal(nextRun(dir, 'rig_x'), 1);
  const s = seedFromName('a'); assert.ok(Number.isInteger(s) && s >= 1 && s < 2147483647);
});

test('资产出图的种子没变（改用共用函数，算法不变）', () => {
  assert.equal(jobSeed({ outFile: 'D:/x/73df92d5_main_r8_浴巾.png' }), seedFromName('73df92d5_main_r8_浴巾.png'));
});
