// 投影法 B 版（12-05 总导定）：锚点＝照片级空房间。空壳白模、自动锚点机位、几何校验、新地点默认走 B。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-sceneprojb-'));
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');
const TOOLS = path.join(process.cwd(), 'tools', 'scene_render');

let P; let AG; let SM; let SMs; let core;
before(async () => {
  P = await import('../lib/agent/scene-proj.js');
  AG = await import('../lib/agent/scene-mv.js');
  SM = await import('../lib/core/scene-mv.js');
  SMs = await import('../lib/core/scene-master.js');
  core = await import('../lib/core/index.js');
});

const M = { scene_id: 'Y-室', name: '测试出租屋', room: { x0: 0, y0: 0, x1: 4, y1: 5, h: 2.7 },
  openings: [{ id: 'W1', name: '北窗', side: 'north', kind: 'window', from: 1, to: 3, sill: 0.9, head: 2.2 }, { id: 'D1', name: '防盗门', side: 'south', kind: 'door', from: 0.5, to: 1.4 }],
  zones: [], finish: { wall: '白墙', floor: '木地板' },
  items: [{ id: 'BED', name: '床', type: 'box', box: [0.2, 3, 0, 1.8, 4.8, 0.5] }, { id: 'STEP', name: '门口台阶', type: 'box', box: [0, 0, 0, 1, 0.4, 0.15] }] };

test('自动锚点机位：每面墙一张，站在对面墙前、正对这面墙', () => {
  const c = P.autoAnchorCams(M);
  assert.equal(c.length, 4);
  assert.deepEqual(c.map((x) => x.yaw), [0, 180, 90, 270]);
  assert.deepEqual(c[0].pos, [2, 0.8]); assert.equal(c[0].wall, '北墙');
  assert.deepEqual(P.autoAnchorCams({ ...M, exterior: true }), []);
});

test('空壳白模（SM_SHELL=1）：家具去掉、建筑件（台阶）留着', () => {
  const mp = path.join(tmp, 'm.json'); fs.writeFileSync(mp, JSON.stringify(M));
  const run = (env) => { const out = path.join(tmp, 'g' + Math.random() + '.json'); execFileSync('python', ['-X', 'utf8', path.join(TOOLS, 'export_geometry.py'), mp, out], { env: { ...process.env, ...env } }); return JSON.parse(fs.readFileSync(out, 'utf8')).polys; };
  const full = run({}); const shell = run({ SM_SHELL: '1' });
  assert.ok(shell.length < full.length);
  const hasBox = (polys, z) => polys.some((p) => p.v.some((v) => Math.abs(v[2] - z) < 1e-6));
  assert.ok(hasBox(full, 0.5) && !hasBox(shell, 0.5), '床（顶面 0.5）在空壳里去掉');
  assert.ok(hasBox(shell, 0.15), '台阶（顶面 0.15）留着');
});

test('几何校验：和线稿对得上的过，窗框整体挪位的不过', () => {
  const W = 1280; const H = 720;
  const lines = Buffer.alloc(W * H, 0); const img = (shift) => { const b = Buffer.alloc(W * H * 3, 200); for (const x0 of [300, 500, 700, 900]) for (let y = 150; y < 500; y++) for (let k = -2; k <= 2; k++) { const i = (y * W + x0 + shift + k) * 3; b[i] = b[i + 1] = b[i + 2] = 20; } return b; };
  for (const x0 of [300, 500, 700, 900]) for (let y = 150; y < 500; y++) lines[y * W + x0] = 255;
  const pgm = (buf, ch, f) => { fs.writeFileSync(f, Buffer.concat([Buffer.from((ch === 1 ? 'P5' : 'P6') + '\n' + W + ' ' + H + '\n255\n'), buf])); };
  const L = path.join(tmp, 'l.pgm'); const A0 = path.join(tmp, 'a0.ppm'); const A1 = path.join(tmp, 'a1.ppm');
  pgm(lines, 1, L); pgm(img(0), 3, A0); pgm(img(60), 3, A1);
  const run = (a) => JSON.parse(execFileSync('python', ['-X', 'utf8', path.join(TOOLS, 'geo_check.py'), a, L]).toString().trim());
  assert.equal(run(A0).ok, true);
  assert.equal(run(A1).ok, false);
});

test('新地点（没锚点、没旧验收图）默认走 B：自动定锚点、渲空壳白模、锚点带几何分登记待验收；机位图等锚点验收', async () => {
  const pid = core.Projects.create({ name: 'projb' }).id;
  const dir = SMs.sceneMasterDir(pid); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Y-室.json'), JSON.stringify({ ...M, asset_ids: [] }));
  const png = Buffer.alloc(9000, 1); const envs = [];
  const runPy = async (_py, args, o = {}) => {
    if (path.basename(String(args[0])) === 'run_whitebox.py') {
      envs.push((o.env || {}).SM_SHELL || '');
      for (const c of JSON.parse(fs.readFileSync(args[2], 'utf8'))) { const d = path.join(args[3], c.id); fs.mkdirSync(d, { recursive: true }); for (const f of ['白模.png', '深度.png', '深度_米.png', '线稿.png', '材质光照.png']) fs.writeFileSync(path.join(d, f), png); }
    }
    return '';
  };
  const seen = [];
  const anchorShell = async (_ctx, _M, cam, shellDir, outBase) => { seen.push({ id: cam.id, shellDir }); fs.mkdirSync(path.dirname(outBase), { recursive: true }); fs.writeFileSync(outBase + '_s7.png', png); return { ok: true, file: outBase + '_s7.png', geo: { ok: true, recall: 0.9, vrecall: 0.9 }, tries: [{ how: 'shell7', file: 'x', verdict: 'pass', failed: [], notes: [] }] }; };
  const projOne = async () => { throw new Error('锚点没验收，不该出机位图'); };
  const shot = core.Shots.create(pid, { chapter: '第9章', idx: 1, visual: 'x' });
  core.Shots.setRigFields(shot.id, { camera_rig: { scene_id: 'Y-室', first: { pos: [2, 1], eye: 1.5, yaw: 0, pitch: 0, lens_mm: 28 }, people: [] } });
  const r = await AG.runSceneMv({ projectId: pid, cfg: {}, report: () => {}, isAborted: () => false }, 'Y-室', { shotIds: [shot.id], plan: false, deps: { runPy, anchorShell, projOne, ensurePalette: async () => ({}), ensureFeaturesEn: async () => ({}) } });
  assert.equal(r.method, 'proj');
  assert.equal(r.anchors.length, 4); assert.ok(r.anchors.every((a) => a.pending_site_check));
  assert.ok(envs.includes('1'), '空壳白模用 SM_SHELL=1 渲');
  assert.ok(seen.every((x) => /白模_空壳/.test(x.shellDir)));
  const rec = SM.loadAccepted(pid, 'Y-室');
  assert.equal(rec.anchors.A_1.mode, 'shell'); assert.equal(rec.anchors.A_1.geo.recall, 0.9); assert.equal(rec.anchors.A_1.wall, '北墙');
  assert.ok(/白模_空壳|锚点/.test(rec.anchors.A_1.z));
  assert.equal(r.need_anchor.length, 1, '锚点待验收，机位图先不出');
  // 第二轮：锚点已有（待验收），不再重复自动出
  seen.length = 0;
  await AG.runSceneMv({ projectId: pid, cfg: {}, report: () => {}, isAborted: () => false }, 'Y-室', { shotIds: [shot.id], plan: false, deps: { runPy, anchorShell, projOne, ensurePalette: async () => ({}), ensureFeaturesEn: async () => ({}) } });
  assert.equal(seen.length, 0);
});
