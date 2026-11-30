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
fs.writeFileSync(bridge, `export {prepareKeyframeLocalEdit,localEditReviewOf,prepareKeyframeLocalReview,recordLocalTaskError} from ${JSON.stringify(real)};import {runKeyframeLocalEdit as run,reviewKeyframeLocalEdit as review} from ${JSON.stringify(real)};export function runKeyframeLocalEdit(ctx,p){return run({...ctx,isAborted:()=>!!globalThis.__poseCancelled},p,{generateH3Keyframe:globalThis.__localGenerate,renderRig:globalThis.__poseRender});}export function reviewKeyframeLocalEdit(ctx,p){return review({...ctx,isAborted:()=>!!globalThis.__reviewCancelled},p,{renderRig:globalThis.__localRender,reviewKeyframe:globalThis.__localReview});}`);
registerHooks({ resolve(s, ctx, next) {
  if (s === '@/lib/agent/keyframe-local-edit.js') return next(pathToFileURL(bridge).href, ctx);
  return next(s.startsWith('@/') ? pathToFileURL(path.join(process.cwd(), s.slice(2))).href : s === 'next/server' ? 'next/server.js' : s, ctx);
} });
globalThis.fetch = async () => assert.fail('No network/GPU');
const core = await import('../lib/core/index.js');
const { getDb } = await import('../lib/core/db.js');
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
  assert.equal(Object.hasOwn(call[5], 'localPoseGuide'), false, 'default does not produce or pass a guide');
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

async function readyForReview({ edge = false } = {}) {
  const f = fixture();
  if (edge) {
    const actor = core.Assets.create(f.p.id, { category: 'character', name: 'Partial edge actor', description: 'Visible shoulder and profile' });
    core.Assets.update(actor.id, { image_path: put(f.p.id, 'assets/edge.png', bytes) });
    core.Shots.update(f.shot.id, { character_ids: [f.actor.id, actor.id] });
  }
  globalThis.__reviewCancelled = false;
  globalThis.__localGenerate = async (...a) => generated(a[1], a[2], a[3]);
  await post(f); const state = await settle(f);
  globalThis.__localRender = async (pid, sid) => ({ first: { gray: put(pid, 'frames/rig/' + sid + '/review-gray.png', bytes) }, meta: { first: { people_in_frame: [] } } });
  return { ...f, reviewBody: { action: 'review_local', run_id: state.keyframe_review.run_id }, generation: state.keyframe_review };
}

test('review_local invokes real shared scene/final chain over frozen full image and ALL bound identities, never generates/adopts', async () => {
  const f = await readyForReview({ edge: true }); const calls = []; let release;
  globalThis.__localGenerate = async () => assert.fail('review must never generate');
  globalThis.__localReview = async (ctx, input) => { calls.push(input); if (input.stage === 'scene') await new Promise(r => { release = r; }); return { verdict: 'pass', items: [], failed: [] }; };
  const before = core.Shots.get(f.shot.id);
  const start = await post(f, f.reviewBody); assert.equal(start.status, 200);
  for (let n = 0; !release && n < 100; n++) await new Promise(r => setTimeout(r, 2));
  assert.equal((await post(f, f.reviewBody)).status, 409);
  assert.equal((await get(f)).keyframe_review.status, 'reviewing');
  release(); const done = (await settle(f)).keyframe_review;
  assert.equal(done.status, 'reviewed'); assert.equal(done.verdict, 'pass'); assert.equal(done.applied, false);
  assert.equal(calls.length, 2); assert.deepEqual(calls[0].costumes, []);
  // No projected head centre in metadata: identity must still be supplied.
  assert.deepEqual(calls[1].costumes.map(c => c.name), ['Actor', 'Partial edge actor']);
  for (const file of [calls[1].imageAbs, calls[1].grayAbs, calls[1].costumes[0].refAbs]) assert.match(file, /reviews.*references/);
  assert.match(calls[1].sceneContext, /Actor静立/); assert.match(calls[1].sceneContext, /不是要求所有绑定者入画/);
  assert.ok(done.review_references.length === 4 && done.reference_integrity.ok);
  assert.equal(JSON.parse(fs.readFileSync(path.join(core.projectDir(f.p.id), f.generation.receipt), 'utf8')).status, 'needs_review');
  assert.equal((await post(f, f.reviewBody)).status, 400);
  const after = core.Shots.get(f.shot.id);
  for (const key of ['first_frame_path', 'last_frame_path', 'camera_rig']) assert.deepEqual(after[key], before[key]);
});

