import test from 'node:test';
import assert from 'node:assert/strict';
import { findLeakRuns } from '../lib/core/ref-leak.js';

const F = (studio, diffNext = 0) => ({ refSim: 0, studio, diffNext });
test('承接帧后的灰棚直出判作废；白墙正片整段偏亮不算（12-15 EP3 3-19）', () => {
  const lead = Array.from({ length: 22 }, () => F(0.1));
  lead[21].diffNext = 40;
  const leak = Array.from({ length: 46 }, () => F(0.9)); leak[45].diffNext = 40;
  const body = Array.from({ length: 60 }, () => F(0.2));
  const r = findLeakRuns([...lead, ...leak, ...body], 24, { headOffset: 22 }).filter((x) => x.reject);
  assert.equal(r.length, 1); assert.equal(r[0].start, 22); assert.equal(r[0].frames, 46);
  const wall = Array.from({ length: 150 }, () => F(0.6));
  assert.equal(findLeakRuns([...lead, ...wall], 24, { headOffset: 22 }).filter((x) => x.reject).length, 0, '整段白墙到片尾不算');
  assert.equal(findLeakRuns([...lead, ...leak, ...body], 24, {}).filter((x) => x.reject).length, 0, '没有承接帧不走这条');
});
