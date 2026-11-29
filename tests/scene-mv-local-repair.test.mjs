import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-mv-local-'));
writeTempIcConfig(tmp);
globalThis.fetch = async () => assert.fail('No network or generation allowed in local repair tests');
// Exercise the real API handler. Only its job launcher is substituted; the launched
// runSceneMv uses actual temporary records and injected image/review/Python doubles.
const shim = 'data:text/javascript,' + encodeURIComponent("export const SCENE_MV_JOB='scene-mv'; export function startSceneMvJob(...args) { return globalThis.__launchLocalRepair(...args); }");
registerHooks({ resolve(spec, ctx, next) {
  if (spec === '@/lib/agent/scene-mv.js') return { url: shim, shortCircuit: true };
  if (spec.startsWith('@/')) return next(pathToFileURL(path.join(process.cwd(), spec.slice(2))).href, ctx);
  return next(spec === 'next/server' ? 'next/server.js' : spec, ctx);
} });
const core = await import('../lib/core/index.js');
const scene = await import('../lib/core/scene-mv.js');
const { validateMaterialLocalRepair, repairImageReceipt } = await import('../lib/core/scene-mv-repair.js');
const { runSceneMv } = await import('../lib/agent/scene-mv.js');
const { POST } = await import('../app/api/projects/[id]/scene-mv/route.js');
const sceneId = 'local-repair';
const M = { scene_id: sceneId, name: 'Room', room: { x0: 0, y0: 0, x1: 20, y1: 16, h: 4 }, finish: { material: 'warm beige silk wall panels, walnut trim' }, openings: [], items: [] };
const cam = { pos: [10, 2], eye: 1.6, yaw: 0, pitch: 0, lens_mm: 28, roll: 3 };
const pass = { verdict: 'pass', failed: [], items: [] };
const failure = (key) => ({ verdict: 'fail', failed: [key], items: [{ key, ok: false, note: key + ' still defective' }] });

function fixture(count = 1) {
  const project = core.Projects.create({ name: 'local repair test', auto_script: false });
  const masterDir = path.join(core.projectDir(project.id), 'scene_master');
  fs.mkdirSync(masterDir, { recursive: true });
  fs.writeFileSync(path.join(masterDir, sceneId + '.json'), JSON.stringify(M));
  const dir = scene.mvDir(project.id, sceneId), records = {};
  fs.mkdirSync(path.join(dir, '定稿'), { recursive: true });
  fs.mkdirSync(path.join(dir, '白模', '平面图'), { recursive: true });
  fs.writeFileSync(path.join(dir, '白模', '平面图', '白模.png'), 'plan');
  const shots = Array.from({ length: count }, (_, i) => {
    const shot = core.Shots.create(project.id, { chapter: 'test', idx: i + 1, camera: 'FIXED', duration: 5 });
    core.Shots.setRigFields(shot.id, { camera_rig: { scene_id: sceneId, first: cam, people: [] } });
    const id = scene.shotCamId(shot.id), whiteDir = path.join(dir, '白模', id);
    fs.mkdirSync(whiteDir, { recursive: true });
    fs.writeFileSync(path.join(whiteDir, '机位.json'), JSON.stringify(cam));
    fs.writeFileSync(path.join(whiteDir, '白模.png'), 'white fixture'.repeat(1000));
    const file = scene.mvRel(sceneId, '定稿', id + '.png');
    fs.writeFileSync(path.join(dir, '定稿', id + '.png'), 'original room ' + i);
    const { roll, ...legacyCam } = cam;
    records[shot.id] = { id, file, size: Buffer.byteLength('original room ' + i), cam: legacyCam, site_ok: false };
    return shot;
  });
  scene.saveAccepted(project.id, sceneId, { shots: records, failed: {} });
  const record = records[shots[0].id], originalAbs = path.join(core.projectDir(project.id), record.file);
  const repair = { mode: 'material-local', geometry_checked: true, source: repairImageReceipt(record.file, originalAbs), cam };
  return { project, dir, shots, repair, originalAbs, original: fs.readFileSync(originalAbs), note: 'Replace only the white south wall with warm beige silk panels and walnut trim.' };
}
function doubles(reviewFn = () => pass) {
  const edits = [], reviews = [], colors = [];
  return { edits, reviews, colors, deps: {
    h3Edit: async (_cfg, input, output, prompt) => { edits.push({ input, output, prompt, inputBytes: fs.readFileSync(input, 'utf8') }); fs.writeFileSync(output, 'edited ' + path.basename(output)); return output; },
    review: async (_cfg, _M, c, notes, art, white, _deps, ref, siteNote) => { reviews.push({ c, notes, art, white, ref, siteNote }); return reviewFn(c, art); },
    runPy: async (_py, args) => {
      assert.equal(path.basename(args[0]), 'color_match.py', 'no rendering from whitebox in a local repair');
      colors.push(args);
      for (const file of [args[1], ...args.slice(3)]) fs.copyFileSync(file, path.join(args[2], path.basename(file)));
    },
  } };
}
const options = (f, d) => ({ shotIds: f.shots.map((s) => s.id), skipOverview: true, plan: false, repairs: { [f.shots[0].id]: f.repair }, notes: { [f.shots[0].id]: f.note }, deps: d.deps });
const body = (f) => ({ action: 'site_check', scene_id: sceneId, items: [{ id: f.shots[0].id, ok: false, note: f.note, repair: f.repair }] });
const post = async (f, b = body(f)) => { const response = await POST(new Request('http://local/api/scene-mv', { method: 'POST', body: JSON.stringify(b) }), { params: Promise.resolve({ id: f.project.id }) }); return { status: response.status, data: await response.json() }; };

