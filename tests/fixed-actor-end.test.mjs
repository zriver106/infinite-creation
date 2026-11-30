// Isolated DB. No live API, LLM, renderer, GPU or media generation.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
import * as state from '../lib/core/actor-end-state.js';
import { anchorsFor, validateRig } from '../lib/core/camera-rig.js';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-fixed-state-'));
writeTempIcConfig(tmp);
registerHooks({ resolve(spec, ctx, next) {
  if (spec.startsWith('@/')) return next(pathToFileURL(path.join(process.cwd(), spec.slice(2))).href, ctx);
  return next(spec === 'next/server' ? 'next/server.js' : spec, ctx);
} });
globalThis.fetch = async (input) => {
  assert.match(String(input?.url || input), /^http:\/\/127\.0\.0\.1:9\/upload\//);
  return new Response(JSON.stringify({ name: 'mock.png', subfolder: '', type: 'input' }));
};
let core, blocking, keyframe, prompt, precheck, tools, route, scene;
before(async () => {
  core = await import('../lib/core/index.js');
  blocking = await import('../lib/core/blocking.js');
  keyframe = await import('../lib/agent/keyframe-rig.js');
  prompt = await import('../lib/agent/prompt-write-mcp.js');
  precheck = await import('../lib/agent/blocking-precheck.js');
  tools = await import('../lib/agent/tools.js');
  scene = await import('../lib/core/scene-mv.js');
  route = await import('../app/api/projects/[id]/shots/[sid]/rig/route.js');
});
const M = { scene_id: 'fixed-room', name: 'Hall', room: { x0: 0, y0: 0, x1: 20, y1: 20, h: 4 }, items: [], seats: [{ id: 'T1-S1', table: 'T1', at: [5, 5], yaw: 180 }] };
const source = { camera: 'FIXED·正面中景', visual: '周明远继续讲话，说完欠身坐下。', sub_shots: '0-7s 讲话；7-12s 微微欠身、坐下', duration: 12, mode: 'reference' };
const R = { scene_id: M.scene_id, first: { pos: [5, 2], eye: 1.5, yaw: 0, pitch: -3, lens_mm: 35, desc: 'Zhou stands and speaks.' }, last: null, people: [{ role: 'Zhou', x: 5, y: 5, yaw: 180, pose: 'stand' }] };
function put(pid, rel, data = 'stub') {
  const abs = path.join(core.projectDir(pid), rel); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, data); return rel;
}
function fixture(extra = {}) {
  const p = core.Projects.create({ name: 'fixed-state-test', auto_script: false });
  core.Chapters.create(p.id, { title: '第17章', script: source.visual });
  const set = core.Assets.create(p.id, { category: 'scene', name: 'Hall' });
  const actor = core.Assets.create(p.id, { category: 'character', name: 'Zhou' });
  core.Assets.update(set.id, { image_path: put(p.id, 'assets/hall.png'), status: 'done' });
  core.Assets.update(actor.id, { image_path: put(p.id, 'assets/zhou.png'), voice_ref: put(p.id, 'assets/zhou.wav'), status: 'done' });
  put(p.id, 'scene_master/' + M.scene_id + '.json', JSON.stringify({ ...M, asset_ids: [set.id] }));
  const shot = core.Shots.create(p.id, { ...source, chapter: '第17章', idx: 14, scene_ids: [set.id], character_ids: [actor.id], ...extra });
  blocking.saveBlocking(p.id, { chapter: shot.chapter, scenes: [{ no: 4, scene_id: M.scene_id, shots: [14, 14], people: [{ role: 'Zhou', at: [5, 5], yaw: 180, pose: 'stand', to: { seat: 'T1-S1', pose: 'sit' } }], empty: [], crowd: { per_table: 0, tables: { T1: 0 } } }] });
  core.Shots.setRigFields(shot.id, { camera_rig: R });
  const ctx = tools.createToolRuntime({ projectId: p.id, chapter: shot.chapter });
  ctx.cfg.generation = { ...ctx.cfg.generation, leadInAuto: false, chainFirstFrameAuto: false };
  return { p, shot, ctx, bk: blocking.blockingForShot(p.id, shot, { sceneId: M.scene_id }) };
}
function assertStates(rig) {
  assert(state.sameCamera(rig.first, rig.last));
  const a = rig.people.filter((p) => p.role === 'Zhou' && (!p.only || p.only === 'first'));
  const b = rig.people.filter((p) => p.role === 'Zhou' && (!p.only || p.only === 'last'));
  assert.equal(a.length, 1); assert.equal(b.length, 1);
  assert.equal(a[0].pose, 'stand'); assert.equal(b[0].pose, 'sit');
  assert.doesNotMatch(rig.last.desc, /stands and speaks/);
}

