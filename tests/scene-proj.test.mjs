// 场景图投影法（12-05 总导定 d）：工作流、提示词、补锚点判定、锚点/家具参考的站位验收、runSceneMv 走投影法的整条链（GPU、Python 用替身）。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-sceneproj-'));
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');

let P; let AG; let SM; let core; let SMs;
before(async () => {
  P = await import('../lib/agent/scene-proj.js');
  AG = await import('../lib/agent/scene-mv.js');
  SM = await import('../lib/core/scene-mv.js');
  SMs = await import('../lib/core/scene-master.js');
  core = await import('../lib/core/index.js');
});

const M = { scene_id: 'X-室', name: '测试办公室', room: { x0: 0, y0: 0, x1: 12, y1: 10, h: 2.8 }, openings: [], zones: [], items: [],
  finish: { wall: '暖白', style: '普通写字楼办公室' },
  workstations: { detail: '浅灰布面低隔板，白桌面，每张一台黑显示器' }, office: { name: '主管办公室', detail: '黑细框玻璃隔断' } };

test('工作流：遮罩重画 + 壳原样贴回；有家具参考才接第二张图', () => {
  const w = P.projWorkflow({ prompt: 'p', init: 'i.png', mask: 'm.png', depth: 'd.png', edge: 'e.png', seed: 9 });
  assert.equal(w['44'].class_type, 'SetLatentNoiseMask');
  assert.equal(w['52'].class_type, 'ImageCompositeMasked'); assert.deepEqual(w['52'].inputs.mask, ['53', 0]);
  assert.equal(w['50'].inputs.seed, 9); assert.equal(w['30'].inputs.image2, undefined);
  const w2 = P.projWorkflow({ prompt: 'p', init: 'i', mask: 'm', depth: 'd', edge: 'e', ref: 'r.png' });
  assert.deepEqual(w2['30'].inputs.image2, ['61', 0]);
});

test('家具规格写死、玻璃隔断不画成色墙；机位图提示词要求壳不动', () => {
  const spec = P.furnitureSpec(M);
  assert.match(spec, /一台黑显示器/); assert.match(spec, /不要双屏/); assert.match(spec, /玻璃隔断，不是实墙/);
  const p = P.projPrompt(M, { kind: 'shot', hasRef: true });
  assert.match(p, /must not change at all/); assert.match(p, /Picture 2/); assert.match(p, /never a painted coloured wall/);
  assert.match(P.projPrompt(M, { kind: 'anchor' }), /already approved photos of this same room/);
  assert.equal(P.furnitureSpec({ ...M, furniture_spec: '自定' }), '自定');
});

test('补锚点判定：没有锚点、没覆盖的壳超上限都报，锚点自己不报', () => {
  assert.match(P.needAnchorNote({ uncovered_shell: 0 }, { kind: 'shot', anchors: 0 }), /还没有站位验收过的锚点/);
  assert.match(P.needAnchorNote({ uncovered_shell: 0.3, walls_uncovered: ['北墙', '吊顶'] }, { kind: 'shot', anchors: 3 }), /30%.*北墙、吊顶.*补一张/);
  assert.equal(P.needAnchorNote({ uncovered_shell: 0.03 }, { kind: 'shot', anchors: 3 }), '');
  assert.equal(P.needAnchorNote({ uncovered_shell: 0.9 }, { kind: 'anchor', anchors: 0 }), '');
});

function setupProject(name) {
  const pid = core.Projects.create({ name }).id;
  const dir = SMs.sceneMasterDir(pid); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'X-室.json'), JSON.stringify({ ...M, asset_ids: [] }));
  return pid;
}

test('站位验收：锚点 A_* 过/退（退回带机位）；家具参考从已验收的图里挑', () => {
  const pid = setupProject('proj-site');
  const mv = SM.mvDir(pid, 'X-室'); fs.mkdirSync(path.join(mv, '定稿'), { recursive: true });
  fs.writeFileSync(path.join(mv, '定稿', 'A_1.png'), 'img');
  SM.saveAccepted(pid, 'X-室', { overview: null, shots: {}, failed: {}, anchors: { A_1: { id: 'A_1', file: SM.mvRel('X-室', '定稿', 'A_1.png'), size: 3, cam: { pos: [1, 1], yaw: 0 }, site_ok: false }, A_2: { id: 'A_2', file: 'x', cam: { pos: [5, 5], yaw: 90 }, site_ok: false } } });
  const r = SM.setSiteCheck(pid, 'X-室', [{ id: 'A_1', ok: true }, { id: 'A_2', ok: false, note: '窗位置不对' }, { id: 'furniture_ref', from: 'A_1' }]);
  assert.deepEqual(r.passed, ['A_1', 'furniture_ref']);
  assert.equal(r.rejected[0].kind, 'anchor'); assert.deepEqual(r.rejected[0].cam.pos, [5, 5]);
  const rec = SM.loadAccepted(pid, 'X-室');
  assert.equal(rec.anchors.A_1.site_ok, true); assert.equal(rec.furniture_ref.from, 'A_1');
  assert.ok(fs.existsSync(path.join(SMs.sceneMasterDir(pid), '..', rec.furniture_ref.file)));
  assert.equal(SM.setSiteCheck(pid, 'X-室', [{ id: 'furniture_ref', from: 'nope' }]).rejected[0].id, 'furniture_ref');
});