test('actual site_check POST launches snapshot-based edit, preserves source and records complete camera', async () => {
  const f = fixture(), d = doubles(); let launched, done;
  globalThis.__launchLocalRepair = (projectId, sid, cfg, opts) => { launched = opts; done = runSceneMv({ projectId, cfg }, sid, { ...opts, deps: d.deps }); return { job_id: 'test-local-job', done }; };
  const response = await post(f); const report = await done;
  assert.equal(response.status, 200); assert.equal(response.data.rerun, 'test-local-job');
  assert.equal(launched.repairs[f.shots[0].id].mode, 'material-local');
  assert.equal(d.edits.length, 1); assert.match(d.edits[0].input, /返修.*source\.png$/);
  assert.equal(d.edits[0].inputBytes, f.original.toString());
  assert.match(d.edits[0].prompt, /Correct only the requested material defects/);
  assert.match(d.edits[0].prompt, /warm beige silk wall panels/);
  assert.equal(d.reviews[0].siteNote, f.note);
  assert.equal(d.reviews[0].white, path.join(path.dirname(d.edits[0].input), 'white.png'));
  assert.equal(d.colors.length, 0); assert.equal(report.color_reference, null);
  const entry = scene.loadAccepted(f.project.id, sceneId).shots[f.shots[0].id];
  assert.equal(entry.site_ok, false); assert.deepEqual(entry.cam, cam);
  assert.match(entry.file, /返修\/.*\/result\.png$/); assert.equal(entry.repair.mode, 'material-local');
  assert.deepEqual(fs.readFileSync(f.originalAbs), f.original);
  const receipt = JSON.parse(fs.readFileSync(path.join(core.projectDir(f.project.id), entry.repair.receipt), 'utf8'));
  assert.deepEqual(receipt.source, f.repair.source); assert.deepEqual(receipt.cam, cam);
  assert.deepEqual(fs.readFileSync(path.join(core.projectDir(f.project.id), receipt.source_copy.file)), f.original);
  assert.equal(entry.sha256, repairImageReceipt(entry.file, path.join(core.projectDir(f.project.id), entry.file)).sha256);
  const next = { ...f.repair, source: { file: entry.file, size: entry.size, sha256: entry.sha256 } };
  assert.equal(validateMaterialLocalRepair(f.project.id, sceneId, f.shots[0].id, next, f.note).source.file, entry.file, 'unique local result supports an explicit further repair');
});

test('API rejects drifted hash, camera, whitebox camera and wrong source before acceptance or launch', async () => {
  for (const kind of ['hash', 'camera', 'white-camera', 'source', 'missing-roll', 'geometry']) {
    const f = fixture(), before = scene.loadAccepted(f.project.id, sceneId);
    if (kind === 'hash') fs.writeFileSync(f.originalAbs, 'changed! room 0');
    if (kind === 'camera') f.repair = { ...f.repair, cam: { ...cam, yaw: 1 } };
    if (kind === 'white-camera') fs.writeFileSync(path.join(f.dir, '白模', scene.shotCamId(f.shots[0].id), '机位.json'), JSON.stringify({ ...cam, roll: 0 }));
    if (kind === 'source') f.repair = { ...f.repair, source: { ...f.repair.source, file: 'other.png' } };
    if (kind === 'missing-roll') { const { roll, ...partial } = cam; f.repair = { ...f.repair, cam: partial }; }
    if (kind === 'geometry') f.repair = { ...f.repair, geometry_checked: false };
    globalThis.__launchLocalRepair = () => assert.fail('invalid repair must not launch');
    const response = await post(f);
    assert.equal(response.status, 400, kind); assert.match(response.data.error, /material-local/);
    assert.deepEqual(scene.loadAccepted(f.project.id, sceneId), before);
    assert.equal(fs.existsSync(path.join(f.dir, '返修')), false);
  }
});

