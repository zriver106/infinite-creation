// 出图工作台审合成 UI 母版（12-11）：GET 列出待审的合成母版；approve 写回定稿；reject_ui_master 作废、解绑、停在缺图，
// 之后 ensureUiMaster 和出片入口都不再用这张；带 kind 退回时按新版式重新合成一张（待审）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-ui-review-panel-'));
installGpuGuard();
writeTempIcConfig(tmp);
process.env.IC_DB = 'sqlite';
process.env.IC_DB_SQLITE_PATH = path.join(tmp, 'data', 'ic.db');
process.env.IC_MEDIA_DIR = path.join(tmp, 'data', 'projects');
const ROOT = process.cwd();
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/')) return next(pathToFileURL(path.join(ROOT, spec.slice(2))).href, ctx);
    if (spec === 'next/server') return next('next/server.js', ctx);
    return next(spec, ctx);
  },
});

const core = await import('../lib/core/index.js');
const { ensureUiMaster, pendingUiMasters } = await import('../lib/core/ui-master-compose.js');
const { uiMasterOfShot } = await import('../lib/core/ui-insert.js');
const AI = await import('../lib/agent/asset-image.js');
const W = await import('../lib/core/asset-image-work.js');
const route = await import('../app/api/projects/[id]/asset-images/route.js');

const ctxOf = (id) => ({ params: Promise.resolve({ id }) });
const get = async (id) => (await route.GET(new Request('http://x/'), ctxOf(id))).json();
const post = async (id, body) => { const r = await route.POST(new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }), ctxOf(id)); return { status: r.status, body: await r.json() }; };
const mkShot = (pid, idx, text = '余额：12,345.00元') => core.Shots.create(pid, { chapter: '第1章', idx, duration: 1.5, visual: '插入：' + text + '。', mode: 'ui_insert' });

test('GET 列出待审的合成母版（图、名字、版式、字、用到的镜），approve 后不再列', async () => {
  const p = core.Projects.create({ name: 'ui-review-list' });
  const s1 = mkShot(p.id, 1); const s2 = mkShot(p.id, 2);
  const c = ensureUiMaster(p.id, core.Shots.get(s1.id));
  assert.equal(c.composed, true);
  assert.equal(ensureUiMaster(p.id, core.Shots.get(s2.id)).composed, false);   // 同字同版式复用
  const g = await get(p.id);
  assert.equal(g.ui_masters.length, 1);
  const m = g.ui_masters[0];
  assert.equal(m.asset_id, c.asset.id);
  assert.equal(m.kind, 'app'); assert.equal(m.kind_label, '手机App页');
  assert.match(m.text, /12,345\.00/);
  assert.ok(m.image_path && fs.existsSync(path.join(core.projectDir(p.id), m.image_path)));
  assert.deepEqual(m.shots.map((x) => x.idx), [1, 2]);
  assert.equal(m.can_approve, true);
  assert.equal(m.work_status, 'needs_human');
  const r = await post(p.id, { action: 'approve', asset_id: m.asset_id, reason: '字和版式对' });
  assert.equal(r.status, 200);
  assert.equal(core.Assets.get(m.asset_id).status, 'done');
  assert.equal((await get(p.id)).ui_masters.length, 0);
});

test('reject_ui_master：作废、记变更、解绑，镜停在缺图；ensureUiMaster 不再用也不重合成同一张；出片入口不出片', async () => {
  const p = core.Projects.create({ name: 'ui-review-reject' });
  const s1 = mkShot(p.id, 1);
  const c = ensureUiMaster(p.id, core.Shots.get(s1.id));
  const aid = c.asset.id;
  assert.equal((await post(p.id, { action: 'reject_ui_master', asset_id: aid })).status, 400);   // 没原因
  assert.equal((await post(p.id, { action: 'reject_ui_master', asset_id: aid, reason: 'x', kind: 'app' })).status, 400);   // 同版式
  const r = await post(p.id, { action: 'reject_ui_master', asset_id: aid, reason: '余额应在卡片中间，版式不对' });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'rejected');
  assert.deepEqual(r.body.shots.map((x) => x.idx), [1]);
  const a = core.Assets.get(aid);
  assert.equal(a.status, 'archived');
  assert.equal(a.params.ui_master.rejected.reason, '余额应在卡片中间，版式不对');
  const logs = core.getDb().prepare("SELECT source FROM change_logs WHERE entity='asset' AND entity_id=?").all(aid).map((x) => x.source);
  assert.ok(logs.some((x) => /reject_ui_master/.test(x)), '资产变更记录里有退回');
  const s = core.Shots.get(s1.id);
  assert.ok(!s.prop_ids.includes(aid));
  assert.equal(s.status, 'pending');
  assert.match(s.error, /缺图.*已退回/);
  assert.equal(W.loadWork(p.id).items[aid].status, 'rejected');
  assert.equal(pendingUiMasters(p.id).length, 0);
  await assert.rejects(AI.manualApprove(p.id, aid, { reason: '误点' }), /已退回/);
  // 绑回去也不算本镜母版
  core.Shots.update(s1.id, { prop_ids: [aid] });
  assert.equal(uiMasterOfShot(core.Shots.get(s1.id), core.Assets.list(p.id)), null);
  const before = core.Assets.list(p.id).length;
  const e = ensureUiMaster(p.id, core.Shots.get(s1.id));
  assert.equal(e.blocked, true); assert.equal(e.composed, false);
  assert.equal(core.Assets.list(p.id).length, before, '同字同版式不重合成');
  // 出片入口：不出片、不算失败
  const { createToolRuntime, runTool } = await import('../lib/agent/tools.js');
  const ctx = createToolRuntime({ projectId: p.id, chapter: '第1章', isAborted: () => false });
  const out = JSON.parse(await runTool(ctx, 'generate_chapter_videos', { chapter: '第1章' }));
  assert.equal(out.generated, 0); assert.equal(out.failed, 0); assert.equal(out.remaining, 1);
  assert.equal(out.ui_inserts[0].rejected, true);
  const s3 = core.Shots.get(s1.id);
  assert.notEqual(s3.status, 'failed'); assert.ok(!s3.video_path);
  assert.match(s3.error, /已退回/);
});

test('reject_ui_master 带 kind：按新版式重新合成一张（待审），列表里换成新的', async () => {
  const p = core.Projects.create({ name: 'ui-review-redo' });
  const s1 = mkShot(p.id, 1); const s2 = mkShot(p.id, 2);
  const old = ensureUiMaster(p.id, core.Shots.get(s1.id)).asset;
  ensureUiMaster(p.id, core.Shots.get(s2.id));
  const r = await post(p.id, { action: 'reject_ui_master', asset_id: old.id, reason: '要做成通知条', kind: 'phone' });
  assert.equal(r.status, 200);
  assert.equal(r.body.recomposed.length, 2);
  const nid = r.body.recomposed[0].asset_id;
  assert.notEqual(nid, old.id);
  assert.equal(r.body.recomposed[1].asset_id, nid, '两镜共用新合成的一张');
  const n = core.Assets.get(nid);
  assert.equal(n.status, 'review'); assert.equal(n.params.ui_master.kind, 'phone');
  assert.ok(core.Shots.get(s1.id).prop_ids.includes(nid));
  const list = (await get(p.id)).ui_masters;
  assert.deepEqual(list.map((x) => x.asset_id), [nid]);
  assert.deepEqual(list[0].shots.map((x) => x.idx), [1, 2]);
  // 新的这张再走 ensureUiMaster 照常复用，不被旧的退回挡住
  assert.equal(ensureUiMaster(p.id, core.Shots.get(s1.id)).asset.id, nid);
});