test('runSceneMv 投影法：先出锚点待验收；没验收锚点时机位图报「要补锚点」；验收后机位图从锚点投影出、审过即验收', async () => {
  const pid = setupProject('proj-run');
  const png = Buffer.alloc(9000, 1);
  const runPy = async (_py, args) => {
    const script = path.basename(String(args[0]));
    if (script === 'run_whitebox.py') {
      for (const c of JSON.parse(fs.readFileSync(args[2], 'utf8'))) { const d = path.join(args[3], c.id); fs.mkdirSync(d, { recursive: true }); for (const f of ['白模.png', '深度.png', '深度_米.png', '线稿.png', '材质光照.png']) fs.writeFileSync(path.join(d, f), png); }
      const pd = path.join(args[3], '平面图'); fs.mkdirSync(pd, { recursive: true }); fs.writeFileSync(path.join(pd, '白模.png'), png);
    }
    return '';
  };
  const calls = [];
  const projOne = async (_ctx, _M, cam, _wd, outBase, o) => {
    calls.push({ id: cam.id, kind: cam.kind, anchors: o.anchors.map((a) => a.id) });
    const need = P.needAnchorNote({ uncovered_shell: 0 }, { kind: cam.kind === 'anchor' ? 'anchor' : 'shot', anchors: o.anchors.length });
    if (need) return { ok: false, need_anchor: true, note: need, tries: [] };
    fs.mkdirSync(path.dirname(outBase), { recursive: true }); fs.writeFileSync(outBase + '_p7.png', png);
    return { ok: true, file: outBase + '_p7.png', stats: { uncovered_shell: 0 }, tries: [{ how: 'proj7', file: path.basename(outBase) + '_p7.png', verdict: 'pass', failed: [], notes: [] }] };
  };
  const deps = { runPy, projOne, ensurePalette: async () => ({}), ensureFeaturesEn: async () => ({}), planRig: async () => {} };
  const ctx = { projectId: pid, cfg: {}, report: () => {}, isAborted: () => false };
  // 第一轮：两张锚点，第二张从第一张投影
  const r1 = await AG.runSceneMv(ctx, 'X-室', { anchorMode: 'proj', shotIds: [], anchors: [{ pos: [2, 1], yaw: 0 }, { pos: [10, 9], yaw: 200 }], deps });
  assert.equal(r1.method, 'proj'); assert.equal(r1.anchors.length, 2); assert.ok(r1.anchors.every((a) => a.pending_site_check));
  assert.deepEqual(calls.map((c) => c.anchors), [[], ['A_1']]);
  assert.equal(r1.overviews.every((o) => !o.ok), true);   // 投影法不出总图
  const rec1 = SM.loadAccepted(pid, 'X-室');
  assert.ok(rec1.anchors.A_1.z && fs.existsSync(path.join(SMs.sceneMasterDir(pid), '..', rec1.anchors.A_1.z)));
  // 锚点没验收：机位图不出，报补锚点
  const shot = core.Shots.create(pid, { chapter: '第1章', idx: 1, visual: 'x' });
  core.Shots.setRigFields(shot.id, { camera_rig: { scene_id: 'X-室', first: { pos: [6, 2], eye: 1.5, yaw: 0, pitch: 0, lens_mm: 28 }, people: [] } });
  calls.length = 0;
  // 明说要投影法：报「要补锚点」
  const r2 = await AG.runSceneMv(ctx, 'X-室', { shotIds: [shot.id], plan: false, method: 'proj', anchorMode: 'proj', deps });
  assert.equal(r2.need_anchor.length, 1); assert.equal(r2.shots[0].ok, false);
  // 站位验收两张锚点后：机位图从两张锚点投影，审过即验收（site_ok）
  SM.setSiteCheck(pid, 'X-室', [{ id: 'A_1', ok: true }, { id: 'A_2', ok: true }]);
  calls.length = 0;
  const r3 = await AG.runSceneMv(ctx, 'X-室', { shotIds: [shot.id], plan: false, anchorMode: 'proj', deps });
  assert.deepEqual(calls[0].anchors.sort(), ['A_1', 'A_2']);
  assert.equal(r3.shots[0].ok, true);
  const e = SM.loadAccepted(pid, 'X-室').shots[shot.id];
  assert.equal(e.site_ok, true); assert.equal(e.method, 'proj');
  // 回退旧路径的开关还在：method=legacy 不走 projOne
  calls.length = 0;
  await AG.runSceneMv(ctx, 'X-室', { shotIds: [shot.id], plan: false, method: 'legacy', skipOverview: true, deps: { ...deps, h3Edit: async (_c, _i, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, png); return out; }, review: async () => ({ verdict: 'pass', failed: [], items: [] }), hasSiteAccepted: () => true, runPy: async (py, args) => { if (path.basename(String(args[0])) === 'color_match.py') { fs.mkdirSync(args[2], { recursive: true }); for (const f of [args[1], ...args.slice(3)]) fs.copyFileSync(f, path.join(args[2], path.basename(f))); return ''; } return runPy(py, args); } } });
  assert.equal(calls.length, 0);
});

