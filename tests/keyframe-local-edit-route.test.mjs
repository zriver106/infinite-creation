// Real route, DB, preflight, archives and state transitions; GPU generator only is substituted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-local-route-')); writeTempIcConfig(tmp);
process.env.IC_MEDIA_DIR = path.join(tmp, 'projects');
const bridge = path.join(tmp, 'local-route.mjs');
const real = new URL('../lib/agent/keyframe-local-edit.js', import.meta.url).href;
fs.writeFileSync(bridge, `export {prepareKeyframeLocalEdit,localEditReviewOf} from ${JSON.stringify(real)};import {runKeyframeLocalEdit as run} from ${JSON.stringify(real)};export function runKeyframeLocalEdit(ctx,p){return run(ctx,p,{generateH3Keyframe:globalThis.__localGenerate});}`);
registerHooks({ resolve(s, ctx, next) {
  if (s === '@/lib/agent/keyframe-local-edit.js') return next(pathToFileURL(bridge).href, ctx);
  return next(s.startsWith('@/') ? pathToFileURL(path.join(process.cwd(), s.slice(2))).href : s === 'next/server' ? 'next/server.js' : s, ctx);
} });
globalThis.fetch = async () => assert.fail('No network/GPU');
const core = await import('../lib/core/index.js');
const route = await import('../app/api/projects/[id]/shots/[sid]/rig/route.js');
const png = path.join(tmp, 'fixture.png');
execFileSync('python', ['-c', 'from PIL import Image;import sys;Image.new("RGB",(64,48),(50,80,100)).save(sys.argv[1])', png]);
const bytes = fs.readFileSync(png);
const edit = { context: { x: 4, y: 4, width: 32, height: 32 }, inner: { x: 10, y: 10, width: 12, height: 12 }, feather: { left: 2, top: 2, right: 2, bottom: 2 } };
function put(pid, file, data) { const abs = path.join(core.projectDir(pid), file); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, data); return file; }
function fixture() {
  const p = core.Projects.create({ name: 'isolated native local' });
  const actor = core.Assets.create(p.id, { category: 'character', name: 'Actor', image_path: put(p.id, 'assets/actor.png', bytes) });
  const costume = core.Assets.create(p.id, { category: 'costume', name: 'Current wardrobe', parent_id: actor.id, image_path: put(p.id, 'assets/costume.png', bytes) });
  core.Assets.update(actor.id, { image_path: 'assets/actor.png' });
  core.Assets.update(costume.id, { image_path: 'assets/costume.png' });
  const shot = core.Shots.create(p.id, { idx: 1, chapter: 'test', camera: 'FIXED', visual: 'Actor静立。', duration: 5, character_ids: [actor.id], costume_ids: [costume.id] });
  const rig = { scene_id: 'room', first: { pos: [4, .5], yaw: 0, eye: 1.5, pitch: -3, lens_mm: 28 }, people: [{ role: 'Actor', x: 4, y: 3, yaw: 180, pose: 'stand' }] };
  put(p.id, 'scene_master/room.json', JSON.stringify({ scene_id: 'room', name: 'Room', room: { x0: 0, y0: 0, x1: 8, y1: 6, h: 3 }, seats: [], openings: [], items: [] }));
  const source = put(p.id, 'frames/rig/' + shot.id + '/cand/first_h3_original.png', bytes);
  core.Shots.setRigFields(shot.id, { camera_rig: rig, keyframe_review: { verdict: 'pass', legacy: 'must archive, never inherit' } });
  return { p, shot, actor: core.Assets.get(actor.id), costume: core.Assets.get(costume.id), source, body: { action: 'local_edit', which: 'first', source, prompt: '只去除腕表，保留手和姿势。', localEdit: edit, seed: 7 } };
}
const ctx = f => ({ params: Promise.resolve({ id: f.p.id, sid: f.shot.id }) });
const post = (f, body = f.body) => route.POST({ json: async () => body }, ctx(f));
const get = async f => (await route.GET({}, ctx(f))).json();
async function settle(f) { for (let n = 0; n < 100; n++) { const state = await get(f); if (!state.running) return state; await new Promise(resolve => setTimeout(resolve, 5)); } assert.fail('task did not settle'); }
let sequence = 0;
const generated = (pid, sid, which, extra = {}) => {
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const source = path.join(core.projectDir(pid), 'frames/rig/' + sid + '/cand/first_h3_original.png');
  return { rel: put(pid, 'frames/rig/' + sid + '/cand/' + which + '_h3_new_' + (++sequence) + '.png', bytes), sha256, size: bytes.length,
    reference_integrity: { ok: true, changed: [] }, reference_roles: [{ slot: 'image1', source, snapshot: source, sha256, size: bytes.length }], edit_scope: 'local-pixel-composite', ...extra };
};

