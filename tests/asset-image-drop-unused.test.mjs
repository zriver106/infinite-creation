// 关单（12-12）：没有现役镜在用的行才能关；作废镜不算；在途的先撤回
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-drop-'));
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' }, agent: { runtime: 'claude' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = cfgPath;
let core, W, AI;
before(async () => { core = await import('../lib/core/index.js'); W = await import('../lib/core/asset-image-work.js'); AI = await import('../lib/agent/asset-image.js'); });

test('drop_unused：有现役镜在用拒并列镜号；只挂作废镜可关；在途拒；没原因拒', async () => {
  const p = core.Projects.create({ name: '关单', auto_script: false });
  const a = core.Assets.create(p.id, { category: 'prop', name: '手机·屏幕·旧内容·正视UI母版' });
  const s = core.Shots.create(p.id, { chapter: '第1章', idx: 3, prop_ids: [a.id] });
  const w = W.loadWork(p.id);
  w.items[a.id] = { name: a.name, lane: 'prop', steps: ['main'], stepIdx: 0, step: 'main', round: 3, approved: {}, returns: [], history: [], status: 'needs_human', thread: 'H3-1' };
  W.saveWork(p.id, w);
  await assert.rejects(AI.dropUnused(p.id, a.id, {}), /关单原因/);
  await assert.rejects(AI.dropUnused(p.id, a.id, { reason: '没人用' }), /现役镜在用.*第1章镜3/);
  core.Shots.update(s.id, { status: 'obsolete' });
  const w2 = W.loadWork(p.id); w2.items[a.id].status = 'sent'; W.saveWork(p.id, w2);
  await assert.rejects(AI.dropUnused(p.id, a.id, { reason: '没人用' }), /先撤回/);
  const w3 = W.loadWork(p.id); w3.items[a.id].status = 'needs_human'; W.saveWork(p.id, w3);
  const r = await AI.dropUnused(p.id, a.id, { reason: '只挂在作废镜上' });
  assert.equal(r.status, 'dropped');
  assert.equal(W.loadWork(p.id).items[a.id].status, 'dropped');
  assert.equal(core.Assets.get(a.id).status, 'archived');
});
