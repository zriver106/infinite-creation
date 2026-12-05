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