test('scene rejection stops final review; strict current costume and candidate version are preflight gates', async () => {
  const f = await readyForReview(); let calls = 0;
  globalThis.__localReview = async (ctx, input) => { calls++; assert.equal(input.stage, 'scene'); return { verdict: 'fail', failed: ['door wrong'] }; };
  await post(f, f.reviewBody); const done = (await settle(f)).keyframe_review;
  assert.equal(calls, 1); assert.equal(done.verdict, 'fail'); assert.equal(done.final_review, null);
  for (const kind of ['missing', 'ambiguous', 'stale', 'apply', 'id']) {
    const f = await readyForReview();
    if (kind === 'missing') core.Assets.update(f.costume.id, { image_path: '' });
    if (kind === 'ambiguous') { const c = core.Assets.create(f.p.id, { category: 'costume', parent_id: f.actor.id, name: 'ambiguous' }); getDb().prepare('UPDATE shots SET costume_ids=? WHERE id=?').run(JSON.stringify([f.costume.id, c.id]), f.shot.id); }
    if (kind === 'stale') fs.appendFileSync(path.join(core.projectDir(f.p.id), f.generation.candidate.rel), 'changed');
    const response = await post(f, { ...f.reviewBody, ...(kind === 'apply' ? { apply: true } : kind === 'id' ? { run_id: 'foreign' } : {}) });
    assert.equal(response.status, 400, kind); assert.equal((await get(f)).running, null);
  }
});

test('review cancellation and source/reference drift during actual review retain evidence but never pass/adopt', async () => {
  for (const kind of ['cancel', 'shot', 'identity', 'snapshot']) {
    const f = await readyForReview(); let calls = 0;
    globalThis.__localReview = async (ctx, input) => {
      calls++;
      if (input.stage === 'final') {
        if (kind === 'cancel') globalThis.__reviewCancelled = true;
        if (kind === 'shot') core.Shots.update(f.shot.id, { visual: 'changed source' });
        if (kind === 'identity') fs.appendFileSync(path.join(core.projectDir(f.p.id), f.costume.image_path), 'changed');
        if (kind === 'snapshot') fs.appendFileSync(input.costumes[0].refAbs, 'changed');
      }
      return { verdict: 'pass', failed: [] };
    };
    await post(f, f.reviewBody); const done = (await settle(f)).keyframe_review;
    assert.equal(calls, 2); assert.equal(done.status, kind === 'cancel' ? 'cancelled' : 'stale'); assert.equal(done.applied, false); assert.equal(done.final_review.verdict, 'pass');
    assert.ok(fs.existsSync(path.join(core.projectDir(f.p.id), done.receipt)));
  }
});

test('final DB failure leaves durable receipt discoverable by GET without unhandled rejection', async () => {
  const f = await readyForReview(); const original = core.Shots.setRigFields;
  globalThis.__localReview = async (ctx, input) => {
    if (input.stage === 'final') core.Shots.setRigFields = () => { throw new Error('simulated repeated DB write failure'); };
    return { verdict: 'pass', failed: [] };
  };
  try {
    await post(f, f.reviewBody); const done = (await settle(f)).keyframe_review;
    assert.equal(done.status, 'persistence_error'); assert.equal(done.applied, false); assert.equal(done.usable_for_review, false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(core.projectDir(f.p.id), done.receipt), 'utf8')).verdict, 'pass');
  } finally { core.Shots.setRigFields = original; }
});

test('local generation final DB failure and detached catch repeated failure remain handled', async () => {
  const f = fixture(); const original = core.Shots.setRigFields;
  globalThis.__localGenerate = async (...a) => { const out = generated(a[1], a[2], a[3]); core.Shots.setRigFields = () => { throw new Error('database unavailable'); }; return out; };
  try { await post(f); const done = (await settle(f)).keyframe_review; assert.equal(done.status, 'persistence_error'); assert.equal(done.applied, false); }
  finally { core.Shots.setRigFields = original; }
  const { recordLocalTaskError } = await import('../lib/agent/keyframe-local-edit.js');
  core.Shots.setRigFields = () => { throw new Error('still unavailable'); };
  try { assert.doesNotThrow(() => recordLocalTaskError(f.p.id, f.shot.id, new Error('result write failed'))); }
  finally { core.Shots.setRigFields = original; }
});

