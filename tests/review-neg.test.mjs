// 总导 12-12：描述写「不画大块肌肉」的赤膊浴巾图，图上八块腹肌也判过。描述里的禁项判过要逐条对图。
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('negFacts 抽禁项；validateReview 判过缺禁项行不收', async () => {
  const W = await import('../lib/core/asset-image-work.js');
  const R = await import('../lib/agent/asset-image-review-mcp.js');
  const desc = '上身赤膊，腰间围白色毛巾浴巾到膝上；身材匀称偏瘦、腹部平坦，不画大块肌肉。过审处理：不露下身。不能像泥浴SPA、烧伤、深肤色。';
  const negs = W.negFacts('p', { asset_id: 'a', requirement: '' }, { assets: () => [{ id: 'a', description: desc }] });
  assert.deepEqual(negs, ['不画大块肌肉', '不露下身', '不能像泥浴SPA']);
  const checks = Object.fromEntries(Object.keys(R.REVIEW_CHECKS || {}).map((k) => [k, { ok: true, note: '看了' }]));
  const base = { verdict: 'pass', checks };
  const err = R.validateReview({ ...base, checklist: [] }, { negs });
  assert.match(err, /禁项要逐条对图.*不画大块肌肉/);
  const ok = R.validateReview({ ...base, checklist: negs.map((k) => ({ item: '禁项：' + k, expected: k, seen: '没有', ok: true })) }, { negs });
  assert.equal(ok, '');
});
