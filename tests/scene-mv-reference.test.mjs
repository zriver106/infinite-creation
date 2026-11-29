import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-mv-reference-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');
fs.writeFileSync(process.env.IC_CONFIG, '{}');
const core = await import('../lib/core/index.js');
const scene = await import('../lib/core/scene-mv.js');
const { runSceneMv } = await import('../lib/agent/scene-mv.js');
const sceneId = 'reference-test';
const M = { scene_id: sceneId, name: 'Reference test room', room: { x0: 0, y0: 0, x1: 20, y1: 16, h: 4 }, finish: { material: 'wood' }, openings: [], items: [] };
const camera = { pos: [10, 2], yaw: 0, eye: 1.6, pitch: 0, lens_mm: 28 };
const pass = { verdict: 'pass', failed: [], items: [] };
const fail = { verdict: 'fail', failed: ['structure'], items: [{ key: 'structure', ok: false, note: 'extra cabinet' }] };
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function fixture(count = 1) {
  const project = core.Projects.create({ name: 'scene reference isolation', auto_script: false });
  const masterDir = path.join(core.projectDir(project.id), 'scene_master');
  fs.mkdirSync(masterDir, { recursive: true });
  fs.writeFileSync(path.join(masterDir, sceneId + '.json'), JSON.stringify(M));
  const dir = scene.mvDir(project.id, sceneId);
  const shots = Array.from({ length: count }, (_, i) => {
    const shot = core.Shots.create(project.id, { chapter: 'test', idx: i + 1, camera: 'FIXED', duration: 5 });
    core.Shots.setRigFields(shot.id, { camera_rig: { scene_id: sceneId, first: camera, last: null, people: [] } });
    return shot;
  });
  for (const c of [...scene.overviewCams(M), ...shots.map(s => ({ id: scene.shotCamId(s.id), ...camera }))]) {
    const white = path.join(dir, '白模', c.id);
    fs.mkdirSync(white, { recursive: true });
    fs.writeFileSync(path.join(white, '机位.json'), JSON.stringify({ ...c, roll: 0 }));
    fs.writeFileSync(path.join(white, '白模.png'), 'white-model-test-double'.repeat(500));
  }
  fs.mkdirSync(path.join(dir, '白模', '平面图'), { recursive: true });
  fs.writeFileSync(path.join(dir, '白模', '平面图', '白模.png'), 'plan-test-double');
  return { project, dir, shots };
}

function doubles(reviewFn) {
  const reviews = [], colors = [];
  return { reviews, colors, deps: {
    h3Edit: async (_cfg, _input, output) => { fs.writeFileSync(output, 'image bytes: ' + path.basename(output)); return output; },
    review: async (_cfg, _master, cam, _notes, art, _white, _deps, ref) => {
      reviews.push({ id: cam.id, ref });
      return reviewFn(cam, art);
    },
    runPy: async (_py, args) => {
      const script = path.basename(args[0]);
      if (script === 'color_match.py') {
        colors.push({ ref: args[1], bytes: fs.readFileSync(args[1], 'utf8'), inputs: args.slice(3) });
        for (const file of [args[1], ...args.slice(3)]) fs.copyFileSync(file, path.join(args[2], path.basename(file)));
      } else if (script === 'plan_marks.py') fs.writeFileSync(args[3], 'marked plan');
      else if (script === 'compose_overview.py') fs.writeFileSync(args[1], 'composed overview');
      else assert.fail('Unexpected external rendering: ' + script);
    },
  } };
}

const run = (f, d, skipOverview = true) => runSceneMv({ projectId: f.project.id, cfg: {} }, sceneId,
  { shotIds: f.shots.map(s => s.id), skipOverview, plan: false, deps: d.deps });

