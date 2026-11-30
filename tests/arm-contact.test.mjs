// CPU and isolated native API only; never a live project or GPU request.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
import { resolveArmContacts, localToWorld, preserveRigArmContacts } from '../lib/core/arm-contact.js';
import { validateRig } from '../lib/core/camera-rig.js';
import { actorStateDiffers } from '../lib/core/actor-end-state.js';
import { withRigBackground } from '../lib/core/rig-background.js';
import { keyframeMomentContext } from '../lib/core/keyframe-context.js';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-arm-contact-'));
writeTempIcConfig(tmp);
registerHooks({ resolve(spec, ctx, next) {
  if (spec.startsWith('@/')) return next(pathToFileURL(path.join(process.cwd(), spec.slice(2))).href, ctx);
  return next(spec === 'next/server' ? 'next/server.js' : spec, ctx);
} });
let core, blocking, route, renderer, keyframe, compiler;
before(async () => {
  core = await import('../lib/core/index.js'); blocking = await import('../lib/core/blocking.js');
  route = await import('../app/api/projects/[id]/shots/[sid]/rig/route.js'); renderer = await import('../lib/core/scene-render.js');
  keyframe = await import('../lib/agent/keyframe-rig.js'); compiler = await import('../lib/agent/keyframe-brief.js');
});
const contact = { left: { elbow: [-.27, -.171473, 1.191742], target: { role: 'Xu', part: 'waist', local: [.23, .12, 1.05] }, basis: '已核源文：Han本人左臂搂Xu靠近他的右腰；略靠前接触为记录在案的表演细化，不要求露手。' } };
const people = () => [{ role: 'Han', x: 7, y: 2.6, yaw: 270, pose: 'stand', arm_contacts: structuredClone(contact) }, { role: 'Xu', x: 7.05, y: 2.1, yaw: 270, pose: 'stand' }];
const camera = { pos: [7, 5], yaw: 180, eye: 1.8, pitch: -10, lens_mm: 35 };
const M = { scene_id: 'arm-room', name: 'Hall', room: { x0: 0, y0: 0, x1: 12, y1: 8, h: 3 }, openings: [], zones: [], items: [], seats: [] };
const rig = () => ({ scene_id: M.scene_id, first: camera, last: { ...camera }, people: people(), bg_from_master: false, W: 480, H: 320 });
function fixture() {
  const p = core.Projects.create({ name: 'arm-fixture', auto_script: false });
  const asset = core.Assets.create(p.id, { category: 'scene', name: 'Hall' });
  const file = path.join(core.projectDir(p.id), 'scene_master', M.scene_id + '.json'); fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...M, asset_ids: [asset.id] }));
  const shot = core.Shots.create(p.id, { chapter: 'test', idx: 1, scene_ids: [asset.id], camera: 'FIXED', visual: 'Han左臂搂Xu腰。', duration: 5 });
  const doc = { chapter: 'test', scenes: [{ no: 1, scene_id: M.scene_id, shots: [1, 1], people: people().map(({ x, y, arm_contacts, ...rest }) => ({ ...rest, at: [x, y] })), empty: [], crowd: { per_table: 0 } }] };
  blocking.saveBlocking(p.id, doc); return { p, shot, doc };
}
test('source-authorized local left arm reaches target right waist without changing anchors', () => {
  const ps = people(); const copy = structuredClone(ps); const result = resolveArmContacts(ps);
  assert.deepEqual(result.errors, []); assert.deepEqual(ps, copy);
  const c = result.contacts[0]; assert.equal(c.side, 'left');
  assert.ok(c.world.wrist.every((x, i) => Math.abs(x - [6.93, 2.33, 1.05][i]) < 1e-8));
  assert.ok(Math.abs(c.lengths[0] - .31) < 1e-5); assert.ok(Math.abs(c.lengths[1] - .28) < 1e-5);
  assert.deepEqual(localToWorld({ x: 0, y: 0, yaw: 0 }, [.23, .12, 1.05]), [.23, .12, 1.05]);
});
test('reject malformed/unknown sides, target, inside waist, unreachable and torso-crossing inputs', () => {
  const changes = [
    p => { p[0].arm_contacts.up = contact.left; },
    p => { p[0].arm_contacts.left.elbow[0] = NaN; },
    p => { p[0].arm_contacts.left.target.role = 'missing'; },
    p => { p.push({ ...p[1] }); },
    p => { p[0].arm_contacts.left.target.local = [0, 0, 1.05]; },
    p => { p[0].arm_contacts.left.elbow = [-.7, -.7, 1.5]; },
    p => { p[0].arm_contacts.left.basis = ''; },
    p => { p[0].arm_contacts.left.elbow = [.27, 0, 1.2]; },
    p => { p.push({ role: 'obstacle', x: 7.15, y: 2.33, yaw: 0, pose: 'stand' }); },
  ];
  for (const change of changes) { const p = people(); change(p); assert.ok(resolveArmContacts(p).errors.length); }
  const wrong = rig(); wrong.people[0].arm_contacts.left.target.local = [0, 0, 1.05];
  assert.equal(validateRig(M, wrong).ok, false);
});
test('single-shot native set/GET preserves contact; world position changes remain rejected', async () => {
  const { p, shot } = fixture(); const ctx = { params: Promise.resolve({ id: p.id, sid: shot.id }) };
  const response = await route.POST(new Request('http://test/rig', { method: 'POST', body: JSON.stringify({ action: 'set', rig: rig() }) }), ctx);
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.deepEqual(JSON.parse(core.Shots.get(shot.id).camera_rig).people[0].arm_contacts, contact);
  const get = await route.GET(new Request('http://test/rig'), ctx); assert.equal(get.status, 200);
  assert.match(JSON.stringify(await get.json()), /arm_contacts/);
  const wrong = rig(); wrong.people[0].x += .1;
  const bad = await route.POST(new Request('http://test/rig', { method: 'POST', body: JSON.stringify({ action: 'set', rig: wrong }) }), ctx);
  assert.equal(bad.status, 400);
  assert.equal(blocking.blockingForShot(p.id, shot).people[0].arm_contacts, undefined, 'single-shot action never changes chapter blocking');
});
test('completion and background preserve per-endpoint actions; explicit release is not inherited', () => {
  const first = { ...people()[0], only: 'first' }; const last = { ...people()[0], only: 'last', arm_contacts: {} };
  const r = { ...rig(), last: null, people: [first, last, people()[1]] };
  const bk = { scene: 1, scene_id: M.scene_id, shots: [1, 1], people: people().map(({ arm_contacts, ...p }) => p), empty: [], crowd: { per_table: 0 } };
  bk.people[1].to = { ...bk.people[1], yaw: 260 };
  const completed = blocking.completeFixedActorRig({ camera: 'FIXED', chapter: 'test' }, r, bk);
  assert.ok(completed.last); const full = withRigBackground(M, completed, bk);
  assert.deepEqual(full.people.find(p => p.role === 'Han' && p.only === 'first').arm_contacts, contact);
  assert.deepEqual(full.people.find(p => p.role === 'Han' && p.only === 'last').arm_contacts, {});
  assert.equal(actorStateDiffers(first, last), true);
  assert.equal(validateRig(M, { ...rig(), last: null, people: [first, last, people()[1]] }).ok, false, 'explicit ending needs anchor');
  const merged = preserveRigArmContacts(bk.people, [first]);
  assert.equal(merged.find(p => p.role === 'Han' && p.only === 'last').arm_contacts, undefined);
  const clearOnly = preserveRigArmContacts(bk.people, [last]);
  assert.equal(Object.hasOwn(clearOnly.find(p => p.role === 'Han' && p.only === 'first'), 'arm_contacts'), false);
  assert.deepEqual(clearOnly.find(p => p.role === 'Han' && p.only === 'last').arm_contacts, {});
  assert.throws(() => preserveRigArmContacts([], [first]), /不能静默丢弃/);
});
test('optional blocking import retains endpoints, while rig action overrides only this shot', () => {
  const { p, shot, doc } = fixture(); const source = structuredClone(doc);
  source.scenes[0].people[0].arm_contacts = contact;
  source.scenes[0].people[0].to = { at: [7, 2.6], yaw: 270, pose: 'stand', arm_contacts: {} };
  const normalized = blocking.normalizeBlocking(p.id, source); assert.deepEqual(normalized.errors, []);
  blocking.saveBlocking(p.id, normalized.doc); const bk = blocking.blockingForShot(p.id, shot);
  assert.deepEqual(bk.people[0].arm_contacts, contact); assert.deepEqual(bk.people[0].to.arm_contacts, {});
  const mapped = blocking.rigPeopleFromBlocking(bk, { ...rig(), people: [] });
  assert.deepEqual(mapped.find(p => p.role === 'Han' && p.only === 'first').arm_contacts, contact);
  assert.deepEqual(mapped.find(p => p.role === 'Han' && p.only === 'last').arm_contacts, {});
});
test('native CPU render projects same world hand under reverse cameras, without widening edit boxes', async () => {
  const { p } = fixture(); const r = rig();
  const rendered = await renderer.renderRig(p.id, 'contact-cpu', r);
  const reverse = await renderer.renderRig(p.id, 'contact-cpu', { ...r, first: { ...camera, pos: [7, .5], yaw: 0 } });
  const legacy = await renderer.renderRig(p.id, 'contact-cpu', { ...r, people: people().map(({ arm_contacts, ...p }) => p) });
  const a = rendered.meta.first.arm_contacts[0]; const b = reverse.meta.first.arm_contacts[0];
  assert.deepEqual(a.world, b.world); assert.equal(a.side, b.side);
  assert.ok((a.screen.wrist.uv[0] - .5) * (b.screen.wrist.uv[0] - .5) < 0);
  assert.deepEqual(rendered.meta.first.people_in_frame, legacy.meta.first.people_in_frame);
  assert.deepEqual(legacy.meta.first.arm_contacts, []);
  const released = await renderer.renderRig(p.id, 'contact-cpu', { ...r, people: [{ ...people()[0], only: 'first' }, { ...people()[0], only: 'last', arm_contacts: {} }, people()[1]] });
  assert.equal(released.meta.first.arm_contacts.length, 1); assert.deepEqual(released.meta.last.arm_contacts, []);
  const ctx = keyframeMomentContext({ shot: {}, which: 'first', armContacts: [a] });
  assert.match(ctx, /EXPLICIT ARM CONTACT PROXIES/); assert.match(ctx, /已核源文/); assert.match(ctx, /不证明手指质量/);
  assert.doesNotMatch(keyframeMomentContext({ shot: {}, which: 'last' }), /EXPLICIT ARM CONTACT PROXIES/);
  console.log('CPU contact evidence:', path.join(core.projectDir(p.id), rendered.first.gray));
});
test('unconfigured renderer arm geometry stays exactly legacy; posing replaces only declared arm', () => {
  const script = `import sys,json;sys.path.insert(0,'tools/scene_render');import rig_render as r\np={'x':7,'y':2.6,'yaw':270,'pose':'stand','role':'Han'}\nassert r.person_faces(p)==r.standing(7,2.6,270,r.SHIRT)\nlegacy=r.standing(7,2.6,270,r.SHIRT)\nposed=r.standing(7,2.6,270,r.SHIRT,['left'])\nassert len(legacy)-len(posed)==len(r.person_box(7,2.6,270,-.32,-.05,.85,-.22,.05,1.45,{"side":r.SHIRT}))\nassert r.person_faces(dict(p,pose='sit'))==r.seated(7,2.6,270,r.SHIRT,arms=False)\nprint('legacy geometry unchanged')`;
  assert.match(execFileSync('python', ['-X', 'utf8', '-c', script], { encoding: 'utf8' }), /unchanged/);
});

