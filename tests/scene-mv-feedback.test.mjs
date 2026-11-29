import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-mv-feedback-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');
fs.writeFileSync(process.env.IC_CONFIG, '{}');
const { artOne, mvReviewPrompt, sceneMvSummary } = await import('../lib/agent/scene-mv.js');
const M = { scene_id: 'test', name: 'Test room', room: { x0: 0, y0: 0, x1: 20, y1: 16, h: 4 },
  finish: { material: 'wood' }, openings: [],
  items: [{ id: 'A', name: '花卉背景墙', center: [10, 15], detail: 'botanical painting, no lettering' }] };
const cam = { pos: [10, 2], yaw: 0, eye: 1.6, pitch: 0, lens_mm: 28 };
const fail = (key, note) => ({ verdict: 'fail', failed: [key], items: [{ key, ok: false, note }] });
const pass = { verdict: 'pass', failed: [], items: [] };

test('a fallback candidate from failed reviews is not reported as a passed image', () => {
  const summary = sceneMvSummary({ overview: { ok: false }, shots: [{ ok: true, fallback: true }], failed: [{ id: 'O1' }] });
  assert.match(summary, /审图通过 0\/1/);
  assert.match(summary, /待验收备用 1/);
  assert.match(summary, /总图未过/);
});

test('native scene-mv retains a failed-review fallback as unapproved in both record and asset metadata', async () => {
  const core = await import('../lib/core/index.js');
  const scene = await import('../lib/core/scene-mv.js');
  const { runSceneMv } = await import('../lib/agent/scene-mv.js');
  const project = core.Projects.create({ name: 'fallback accounting test', auto_script: false });
  const masterDir = path.join(core.projectDir(project.id), 'scene_master');
  fs.mkdirSync(masterDir, { recursive: true });
  fs.writeFileSync(path.join(masterDir, 'test.json'), JSON.stringify(M));
  const shot = core.Shots.create(project.id, { chapter: 'test', idx: 1, camera: 'FIXED', duration: 5 });
  const rig = { scene_id: 'test', first: cam, last: null, people: [] };
  core.Shots.setRigFields(shot.id, { camera_rig: rig });
  const dir = scene.mvDir(project.id, 'test');
  const id = scene.shotCamId(shot.id);
  fs.mkdirSync(path.join(dir, '白模', id), { recursive: true });
  fs.mkdirSync(path.join(dir, '白模', '平面图'), { recursive: true });
  fs.writeFileSync(path.join(dir, '白模', id, '机位.json'), JSON.stringify({ ...cam, roll: 0 }));
  fs.writeFileSync(path.join(dir, '白模', id, '白模.png'), 'whitebox-test-double'.repeat(600));
  fs.writeFileSync(path.join(dir, '白模', '平面图', '白模.png'), 'test-double');
  const report = await runSceneMv({ projectId: project.id, cfg: {} }, 'test', { shotIds: [shot.id], skipOverview: true, plan: false, deps: {
    h3Edit: async (_cfg, _input, output) => { fs.writeFileSync(output, 'image-test-double'); return output; },
    review: async () => fail('structure', 'extra cabinet'),
    runPy: async (_py, args) => {
      assert.equal(path.basename(args[0]), 'color_match.py');
      for (const file of [args[1], ...args.slice(3)]) fs.copyFileSync(file, path.join(args[2], path.basename(file)));
    },
  } });
  assert.equal(report.shots[0].tries.length, 6);
  assert.equal(report.shots[0].fallback, true);
  assert.equal(scene.loadAccepted(project.id, 'test').shots[shot.id].site_ok, false);
  const asset = core.Assets.list(project.id, 'scene').find(a => a.params?.key === shot.id);
  assert.equal(asset.params.review, 'fallback'); assert.equal(asset.params.fallback, true);
  assert.match(sceneMvSummary(report), /审图通过 0\/1/);
});

test('framing repair and subsequent detail repair retain features and actual review defects', async () => {
  const calls = [];
  const reviews = [fail('framing', 'camera was pulled back'), fail('structure', 'extra cabinet on north wall'), pass];
  const result = await artOne({ cfg: {} }, M, cam, 'white.png', path.join(tmp, 'candidate'), {
    h3Edit: async (_cfg, input, output, prompt, options) => { calls.push({ input, prompt, options }); return output; },
    review: async (_cfg, _master, _cam, _walls, _art, _white, _deps, _ref, note) => { assert.equal(note, 'retain the specified floral motif'); return reviews.shift(); },
  }, '', { maxTries: 3, note: 'retain the specified floral motif' });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].options.denoise, 0.8);
  assert.equal(calls[2].options.seed, 15);
  assert.match(calls[1].prompt, /camera was pulled back/);
  assert.match(calls[2].prompt, /extra cabinet on north wall/);
  for (const call of calls) {
    assert.match(call.prompt, /botanical painting, no lettering/);
    assert.match(call.prompt, /retain the specified floral motif/);
  }
});

