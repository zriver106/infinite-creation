// 总导 12-13 排第二：导出立即返回任务号、后台跑；音轨核对整集解码改异步，不卡 4610 事件循环
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('导出接口：async=true 登记任务后马上返回 job_id 和导出路径；不带 async 仍等跑完', () => {
  const src = fs.readFileSync(new URL('../app/api/projects/[id]/export/route.js', import.meta.url), 'utf8');
  assert.match(src, /body\.async === true/);
  assert.match(src, /onCreate: \(j\) => resolveJob\(j\)/);
  assert.match(src, /queued: true, job_id: job\.id, export_path: outRel/);
  assert.match(src, /const \{ interpQueued, pruned \} = await finish\(\);/);
  const page = fs.readFileSync(new URL('../app/pages/ShotsTab.jsx', import.meta.url), 'utf8');
  assert.match(page, /async: true \}\);/); assert.match(page, /\/jobs\/' \+ r\.job_id/);
  const studio = fs.readFileSync(new URL('../studio/src/pages/ShotsPage.jsx', import.meta.url), 'utf8');
  assert.match(studio, /async: true \}\);/); assert.match(studio, /\/jobs\/' \+ r\.job_id/);
});

test('runInlineJob：onCreate 在任务登记后立刻拿到任务行', async () => {
  process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-expasync-'));
  const core = await import('../lib/core/index.js');
  const { runInlineJob } = await import('../lib/agent/job-runner.js');
  const p = core.Projects.create({ name: 'ea', auto_script: false });
  let seen = null; let release;
  const gate = new Promise((r) => { release = r; });
  const run = runInlineJob({ projectId: p.id, type: 'export', onCreate: (j) => { seen = j; } }, async () => { await gate; return { ok: true }; });
  assert.ok(seen && seen.id, '任务体还没跑完就拿到任务号');
  assert.equal(core.Jobs.get(seen.id).status, 'running');
  release(); await run;
  assert.equal(core.Jobs.get(seen.id).status, 'done');
});

test('音轨核对：整集解码用异步 execFile，不用 execFileSync', () => {
  const src = fs.readFileSync(new URL('../lib/core/audio-qa.js', import.meta.url), 'utf8');
  const i = src.indexOf('export async function dropSilentSegments');
  const body = src.slice(i, src.indexOf('\n}', i));
  assert.ok(!/execFileSync/.test(body)); assert.match(body, /execFile\('ffmpeg'/);
});
