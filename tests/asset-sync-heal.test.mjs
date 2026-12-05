// 同步认人不认目标里已归档的；已有映射指向归档的重复槽时自愈，子资产的 parent_id 跟着改（12-05 站位：「江澈·第二天」挂到归档的重复江澈下）
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-syncheal-'));
writeTempIcConfig(tmp);
let core; let sync;
before(async () => { core = await import('../lib/core/index.js'); sync = await import('../lib/core/asset-sync.js'); });

test('映射指向归档的重复槽 → 改指在用的同名角色，子服装 parent_id 跟着改', () => {
  const src = core.Projects.create({ name: 'src' }).id; const tgt = core.Projects.create({ name: 'tgt' }).id;
  const sJc = core.Assets.create(src, { category: 'character', name: '江澈' }).id;
  const sD2 = core.Assets.create(src, { category: 'costume', name: '江澈·第二天', parent_id: sJc }).id;
  const tDup = core.Assets.create(tgt, { category: 'character', name: '江澈' }).id;   // 归档的重复槽
  const tMain = core.Assets.create(tgt, { category: 'character', name: '江澈' }).id;
  core.Assets.update(tMain, { image_path: 'assets/characters/jc.png' });
  const tD2 = core.Assets.create(tgt, { category: 'costume', name: '江澈·第二天', parent_id: tDup }).id;
  core.Projects.setContextKey(tgt, 'archived_asset_ids', [tDup]);
  core.Projects.setContextKey(tgt, 'asset_sync', { source: src, map: { [sJc]: tDup, [sD2]: tD2 }, last_at: Date.now() + 1e9 });
  const dry = sync.syncAssetsFrom(tgt, { source: src, dryRun: true });
  assert.deepEqual(dry.healed.map((h) => [h.from, h.to]), [[tDup, tMain]]);
  assert.ok(dry.plan.some((x) => x.source_id === sD2 && x.action === 'update'));
  sync.syncAssetsFrom(tgt, { source: src });
  assert.equal(core.Assets.get(tD2).parent_id, tMain);
});

test('第一次同步（映射空）不认归档的同名槽', () => {
  const src = core.Projects.create({ name: 'src2' }).id; const tgt = core.Projects.create({ name: 'tgt2' }).id;
  const sJc = core.Assets.create(src, { category: 'character', name: '许曼宁' }).id;
  const tDup = core.Assets.create(tgt, { category: 'character', name: '许曼宁' }).id;
  const tMain = core.Assets.create(tgt, { category: 'character', name: '许曼宁' }).id;
  core.Projects.setContextKey(tgt, 'archived_asset_ids', [tDup]);
  const dry = sync.syncAssetsFrom(tgt, { source: src, dryRun: true });
  assert.equal(dry.plan.find((x) => x.source_id === sJc).target_id, tMain);
});