test('native local_edit passes SHA-bound protection unchanged and rejects wrong author source SHA before task', async()=>{
  const f=fixture();const sha=crypto.createHash('sha256').update(bytes).digest('hex');
  const protection={source_sha256:sha,polygons:[[[10,10],[15,10],[15,15],[10,15]]]};let supplied;
  globalThis.__localGenerate=async(...args)=>{supplied=args[5].localEdit.protection;return generated(args[1],args[2],args[3]);};
  const bad=await post(f,{...f.body,localEdit:{...edit,protection:{...protection,source_sha256:'0'.repeat(64)}}});
  assert.equal(bad.status,400);assert.equal(supplied,undefined);assert.equal((await get(f)).keyframe_review.verdict,'pass');
  assert.equal((await post(f,{...f.body,localEdit:{...edit,protection}})).status,200);await settle(f);
  assert.deepEqual(supplied,protection);
});

function withPose(f, which = 'first') {
  const rig = core.Shots.get(f.shot.id).camera_rig;
  const parsed = typeof rig === 'string' ? JSON.parse(rig) : structuredClone(rig);
  parsed.last = structuredClone(parsed.first);
  const p = parsed.people[0];
  parsed.people = ['first', 'last'].map(end => ({ ...p, only: end,
    orientation: { torso_yaw: end === 'first' ? 175 : 165, head_yaw: end === 'first' ? 115 : 105, basis: 'Explicit authored torso and head orientation, same feet.' } }));
  core.Shots.setRigFields(f.shot.id, { camera_rig: parsed });
  if (which === 'last') { f.source = put(f.p.id, 'frames/rig/' + f.shot.id + '/cand/last_h3_original.png', bytes); }
  return { ...f.body, source: f.source, which, pose_guide_role: 'Actor' };
}
async function settleCpu(f) { for (let n = 0; n < 1500; n++) { const state = await get(f); if (!state.running) return state; await new Promise(r => setTimeout(r, 20)); } assert.fail('CPU task did not settle'); }

