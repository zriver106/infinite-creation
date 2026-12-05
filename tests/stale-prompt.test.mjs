// 提示词过期：绑定人物/服装描述在提示词写入之后改过 → 退回（12-05 总导：5-23/5-27 支架青年）
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-stale-'));
writeTempIcConfig(tmp);
let prov; let core; let sync;
before(async () => { prov = await import('../lib/core/shot-provenance.js'); core = await import('../lib/core/index.js'); sync = await import('../lib/core/asset-sync.js'); });

const L = (ts, field, b, a) => ({ ts, source: 'x', action: 'update', before: JSON.stringify({ [field]: b }), after: JSON.stringify({ [field]: a }), meta: null });

test('描述比提示词新 → 报；提示词更新过的不报', () => {
  const shot = { id: 's', video_prompt: 'P2', character_ids: ['a'], costume_ids: [] };
  const assets = [{ id: 'a', category: 'character', name: '拿手机支架的青年', description: 'D2' }];
  const logs = { 's': [L(100, 'video_prompt', '', 'P2')], 'a': [L(50, 'description', '', 'D1'), L(200, 'description', 'D1', 'D2')] };
  assert.deepEqual(prov.stalePromptAssets(shot, { assets, logsOf: (_e, id) => logs[id] || [] }).map((x) => x.name), ['拿手机支架的青年']);
  logs.s.push(L(300, 'video_prompt', 'P2', 'P3')); shot.video_prompt = 'P3';
  assert.deepEqual(prov.stalePromptAssets(shot, { assets, logsOf: (_e, id) => logs[id] || [] }), []);
});

test('同步：映射过、updated_at 不新但描述和目标不一样的也带上', () => {
  const src = core.Projects.create({ name: 's' }).id; const tgt = core.Projects.create({ name: 't' }).id;
  const a = core.Assets.create(src, { category: 'character', name: '青年', description: '新描述' }).id;
  const b = core.Assets.create(tgt, { category: 'character', name: '青年', description: '旧描述' }).id;
  core.Projects.setContextKey(tgt, 'asset_sync', { source: src, map: { [a]: b }, last_at: Date.now() + 1e9 });
  const r = sync.syncAssetsFrom(tgt, { source: src, dryRun: true });
  assert.ok(r.plan.some((x) => x.source_id === a && x.action === 'update'));
});