function installHistory(f, { approved = true, legacy = false, drift = false } = {}) {
  const bytes = 'accepted O1 bytes';
  fs.mkdirSync(path.join(f.dir, '定稿'), { recursive: true });
  fs.writeFileSync(path.join(f.dir, '定稿', 'O1.png'), drift ? 'replaced O1 bytes' : bytes); // same length, different hash
  fs.writeFileSync(path.join(f.dir, '总图.png'), 'overview');
  const overview = { file: scene.mvRel(sceneId, '总图.png'), size: 8, site_ok: approved,
    ...(!legacy ? { color_reference: { file: scene.mvRel(sceneId, '定稿', 'O1.png'), size: Buffer.byteLength(bytes), sha256: digest(bytes) } } : {}) };
  scene.saveAccepted(f.project.id, sceneId, { overview, shots: {}, failed: {} });
}

test('a first-shot fallback is excluded from the next shot review and from color-reference selection', async () => {
  const f = fixture(2), firstId = scene.shotCamId(f.shots[0].id), secondId = scene.shotCamId(f.shots[1].id);
  const d = doubles(cam => cam.id === firstId ? fail : pass);
  const report = await run(f, d);
  assert.equal(report.shots[0].fallback, true);
  assert.equal(report.shots[1].fallback, false);
  assert.equal(d.reviews.filter(r => r.id === secondId).length, 1);
  assert.equal(d.reviews.find(r => r.id === secondId).ref, '');
  assert.equal(d.colors.length, 1);
  assert.equal(path.basename(d.colors[0].ref), secondId + '.png');
  assert.equal(scene.loadAccepted(f.project.id, sceneId).shots[f.shots[0].id].site_ok, false);
});

for (const [name, history] of [
  ['unapproved', { approved: false }],
  ['legacy without a receipt', { legacy: true }],
  ['same-size hash-drifted', { drift: true }],
]) test(`${name} O1 is never used for review or coloring, and fallback retains its original bytes`, async () => {
  const f = fixture(); installHistory(f, history);
  const d = doubles(() => fail);
  const report = await run(f, d);
  assert.equal(report.shots[0].fallback, true);
  assert.ok(d.reviews.length > 1);
  assert.ok(d.reviews.every(r => r.ref === ''));
  assert.equal(d.colors.length, 0);
  assert.equal(report.color_reference, null);
  const id = scene.shotCamId(f.shots[0].id);
  assert.equal(fs.readFileSync(path.join(f.dir, '定稿', id + '.png'), 'utf8'), fs.readFileSync(path.join(f.dir, 'art', id + '_s7.png'), 'utf8'));
  assert.equal(scene.loadAccepted(f.project.id, sceneId).shots[f.shots[0].id].site_ok, false);
});

test('new overview stores exact O1 provenance and can be reused only after site acceptance', async () => {
  const f = fixture(), first = doubles(() => pass);
  const report = await run(f, first, false);
  assert.equal(report.overview.ok, true);
  const ov = scene.loadAccepted(f.project.id, sceneId).overview;
  const o1 = path.join(f.dir, '定稿', 'O1.png');
  const bytes = fs.readFileSync(o1);
  assert.equal(ov.site_ok, false);
  assert.deepEqual(ov.color_reference, { file: scene.mvRel(sceneId, '定稿', 'O1.png'), size: bytes.length, sha256: digest(bytes) });
  const unaccepted = doubles(() => fail);
  await run(f, unaccepted);
  assert.ok(unaccepted.reviews.every(r => !r.ref));
  assert.equal(unaccepted.colors.length, 0);
  scene.setSiteCheck(f.project.id, sceneId, [{ id: 'overview', ok: true, note: 'Test reviewer approved exact overview' }]);
  const accepted = doubles(() => pass);
  await run(f, accepted);
  assert.equal(accepted.reviews[0].ref, o1);
  assert.equal(accepted.colors.length, 1);
  assert.equal(path.basename(accepted.colors[0].ref), 'O1.png');
  assert.equal(accepted.colors[0].bytes, bytes.toString());
});
