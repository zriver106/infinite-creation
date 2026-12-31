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

test('Rule 17A: delivery_upscale 默认 lanczos；local_1080p 直通本地 AI 超分、fps 不符仅转帧率、不可用时回退 lanczos', async () => {
  assert.equal(core.readDeliverySettings({ context: {} }).upscale, 'lanczos');
  assert.equal(core.readDeliverySettings({ context: { delivery_upscale: 'local_1080p' } }).upscale, 'local_1080p');
  assert.ok(core.UI_CONTEXT_KEYS.includes('delivery_upscale'));

  const src = path.join(tmp, 'ep31.mp4');
  const up = path.join(tmp, 'ep31_1080p.mp4');
  fs.writeFileSync(src, '720p');
  fs.writeFileSync(up, '1080p');

  // 1) local_1080p 成功且已 1920x1080@30 → 直接返回 _1080p.mp4，不调 lanczos
  const ffCalls1 = [];
  const r1 = await D.ensureDeliverySpec(src, {
    upscale: 'local_1080p',
    projectId: 'p1',
    deps: {
      probe: async (f) => (f === up ? { width: 1920, height: 1080, fps: 30 } : { width: 1280, height: 720, fps: 30 }),
      upscaleLocal: async () => ({ outputAbs: up, reused: false }),
      ffmpeg: async (args) => { ffCalls1.push(args); },
    },
  });
  assert.equal(r1, up);
  assert.equal(ffCalls1.length, 0);

  // 2) local_1080p 返回 24fps → 仅补 fps=30，不做 lanczos 放大
  const ffCalls2 = [];
  const r2 = await D.ensureDeliverySpec(src, {
    upscale: 'local_1080p',
    projectId: 'p1',
    deps: {
      probe: async (f) => (f === up ? { width: 1920, height: 1080, fps: 24 } : { width: 1280, height: 720, fps: 24 }),
      upscaleLocal: async () => ({ outputAbs: up, reused: true }),
      ffmpeg: async (args) => { ffCalls2.push(args); },
    },
  });
  assert.equal(r2, path.join(tmp, 'ep31_1080p_1080p30.mp4'));
  assert.equal(ffCalls2.length, 1);
  assert.doesNotMatch(ffCalls2[0].join(' '), /lanczos/);
  assert.match(ffCalls2[0].join(' '), /fps=30/);

  // 3) local_1080p 失败/不可用 → 回退 lanczos 并输出标准 1920x1080@30
  const ffCalls3 = [];
  const r3 = await D.ensureDeliverySpec(src, {
    upscale: 'local_1080p',
    projectId: 'p1',
    deps: {
      probe: async () => ({ width: 1280, height: 720, fps: 30 }),
      upscaleLocal: async () => { throw new Error('本地超分暂未就绪'); },
      ffmpeg: async (args) => { ffCalls3.push(args); },
    },
  });
  assert.equal(r3, path.join(tmp, 'ep31_1080p30.mp4'));
  assert.equal(ffCalls3.length, 1);
  assert.match(ffCalls3[0].join(' '), /lanczos/);
});