test('native pose guide renders the requested endpoint on CPU, crops C, freezes a distinct H3 semantic slot and never adopts', async () => {
  const { generateH3Keyframe } = await import('../lib/core/keyframe-h3.js');
  const f = fixture(), body = withPose(f, 'last'); let actual, graph, rewriteInput;
  const before = core.Shots.get(f.shot.id);
  globalThis.__poseRender = undefined; globalThis.__poseCancelled = false;
  globalThis.__localGenerate = async (...args) => {
    actual = args[5];
    return generateH3Keyframe(...args.slice(0, 5), { ...args[5], deps: {
      chat: async messages => { rewriteInput = messages; return { content: 'Edit <Picture 1> using the coarse orientation in <Picture 2>. Preserve all other content.' }; },
      uploadTaskInput: async (_cfg, _file, name) => name,
      generateTask: async (_cfg, wf) => { graph = wf; return { prompt_id: 'mock-pose', outputs: [{ filename: 'mock.png' }] }; },
      downloadTaskOutput: async () => bytes,
    } });
  };
  assert.equal((await post(f, body)).status, 200);
  const result = (await settleCpu(f)).keyframe_review;
  assert.equal(result.status, 'needs_review', result.error); assert.equal(result.applied, false);
  const receipt = JSON.parse(fs.readFileSync(path.join(core.projectDir(f.p.id), result.pose_guide_receipt), 'utf8'));
  assert.equal(receipt.which, 'last'); assert.equal(receipt.rig.last, null); assert.equal(receipt.rig.bg_from_master, false);
  assert.deepEqual(receipt.rig.first, JSON.parse(before.camera_rig).last);
  assert.equal(receipt.rig.people.length, 1); assert.equal(receipt.rig.people[0].orientation.torso_yaw, 165);
  assert.equal(receipt.rig.people[0].orientation.head_yaw, 105); assert.equal(receipt.rig.people[0].yaw, 180);
  assert.equal(receipt.rig.W, 64); assert.equal(receipt.rig.H, 48);
  assert.deepEqual(receipt.context, edit.context); assert.equal(receipt.cropped.width, 32); assert.equal(receipt.cropped.height, 32);
  assert.equal(actual.localPoseGuide.sha256, receipt.cropped.sha256); assert.equal(actual.localPoseGuide.mode, undefined);
  assert.match(actual.prompt, /TORSO FRONT箭头由.*实际相机投影/); assert.match(JSON.stringify(rewriteInput), /绝不能复制到照片/);
  const torso = receipt.rendered.meta.first.orientations.find(o => o.role === 'Actor').screen.torso.uv;
  assert.deepEqual(receipt.torso_arrow.context_pixels, torso.map(uv => [uv[0] * 64 - edit.context.x, uv[1] * 48 - edit.context.y]));
  assert.equal(receipt.torso_arrow.annotation_only, true); assert.match(receipt.render_meta_sha256, /^[a-f0-9]{64}$/);
  const arrowPixels = JSON.parse(execFileSync('python', ['-c', `from PIL import Image
import json,sys,math
im=Image.open(sys.argv[1]).convert('RGB'); full=Image.open(sys.argv[2]).convert('RGB'); a,b=json.loads(sys.argv[3]); x,y=map(math.floor,((a[0]+b[0])/2,(a[1]+b[1])/2))
print(json.dumps({'near_arrow':any(im.getpixel((i,j))==(0,220,255) for i in range(max(0,x-2),min(im.width,x+3)) for j in range(max(0,y-2),min(im.height,y+3))),'unmodified_full_has_arrow':(0,220,255) in full.getdata()}))`, receipt.cropped.file, receipt.full.file, JSON.stringify(receipt.torso_arrow.context_pixels)], { encoding: 'utf8' }));
  assert.equal(arrowPixels.near_arrow, true); assert.equal(arrowPixels.unmodified_full_has_arrow, false);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(core.projectDir(f.p.id), receipt.rendered.first.gray))).digest('hex'), receipt.full.sha256);
  assert.deepEqual(result.candidate.reference_roles.map(r => r.role), ['current', 'pose']);
  const pose = result.candidate.reference_roles[1]; assert.equal(pose.provenance.which, 'last');
  assert.equal(pose.provenance.source_rig_sha256, receipt.source_rig_sha256);
  assert.notEqual(pose.snapshot, pose.source); assert.equal(pose.sha256, receipt.cropped.sha256);
  assert.deepEqual(graph['32'].inputs['images.image_1'], ['201', 0], 'no primary mode');
  assert.deepEqual(graph['32'].inputs['images.image_2'], ['102', 0]);
  assert.deepEqual(graph['206'].inputs.destination, ['45', 0]);
  assert.equal(core.Shots.get(f.shot.id).camera_rig, before.camera_rig);
});

test('pose role rejects missing/ambiguous binding, absent endpoint actor, gaze-only and external guide without replacing pass', async () => {
  globalThis.__localGenerate = async () => assert.fail('invalid pose must not generate');
  const f = fixture();
  for (const change of [{ pose_guide_role: 'Actor' }, { pose_guide_role: ' Actor' }, { pose_guide_role: 'Unknown' }, { localPoseGuide: { file: png } }]) {
    assert.equal((await post(f, { ...f.body, ...change })).status, 400);
    assert.equal((await get(f)).keyframe_review.verdict, 'pass');
  }
  const body = withPose(f);
  const { prepareLocalPoseGuide } = await import('../lib/agent/keyframe-local-pose.js');
  const { prepareKeyframeLocalEdit } = await import('../lib/agent/keyframe-local-edit.js');
  const sc = prepareKeyframeLocalEdit({ projectId: f.p.id }, f.shot.id, body).source_context;
  const args = [{ width: 64, height: 48 }];
  assert.throws(() => prepareLocalPoseGuide(f.p.id, { ...sc, rig: { ...sc.rig, people: [] } }, 'first', 'Actor', ...args), /唯一人物/);
  const gazeOnly = structuredClone(sc); gazeOnly.rig.people[0].orientation = { gaze: { role: 'B', part: 'face' }, basis: 'look at B' };
  assert.throws(() => prepareLocalPoseGuide(f.p.id, gazeOnly, 'first', 'Actor', ...args), /不能从gaze/);
  const withGaze = structuredClone(sc); withGaze.rig.people[0].orientation.gaze = { role: 'B', part: 'face' };
  const isolated = prepareLocalPoseGuide(f.p.id, withGaze, 'first', 'Actor', ...args);
  assert.equal(isolated.rig.people[0].orientation.gaze, undefined); assert.equal(isolated.source_actor.orientation.gaze.role, 'B');
  const unrelated = structuredClone(sc); unrelated.rig.people.push({ role: 'B', arm_contacts: { left: { target: { role: 'C' } } } });
  assert.equal(prepareLocalPoseGuide(f.p.id, unrelated, 'first', 'Actor', ...args).rig.people.length, 1);
  unrelated.rig.people.at(-1).arm_contacts.left.target.role = 'Actor';
  assert.throws(() => prepareLocalPoseGuide(f.p.id, unrelated, 'first', 'Actor', ...args), /接触主体或目标/);
  const duplicate = core.Assets.create(f.p.id, { category: 'character', name: 'Actor' });
  core.Shots.update(f.shot.id, { character_ids: [f.actor.id, duplicate.id] });
  assert.equal((await post(f, body)).status, 400); assert.equal((await get(f)).keyframe_review.verdict, 'pass');
});