test('API returns async local task, shares rig mutex, archives old pass and finishes needs_review without adoption', async () => {
  const f = fixture(); let release, call;
  globalThis.__localGenerate = async (...args) => { call = args; await new Promise(r => { release = r; }); return generated(args[1], args[2], args[3]); };
  const before = core.Shots.get(f.shot.id);
  const response = await post(f); assert.equal(response.status, 200); const started = await response.json(); assert.equal(started.applied, false);
  const state = await get(f); assert.equal(state.running.action, 'local_edit'); assert.equal(state.keyframe_review.status, 'running');
  assert.equal((await post(f)).status, 409); assert.equal((await post(f, { action: 'set', rig: {} })).status, 409);
  assert.equal(call[5].init, path.join(core.projectDir(f.p.id), f.source)); assert.deepEqual(call[5].refAbs, []);
  const request = path.join(core.projectDir(f.p.id), 'frames/rig', f.shot.id, 'local_edits', started.run_id, 'request.json');
  assert.equal(JSON.parse(fs.readFileSync(request, 'utf8')).previous_keyframe_review.verdict, 'pass');
  release(); const done = await settle(f);
  assert.equal(done.keyframe_review.status, 'needs_review'); assert.equal(done.keyframe_review.verdict, 'needs_review');
  assert.equal(done.keyframe_review.applied, false); assert.equal(done.keyframe_review.usable_for_review, true);
  assert.equal(done.keyframe_review.legacy, undefined); assert.notEqual(done.keyframe_review.candidate.rel, f.source);
  const saved = JSON.parse(fs.readFileSync(path.join(core.projectDir(f.p.id), done.keyframe_review.receipt), 'utf8'));
  assert.deepEqual(saved, done.keyframe_review);
  const after = core.Shots.get(f.shot.id);
  for (const key of ['first_frame_path', 'last_frame_path', 'first_frame_source', 'last_frame_source', 'camera_rig']) assert.deepEqual(after[key], before[key]);
});

test('API rejects wrong ownership/endpoint/path, unsafe region, apply and arbitrary identity without touching old pass', async () => {
  const f = fixture(); globalThis.__localGenerate = async () => assert.fail('invalid request must not generate');
  const invalid = [
    { source: '../other.png' }, { source: path.join(core.projectDir(f.p.id), f.source) },
    { source: f.source.replace(f.shot.id, 'other-shot') }, { which: 'last' },
    { seed: -1 }, { seed: 1.5 }, { prompt: '' }, { apply: true },
    { refAbs: [png] }, { identity_role: 'Unbound' }, { source_sha256: 'stale' }, { source_context_sha256: 'stale' },
    { localEdit: { ...edit, inner: { ...edit.inner, x: 62 } } },
  ];
  for (const change of invalid) {
    assert.equal((await post(f, { ...f.body, ...change })).status, 400, JSON.stringify(change));
    const state = await get(f); assert.equal(state.keyframe_review.verdict, 'pass'); assert.equal(state.running, null);
  }
  const foreign = fixture(); const res = await route.POST({ json: async () => f.body }, { params: Promise.resolve({ id: foreign.p.id, sid: f.shot.id }) }); assert.equal(res.status, 404);
});

test('identity comes only from exact current shot binding and current wardrobe', async () => {
  const f = fixture(); let ref;
  globalThis.__localGenerate = async (...args) => { ref = args[5].refAbs; return generated(args[1], args[2], args[3]); };
  const response = await post(f, { ...f.body, identity_role: 'Actor' });
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal((await settle(f)).keyframe_review.status, 'needs_review');
  assert.deepEqual(ref, [path.join(core.projectDir(f.p.id), f.costume.image_path)]);
  const missing = fixture(); core.Assets.update(missing.costume.id, { image_path: '' });
  const rejected = await post(missing, { ...missing.body, identity_role: 'Actor' });
  assert.equal(rejected.status, 400); assert.match(JSON.stringify(await rejected.json()), /不能退回基础人像/);
  assert.equal((await get(missing)).keyframe_review.verdict, 'pass');
});

test('source version or reference-integrity drift keeps candidate evidence but is never usable', async () => {
  for (const kind of ['shot', 'pixels', 'identity', 'integrity']) {
    const f = fixture();
    globalThis.__localGenerate = async (...args) => {
      if (kind === 'shot') core.Shots.update(f.shot.id, { visual: '修改后的源文' });
      if (kind === 'pixels') fs.appendFileSync(path.join(core.projectDir(f.p.id), f.source), 'changed');
      if (kind === 'identity') core.Assets.update(f.costume.id, { description: 'changed wardrobe description' });
      return generated(args[1], args[2], args[3], kind === 'integrity' ? { reference_integrity: { ok: false, changed: [{ kind: 'source' }] } } : {});
    };
    assert.equal((await post(f, { ...f.body, identity_role: 'Actor' })).status, 200);
    const state = await settle(f); assert.equal(state.keyframe_review.status, 'stale', kind);
    assert.equal(state.keyframe_review.applied, false); assert.equal(state.keyframe_review.usable_for_review, false);
    assert.ok(fs.existsSync(path.join(core.projectDir(f.p.id), state.keyframe_review.candidate.rel)));
  }
});

test('archive failure returns error and releases mutex without replacing previous pass', async () => {
  const f = fixture(); globalThis.__localGenerate = async () => assert.fail('no generation after archive failure');
  put(f.p.id, 'frames/rig/' + f.shot.id + '/local_edits', 'directory blocked by file');
  assert.equal((await post(f)).status, 400);
  const state = await get(f); assert.equal(state.keyframe_review.verdict, 'pass'); assert.equal(state.running, null);
});

test('GET rechecks completed local source/candidate versions, never resurrecting stale reviewability', async () => {
  for (const kind of ['source', 'candidate', 'shot']) {
    const f = fixture(); globalThis.__localGenerate = async (...args) => generated(args[1], args[2], args[3]);
    await post(f); const done = await settle(f); assert.equal(done.keyframe_review.status, 'needs_review');
    if (kind === 'shot') core.Shots.update(f.shot.id, { visual: 'later edit' });
    else fs.appendFileSync(path.join(core.projectDir(f.p.id), kind === 'source' ? f.source : done.keyframe_review.candidate.rel), 'later replacement');
    const now = await get(f); assert.equal(now.keyframe_review.status, 'stale', kind); assert.equal(now.keyframe_review.usable_for_review, false);
    const saved = JSON.parse(fs.readFileSync(path.join(core.projectDir(f.p.id), done.keyframe_review.receipt), 'utf8'));
    assert.equal(saved.status, 'needs_review', 'original receipt remains historical evidence, not rewritten by GET');
  }
});