test('API refuses overview/mixed/accepted local repair and leaves ordinary rejection unchanged', async () => {
  const f = fixture(); let launched;
  globalThis.__launchLocalRepair = (_id, _scene, _cfg, opts) => { launched = opts; return { job_id: 'ordinary', done: Promise.resolve() }; };
  for (const b of [
    { ...body(f), items: [{ ...body(f).items[0], id: 'overview' }] },
    { ...body(f), items: [...body(f).items, { id: 'other', ok: false }] },
    { ...body(f), items: [{ ...body(f).items[0], ok: true }] },
  ]) assert.equal((await post(f, b)).status, 400);
  const item = { id: f.shots[0].id, ok: false, note: 'ordinary full rerun' };
  assert.equal((await post(f, { ...body(f), items: [item] })).status, 200);
  assert.equal(launched.repairs, undefined); assert.equal(launched.notes[item.id], item.note);
});

test('local candidate and result never become another shot review or color baseline', async () => {
  const f = fixture(2), d = doubles();
  const report = await runSceneMv({ projectId: f.project.id, cfg: {} }, sceneId, options(f, d));
  assert.equal(report.shots.length, 2);
  assert.equal(d.reviews[1].ref, '');
  assert.equal(d.colors.length, 1);
  assert.equal(path.basename(d.colors[0][1]), scene.shotCamId(f.shots[1].id) + '.png');
  assert.ok(d.colors[0].slice(3).every((p) => !p.includes(scene.shotCamId(f.shots[0].id))));
  assert.deepEqual(fs.readFileSync(f.originalAbs), f.original);
});

test('local failures use only source/candidates, never whitebox reset/fallback, and retain old record', async () => {
  const f = fixture(), d = doubles(() => failure('framing'));
  const before = scene.loadAccepted(f.project.id, sceneId); before.shots[f.shots[0].id].site_ok = true; scene.saveAccepted(f.project.id, sceneId, before);
  const report = await runSceneMv({ projectId: f.project.id, cfg: {} }, sceneId, options(f, d));
  assert.equal(d.edits.length, 6);
  assert.ok(d.edits.every((e) => e.input === d.edits[0].input));
  assert.equal(report.shots[0].ok, false); assert.equal(report.shots[0].fallback, false);
  assert.equal(scene.loadAccepted(f.project.id, sceneId).shots[f.shots[0].id].file, f.repair.source.file);
  assert.equal(scene.loadAccepted(f.project.id, sceneId).shots[f.shots[0].id].site_ok, false);
  assert.deepEqual(fs.readFileSync(f.originalAbs), f.original);
  assert.ok(report.shots[0].repair.receipt);
});

test('worker revalidates source after API preflight; drift cannot silently start a white rerun', async () => {
  const f = fixture(), d = doubles();
  validateMaterialLocalRepair(f.project.id, sceneId, f.shots[0].id, f.repair, f.note);
  fs.writeFileSync(f.originalAbs, 'changed! room 0');
  await assert.rejects(runSceneMv({ projectId: f.project.id, cfg: {} }, sceneId, options(f, d)), /SHA256/);
  assert.equal(d.edits.length, 0);
});

test('a record pointing at another shot file cannot turn that file into this shot repair source', () => {
  const f = fixture(2), rec = scene.loadAccepted(f.project.id, sceneId);
  rec.shots[f.shots[0].id].file = rec.shots[f.shots[1].id].file;
  scene.saveAccepted(f.project.id, sceneId, rec);
  const file = rec.shots[f.shots[1].id].file;
  const repair = { ...f.repair, source: repairImageReceipt(file, path.join(core.projectDir(f.project.id), file)) };
  assert.throws(() => validateMaterialLocalRepair(f.project.id, sceneId, f.shots[0].id, repair, f.note), /文件名与本镜标识不对应/);
});