test('CPU preparation drift or cancellation stops before GPU and keeps evidence', async () => {
  for (const kind of ['drift', 'cancel']) {
    const f = fixture(), body = withPose(f); globalThis.__poseCancelled = false;
    globalThis.__localGenerate = async () => assert.fail('CPU preparation changed; no GPU');
    globalThis.__poseRender = async (pid, sid) => {
      if (kind === 'drift') core.Shots.update(sid, { visual: 'changed during CPU preparation' });
      else globalThis.__poseCancelled = true;
      return { first: { gray: put(pid, 'frames/rig/' + sid + '/pose-gray.png', bytes) }, meta: { first: { orientations: [{ role: 'Actor', screen: { torso: { uv: [[.3,.3],[.35,.35]] } } }] } } };
    };
    assert.equal((await post(f, body)).status, 200);
    const result = (await settleCpu(f)).keyframe_review;
    assert.equal(result.status, kind === 'drift' ? 'error' : 'cancelled'); assert.equal(result.applied, false);
    if (kind === 'drift') { assert.match(result.error, /源版本已变化/); assert.ok(fs.existsSync(path.join(core.projectDir(f.p.id), result.pose_guide_receipt))); }
  }
  globalThis.__poseCancelled = false; globalThis.__poseRender = undefined;
});

test('missing/ambiguous/outside torso projection rejects guide without guessing or generating', async () => {
  for (const entries of [[], [{ role: 'Actor' }],
    [{ role: 'Actor', screen: { torso: { uv: [[.9,.9],[.95,.95]] } } }],
    [{ role: 'Actor', screen: { torso: { uv: [[.3,.3],[.3,.3]] } } }]]) {
    const f = fixture(), body = withPose(f);
    globalThis.__localGenerate = async () => assert.fail('ambiguous guide cannot submit');
    globalThis.__poseRender = async pid => ({ first: { gray: put(pid, 'frames/guide.png', bytes) }, meta: { first: { orientations: entries } } });
    assert.equal((await post(f, body)).status, 200);
    const result = (await settleCpu(f)).keyframe_review;
    assert.equal(result.status, 'error'); assert.equal(result.applied, false); assert.match(result.error, /投影/);
  }
  globalThis.__poseRender = undefined;
});

