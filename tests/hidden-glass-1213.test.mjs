import { test } from 'node:test';
import assert from 'node:assert/strict';
const m = await import('../lib/agent/prompt-write-mcp.js');

test('人藏在深色车窗后看不见要退（12-13 22-14 同学甲出现两处）', () => {
  assert.equal(m.hiddenBehindGlass('Inside the car: Zhou Mingyuan still sits in the near rear seat; both stay hidden behind the dark rear windows, the rear doors closed.').length, 1);
  assert.equal(m.hiddenBehindGlass('The chauffeur sits at the wheel, out of view behind the dark glass.').length, 1);
  assert.deepEqual(m.hiddenBehindGlass('The rear seat seen through the window is empty.'), []);
  assert.deepEqual(m.hiddenBehindGlass('The car windows show only the dark interior; no person is reflected.'), []);
});

test('J-015 第 5 条：临时状态的颜色词和人物底色分开（总导 12-13）', async () => {
  const A = await import('../lib/agent/asset-analyze-mcp.js');
  assert.equal(A.skinIssueKind('江澈·冲洗干净', '皮肤干净、透热水冲过的微红'), 'state');
  assert.equal(A.skinIssueKind('父亲·年轻时', '皮肤晒黑，手上有茧'), 'base');
  assert.equal(A.skinIssueKind('外卖骑手', '肤色正常（不晒黑）'), 'base');
  assert.equal(A.skinIssueKind('父亲·年轻时', '偏深的小麦色肤色，手上有茧'), '');
  assert.equal(A.skinIssueKind('韩子骁·右脸微肿', '右脸颊比左脸略鼓，两颊都是自然肤色'), '');
});
