import { test } from 'node:test';
import assert from 'node:assert/strict';
const m = await import('../lib/agent/prompt-write-mcp.js');

test('人藏在深色车窗后看不见要退（12-13 22-14 同学甲出现两处）', () => {
  assert.equal(m.hiddenBehindGlass('Inside the car: Zhou Mingyuan still sits in the near rear seat; both stay hidden behind the dark rear windows, the rear doors closed.').length, 1);
  assert.equal(m.hiddenBehindGlass('The chauffeur sits at the wheel, out of view behind the dark glass.').length, 1);
  assert.deepEqual(m.hiddenBehindGlass('The rear seat seen through the window is empty.'), []);
  assert.deepEqual(m.hiddenBehindGlass('The car windows show only the dark interior; no person is reflected.'), []);
});
