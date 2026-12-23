// iter-1223-upscale-1080p：端到端验证 enqueueUpscale 按次指定 resolution='1080p' 透传火山、跳过已达标 1080p 原片/衍生版、且不误拦 1080p→2K。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-up1080-'));
const submittedPayloads = [];
let srvPort = 0;
const srv = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const bodyText = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'POST' && req.url === '/api/v1/tools-sync/request-media-upload-url') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ result: { file_id: 'mediakit://mock-file-1', upload_url: 'http://127.0.0.1:' + srvPort + '/upload' } }));
    }
    if (req.method === 'PUT' && req.url === '/upload') {
      res.statusCode = 200;
      return res.end('ok');
    }
    if (req.method === 'POST' && req.url === '/api/v1/tools/enhance-video') {
      submittedPayloads.push(JSON.parse(bodyText || '{}'));
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ task_id: 'mock-task-' + submittedPayloads.length }));
    }
    if (req.method === 'GET' && req.url.startsWith('/api/v1/tasks/')) {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ status: 'failed', error: { message: 'mock stop after submit' } }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
srvPort = srv.address().port;

process.env.IC_DATA_DIR = tmp;
process.env.IC_VOLC_MEDIAKIT_BASE = 'http://127.0.0.1:' + srvPort;
process.env.IC_UPSCALE_POLL_MS = '200';

const { projectDir } = await import('../lib/core/config.js');
const m = await import('../lib/core/upscale2k.js');

const ex = path.join(projectDir('p1080'), 'exports');
fs.mkdirSync(ex, { recursive: true });
const putStub = (name, w, h) => {
  const abs = path.join(ex, name);
  fs.writeFileSync(abs, 'stub-' + name);
  const st = fs.statSync(abs);
  (globalThis.__icUpscaleProbe ||= new Map()).set(abs + '|' + st.size + '|' + st.mtimeMs, { width: w, height: h, duration: 5 });
  return abs;
};

putStub('src720.mp4', 1280, 720);
putStub('src1080.mp4', 1920, 1080);
putStub('has1080.mp4', 1280, 720);
putStub('has1080_1080p.mp4', 1920, 1080);
fs.writeFileSync(path.join(ex, '.ic-versions.json'), JSON.stringify({
  version: 1,
  files: {
    'has1080_1080p.mp4': { upscaled_from: 'has1080.mp4', width: 1920, height: 1080 },
  },
  selected: {},
}));

after(() => {
  srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('enqueueUpscale：支持按次指定 1080p 透传火山；跳过已是 1080p 原片/衍生版，但不拦 1080p 升 2K', async () => {
  m.saveUpscaleSettings({ provider: 'volc', volc: { apiKey: 'unit-test-key-1080p', resolution: '2k' } });

  // 非法 resolution 立即 400
  await assert.rejects(() => m.enqueueUpscale('p1080', ['src720.mp4'], { resolution: '4k' }), /不支持的目标分辨率/);

  // 1) 按次传 resolution='1080p'（即使默认设置仍是 '2k'）：
  //    - src720.mp4 正常入队并向火山传 resolution:'1080p'
  //    - src1080.mp4 已是 1920×1080 → 跳过
  //    - has1080.mp4 已有 1080p 升级版 → 跳过
  const r1 = await m.enqueueUpscale('p1080', ['src720.mp4', 'src1080.mp4', 'has1080.mp4'], { resolution: '1080p' });
  assert.equal(r1.tasks.length, 1);
  assert.equal(r1.tasks[0].source, 'src720.mp4');
  assert.equal(r1.tasks[0].resolution, '1080p');
  assert.equal(r1.skipped.length, 2);
  assert.match(r1.skipped.find((x) => x.name === 'src1080.mp4').reason, /已经是 1920×1080/);
  assert.match(r1.skipped.find((x) => x.name === 'has1080.mp4').reason, /已有升级版 has1080_1080p\.mp4/);

  // 2) 目标 2k（沿用默认设置）：src1080.mp4 和已有 1080p 衍生版的 has1080.mp4 均可继续入队升 2K
  const r2 = await m.enqueueUpscale('p1080', ['src1080.mp4', 'has1080.mp4']);
  assert.equal(r2.tasks.length, 2);
  assert.ok(r2.tasks.every((t) => t.resolution === '2k'));
  assert.equal(r2.skipped.length, 0);

  // 等待 mock 任务全部提交并落入 failed，核对发给火山的 resolution 字段
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const ts = m.listUpscaleTasks('p1080');
    if (ts.length === 3 && ts.every((t) => t.status === 'failed')) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(submittedPayloads.length, 3);
  assert.equal(submittedPayloads.filter((p) => p.resolution === '1080p').length, 1);
  assert.equal(submittedPayloads.filter((p) => p.resolution === '2k').length, 2);
});
