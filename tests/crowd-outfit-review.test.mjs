// 总导 12-12 6-22 / 12-34：带人场景图里路人穿有名人物同款（浅蓝衬衫、酒红工装），模型照抄。审图逐个比。
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('crowdOutfitFacts 列同地点有名人物服装；validateReview 带人场景判过要有「群演衣着」行', async () => {
  const W = await import('../lib/core/asset-image-work.js');
  const R = await import('../lib/agent/asset-image-review-mcp.js');
  const assets = [
    { id: 's', category: 'scene', name: '公司办公室·上班满员', description: '约 12–15 名成年人坐在工位上' },
    { id: 'e', category: 'scene', name: '公司办公室·空场主视角', description: '空场不带人' },
    { id: 'h', category: 'costume', name: '韩某·上班装', description: '黑色短发，刘海斜搭。浅蓝色长袖纯色衬衫（尖角翻领）。深灰西裤' },
    { id: 'u', category: 'costume', name: '系统·光幕A版', description: '蓝色半透明光幕' },
  ];
  const shots = [{ status: 'done', scene_ids: '["e"]', costume_ids: '["h","u"]' }, { status: 'obsolete', scene_ids: '["s"]', costume_ids: '["x"]' }];
  const f = W.crowdOutfitFacts('p', { asset_id: 's', name: '公司办公室·上班满员', kind: 'scene' }, { assets: () => assets, shots: () => shots });
  assert.deepEqual(f, [{ name: '韩某·上班装', desc: '浅蓝色长袖纯色衬衫（尖角翻领）' }]);
  assert.deepEqual(W.crowdOutfitFacts('p', { asset_id: 'e', name: '公司办公室·空场主视角', kind: 'scene' }, { assets: () => assets, shots: () => shots }), []);
  const checks = Object.fromEntries(Object.keys(R.REVIEW_CHECKS || {}).map((k) => [k, { ok: true, note: '看了' }]));
  const base = { verdict: 'pass', checks };
  assert.match(R.validateReview({ ...base, checklist: [] }, { isScene: true, crowdNamed: 1 }), /群演衣着/);
  assert.equal(R.validateReview({ ...base, checklist: [{ item: '群演衣着', expected: '避开浅蓝衬衫', seen: '路人穿米色、棕色、深绿', ok: true }] }, { isScene: true, crowdNamed: 1 }), '');
});