test('已验收图升为锚点（A）：只升站位验收过的；升上来的锚点下一轮投影法先补渲米制深度，机位图就从它出', async () => {
  const pid = setupProject('proj-promote');
  const mv = SM.mvDir(pid, 'X-室'); fs.mkdirSync(path.join(mv, '定稿'), { recursive: true });
  fs.writeFileSync(path.join(mv, '定稿', 'S_ok.png'), 'img'); fs.writeFileSync(path.join(mv, '定稿', 'S_no.png'), 'img');
  SM.saveAccepted(pid, 'X-室', { overview: null, failed: {}, shots: {
    'shot-ok': { id: 'S_ok', file: SM.mvRel('X-室', '定稿', 'S_ok.png'), size: 3, cam: { pos: [3, 2], eye: 1.5, yaw: 10, pitch: 0, lens_mm: 28 }, site_ok: true },
    'shot-no': { id: 'S_no', file: SM.mvRel('X-室', '定稿', 'S_no.png'), size: 3, cam: { pos: [6, 6], yaw: 0 }, site_ok: false } } });
  const r = SM.setSiteCheck(pid, 'X-室', [{ id: 'promote', from: 'shot-ok' }, { id: 'promote', from: 'shot-no' }]);
  assert.deepEqual(r.passed, ['A_1']); assert.equal(r.rejected[0].id, 'promote');
  let rec = SM.loadAccepted(pid, 'X-室');
  assert.equal(rec.anchors.A_1.site_ok, true); assert.equal(rec.anchors.A_1.z, ''); assert.equal(rec.anchors.A_1.from, 'shot-ok');
  const png = Buffer.alloc(9000, 1);
  const runPy = async (_py, args) => {
    if (path.basename(String(args[0])) === 'run_whitebox.py') for (const c of JSON.parse(fs.readFileSync(args[2], 'utf8'))) { const d = path.join(args[3], c.id); fs.mkdirSync(d, { recursive: true }); for (const f of ['白模.png', '深度.png', '深度_米.png', '线稿.png']) fs.writeFileSync(path.join(d, f), png); }
    return '';
  };
  const seen = [];
  const projOne = async (_c, _M, cam, _wd, outBase, o) => { seen.push({ id: cam.id, anchors: o.anchors.map((a) => a.id) }); fs.mkdirSync(path.dirname(outBase), { recursive: true }); fs.writeFileSync(outBase + '_p7.png', png); return { ok: true, file: outBase + '_p7.png', stats: {}, tries: [{ how: 'proj7', file: path.basename(outBase) + '_p7.png', verdict: 'pass', failed: [], notes: [] }] }; };
  const shot = core.Shots.create(pid, { chapter: '第1章', idx: 1, visual: 'x' });
  core.Shots.setRigFields(shot.id, { camera_rig: { scene_id: 'X-室', first: { pos: [6, 3], eye: 1.5, yaw: 0, pitch: 0, lens_mm: 28 }, people: [] } });
  const out = await AG.runSceneMv({ projectId: pid, cfg: {}, report: () => {}, isAborted: () => false }, 'X-室', { shotIds: [shot.id], plan: false, deps: { runPy, projOne, ensurePalette: async () => ({}), ensureFeaturesEn: async () => ({}) } });
  rec = SM.loadAccepted(pid, 'X-室');
  assert.ok(rec.anchors.A_1.z && fs.existsSync(path.join(SMs.sceneMasterDir(pid), '..', rec.anchors.A_1.z)));
  assert.ok(!seen.some((x) => x.id === 'A_1'), '补渲深度的锚点不出图');
  assert.deepEqual(seen[seen.length - 1].anchors, ['A_1']);
  assert.equal(out.shots[0].ok, true);
});
