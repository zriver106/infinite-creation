// 等 ComfyUI 启动、中途没了重来、Claude 登录失效暂停、先写临时名再改名（总导 12-11）。假 ComfyUI 用随机端口，不连真的。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-cwait-')); fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
process.env.IC_COMFY_GONE_MS = '300';
process.env.CMD_SECRET_DIR = path.join(tmp, 'secrets');
const { installGpuGuard, writeTempIcConfig } = await import('./helpers/gpu-guard.mjs');
installGpuGuard(); writeTempIcConfig(tmp);
const { waitComfy, comfyUp, isComfyGone, COMFY_WAIT_PHASE } = await import('../lib/core/comfy-ready.js');
const { generate } = await import('../lib/core/comfyui.js');
const cr = await import('../lib/core/claude-route.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cfgOf = (port) => ({ comfyui: { provider: 'native', baseUrl: 'http://127.0.0.1:' + port } });
const serve = (h, port = 0) => new Promise((r) => { const s = http.createServer(h); s.listen(port, '127.0.0.1', () => r(s)); });
const kill = (s) => { s.closeAllConnections(); return new Promise((r) => s.close(r)); };
const json = (res, o) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
const idle = { queue_running: [], queue_pending: [] };

test('在就不等；不在就等，写「等 ComfyUI 启动」，通了接着走；可以停', async () => {
  const s = await serve((q, r) => json(r, idle)); const port = s.address().port;
  assert.equal(await waitComfy(cfgOf(port)), 0);
  await kill(s); assert.equal(await comfyUp(cfgOf(port)), false);
  const said = []; const p = waitComfy(cfgOf(port), { report: (x) => said.push(x), subject: '第3镜', pollMs: 30 });
  await sleep(150); assert.equal(said[0].phase, COMFY_WAIT_PHASE); assert.match(said[0].detail, /^第3镜/); assert.equal(said.length, 1, '不刷屏');
  const s2 = await serve((q, r) => json(r, idle), port); assert.ok(await p > 0); await kill(s2);
  let stop = false; const q = waitComfy(cfgOf(port), { isAborted: () => stop, pollMs: 20 }); stop = true; await assert.rejects(q, /任务已停止/);
});
test('忙到不应答算在；云端不看', async () => {
  const s = await serve(() => {}); assert.equal(await comfyUp(cfgOf(s.address().port), { timeoutMs: 80 }), true); await kill(s);
  assert.equal(await comfyUp({ comfyui: { provider: 'runninghub' } }), true);
});
test('出片中途 ComfyUI 停了：一直不回来 / 回来后任务没了，都标 comfyGone；没停过而任务没了不算', async () => {
  const h = (has) => (q, r) => (q.url === '/prompt' ? json(r, { prompt_id: 'p1' }) : q.url === '/queue' ? json(r, { queue_running: has() ? [[0, 'p1']] : [], queue_pending: [] }) : json(r, {}));
  let s = await serve(h(() => true)); const port = s.address().port; const base = 'http://127.0.0.1:' + port;
  let p = generate(base, {}, { pollMs: 20, timeoutMs: 20000 }).catch((e) => e); await sleep(100); await kill(s);
  let e = await p; assert.equal(isComfyGone(e), true); assert.equal(e.comfyGone, true);
  s = await serve(h(() => true), port); p = generate(base, {}, { pollMs: 20, timeoutMs: 20000 }).catch((x) => x); await sleep(100); await kill(s); await sleep(60);
  s = await serve(h(() => false), port); e = await p; assert.match(e.message, /任务丢失/); assert.equal(e.comfyGone, true); await kill(s);
  s = await serve(h(() => false), port); e = await generate(base, {}, { pollMs: 20, timeoutMs: 20000 }).catch((x) => x); assert.match(e.message, /任务丢失/); assert.equal(isComfyGone(e), false); await kill(s);
});
test('本机 Claude 登录失效：任务等着、登上后接着跑；问不出来当没失效', async () => {
  let expired = true; let slept = 0; const said = [];
  const v = await cr.waitClaudeApi({ loginExpired: async () => ({ expired }), onProgress: (x) => said.push(x), sleep: async () => { if (++slept === 3) expired = false; } });
  assert.equal(v.mode, 'cc'); assert.equal(slept, 3); assert.deepEqual(said.map((x) => x.phase), [cr.LOGIN_PAUSE_PHASE]);
  await assert.rejects(cr.waitClaudeApi({ loginExpired: async () => ({ expired: true }), isAborted: () => true }), /任务已停止/);
  const ask = async (out) => { cr._resetLoginCacheForTests(); return (await cr.localLoginExpired({ run: async () => out })).expired; };
  assert.equal(await ask('Warning: x\n{"loggedIn":true,"loginExpiresAt":"2020-01-01T00:00:00Z"}'), true);
  assert.equal(await ask('{"loggedIn":true,"loginExpiresAt":"2099-01-01T00:00:00Z"}'), false);
  assert.equal(await ask('{"loggedIn":false}'), true); assert.equal(await ask('乱码'), false); assert.equal(await ask('{"loggedIn":true}'), false);
});
test('提交时端口拒绝 → 可以重来；连上了中途断开 → 可能已收下，不重来', async () => {
  let s = await serve((q) => q.socket.destroy()); const port = s.address().port; const base = 'http://127.0.0.1:' + port;
  let e = await generate(base, {}, {}).catch((x) => x); assert.match(e.message, /无法连接/); assert.equal(isComfyGone(e), false); await kill(s);
  e = await generate(base, {}, {}).catch((x) => x); assert.equal(isComfyGone(e), true);
});
test('传参考图中途断线 → 重传两次以内能过；一直断就报错', async () => {
  const { uploadToInput } = await import('../lib/core/comfyui.js'); const f = path.join(tmp, 'ref.png'); fs.writeFileSync(f, 'x');
  let n = 0; let bad = 1; const s = await serve((q, r) => { n++; if (n <= bad) return q.socket.destroy(); q.resume(); q.on('end', () => json(r, { name: 'ref.png' })); }); const base = 'http://127.0.0.1:' + s.address().port;
  assert.equal((await uploadToInput(base, f, 'ref.png')).name, 'ref.png'); assert.equal(n, 2);
  n = 0; bad = 99; await assert.rejects(uploadToInput(base, f, 'ref.png'), /无法连接/); assert.equal(n, 3); await kill(s);
});
test('产物先写临时名再改名，目录里不留 .part', async () => {
  const { downloadToFile } = await import('../lib/core/workflow-runner.js');
  const s = await serve((q, r) => r.end(Buffer.alloc(5000, 7))); const cfg = cfgOf(s.address().port); const f = path.join(tmp, 'x', 'a.mp4');
  await downloadToFile(cfg, { filename: 'a.mp4', subfolder: '', type: 'output' }, f); assert.equal(fs.statSync(f).size, 5000); assert.deepEqual(fs.readdirSync(path.dirname(f)), ['a.mp4']); await kill(s);
});
