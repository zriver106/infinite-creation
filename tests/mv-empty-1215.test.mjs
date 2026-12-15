// 空场 _MV 硬判有没有人、清单不推站位表里的人、户外逐排数量不适用（总导 12-15：沿街人行道 B、网约车 B）
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { mvEmptySet, cellSpecPrompt } = await import('../lib/agent/asset-cell-spec.js');
const { validateReview, buildReviewAgentPrompt } = await import('../lib/agent/asset-image-review-mcp.js');
const D = '多视角定义图（_MV）：2×2 四格……空场不带人';
const EXTRA = [{ item: '墙', expected: 'x', seen: 'x', ok: true }, { item: '窗', expected: 'x', seen: 'x', ok: true }, { item: '门', expected: 'x', seen: 'x', ok: true }];
const checks = (eth = 'na') => ({ same_space: { ok: true, note: 'x' }, style_vs_sample: { ok: true, note: 'x' }, ethnicity: { ok: eth, note: 'x' }, base_image: { ok: 'na', note: 'x' }, count_orientation: { ok: true, note: 'x' }, no_text: { ok: true, note: 'x' }, color_temp: { ok: true, note: 'x' }, appearance_vs_desc: { ok: 'na', note: 'x' } });

test('空场判定：描述写空场、行名阶段没有人群字样；地点名里的「学生街」不算', () => {
  assert.equal(mvEmptySet('L03_MV·中海大厦门口·沿街人行道·多视角定义图', D), true);
  assert.equal(mvEmptySet('学生街·品牌服装店_MV', D), true);
  assert.equal(mvEmptySet('中海大厦门口·沿街人行道·零星路人_MV', D), false);
  assert.equal(mvEmptySet('江澈公司办公室·上班满员_MV', D), false);
  assert.equal(mvEmptySet('L06_MV·网约车·车内', '普通家用轿车'), false);
  assert.equal(mvEmptySet('网约车·车内', D), false);
});

test('空场清单提示：站位表里的人不画', () => {
  const p = cellSpecPrompt({ name: 'L06_MV·网约车·车内（第3章）·多视角定义图', requirement: '' }, 'B', '| 驾驶座 | 左前 | 司机 1 人 |', null, '_MV 标准 2×2，空场');
  assert.match(p, /站位表、人物表里的人.*一律不画/);
  assert.doesNotMatch(cellSpecPrompt({ name: '江澈公司办公室·上班满员_MV', requirement: '' }, 'B', 'x', null, '空场'), /一律不画/);
});

test('空场判过：看到人（ethnicity 不是 na）、缺「空场」行、空场行不过，都不收', () => {
  const ok = { verdict: 'pass', checks: checks(), checklist: [...EXTRA, { item: '空场', expected: '画里没有人', seen: '近景、远景、倒影都没有人', ok: true }] };
  assert.equal(validateReview(ok, { step: 'B', isMv: true, emptySet: true }), '');
  assert.match(validateReview({ ...ok, checks: checks(true) }, { step: 'B', isMv: true, emptySet: true }), /画里不能有人/);
  assert.match(validateReview({ ...ok, checklist: EXTRA }, { step: 'B', isMv: true, emptySet: true }), /空场/);
  assert.match(validateReview({ ...ok, checklist: [...EXTRA, { item: '空场', expected: 'x', seen: '远处有两个行人', ok: false }] }, { step: 'B', isMv: true, emptySet: true }), /return|不过/);
  assert.equal(validateReview({ ...ok, checks: checks(true), checklist: EXTRA }, { step: 'B', isMv: true, emptySet: false }), '', '带人阶段不受影响');
});

test('审图提示：空场硬判一条；清单排数是「?」时逐排数量不适用', () => {
  const p = buildReviewAgentPrompt({ project: { name: 't' }, cp: { step: 'B', round: 2, name: 'x_MV', cell_spec: '左 ?、右 ?', empty_set: true } });
  assert.match(p, /3e\. 这一张是空场/);
  assert.match(p, /倒影/);
  assert.match(p, /逐排数量这一条记「不适用」/);
  assert.doesNotMatch(buildReviewAgentPrompt({ project: { name: 't' }, cp: { step: 'B', round: 2, name: 'x_MV', cell_spec: 'x' } }), /3e\./);
});
