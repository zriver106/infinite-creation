// 12-12：有镜在等的资产先派，排在没人等的 _MV 前面；没派的报真实原因（排第几、前面是谁）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-blk-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');

test('candidateRows：被镜点名等的场景排在没人等的 _MV 前；queueReason 报排第几', async () => {
  const core = await import('../lib/core/index.js');
  const G = await import('../lib/core/asset-gaps.js');
  const W = await import('../lib/core/asset-image-work.js');
  const p = core.Projects.create({ name: '先派挡路的', auto_script: false });
  const mv = core.Assets.create(p.id, { name: '出租屋_MV', category: 'scene', status: 'pending' });
  const sc = core.Assets.create(p.id, { name: '综合楼', category: 'scene', status: 'pending' });
  G.mergeGapList(p.id, { items: [
    { kind: 'scene', name: '出租屋_MV', requirement: '多视角', need_image: true, asset_id: mv.id },
    { kind: 'scene', name: '综合楼', requirement: '空场', need_image: true, asset_id: sc.id },
  ] }, { job_id: 't' });
  core.Chapters.create(p.id, { title: '第30章', script: 'x' });
  const s = core.Shots.create(p.id, { chapter: '第30章', idx: 26, visual: '近景。' });
  core.Shots.update(s.id, { error: '缺图：资产「综合楼」还没出图' });
  const w = { items: {}, threads: {}, running: true };
  const names = W.candidateRows(p.id, w).map((r) => r.name);
  assert.ok(names.indexOf('综合楼') < names.indexOf('出租屋_MV'), names.join(','));
  assert.match(W.queueReason(p.id, sc.id, w), /排第 1 个/);
  assert.match(W.queueReason(p.id, mv.id, w), /排第 2 个，前面：综合楼/);
});

test('skipPick：UI 母版、作废资产、已有图且工作台没派过的不挑；工作台派过的照常', async () => {
  const W = await import('../lib/core/asset-image-work.js');
  const w = { items: { done2: { status: 'passed' } } };
  assert.match(W.skipPick({ name: '江澈的手机·屏幕·扣款成功·正视UI母版' }, w, { status: 'pending' }), /UI 母版/);
  assert.match(W.skipPick({ name: '旧手机' }, w, { status: 'archived' }), /作废/);
  assert.match(W.skipPick({ name: 'L01_MV', asset_id: 'done1' }, w, { status: 'done', image_path: 'a.png' }), /已有图/);
  assert.equal(W.skipPick({ name: '浴巾', asset_id: 'done2' }, w, { status: 'done', image_path: 'a.png' }), '', '工作台派过的（在重出）照常');
  assert.equal(W.skipPick({ name: '交车专员的手机', asset_id: 'x' }, w, { status: 'pending', image_path: '' }), '');
  assert.equal(W.skipPick({ name: '系统·光幕·升级' }, w, { status: 'pending' }), '', '光幕不是 UI 母版，照常派');
});
