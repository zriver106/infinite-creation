// 整章完整才交付（总导 12-05）：缺片/没选片的章不写交付目录，只留 exports
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-delcomp-'));
writeTempIcConfig(tmp);
let core; let D;
before(async () => { core = await import('../lib/core/index.js'); D = await import('../lib/core/delivery.js'); });

test('有镜没出片 → 交付跳过、交付目录不写；出齐了 chapterGaps 为空', async () => {
  const p = core.Projects.create({ name: '交付门槛' }).id;
  const dir = path.join(tmp, '交付'); fs.mkdirSync(dir, { recursive: true });
  core.Projects.setContextKey(p, 'delivery_enabled', true); core.Projects.setContextKey(p, 'delivery_dir', dir);
  const a = core.Shots.create(p, { chapter: '第3章', idx: 1, visual: 'x' }); const b = core.Shots.create(p, { chapter: '第3章', idx: 2, visual: 'y' });
  core.Shots.update(a.id, { status: 'done', video_path: 'shots/a.mp4' });
  const r = await D.deliverChapterExport({ projectId: p, chapterTitle: '第3章', exportRel: 'exports/x.mp4', skipAudioQa: true });
  assert.equal(r.status, 'skipped'); assert.match(r.reason, /第2镜（没出片）/);
  assert.equal(fs.readdirSync(dir).length, 0);
  core.Shots.update(b.id, { status: 'done', video_path: 'shots/b.mp4' });
  assert.deepEqual(D.chapterGaps(p, '第3章'), []);
});

test('预出片（delivery_preview=480p）：也交到 交付目录\EP<N>.mp4、不转 1080/30、旧 EP 归档、不建预出片子目录', async () => {
  const p = core.Projects.create({ name: '预出片交付' }).id;
  const dir = path.join(tmp, '交付预'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'EP4.mp4'), 'old-main');
  core.Projects.setContextKey(p, 'delivery_dir', dir); core.Projects.setContextKey(p, 'delivery_preview', '480p');
  const s = core.Shots.create(p, { chapter: '第4章', idx: 1, visual: 'x' }); core.Shots.update(s.id, { status: 'done', video_path: 'shots/a.mp4' });
  const pd = core.projectDir(p); fs.mkdirSync(path.join(pd, 'exports'), { recursive: true }); fs.writeFileSync(path.join(pd, 'exports', 'c4.mp4'), 'preview-480');
  let specCalled = false;
  const r = await D.deliverChapterExport({ projectId: p, chapterTitle: '第4章', exportRel: 'exports/c4.mp4', skipAudioQa: true, deps: { ensureSpec: (x) => { specCalled = true; return x; } } });
  assert.equal(r.status, 'ok', JSON.stringify(r));
  assert.equal(specCalled, false);
  assert.equal(fs.readFileSync(path.join(dir, 'EP4.mp4'), 'utf8'), 'preview-480');
  assert.equal(fs.existsSync(path.join(dir, '预出片')), false);
  assert.equal(fs.readFileSync(r.result ? r.result.archivePath : core.readDeliveryLog(p, 1)[0].archivePath, 'utf8'), 'old-main');
});

test('交付未启用也记一条日志', async () => {
  const p = core.Projects.create({ name: '交付关' }).id;
  core.Projects.setContextKey(p, 'delivery_enabled', false);
  const r = await D.deliverChapterExport({ projectId: p, chapterTitle: '第1章', exportRel: 'exports/x.mp4', skipAudioQa: true });
  assert.equal(r.status, 'skipped');
  assert.match(fs.readFileSync(D.deliveryLogPath(p), 'utf8'), /交付未启用/);
});
