import { test } from 'node:test';
import assert from 'node:assert/strict';

test('否定句写文字报出来；F-010 的正面主句不算（4-4 民警警号乱码）', async () => {
  const { negativeTextRefs } = await import('../lib/agent/blocking-precheck.js');
  assert.deepEqual(negativeTextRefs('夏季民警制服，不出清晰警号字。'), ['不出清晰警号字']);
  assert.equal(negativeTextRefs('Officer A wears the uniform shirt, no readable badge number.').length, 1);
  assert.equal(negativeTextRefs('the printed page shows only colour blocks and photos, no legible text').length, 0);
  assert.equal(negativeTextRefs('a plain blank metal badge, the chest softly out of focus').length, 0);
});