test('full source limits fixed-state completion; existing MOVE/CUT and unchanged states are preserved', () => {
  assert(state.isLockedCameraShot(source));
  assert(state.isLockedCameraShot({ ...source, camera: 'FIXED·固定机位，禁止运镜/不切镜' }));
  assert(state.isLockedCameraShot({ ...source, camera: 'FIXED·正面中景，无切镜、不推镜' }));
  assert(state.isLockedCameraShot({ ...source, camera: 'FIXED·略俯双桌同框；无摇镜、无镜内CUT。' }));
  assert(state.isLockedCameraShot({ ...source, camera: 'FIXED·全镜无推近、无运镜、无切点。', visual: '人物原地反应。镜内没有切镜，旁人保持沉默。', sub_shots: '0–15s机位与构图不变，无镜内CUT。' }));
  assert(state.isLockedCameraShot({ ...source, camera: 'FIXED·0–15秒首尾同机，不推拉、不平移、不变焦、不切镜。', sub_shots: '0–15s相机及焦距不变，无切镜、推近或变焦；仅本人发声。' }));
  assert(state.isLockedCameraShot({ ...source, camera: 'FIXED·不推拉、不横移、不变焦、不切镜。', sub_shots: '0–15s相机及焦距不变，不横移巡拍、不切镜；仅本人发声。' }));
  assert(!state.isLockedCameraShot({ ...source, sub_shots: '无切镜、推近或变焦，但末段镜头横移。' }));
  assert(!state.isLockedCameraShot({ ...source, sub_shots: '不切镜，推近人物。' }));
  assert(!state.isLockedCameraShot({ ...source, sub_shots: '不能不横移。' }));
  assert(state.isLockedCameraShot({ ...source, sub_shots: '12.5–13s 同一镜头继续，韩子骁仅移开目光，身体与双脚保持原位。' }));
  assert(!state.isLockedCameraShot({ ...source, sub_shots: '12.5–13s 同一镜头继续，摄影机向东移。' }));
  assert(!state.isLockedCameraShot({ ...source, sub_shots: '12.5–13s 镜头向东缓移。' }));
  assert(!state.isLockedCameraShot({ ...source, camera: 'FIXED·无镜内CUT，但尾段镜头缓推' }));
  assert(!state.isLockedCameraShot({ ...source, camera: 'FIXED·不能不CUT' }));
  assert(!state.isLockedCameraShot({ ...source, camera: 'FIXED·禁止运镜，但尾段镜头缓推' }));
  assert(!state.isLockedCameraShot({ ...source, camera: 'FIXED·不能不推镜' }));
  assert(!state.isLockedCameraShot({ ...source, camera: 'FIXED·不切镜', sub_shots: '0-7s 固定；7-12s 镜头缓推' }));
  assert(!state.isLockedCameraShot({ ...source, sub_shots: '0-6s 双人中景；6-13s 镜头缓拉' }));
  const change = [{ role: 'Zhou', x: 5, y: 5, yaw: 180, pose: 'stand', to: { x: 5, y: 5, yaw: 180, pose: 'sit' } }];
  for (const camera of ['MOVE 中景缓推到江澈近景；机位在江澈正面，不越轴', 'CUT@2s · reaction']) {
    const moving = { ...R, last: { ...R.first, pos: [5, 2.8], lens_mm: 50 } };
    assert.equal(state.fixedActorEndCamera({ ...source, camera }, moving, change), moving);
  }
  const unchanged = [{ ...change[0], to: { ...change[0], to: undefined } }];
  assert.equal(state.fixedActorEndCamera(source, R, unchanged), R);
  assert.equal(state.sameCamera(R.first, { ...R.first, roll: 5 }), false);
  assert.equal(state.sameCamera({ ...R.first, pos: [NaN, 2] }, R.first), false);
});

