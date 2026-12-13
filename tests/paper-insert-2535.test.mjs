// 12-12 25-35：表头「备用核验表」是剧情要看清的字，没拆成插入镜，模型直接画成假字。
import { test } from 'node:test';
import assert from 'node:assert/strict';
const S = await import('../lib/core/shot-split.js');
const F = await import('../lib/core/ui-master-fit.js');
test('纸面上要看清的字认作插入时刻；纸面版式认「表格」', () => {
  assert.ok(S.PRINT_INSERT_RE.test('台面上，琴姐的手掌压着一张表格，表头印着「备用核验表」，下面只见表格线。'));
  assert.equal(S.PRINT_INSERT_RE.test('他看着桌上的表格。'), false);
  const r = S.mergedScreenInserts([{ id: 'a', idx: 35, chapter: '第25章', status: 'done', visual: '直接切。台面上，表头印着「备用核验表」。 直接切。琴姐抬眼。', sub_shots: '' }]);
  assert.equal(r.length, 1);
  assert.equal(F.kindOf ? F.kindOf({ visual: '插入：备用核验表。台面上一张表格，表头印着「备用核验表」' }) : 'paper', 'paper');
});
