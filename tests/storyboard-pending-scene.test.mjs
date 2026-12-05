// J-004 口径（总导 12-05）：场景行已建、图还没出（pending）照常绑、照常写分镜；没图的镜到出片前再拦
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-pendscene-'));
writeTempIcConfig(tmp);
let core, tools;
before(async () => { core = await import('../lib/core/index.js'); tools = await import('../lib/agent/tools.js'); });

test('set_storyboard：场景 pending 没图也整批写入并绑上，不拒', async () => {
  const p = core.Projects.create({ name: '没图场景', auto_script: false });
  core.Projects.setContextKey(p.id, 'asset_binding', 'ic');
  core.Chapters.create(p.id, { title: '第14章', script: 'x' });
  const villa = core.Assets.create(p.id, { category: 'scene', name: '别墅客厅', status: 'pending' });
  const ok = core.Assets.create(p.id, { category: 'scene', name: '别墅门口', status: 'pending' });
  assert.ok(!villa.image_path);
  const ctx = tools.createToolRuntime({ projectId: p.id, chapter: '第14章' });
  await tools.runTool(ctx, 'set_storyboard', { shots: [
    { chapter: '第14章', idx: 1, visual: '空镜', scenes: ['别墅门口'] },
    { chapter: '第14章', idx: 2, visual: '空镜', scenes: ['别墅客厅'] }] });
  const ss = core.Shots.list(p.id).sort((a, b) => a.idx - b.idx);
  assert.equal(ss.length, 2);
  assert.deepEqual(ss[0].scene_ids, [ok.id]); assert.deepEqual(ss[1].scene_ids, [villa.id]);
});

test('A-007：服装、道具行 pending 没图也照常绑，不拒', async () => {
  const p = core.Projects.create({ name: '没图服装', auto_script: false });
  core.Projects.setContextKey(p.id, 'asset_binding', 'ic');
  core.Chapters.create(p.id, { title: '第15章', script: 'x' });
  const ch = core.Assets.create(p.id, { category: 'character', name: '甲' });
  const cos = core.Assets.create(p.id, { category: 'costume', name: '甲·西装', parent_id: ch.id, status: 'pending' });
  const pr = core.Assets.create(p.id, { category: 'prop', name: '合同', status: 'pending' });
  const sc = core.Assets.create(p.id, { category: 'scene', name: '会议室', status: 'pending' });
  const ctx = tools.createToolRuntime({ projectId: p.id, chapter: '第15章' });
  await tools.runTool(ctx, 'set_storyboard', { shots: [{ chapter: '第15章', idx: 1, visual: '甲签合同', characters: ['甲'], costumes: ['甲·西装'], props: ['合同'], scenes: ['会议室'] }] });
  const s = core.Shots.list(p.id)[0];
  assert.deepEqual(s.costume_ids, [cos.id]); assert.deepEqual(s.prop_ids, [pr.id]); assert.deepEqual(s.scene_ids, [sc.id]);
});