test('blocking and planner preserve a stand-to-sit endpoint without moving the camera', async () => {
  const { shot, ctx, bk } = fixture();
  assert.match(blocking.blockingBrief(bk), /本镜末状态 T1-S1 朝向 180 坐/);
  const result = await keyframe.planRig(ctx, shot.id, { brainChat: async (_, messages) => {
    assert.match(messages[1].content, /固定相机的人物状态变化/);
    return { content: JSON.stringify(R) };
  } });
  assert.equal(result.validation.ok, true); assertStates(result.rig);
  assert.deepEqual(anchorsFor(result.rig, false), { first: true, last: true });
  assert.deepEqual(anchorsFor(result.rig, true), { first: false, last: true });
  assert.equal(validateRig(M, result.rig, { shot }).ok, true);
});

test('explicit FIXED compares all camera geometry even when contradictory source prose requests movement', () => {
  const base = { ...R, people: [], last: { ...R.first, desc: 'The actor is seated holding a paper.' } };
  assert.equal(validateRig(M, base, { shot: source }).ok, true);
  for (const delta of [{ pos: [5.01, 2] }, { eye: 1.51 }, { yaw: 0.1 }, { pitch: -3.1 }, { roll: 0.1 }, { lens_mm: 35.1 }]) {
    const bad = { ...base, last: { ...base.last, ...delta } };
    for (const camera of ['FIXED·正面中景', 'FIXED·正面中景缓推近景', '固定机位·禁止运镜']) {
      const shot = { ...source, camera, sub_shots: '0-7s 讲话；7-12s 镜头横移过几桌' };
      assert(validateRig(M, bad, { shot }).errors.some((e) => e.includes('FIXED连续镜头')), camera + JSON.stringify(delta));
    }
    assert.equal(validateRig(M, bad).ok, true, 'no owning shot retains compatibility');
    for (const camera of ['MOVE·缓推', 'PAN·后段固定', '中景，人物固定在原座']) assert.equal(validateRig(M, bad, { shot: { ...source, camera } }).ok, true, camera);
    const cut = { ...bad, transition: { type: 'cut', at_seconds: 3 } };
    assert.equal(validateRig(M, cut, { shot: { ...source, camera: 'CUT@3s · 两段固定' } }).ok, true);
    assert.equal(validateRig(M, cut, { shot: source }).ok, false, 'rig metadata alone cannot authorize a CUT');
  }
  const defaults = { pos: [5, 2], yaw: 0 };
  assert.equal(validateRig(M, { ...base, first: defaults, last: { ...defaults, yaw: 360, eye: 1.45, pitch: 0, roll: 0, lens_mm: 28 } }, { shot: source }).ok, true);
  const actorEnds = { ...base, people: [{ ...R.people[0], only: 'first', holding: 'cup' }, { ...R.people[0], only: 'last', pose: 'sit', holding: 'paper' }] };
  assert.equal(validateRig(M, actorEnds, { shot: source }).ok, true, 'actor pose/prop changes are not camera changes');
  assert.equal(state.fixedActorEndCamera(source, actorEnds, [{ ...R.people[0], to: { ...R.people[0], pose: 'sit' } }]), actorEnds, 'existing end descriptions/states are not replaced');
  const collision = { ...base, transition: { type: 'cut', at_seconds: 3 }, last: { ...base.last, pos: [0, 0] } };
  assert(validateRig(M, collision, { shot: { ...source, camera: 'CUT@3s · 两段固定' } }).errors.some((e) => e.includes('贴墙')), 'CUT keeps per-end collision checks');
});