test('composition-valid structural defects receive one local candidate repair within the existing budget', async () => {
  const calls = [];
  await artOne({ cfg: {} }, M, cam, 'white.png', path.join(tmp, 'local-detail'), {
    h3Edit: async (_cfg, input, output, prompt) => { calls.push({ input, output, prompt }); return output; },
    review: async () => fail('structure', 'the botanical painting became a mountain landscape'),
  }, '', { maxTries: 3 });
  assert.equal(calls.length, 3);
  assert.equal(calls[1].input, calls[0].output, 'repair the candidate with good composition');
  assert.match(calls[1].prompt, /botanical painting became a mountain landscape/);
  assert.match(calls[1].prompt, /Edit <Picture 1> locally/);
  assert.match(calls[1].prompt, /Authoritative materials and finish: material：wood/);
  assert.equal(calls[2].input, 'white.png', 'local refinement is bounded to one attempt');
  assert.doesNotMatch(calls[0].prompt, /add natural light/);
  assert.match(calls[0].prompt, /specified scene and time of day/);
});

test('targeted wall repair receives the concrete opening defect without widening the retry budget', async () => {
  const calls = [];
  let reviews = 0;
  const result = await artOne({ cfg: {} }, M, cam, 'white.png', path.join(tmp, 'wall'), {
    h3Edit: async (_cfg, input, output, prompt) => { calls.push({ input, output, prompt }); return output; },
    review: async () => { reviews++; return fail('openings', 'invented window on north wall'); },
  }, '', { maxTries: 2 });
  assert.equal(calls.length, 2); assert.equal(reviews, 2); assert.equal(result.ok, false);
  assert.equal(calls[1].input, calls[0].output);
  assert.match(calls[1].prompt, /invented window on north wall/);
  assert.match(calls[1].prompt, /Keep everything else exactly unchanged/);
});

test('scene review explicitly checks landmark subject and cabinet wall, beyond object count', () => {
  const prompt = mvReviewPrompt(M, cam, 'features');
  assert.match(prompt, /画作题材、柜位、门型/);
  assert.match(prompt, /母本指定的外窗允许对应室外景/);
  assert.doesNotMatch(prompt, /玻璃外是室外景，都不过/);
  assert.match(mvReviewPrompt(M, cam, 'features', { siteNote: 'wall needs warm upholstered panels' }), /站位退回意见须逐项目视复核：wall needs warm upholstered panels/);
});

test('visible opening details reach generation and review; a rear opening is excluded', async () => {
  const { openingDetailNote } = await import('../lib/core/scene-mv.js');
  const room = { ...M, openings: [
    { side: 'north', from: 8, to: 12, kind: 'door', name: 'front entry', detail: 'two door leaves with copper handles' },
    { side: 'south', from: 8, to: 12, kind: 'door', name: 'rear entry', detail: 'rear-only state' },
  ] };
  const text = openingDetailNote(room, cam);
  assert.match(text, /two door leaves with copper handles/);
  assert.match(text, /swing direction or fully-open limit describes its construction, not its current open\/closed state/);
  assert.doesNotMatch(text, /rear-only state/);
  const prompts = [], reviewNotes = [];
  await artOne({ cfg: {} }, room, cam, 'white.png', path.join(tmp, 'entry'), {
    h3Edit: async (_cfg, _input, output, prompt) => { prompts.push(prompt); return output; },
    review: async (_cfg, _master, _cam, notes) => { reviewNotes.push(notes); return pass; },
  });
  for (const text of [...prompts, ...reviewNotes]) assert.match(text, /two door leaves with copper handles/);
  const windowRoom = { ...M, openings: [{ side: 'west', from: 2, to: 14, kind: 'window', detail: 'curtains half open, city lights outside' }] };
  assert.match(openingDetailNote(windowRoom, { ...cam, pos: [10, 8], yaw: 270 }), /curtains half open, city lights outside/);
  assert.equal(openingDetailNote(windowRoom, { ...cam, pos: [0.64, 0.64], yaw: 52, lens_mm: 18 }), '', 'a long window entirely outside the actual O1 view must not leak via a circular bound');
  assert.match(openingDetailNote(windowRoom, { ...cam, pos: [19.14, 0.64], yaw: 308, lens_mm: 18 }), /city lights outside/, 'the same window is visible from the opposing corner');
});

test('opening-only repair can fix handles and exterior state without contradictory keep-door/window instructions', async () => {
  const room = { ...M, openings: [
    { side: 'north', from: 11, to: 13, kind: 'door', detail: 'two door leaves with copper handles' },
    { side: 'north', from: 3, to: 8, kind: 'window', detail: 'curtains half open, city lights at night' },
  ] };
  const calls = []; const reviews = [fail('openings', 'door has no handles; window shows daylight instead of night'), pass];
  await artOne({ cfg: {} }, room, cam, 'white.png', path.join(tmp, 'opening-state'), {
    h3Edit: async (_cfg, input, output, prompt) => { calls.push({ input, output, prompt }); return output; },
    review: async () => reviews.shift(),
  }, '', { maxTries: 2, note: 'preserve the approved doorway location' });
  const fix = calls[1].prompt;
  assert.equal(calls[1].input, calls[0].output);
  for (const required of ['copper handles', 'city lights at night', 'botanical painting', 'door has no handles', 'preserve the approved doorway location']) assert(fix.includes(required), required);
  assert.doesNotMatch(fix, /Keep the windows.*exactly as they are|furniture, doors, light/);
  assert.match(fix, /Correct the specified door-leaf count, handles, curtains and exterior-view state/);
});