test('pose annotation contrasts with a red chair using a cyan three-pixel line and black five-pixel outline', async () => {
  const f = fixture(), body = withPose(f);
  const red = path.join(tmp, 'red-chair.png');
  execFileSync('python', ['-c', 'from PIL import Image;import sys;Image.new("RGB",(64,48),(255,40,20)).save(sys.argv[1])', red]);
  const redBytes = fs.readFileSync(red);
  globalThis.__poseRender = async pid => ({ first: { gray: put(pid, 'frames/red-chair.png', redBytes) },
    meta: { first: { orientations: [{ role: 'Actor', screen: { torso: { uv: [[12/64,20/48],[28/64,20/48]] } } }] } } });
  globalThis.__localGenerate = async (...args) => generated(args[1], args[2], args[3]);
  try {
    assert.equal((await post(f, body)).status, 200);
    const result = (await settleCpu(f)).keyframe_review; assert.equal(result.status, 'needs_review', result.error);
    const receipt = JSON.parse(fs.readFileSync(path.join(core.projectDir(f.p.id), result.pose_guide_receipt), 'utf8'));
    assert.deepEqual(receipt.torso_arrow.context_pixels, [[8,16],[24,16]], 'projection endpoints stay unchanged');
    const pixels = JSON.parse(execFileSync('python', ['-c', `from PIL import Image
import sys,json
im=Image.open(sys.argv[1]).convert('RGB'); full=Image.open(sys.argv[2]).convert('RGB')
print(json.dumps({'stripe':[im.getpixel((14,y)) for y in range(13,20)],'tip':im.getpixel((24,16)),'label_white':(255,255,255) in im.crop((0,0,32,12)).getdata(),'original':full.getpixel((18,20))}))`, receipt.cropped.file, receipt.full.file], { encoding: 'utf8' }));
    assert.deepEqual(pixels.stripe, [[255,40,20],[0,0,0],[0,220,255],[0,220,255],[0,220,255],[0,0,0],[255,40,20]]);
    assert.deepEqual(pixels.tip, [0,0,0], 'arrowhead has a black outline'); assert.equal(pixels.label_white, true);
    assert.deepEqual(pixels.original, [255,40,20], 'source chair pixels remain unchanged');
  } finally { globalThis.__poseRender = undefined; }
});

