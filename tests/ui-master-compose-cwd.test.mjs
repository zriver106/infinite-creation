import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

// Set isolation before any application module is imported.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-ui-compose-cwd-'));
installGpuGuard();
writeTempIcConfig(tmp);
process.env.IC_DB = 'sqlite';
process.env.IC_DB_SQLITE_PATH = path.join(tmp, 'data', 'ic.db');
process.env.IC_MEDIA_DIR = path.join(tmp, 'data', 'projects');
const core = await import('../lib/core/index.js');
const { ensureUiMaster } = await import('../lib/core/ui-master-compose.js');

test('native UI composition works from an external Agent workspace and reuses the saved master', () => {
  assert.equal(core.DATA_DIR, path.join(tmp, 'data'));
  const project = core.Projects.create({ name: 'isolated-ui-cwd' });
  const shot = core.Shots.create(project.id, {
    chapter: '第1章', idx: 1, duration: 1.5,
    visual: '插入：11:00。', mode: 'ui_insert',
    brief: { mode: 'ui_insert' },
  });
  const workspace = path.join(tmp, 'agent-workspace');
  fs.mkdirSync(workspace);
  const cwd = process.cwd();
  try {
    process.chdir(workspace);
    const result = ensureUiMaster(project.id, core.Shots.get(shot.id));
    assert.equal(result.composed, true);
    const bytes = fs.readFileSync(path.join(core.projectDir(project.id), result.asset.image_path));
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(bytes.readUInt32BE(16), 1920);
    assert.equal(bytes.readUInt32BE(20), 1080);
    assert.equal(ensureUiMaster(project.id, core.Shots.get(shot.id)).composed, false);
  } finally { process.chdir(cwd); }
});

test('UI-only batch reports persisted completion and retry preserves the selected clip', async () => {
  const { createToolRuntime, runTool } = await import('../lib/agent/tools.js');
  const project = core.Projects.create({ name: 'isolated-ui-batch' });
  const shot = core.Shots.create(project.id, {
    chapter: '第1章', idx: 1, duration: 1, visual: '插入：11:00。', mode: 'ui_insert',
  });
  const ctx = createToolRuntime({ projectId: project.id, chapter: '第1章', isAborted: () => false });
  // 12-11：系统合成的母版先待审，本镜停在「待审图」：不出片、不算失败
  const waiting = JSON.parse(await runTool(ctx, 'generate_chapter_videos', { chapter: '第1章' }));
  assert.equal(waiting.generated, 0);
  assert.equal(waiting.failed, 0);
  assert.equal(waiting.remaining, 1);
  assert.equal(waiting.ui_waiting_review, 1);
  assert.match(waiting.note, /待审图/);
  assert.match(core.Shots.get(shot.id).error, /待审图/);
  assert.notEqual(core.Shots.get(shot.id).status, 'failed');
  // 人工审过（资产出图 approve）→ 写回定稿 → 出片
  const { manualApprove } = await import('../lib/agent/asset-image.js');
  const masterId = waiting.ui_inserts[0].master_id;
  await manualApprove(project.id, masterId, { reason: '看过，字和版式对' });
  assert.equal(core.Assets.get(masterId).status, 'done');
  const first = JSON.parse(await runTool(ctx, 'generate_chapter_videos', { chapter: '第1章' }));
  assert.equal(first.remaining, 0);
  assert.equal(first.generated, 1);
  assert.equal(first.failed, 0);
  assert.doesNotMatch(first.note, /依赖资产未完成/);
  const selected = core.Shots.get(shot.id).video_path;
  assert.ok(selected);
  const second = JSON.parse(await runTool(ctx, 'generate_chapter_videos', { chapter: '第1章' }));
  assert.equal(second.remaining, 0);
  assert.equal(second.generated, 0);
  assert.equal(core.Shots.get(shot.id).video_path, selected);
});

test('failed UI composition is reported as failure rather than an asset wait', async () => {
  const { createToolRuntime, runTool } = await import('../lib/agent/tools.js');
  const project = core.Projects.create({ name: 'isolated-ui-failure' });
  const shot = core.Shots.create(project.id, {
    chapter: '第1章', idx: 1, duration: 1, visual: '', mode: 'ui_insert',
  });
  const ctx = createToolRuntime({ projectId: project.id, chapter: '第1章', isAborted: () => false });
  const result = JSON.parse(await runTool(ctx, 'generate_chapter_videos', { chapter: '第1章' }));
  assert.equal(result.remaining, 1);
  assert.equal(result.failed, 1);
  assert.match(result.note, /合成失败/);
  assert.equal(core.Shots.get(shot.id).status, 'failed');
});