test('native run sends current validated contact proxy to actual compiler and full review without auto-pass', async () => {
  const { p, shot } = fixture(); core.Shots.setRigFields(shot.id, { camera_rig: rig() });
  const inputs = []; const reviews = [];
  const result = await keyframe.runKeyframeRig({ projectId: p.id, cfg: { generation: { leadInAuto: false, chainFirstFrameAuto: false } } }, shot.id,
    { seeds: [7], apply: false, deps: {
      compileKeyframeBrief: (ctx, input) => compiler.compileKeyframeBrief(ctx, input, { brainChat: async (_cfg, messages) => {
        inputs.push(input); assert.match(messages[0].content, /仅当sourceContext含EXPLICIT ARM CONTACT PROXIES/);
        assert.match(input.sourceContext, /EXPLICIT ARM CONTACT PROXIES/);
        assert.match(input.sourceContext, /"role":"Han","side":"left"/);
        assert.match(input.sourceContext, /略靠前接触为记录在案的表演细化/);
        return { content: JSON.stringify({ stage: 'scene', which: 'first', moment: '两人站在原位。', spatial: 'Han在前，Xu在后，保持遮挡。', appearance: '两人穿当前服装。', action: 'Han本人左臂搂Xu靠他的右侧腰，手可以被遮挡，不强行露出。', props: '地面无新增物件。', visible_text: [] }) };
      } }),
      generateKeyframe: async (_cfg, pid, _sid, _which, _views, opts) => {
        assert.match(opts.prompt, /本人左臂搂Xu/); assert.doesNotMatch(opts.prompt, /1\.191742|6\.93/);
        const rel = 'test-candidate.png'; fs.writeFileSync(path.join(core.projectDir(pid), rel), 'mock candidate, not generated media');
        return { rel, prompt: opts.prompt, reference_roles: [] };
      },
      reviewSceneKeyframe: async (_ctx, input) => { reviews.push(input); return { verdict: 'fail', failed: ['test requires actual image review; geometry is not acceptance'] }; },
      reviewKeyframe: async () => assert.fail('failed scene must stop'),
    } });
  assert.equal(inputs.length, 1); assert.equal(reviews.length, 1);
  assert.equal(inputs[0].sourceContext, reviews[0].sceneContext);
  assert.equal(result.applied, false); assert.equal(result.review.verdict, 'fail');
});
