import { test } from 'node:test';
import assert from 'node:assert/strict';
const m = await import('../lib/agent/prompt-write-mcp.js');

test('有背景人群时人数句不带 named/foreground 要退（12-13 22-10 大堂被清空）', () => {
  const bad = 'Background: about fifteen other young guests in summer casual clothes stand loosely on the steps. Exactly 4 people are in these seconds: Jiang Che at the rear door.';
  assert.equal(m.headcountEmptiesCrowd(bad).length, 1);
  const good = 'Background: about fifteen other young guests in summer casual clothes stand loosely on the steps. Exactly 4 named people are in the foreground: Jiang Che at the rear door; the background guests stay where they were.';
  assert.deepEqual(m.headcountEmptiesCrowd(good), []);
  const noCrowd = 'Exactly 2 people are in this shot and each of them appears only once: Jiang Che and He Qihang.';
  assert.deepEqual(m.headcountEmptiesCrowd(noCrowd), []);
});