function adoptedFirstToLast(f) {
  const rig = JSON.parse(core.Shots.get(f.shot.id).camera_rig);
  rig.first.desc = 'FIRST: right hand against cup';
  rig.last = { ...rig.first, desc: 'LAST: right hand rests on table edge; cup stays on tabletop' };
  core.Shots.setRigFields(f.shot.id, { camera_rig: rig });
  core.Shots.setFrameAnchor(f.shot.id, { first_frame_path: f.source, first_frame_source: 'upload' });
  return { ...f.body, source_which: 'first', which: 'last', source_sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

test('adopted first derives a separate same-camera last candidate, then reviews the LAST state without inheriting first pass', async () => {
  const f = fixture(), body = adoptedFirstToLast(f); let call; const reviews = [];
  const before = core.Shots.get(f.shot.id);
  globalThis.__localGenerate = async (...args) => { call = args; return generated(args[1], args[2], args[3]); };
  assert.equal((await post(f, body)).status, 200);
  const result = (await settle(f)).keyframe_review;
  assert.equal(call[3], 'last'); assert.equal(call[5].init, path.join(core.projectDir(f.p.id), f.source));
  assert.equal(result.status, 'needs_review'); assert.equal(result.source_which, 'first'); assert.equal(result.which, 'last');
  assert.equal(result.derivation.adopted_first.file, f.source); assert.equal(result.derivation.adopted_first.sha256, body.source_sha256);
  assert.equal(result.derivation.same_camera.exact, true); assert.deepEqual(result.derivation.same_camera.first, result.derivation.same_camera.last);
  assert.equal(result.derivation.same_camera.desc_compared, false); assert.match(result.candidate.rel, /\/last_h3_new_/);
  assert.equal(result.applied, false); assert.equal(result.legacy, undefined);
  const stored = JSON.parse(fs.readFileSync(path.join(core.projectDir(f.p.id), result.receipt), 'utf8'));
  assert.deepEqual(stored.derivation, result.derivation);
  globalThis.__localRender = async (pid, sid) => ({ first: { gray: put(pid, 'frames/rig/' + sid + '/first-review.png', bytes) },
    last: { gray: put(pid, 'frames/rig/' + sid + '/last-review.png', bytes) }, meta: { first: {}, last: {} } });
  globalThis.__localReview = async (_ctx, input) => { reviews.push(input); return { verdict: 'pass', items: [], failed: [] }; };
  globalThis.__reviewCancelled = false;
  assert.equal((await post(f, { action: 'review_local', run_id: result.run_id })).status, 200);
  const reviewed = (await settle(f)).keyframe_review;
  assert.equal(reviewed.status, 'reviewed'); assert.equal(reviewed.applied, false);
  assert.deepEqual(reviews.map(r => r.stage), ['scene', 'final']);
  assert.ok(reviews.every(r => r.which === 'last' && r.sceneContext.includes('当前端点说明：LAST:')));
  assert.equal(core.Shots.get(f.shot.id).first_frame_path, before.first_frame_path);
  assert.equal(core.Shots.get(f.shot.id).last_frame_path, before.last_frame_path);
  assert.ok(fs.existsSync(path.join(core.projectDir(f.p.id), f.source)), 'first source was neither renamed nor replaced');
});

test('first-to-last rejects unadopted/other adopted source, wrong source_which, missing SHA and camera mismatch', async () => {
  globalThis.__localGenerate = async () => assert.fail('invalid derivation cannot generate');
  for (const kind of ['unadopted', 'other', 'source-last', 'source-empty', 'reverse', 'no-sha', 'bad-sha', 'eye', 'yaw', 'pitch', 'roll', 'lens_mm', 'pos', 'missing-camera']) {
    const f = fixture(), body = adoptedFirstToLast(f);
    if (kind === 'unadopted') core.Shots.setFrameAnchor(f.shot.id, { first_frame_path: '' });
    else if (kind === 'other') core.Shots.setFrameAnchor(f.shot.id, { first_frame_path: put(f.p.id, 'frames/rig/' + f.shot.id + '/cand/first_other.png', bytes) });
    else if (kind === 'source-last') body.source_which = 'last';
    else if (kind === 'source-empty') body.source_which = '';
    else if (kind === 'reverse') body.which = 'first';
    else if (kind === 'no-sha') delete body.source_sha256;
    else if (kind === 'bad-sha') body.source_sha256 = '0'.repeat(64);
    else {
      // Use MOVE so this specifically exercises exact derived-camera checking,
      // rather than merely the existing FIXED mismatch validator.
      core.Shots.update(f.shot.id, { camera: 'MOVE' });
      const rig = JSON.parse(core.Shots.get(f.shot.id).camera_rig);
      if (kind === 'pos') rig.last.pos = [rig.first.pos[0] + .000001, rig.first.pos[1]];
      else if (kind === 'missing-camera') delete rig.last.eye;
      else rig.last[kind] = (rig.first[kind] || 0) + .000001;
      core.Shots.setRigFields(f.shot.id, { camera_rig: rig });
    }
    const response = await post(f, body); assert.equal(response.status, 400, kind + ': ' + JSON.stringify(await response.json()));
    assert.equal((await get(f)).keyframe_review.verdict, 'pass');
  }
});

test('changing adopted first during generation or review makes a derived last stale; old same-end calls remain unchanged', async () => {
  for (const stage of ['generation', 'review', 'get']) {
    const f = fixture(), body = adoptedFirstToLast(f);
    const change = () => core.Shots.setFrameAnchor(f.shot.id, { first_frame_path: put(f.p.id, 'frames/rig/' + f.shot.id + '/cand/first_reselected.png', bytes) });
    globalThis.__localGenerate = async (...args) => { if (stage === 'generation') change(); return generated(args[1], args[2], args[3]); };
    assert.equal((await post(f, body)).status, 200);
    const result = (await settle(f)).keyframe_review;
    if (stage === 'generation') { assert.equal(result.status, 'stale'); assert.equal(result.usable_for_review, false); continue; }
    assert.equal(result.status, 'needs_review');
    if (stage === 'get') { change(); assert.equal((await get(f)).keyframe_review.status, 'stale'); continue; }
    globalThis.__localReview = async () => { change(); return { verdict: 'pass', items: [], failed: [] }; };
    assert.equal((await post(f, { action: 'review_local', run_id: result.run_id })).status, 200);
    const reviewed = (await settle(f)).keyframe_review;
    assert.notEqual(reviewed.verdict, 'pass'); assert.equal(reviewed.applied, false); assert.equal(reviewed.usable_for_review, false);
  }
  const legacy = fixture();
  globalThis.__localGenerate = async (...args) => generated(args[1], args[2], args[3]);
  assert.equal((await post(legacy)).status, 200);
  const done = (await settle(legacy)).keyframe_review;
  assert.equal(done.status, 'needs_review'); assert.equal(Object.hasOwn(done, 'source_which'), false); assert.equal(Object.hasOwn(done, 'derivation'), false);
});
