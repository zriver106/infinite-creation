// 人工结单（站位 12-05）：图已人工入库，出图任务这一行结掉；在途的要先 cancel，资产没图不让结
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-md-'));
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' }, agent: { runtime: 'claude' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = cfgPath;
let core, W, AI;
before(async () => { core = await import('../lib/core/index.js'); W = await import('../lib/core/asset-image-work.js'); AI = await import('../lib/agent/asset-image.js'); });

test('manual_done：等人工的行结单为 passed；在途、没图、没原因都拒', async () => {
  const p = core.Projects.create({ name: '结单', auto_script: false });
  const a = core.Assets.create(p.id, { category: 'prop', name: '手机·屏幕·回复还没定' });
  const w = W.loadWork(p.id);
  w.items[a.id] = { name: a.name, lane: 'prop', steps: ['main'], stepIdx: 0, step: 'main', round: 5, approved: {}, returns: [], history: [], status: 'sent', thread: 'H3-1' };
  W.saveWork(p.id, w);
  await assert.rejects(AI.manualDone(p.id, a.id, { reason: '本机合成' }), /先 cancel/);
  const w2 = W.loadWork(p.id); w2.items[a.id].status = 'needs_human'; W.saveWork(p.id, w2);
  await assert.rejects(AI.manualDone(p.id, a.id, { reason: '本机合成' }), /还没有图/);
  await assert.rejects(AI.manualDone(p.id, a.id, {}), /结单原因/);
  core.Assets.update(a.id, { image_path: 'assets/props/x.png', status: 'done' });
  const r = await AI.manualDone(p.id, a.id, { reason: '拿已审的前一屏当底，本机合成新气泡，经 assets/upload 入库' });
  assert.equal(r.status, 'passed');
  const it = W.loadWork(p.id).items[a.id];
  assert.equal(it.manual_done, true); assert.equal(it.history.slice(-1)[0].action, 'manual_done');
});
