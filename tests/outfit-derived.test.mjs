// 12-12 口罩已摘下：派生服装槽底图被换成人物的脸，出图整身重画、审图判过。底图要是原服装定稿；出图照同一身；审图逐件对。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-outfit-'));
const core = await import('../lib/core/index.js');
const W = await import('../lib/core/asset-image-work.js');
const { validateReview, REVIEW_CHECKS } = await import('../lib/agent/asset-image-review-mcp.js');

test('「同「X」那一身」的派生槽：底图认原服装（哪怕 base_ref 登记成了脸），算 outfit；出图文字照同一身', () => {
  const p = core.Projects.create({ name: '派生服装', auto_script: false });
  const face = core.Assets.create(p.id, { category: 'character', name: '江澈' }); core.Assets.update(face.id, { image_path: 'f.png' });
  const cos = core.Assets.create(p.id, { category: 'costume', name: '江澈·戴鸭舌帽和口罩', parent_id: face.id }); core.Assets.update(cos.id, { image_path: 'c.png' });
  const slot = core.Assets.create(p.id, { category: 'costume', name: '江澈·戴鸭舌帽和口罩·口罩已摘下', parent_id: face.id });
  const row = { kind: 'costume', name: slot.name, asset_id: slot.id, requirement: '同「江澈·戴鸭舌帽和口罩」那一身（同一张脸、同样的衣服和颜色），只是口罩已摘下', base_ref: { asset_id: face.id, role: 'face', name: '江澈' } };
  assert.equal(W.resolveBaseRef(p.id, row).asset_id, cos.id);
  assert.equal(W.outfitBase(p.id, row).id, cos.id);
  const t = W.buildDispatchText(row, { step: 'main', round: 1, refRemote: 'ref/base.png', outfit: true, kind: 'character' });
  assert.match(t, /同一身衣服/); assert.match(t, /帽子、上衣、下装、鞋、发型、配饰/); assert.doesNotMatch(t, /文字只决定衣服/);
  // 普通服装（底图是脸）不算 outfit
  assert.equal(W.outfitBase(p.id, { kind: 'costume', name: '江澈·西装', asset_id: 'x', requirement: '一身西装', base_ref: { asset_id: face.id } }), null);
});

test('审图：派生服装判过要逐件对照 帽子、上衣、下装、鞋、发型、配饰', () => {
  const checks = Object.fromEntries(Object.keys(REVIEW_CHECKS).map((k) => [k, { ok: true, note: '看过' }]));
  const base = { verdict: 'pass', checks };
  assert.match(validateReview({ ...base, checklist: [] }, { hasBase: true, isPerson: true, outfit: true }), /逐件对底图/);
  const full = ['帽子', '上衣', '下装', '鞋', '发型', '配饰'].map((item) => ({ item, expected: 'x', seen: 'x', ok: true }));
  assert.equal(validateReview({ ...base, checklist: full }, { hasBase: true, isPerson: true, outfit: true }), '');
  const bad = full.map((x) => (x.item === '下装' ? { ...x, seen: '深灰长裤', ok: false } : x));
  assert.match(validateReview({ ...base, checklist: bad }, { hasBase: true, isPerson: true, outfit: true }), /不过的项/);
  assert.equal(validateReview({ ...base, checklist: [] }, { hasBase: true, isPerson: true }), '', '非派生照旧');
});

test('退回重出不动资产现有定稿（总导 12-12 浴巾图 r4 被撤成没图）；撤掉的图能用 restore_revoked 放回', async () => {
  const src = fs.readFileSync(new URL('../lib/agent/asset-image.js', import.meta.url), 'utf8');
  assert.match(src, /passedByAutoReview\(it, it\.pre_return\.round\)/);
  const { passedByAutoReview } = await import('../lib/agent/asset-image.js');
  const mask = { step: 'main', history: [{ action: 'review', step: 'main', round: 1, verdict: 'pass' }] };
  const towel = { step: 'main', history: [{ action: 'review', step: 'main', round: 4, verdict: 'return' }, { action: 'manual_approve', step: 'main', round: 4 }] };
  assert.equal(passedByAutoReview(mask, 1), true, '口罩 r1 自动审过写回：退回时撤回');
  assert.equal(passedByAutoReview(towel, 4), false, '浴巾 r4 人工判过的定稿：退回时不动');
  const A = await import('../lib/agent/asset-image.js');
  const p = core.Projects.create({ name: '恢复撤图', auto_script: false });
  const ch = core.Assets.create(p.id, { name: '某人', category: 'character', status: 'done' });
  const a = core.Assets.create(p.id, { name: '某人·浴巾', category: 'costume', status: 'pending', parent_id: ch.id });
  const rel = 'assets/costumes/x.png'; const abs = path.join(core.projectDir(p.id), rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, 'png');
  const w = W.loadWork(p.id); w.items[a.id] = { name: a.name, lane: 'person', steps: ['main'], stepIdx: 0, step: 'main', round: 5, status: 'needs_human', approved: {}, returns: [], history: [{ at: 1, action: 'revoke_on_return', removed: rel, restored: '' }] }; W.saveWork(p.id, w);
  const r = await A.restoreRevoked(p.id, a.id, '恢复 r4');
  assert.equal(r.restored, rel);
  const now = core.Assets.get(a.id); assert.equal(now.image_path, rel); assert.equal(now.status, 'done');
  assert.equal(W.loadWork(p.id).items[a.id].status, 'needs_human', '工作台这一行状态不动');
});