test('native set/GET/run and production attachment expose mismatched fixed cameras without silently completing them', async () => {
  const { p, shot, ctx, bk } = fixture();
  const good = blocking.completeFixedActorRig(shot, R, bk);
  const bad = { ...good, last: { ...good.last, lens_mm: 36, desc: 'Existing authored ending must survive.' } };
  assert.equal(blocking.completeFixedActorRig(shot, bad, bk), bad);
  assert(state.fixedCameraErrors(shot, bad).length);
  assert(blocking.rigBlockingErrorsBeforeCompletion(null, bad, shot).some((e) => e.includes('FIXED连续镜头')), 'does not depend on a blocking file');
  const post = await route.POST(new Request('http://local/rig', { method: 'POST', body: JSON.stringify({ action: 'set', rig: bad }) }), { params: Promise.resolve({ id: p.id, sid: shot.id }) });
  assert.equal(post.status, 400); assert.match(JSON.stringify(await post.json()), /FIXED连续镜头/);
  assert.equal(JSON.parse(core.Shots.get(shot.id).camera_rig).last, null, 'rejected set leaves stored rig unchanged');
  core.Shots.setRigFields(shot.id, { camera_rig: bad });
  const stored = core.Shots.get(shot.id).camera_rig;
  const get = await route.GET(new Request('http://local/rig'), { params: Promise.resolve({ id: p.id, sid: shot.id }) });
  const view = await get.json(); assert.equal(view.validation.ok, false); assert.match(JSON.stringify(view.validation.errors), /FIXED连续镜头/);
  assert.equal(view.camera_rig.last.lens_mm, 36);
  await assert.rejects(keyframe.runKeyframeRig(ctx, shot.id, { deps: { renderRig: async () => assert.fail('bad FIXED reached renderer') } }), /FIXED连续镜头/);
  assert.throws(() => prompt.spaceOfShot(p.id, core.Shots.get(shot.id), []), /FIXED连续镜头/);
  const job = core.Jobs.create({ projectId: p.id, type: 'prompt_write', checkpoint: { chapter: shot.chapter, rewriteTarget: 'visual', rewriteShotIds: [shot.id], rewriteRequirements: { [shot.id]: '纠正FIXED与运镜矛盾' } } });
  const brief = JSON.parse(await prompt.runPromptWriteExtraTool({ ...ctx, jobId: job.id }, 'get_shot_prompt_brief', { shot_id: shot.id }));
  assert.equal(brief.space_stale, true); assert.equal(brief.camera, shot.camera);
  assert.equal(brief.space_paragraph, undefined, 'stale camera cannot feed production prompt space');
  await assert.rejects(tools.attachShotKeyframes(ctx, { shot: core.Shots.get(shot.id), prompt: '', references: [], mode: 'reference' }), /FIXED连续镜头/);
  assert.equal(core.Shots.get(shot.id).camera_rig, stored, 'all read/rejected run paths preserve the authored bad rig for repair');
});

test('native rig/set applies the same state completion', async () => {
  const { p, shot } = fixture();
  const response = await route.POST(new Request('http://test/rig', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'set', rig: R }) }), { params: Promise.resolve({ id: p.id, sid: shot.id }) });
  assert.equal(response.status, 200); const body = await response.json();
  assertStates(body.camera_rig); assert.equal(body.validation.ok, true);
});

test('native set/get/run reject stale exchanged positions, premature sitting and wrong destination before rendering', async () => {
  for (const kind of ['exchange', 'sit', 'target', 'explicit-last']) {
    const { p, shot, ctx } = fixture();
    const raw = structuredClone(R);
    if (kind === 'exchange') {
      blocking.saveBlocking(p.id, { chapter: shot.chapter, scenes: [{ no: 4, scene_id: M.scene_id, shots: [14, 14], people: [{ role: 'Zhou', at: [5, 5], yaw: 180, pose: 'stand' }, { role: 'Guest', at: [6, 5], yaw: 180, pose: 'stand' }], empty: [] }] });
      raw.people = [{ ...raw.people[0], x: 6 }, { role: 'Guest', x: 5, y: 5, yaw: 180, pose: 'stand' }];
    } else if (kind === 'sit') raw.people[0].pose = 'sit';
    else if (kind === 'target') raw.people[0].x = 7;
    else { raw.last = { ...raw.first }; raw.people = [{ ...raw.people[0], only: 'first' }, { ...raw.people[0], only: 'last' }]; }
    const request = new Request('http://test/rig', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'set', rig: raw }) });
    const response = await route.POST(request, { params: Promise.resolve({ id: p.id, sid: shot.id }) });
    assert.equal(response.status, 400, kind); assert.match(JSON.stringify(await response.json()), /权威站位表/);
    core.Shots.setRigFields(shot.id, { camera_rig: raw });
    const saved = core.Shots.get(shot.id).camera_rig;
    const read = await route.GET(null, { params: Promise.resolve({ id: p.id, sid: shot.id }) });
    assert.equal((await read.json()).validation.ok, false, kind);
    assert.equal(core.Shots.get(shot.id).camera_rig, saved, 'GET must not repair actor state');
    await assert.rejects(keyframe.runKeyframeRig(ctx, shot.id, { deps: { renderRig: async () => { assert.fail('stale actors reached renderer'); } } }), /权威站位表/);
    assert.equal(core.Shots.get(shot.id).camera_rig, saved, 'run must fail before state completion writes');
  }
});

test('yaw-only state changes keep their endpoint while the real MOVE planner preserves the push-in camera', async () => {
  const { p, shot, ctx } = fixture({ camera: 'MOVE 中景缓推到近景；机位在人物正面，不越轴', visual: '人物原座慢慢转头。', sub_shots: '0-3s 放下叉子；3-7s 缓推近景，他慢慢转头；7-10s 近景定住' });
  blocking.saveBlocking(p.id, { chapter: shot.chapter, scenes: [{ no: 4, scene_id: M.scene_id, shots: [14, 14], people: [{ role: 'Zhou', seat: 'T1-S1', pose: 'sit', to: { seat: 'T1-S1', pose: 'sit', yaw: 89.5 } }], empty: [] }] });
  const moveRig = { ...R, last: { ...R.first, pos: [5, 2.8], lens_mm: 42, desc: 'The actor has turned his head.' } };
  const result = await keyframe.planRig(ctx, shot.id, { brainChat: async () => ({ content: JSON.stringify(moveRig) }) });
  assert.equal(result.validation.ok, true); assert.deepEqual(result.rig.last, moveRig.last);
  assert.equal(result.rig.people.find((p) => p.only === 'last').yaw, 89.5);
  const bk = blocking.blockingForShot(p.id, shot, { sceneId: M.scene_id });
  const fixed = blocking.completeFixedActorRig({ ...shot, ...source }, R, bk);
  assert(state.sameCamera(fixed.first, fixed.last)); assert(state.hasFixedActorEndState(source, fixed));
  assert.equal(fixed.people.find((p) => p.only === 'first').pose, 'sit');
  assert.equal(fixed.people.find((p) => p.only === 'last').yaw, 89.5);
});

test('visual repair reads invalid explicit CUT and multiple CUT source unchanged, with stale context only', async () => {
  const { p, shot, ctx } = fixture();
  const ov = put(p.id, 'mv/overview.png'); const view = put(p.id, 'mv/shot.png');
  scene.saveAccepted(p.id, M.scene_id, { overview: { file: ov, size: 4, site_ok: true }, shots: { [shot.id]: { file: view, size: 4, site_ok: true } } });
  const job = core.Jobs.create({ projectId: p.id, type: 'prompt_write', checkpoint: { chapter: shot.chapter, rewriteTarget: 'visual', rewriteShotIds: [shot.id], rewriteRequirements: { [shot.id]: '修正不合法切点，保留原动作' } } });
  for (const camera of ['CUT@NaNs · invalid', 'CUT@2s CUT@7s · multiple']) {
    core.Shots.update(shot.id, { camera });
    const brief = JSON.parse(await prompt.runPromptWriteExtraTool({ ...ctx, jobId: job.id }, 'get_shot_prompt_brief', { shot_id: shot.id }));
    assert.equal(brief.camera, camera); assert.equal(brief.visual, shot.visual);
    assert.equal(brief.sub_shots, shot.sub_shots); assert.equal(brief.revision_requirement, '修正不合法切点，保留原动作');
    assert.equal(brief.transition_stale, true); assert.equal(brief.space_stale, true); assert.equal(brief.space_paragraph, undefined);
    assert(brief.references.length > 0);
    await assert.rejects(() => prompt.runPromptWriteExtraTool(ctx, 'get_shot_prompt_brief', { shot_id: shot.id }), /CUT@/);
    await assert.rejects(() => tools.prepareShotForRender(ctx, shot.id, { render: true }), /CUT@/);
    assert.equal(core.Shots.get(shot.id).camera, camera);
  }
});

test('writer receives current chapter blocking without MV images and keeps stale rig available only for visual repair', async () => {
  const { p, shot, ctx } = fixture();
  const binding = await import('../lib/agent/binding-check.js');
  const table = binding.sceneBlockingOf(core.Shots.get(shot.id), []);
  assert.equal(table[0].source, 'chapter_blocking');
  assert.equal(table[0].people[0].pose, 'stand');
  assert.equal(table[0].people[0].to.pose, 'sit');
  assert.equal(table[0].people[0].to.seat, 'T1-S1');
  const wrong = { ...R, people: [{ ...R.people[0], x: 9, pose: 'sit' }] };
  core.Shots.setRigFields(shot.id, { camera_rig: wrong });
  const job = core.Jobs.create({ projectId: p.id, type: 'prompt_write', checkpoint: { chapter: shot.chapter, rewriteTarget: 'visual', rewriteShotIds: [shot.id], rewriteRequirements: { [shot.id]: '按本镜原生表纠正提前就座' } } });
  const brief = JSON.parse(await prompt.runPromptWriteExtraTool({ ...ctx, jobId: job.id }, 'get_shot_prompt_brief', { shot_id: shot.id }));
  assert.equal(brief.scene_blocking[0].source, 'chapter_blocking');
  assert.equal(brief.scene_blocking[0].people[0].x, 5);
  assert.equal(brief.space_stale, true); assert.equal(brief.space_paragraph, undefined);
  await assert.rejects(() => prompt.runPromptWriteExtraTool(ctx, 'get_shot_prompt_brief', { shot_id: shot.id }), /权威站位表/);
  assert.equal(JSON.parse(core.Shots.get(shot.id).camera_rig).people[0].x, 9, 'brief cannot silently fix the stored rig');
  core.Shots.setRigFields(shot.id, { camera_rig: null });
  assert.equal(binding.sceneBlockingOf(core.Shots.get(shot.id), [])[0].source, 'chapter_blocking', 'table does not depend on a previously planned rig');
  assert.deepEqual(binding.sceneBlockingOf({ ...shot, idx: 999 }, []), [], 'do not reuse a different shot range');
});

test('a stale rig cannot hide current chapter blocking by claiming another valid scene', async () => {
  const { p, shot, ctx } = fixture();
  put(p.id, 'scene_master/another-room.json', JSON.stringify({ ...M, scene_id: 'another-room' }));
  const wrong = { ...R, scene_id: 'another-room' };
  const response = await route.POST(new Request('http://local/rig', { method: 'POST', body: JSON.stringify({ action: 'set', rig: wrong }) }), { params: Promise.resolve({ id: p.id, sid: shot.id }) });
  assert.equal(response.status, 400);
  assert.match(JSON.stringify(await response.json()), /场景与权威站位表不一致/);
  core.Shots.setRigFields(shot.id, { camera_rig: wrong });
  await assert.rejects(keyframe.runKeyframeRig(ctx, shot.id, { deps: { renderRig: async () => assert.fail('wrong scene reached renderer') } }), /场景与权威站位表不一致/);
  assert.throws(() => prompt.spaceOfShot(p.id, core.Shots.get(shot.id), []), /场景与权威站位表不一致/);
});

test('prompt readers/precheck scope opening and final states even without an overview reference', () => {
  const { p, shot } = fixture();
  const sp = prompt.spaceOfShot(p.id, core.Shots.get(shot.id), []);
  assert.equal(sp.state_segments.length, 2);
  assert.match(state.actorStateText(sp.en, 'first'), /Zhou is standing/);
  assert.match(state.actorStateText(sp.en, 'last'), /Zhou is seated/);
  const pc = precheck.precheckShot(p.id, core.Shots.get(shot.id), 'detailed_description:\n0-7s speaks; 7-12s bows and sits.', []);
  assertStates(JSON.parse(core.Shots.get(shot.id).camera_rig));
  assert.match(pc.prompt, /Zhou is standing/); assert.match(pc.prompt, /Zhou is seated/);
  assert.equal(state.ensureActorStateSpace(pc.prompt, sp.core_en, sp.en).added, false);
  assert.match(pc.prompt, /0-7s speaks; 7-12s bows and sits/);
  const scoped = { state_segments: [{ which: 'first', facings: [{ role: 'A', kind: 'front' }] }, { which: 'last', facings: [{ role: 'A', kind: 'back' }] }] };
  const text = state.actorStateSection('first', 'A faces the camera.') + state.actorStateSection('last', 'A has his back to the camera.');
  assert.deepEqual(state.actorStateChecks(text, scoped, scene.facingMismatches), []);
  assert(state.actorStateChecks(text.replace('A has his back to the camera.', 'A faces the camera.'), scoped, scene.facingMismatches).some((s) => s.startsWith('last')));
  assert(state.actorStateChecks(text + '\nThroughout the whole shot A faces the camera.', scoped, scene.facingMismatches).some((s) => s.startsWith('全镜')));
  assert.deepEqual(state.actorStateChecks(text + '\nA slowly turns his back to the camera.', scoped, scene.facingMismatches), []);
  assert(state.actorStateChecks(sp.en.replace('Zhou is seated.', 'Zhou is standing.'), sp, state.actorPoseMismatches).some((s) => s.startsWith('last')));
});

test('continuous MOVE has distinct camera endpoint spaces and CUT end state is not its cut-entry state', async () => {
  for (const camera of ['MOVE·沿原轴缓推', 'CUT@3s · 切到另一固定机位']) {
    const { p, shot, bk, ctx } = fixture({ camera });
    const rig = blocking.completeFixedActorRig({ ...shot, camera: 'FIXED·中景' }, R, bk);
    rig.last = { ...rig.last, pos: [5, 2.5] };
    rig.transition = camera.startsWith('CUT') ? { type: 'cut', at_seconds: 3 } : { type: 'continuous' };
    core.Shots.setRigFields(shot.id, { camera_rig: rig });
    const space = prompt.spaceOfShot(p.id, core.Shots.get(shot.id), []);
    if (camera.startsWith('MOVE')) {
      assert.equal(space.state_segments.length, 2);
      assert.match(space.en, /continuous camera move, not a cut or a screen layout frozen throughout/);
      assert.match(state.actorStateText(space.en, 'first'), /Zhou is standing/);
      assert.match(state.actorStateText(space.en, 'last'), /Zhou is seated/);
      const job = core.Jobs.create({ projectId: p.id, type: 'prompt_write', checkpoint: { chapter: shot.chapter } });
      const brief = JSON.parse(await prompt.runPromptWriteExtraTool({ ...ctx, jobId: job.id }, 'get_shot_prompt_brief', { shot_id: shot.id }));
      assert.match(brief.actor_state_rule, /连续运镜到尾机/);
      assert.doesNotMatch(brief.actor_state_rule, /同一固定相机|全镜不变只指相机/);
      const prepared = { shot: core.Shots.get(shot.id), prompt: space.en + '\n0-7s speaks; 7-12s bows and sits.\n<d>原话不改</d>', references: [], mode: 'reference' };
      await tools.attachShotKeyframes(ctx, prepared);
      assert.doesNotMatch(prepared.prompt, /\[\[\/?IC_STATE_|locked camera/);
      assert.match(prepared.prompt, /continuous camera move/);
      assert.match(prepared.prompt, /<d>原话不改<\/d>/);
    } else {
      assert.equal(space.segments.length, 2);
      assert.match(space.segments[1].en, /whole-shot final anchor, not automatically the state at the cut entry/);
    }
  }
  const fromSeat = { people: [{ role: 'A', x: 1, y: 1, pose: 'sit', seat: 'T1-S1', table: 'T1', to: { x: 4, y: 3, yaw: 90, pose: 'stand' } }] };
  assert.equal(state.blockingAtEndpoint(fromSeat, 'first'), fromSeat);
  const end = state.blockingAtEndpoint(fromSeat, 'last').people[0];
  assert.equal(end.table, undefined); assert.equal(end.seat, undefined);
  assert.equal(end.x, 4); assert.equal(end.pose, 'stand');
  assert.equal(fromSeat.people[0].seat, 'T1-S1', 'resolving end state cannot mutate the authority');
  assert.throws(() => state.stripActorStateMarkers('<d>[[IC_STATE_FIRST]]</d>'), /不得进入对白/);
  const spoken = '<d>The whole shot is one continuous camera move from the opening frame to the final keyframe, with no cut and no dissolve.</d>';
  assert(state.lockedCameraPrompt(spoken).includes(spoken), 'camera transforms cannot change dialogue');
});

test('run/prepare/attach keeps both actor-state anchors, voice references and locked-camera wording', async () => {
  const { p, shot, ctx } = fixture();
  for (const which of ['first', 'last']) put(p.id, 'frames/' + which + '.png');
  const unapproved = put(p.id, 'mv/unapproved.png');
  scene.saveAccepted(p.id, M.scene_id, { overview: null, shots: { [shot.id]: { file: unapproved, size: 4, site_ok: false } } });
  const generated = [];
  const result = await keyframe.runKeyframeRig(ctx, shot.id, { seeds: [7], deps: {
    compileKeyframeBrief: async (_ctx, input) => ({ prompt: input.sourcePrompt }),
    reviewSceneKeyframe: async () => ({ verdict: 'pass', failed: [] }),
    renderRig: async (_pid, _sid, rig) => {
      assertStates(rig);
      assert.equal(rig.bg_from_master, false, 'native orchestration must pass resolved blocking to the renderer');
      assert.equal(rig.people.filter((p) => p.role === 'bg').length, 0, 'the zero-background table stays empty at both endpoints');
      assert.equal(rig.background_resolution.frames.first.T1.placed, 0);
      assert.equal(rig.background_resolution.frames.last.T1.placed, 0);
      const meta = Object.fromEntries(['first', 'last'].map((which) => [which, { size: [1280, 720], people_in_frame: [{ role: 'Zhou', u: 0.5, box: [0.3, 0.2, 0.7, 0.9] }] }]));
      return { dir: 'frames', first: { gray: 'frames/first.png', depth: 'frames/first.png', edge: 'frames/first.png' }, last: { gray: 'frames/last.png', depth: 'frames/last.png', edge: 'frames/last.png' }, meta };
    },
    generateKeyframe: async (_cfg, _pid, _sid, which, _views, options) => {
      if (options.tag === 'scene') assert.equal(options.init, undefined, 'unapproved scene images cannot initialize character keyframes');
      assert.doesNotMatch(options.prompt, /young man|monitor|keyboard|kraft folders/);
      generated.push({ which, prompt: options.prompt }); return { rel: 'frames/' + which + '.png' };
    },
    reviewKeyframe: async () => ({ verdict: 'pass', failed: [] }),
  } });
  assert.equal(result.applied, true);
  for (const g of generated) assert.match(g.prompt, g.which === 'first' ? /standing/ : /seated/);
  const line = '祝愿大家前程似锦！';
  core.Shots.update(shot.id, { dialogue: 'Zhou：' + line });
  const voiceRefs = await core.assembleShotReferences({ cfg: ctx.cfg, project: ctx.project, shot: core.Shots.get(shot.id), assets: core.Assets.list(p.id), upload: false });
  const voiceSlot = voiceRefs.references.findIndex((r) => r.type === 'audio') + 1;
  core.Shots.update(shot.id, { video_prompt: '__MINIMAX_H3_REF_' + voiceSlot + "__ is Zhou's voice (S1).\ndetailed_description:\n0-7s speaks; 7-12s bows and sits.\n<d>" + line + '</d>\nThe whole shot is one continuous camera move from the opening frame to the final keyframe, with no cut and no dissolve.' });
  const prepared = await tools.prepareShotForRender(ctx, shot.id, { render: true });
  assert.equal(prepared.mode, 'reference'); assert(prepared.references.some((r) => r.type === 'audio'));
  const refs = structuredClone(prepared.references);
  await tools.attachShotKeyframes(ctx, prepared);
  assert.deepEqual(prepared.references, refs); assert.deepEqual(prepared.keyframes.map((f) => f.frame_idx), [0, -1]);
  assert.match(prepared.prompt, /locked camera/); assert.match(prepared.prompt, /Zhou is seated/);
  assert.doesNotMatch(prepared.prompt, /continuous camera move|\[\[\/?IC_STATE_|hard editorial cut/i);
  assert(prepared.prompt.includes('<d>' + line + '</d>'));
  assert.throws(() => state.lockedCameraPrompt('<d>[[IC_STATE_FIRST]]</d>'), /不得进入对白/);
});
