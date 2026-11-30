// Temporary DB only. LLM/image generation and uploads are doubles; no media job.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
import { transitionOfShot, transitionOfRig, cutSection, cutSectionText, scopedSpatialChecks, cutProductionPrompt } from '../lib/core/shot-transition.js';

test('a bounded no-CUT instruction is not a legacy cut declaration', () => {
  for (const camera of ['FIXED·略俯双桌同框；无镜内CUT。', 'FIXED·无摇镜、禁止CUT']) {
    assert.deepEqual(transitionOfShot({ camera, duration: 15 }), { type: 'continuous' });
  }
  assert.equal(transitionOfShot({ camera: 'FIXED·不能不CUT' }).review_needed, true);
  assert.throws(() => transitionOfShot({ camera: 'FIXED·禁止CUT@6s', duration: 15 }), /CUT/);
  assert.throws(() => transitionOfShot({ camera: 'CUT@6s·前后固定；无镜内CUT', duration: 15 }), /CUT/);
});
import { validateRig } from '../lib/core/camera-rig.js';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-cut-'));
writeTempIcConfig(tmp);
registerHooks({ resolve(spec, ctx, next) {
  if (spec.startsWith('@/')) return next(pathToFileURL(path.join(process.cwd(), spec.slice(2))).href, ctx);
  return next(spec === 'next/server' ? 'next/server.js' : spec, ctx);
} });
globalThis.fetch = async (input) => {
  const href = String(input?.url || input);
  assert.match(href, /^http:\/\/127\.0\.0\.1:9\/upload\//, 'only mocked uploads are allowed');
  return new Response(JSON.stringify({ name: 'mock.png', subfolder: '', type: 'input' }), { status: 200 });
};
let core, rigAgent, sceneCore, sceneAgent, prompt, tools, frames, route, mode;
before(async () => {
  core = await import('../lib/core/index.js');
  rigAgent = await import('../lib/agent/keyframe-rig.js');
  sceneCore = await import('../lib/core/scene-mv.js');
  sceneAgent = await import('../lib/agent/scene-mv.js');
  prompt = await import('../lib/agent/prompt-write-mcp.js');
  tools = await import('../lib/agent/tools.js');
  frames = await import('../lib/core/first-frame.js');
  route = await import('../app/api/projects/[id]/shots/[sid]/rig/route.js');
  mode = await import('../lib/core/workflow-runner.js');
});

const M = { scene_id: 'CUT-room', name: 'Hall', room: { x0: 0, y0: 0, x1: 20, y1: 20, h: 4 }, items: [], seats: [] };
const declaration = { camera: 'CUT@2s · 主桌中景硬切门边桌反应近景', duration: 5, mode: 'reference' };
const R = {
  scene_id: M.scene_id, transition: { type: 'cut', at_seconds: 2 },
  first: { pos: [2, 2], eye: 1.4, yaw: 0, pitch: -3, lens_mm: 35, desc: 'Han speaks.' },
  last: { pos: [12, 12], eye: 1.4, yaw: 180, pitch: -3, lens_mm: 50, desc: 'Jiang stops his chopsticks.' },
  people: [{ role: 'Han', x: 2, y: 5, yaw: 180, pose: 'sit', only: 'first' }, { role: 'Jiang', x: 12, y: 9, yaw: 0, pose: 'sit', only: 'last' }],
};
function put(pid, rel, body = 'test-file') {
  const f = path.join(core.projectDir(pid), rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return rel;
}
function fixture(camera = declaration.camera) {
  const p = core.Projects.create({ name: 'cut-test', auto_script: false });
  core.Chapters.create(p.id, { title: '第17章', script: 'Han calls Jiang. Jiang stops eating.' });
  const scene = core.Assets.create(p.id, { category: 'scene', name: 'Hall', image_path: put(p.id, 'assets/hall.png') });
  const han = core.Assets.create(p.id, { category: 'character', name: 'Han', image_path: put(p.id, 'assets/han.png'), voice_ref: put(p.id, 'assets/han.wav') });
  const jiang = core.Assets.create(p.id, { category: 'character', name: 'Jiang', image_path: put(p.id, 'assets/jiang.png') });
  core.Assets.update(scene.id, { image_path: 'assets/hall.png', status: 'done' });
  core.Assets.update(han.id, { image_path: 'assets/han.png', voice_ref: 'assets/han.wav', status: 'done' });
  core.Assets.update(jiang.id, { image_path: 'assets/jiang.png', status: 'done' });
  put(p.id, 'scene_master/' + M.scene_id + '.json', JSON.stringify({ ...M, asset_ids: [scene.id] }));
  const shot = core.Shots.create(p.id, { ...declaration, camera, chapter: '第17章', idx: 23, visual: 'Han speaks; hard cut to Jiang.', sub_shots: '0-2s Han speaks; 2-5s hard cut to Jiang reacting', scene_ids: [scene.id], character_ids: [han.id, jiang.id] });
  const ctx = tools.createToolRuntime({ projectId: p.id, chapter: '第17章' });
  ctx.cfg.generation = { ...ctx.cfg.generation, leadInAuto: false };
  return { p, shot, ctx, han, jiang };
}

test('CUT declaration is strict, time-bounded and cannot be supplied by the rig itself', () => {
  assert.deepEqual(transitionOfShot(declaration), R.transition);
  for (const camera of ['CUT@2s CUT@3s', 'MOVE CUT@2s', 'CUT@0s', 'CUT@5s', 'CUT@NaNs']) assert.throws(() => transitionOfShot({ ...declaration, camera }), /CUT/);
  assert.throws(() => transitionOfRig({ ...declaration, camera: 'MOVE' }, R), /所属分镜/);
  assert.throws(() => transitionOfRig(declaration, { ...R, transition: { type: 'cut', at_seconds: 3 } }), /所属分镜/);
  assert.throws(() => transitionOfRig(declaration, { ...R, last: null }), /首段/);
  assert.throws(() => transitionOfShot({ ...declaration, mode: 'first_last' }), /reference/);
  assert.equal(validateRig(M, R).ok, false, 'a reader without the owning shot cannot authorize CUT');
  assert.equal(validateRig(M, R, { shot: declaration }).ok, true);
  const continuous = validateRig(M, { ...R, transition: { type: 'continuous' } }, { shot: { ...declaration, camera: 'MOVE' } });
  assert.match(continuous.errors.join(' '), /相距.*超过 1.6/);
  assert.match(continuous.errors.join(' '), /朝向差/);
  assert.equal(validateRig(M, { ...R, last: { ...R.last, pos: [-1, 12] } }, { shot: declaration }).ok, false, 'CUT does not bypass endpoint collision/room checks');
  assert.equal(validateRig({ ...M, items: [{ id: 'table', box: [11, 11, 0, 13, 13, 1] }] }, R, { shot: declaration }).ok, false, 'CUT does not bypass solid furniture collisions');
  assert.equal(validateRig(M, { ...R, last: { ...R.last, yaw: 0 } }, { shot: declaration }).ok, false, 'CUT does not bypass endpoint visibility');
});

test('native rig/set and GET validate the owning declaration, including after its edit', async () => {
  const { p, shot } = fixture(); const params = Promise.resolve({ id: p.id, sid: shot.id });
  const set = (rig) => route.POST(new Request('http://test/rig', { method: 'POST', body: JSON.stringify({ action: 'set', rig }), headers: { 'content-type': 'application/json' } }), { params });
  assert.equal((await set(R)).status, 200);
  core.Shots.update(shot.id, { camera: 'MOVE' });
  assert.equal((await set(R)).status, 400);
  const body = await (await route.GET(null, { params })).json();
  assert.equal(body.validation.ok, false); assert.match(body.validation.errors.join(' '), /所属分镜/);
  assert.throws(() => prompt.spaceOfShot(p.id, core.Shots.get(shot.id), [{ sceneMv: 'overview' }]), /所属分镜/);
  assert.throws(() => prompt.spaceOfShot(p.id, core.Shots.get(shot.id), []), /所属分镜/);
  const ctx = tools.createToolRuntime({ projectId: p.id, chapter: '第17章' });
  await assert.rejects(() => tools.attachShotKeyframes(ctx, { shot: core.Shots.get(shot.id), mode: 'reference', references: [], prompt: '' }), /所属分镜/);
  core.Shots.update(shot.id, { camera: 'CUT@NaNs · invalid explicit time' });
  const malformed = await (await route.GET(null, { params })).json();
  assert.equal(malformed.validation.ok, false); assert.match(malformed.validation.errors.join(' '), /CUT@/);
});

test('legacy CUT remains readable and keeps previous mode/continuous limits, with explicit review advice', async () => {
  for (const camera of ['CUT · reaction', 'CUT 主桌 / CUT 门边桌']) {
    const legacy = { ...declaration, camera, mode: '' };
    const t = transitionOfShot(legacy);
    assert.equal(t.type, 'continuous'); assert.equal(t.review_needed, true);
    assert.equal(mode.resolveShotVideoMode(legacy), '');
    assert.equal(mode.resolveShotVideoMode({ ...legacy, first_frame_path: 'a', last_frame_path: 'b' }), 'first_last');
    assert.equal(validateRig(M, R, { shot: legacy }).ok, false, 'legacy prose cannot authorize rig CUT');
    const v = validateRig(M, { ...R, transition: { type: 'continuous' } }, { shot: legacy });
    assert.match(v.errors.join(' '), /相距.*超过 1.6/);
    assert.match(v.warnings.join(' '), /切点未结构化/);
  }
  const { p, shot, ctx } = fixture('CUT · reaction');
  const brief = JSON.parse(await prompt.runPromptWriteExtraTool(ctx, 'get_shot_prompt_brief', { shot_id: shot.id }));
  assert.equal(brief.camera, 'CUT · reaction'); assert.equal(brief.transition_review_needed, true);
  assert.match(brief.transition_review_note, /切点未结构化/);
  assert.match(rigAgent.planPrompt(core.Shots.get(shot.id), M, []), /切点未结构化/);
  const settled = { ...R, transition: { type: 'continuous' }, last: null, people: R.people.filter((p) => p.only === 'first') };
  const plan = await rigAgent.planRig(ctx, shot.id, { brainChat: async () => ({ content: JSON.stringify(settled) }) });
  assert.equal(plan.validation.ok, true); assert.equal(plan.rig.planning_review_needed, true);
});

test('visual repair brief marks a mismatched old rig stale, while generation readers still reject it', async () => {
  const { p, shot, ctx } = fixture('MOVE');
  core.Shots.setRigFields(shot.id, { camera_rig: R });
  const job = core.Jobs.create({ projectId: p.id, type: 'prompt_write', checkpoint: { chapter: '第17章', rewriteTarget: 'visual', rewriteShotIds: [shot.id] } });
  const brief = JSON.parse(await prompt.runPromptWriteExtraTool({ ...ctx, jobId: job.id }, 'get_shot_prompt_brief', { shot_id: shot.id }));
  assert.equal(brief.space_stale, true); assert.equal(brief.visual, shot.visual);
  assert.equal(brief.space_paragraph, undefined); assert.match(brief.space_warning, /仅供 visual 文本纠错/);
  await assert.rejects(() => prompt.runPromptWriteExtraTool(ctx, 'get_shot_prompt_brief', { shot_id: shot.id }), /所属分镜/);
  await assert.rejects(() => tools.attachShotKeyframes(ctx, { shot: core.Shots.get(shot.id), mode: 'reference', references: [], prompt: '' }), /所属分镜/);
});

test('planner derives the transition from the shot; LLM cannot use CUT to escape a long continuous move', async () => {
  const { p, shot, ctx } = fixture(); let calls = 0;
  const result = await rigAgent.planRig(ctx, shot.id, { brainChat: async (_, msgs) => { calls++; assert.match(msgs[1].content, /一次剪辑硬切/); assert.doesNotMatch(msgs[1].content, /固定镜头 last 设 null/); return { content: JSON.stringify({ ...R, transition: { type: 'cut', at_seconds: 4 } }) }; } });
  assert.equal(calls, 1); assert.deepEqual(result.rig.transition, R.transition); assert.equal(result.validation.ok, true);
  core.Shots.update(shot.id, { camera: 'MOVE' }); calls = 0;
  const rejected = await rigAgent.planRig(ctx, shot.id, { brainChat: async () => { calls++; return { content: JSON.stringify(R) }; } });
  assert.equal(calls, 3); assert.equal(rejected.validation.ok, false); assert.equal(rejected.rig.transition.type, 'continuous');
});

test('scene-mv reader refuses unauthorised CUT before renderer; valid camera image is explicitly first-segment only', async () => {
  const { p, shot, ctx } = fixture('MOVE'); core.Shots.setRigFields(shot.id, { camera_rig: R });
  put(p.id, 'scene_mv/' + M.scene_id + '/unused.txt');
  const mvDir = sceneCore.mvDir(p.id, M.scene_id);
  fs.mkdirSync(path.join(mvDir, '白模', '平面图'), { recursive: true }); fs.writeFileSync(path.join(mvDir, '白模', '平面图', '白模.png'), 'stub');
  let rendered = 0;
  const result = await sceneAgent.runSceneMv(ctx, M.scene_id, { shotIds: [shot.id], plan: false, skipOverview: true, deps: { runPy: async () => { rendered++; throw new Error('renderer must not run'); } } });
  assert.equal(rendered, 0); assert(result.failed.some((f) => /所属分镜/.test(f.error)));
  assert.throws(() => sceneCore.shotCam(shot, R), /所属分镜/);
  const camera = sceneCore.shotCam({ ...shot, ...declaration }, R);
  assert.equal(camera.scope, 'first'); assert.equal(camera.until_seconds, 2);
});

test('CUT spaces retain both timed perspectives; identical role may face differently after the cut', () => {
  const { p, shot } = fixture();
  core.Shots.setRigFields(shot.id, { camera_rig: R });
  const sp = prompt.spaceOfShot(p.id, core.Shots.get(shot.id), [{ sceneMv: 'overview' }, { sceneMv: 'shot' }]);
  assert.equal(sp.segments.length, 2);
  assert.match(cutSectionText(sp.en, 'first'), /__MINIMAX_H3_REF_2__/);
  assert.doesNotMatch(cutSectionText(sp.en, 'last'), /__MINIMAX_H3_REF_2__/);
  assert.equal(sceneCore.ensureSpaceParagraph(sp.en.replaceAll('Han', 'Mr Han').replaceAll('Jiang', 'Mr Jiang'), sp.core_en).added, false, 'allowed actor renaming must not duplicate the geometry');
  assert.equal(sceneCore.ensureSpaceParagraph(sp.en.replace('The camera stands', 'The camera has moved'), sp.core_en).added, true, 'changed geometry is still repaired');
  let fixed = sceneCore.ensureSpaceParagraph('detailed_description:\n' + cutSection('first', sp.segments[0].en), sp.core_en);
  assert.equal(fixed.added, true); assert.match(fixed.text, /Only from 2 to 5 seconds/);
  assert(fixed.text.indexOf('[[IC_CUT_FIRST]]') < fixed.text.indexOf('[[IC_CUT_LAST]]'));
  const both = sceneCore.ensureSpaceParagraph('detailed_description:\nAction.', sp.core_en).text;
  assert(both.indexOf('[[IC_CUT_FIRST]]') < both.indexOf('[[IC_CUT_LAST]]'));
  assert.equal(sceneCore.ensureSpaceParagraph(fixed.text, sp.core_en).added, false);
  const space = { segments: [{ which: 'first', facings: [{ role: 'A', kind: 'back' }] }, { which: 'last', facings: [{ role: 'A', kind: 'front' }] }] };
  const text = cutSection('first', 'A has his back to the camera.') + cutSection('last', 'A faces the camera.');
  assert.deepEqual(scopedSpatialChecks(text, space, sceneCore.facingMismatches), []);
  assert(scopedSpatialChecks(text.replace('A faces the camera.', 'A has his back to the camera.'), space, sceneCore.facingMismatches).some((x) => x.startsWith('last')));
  assert.throws(() => cutProductionPrompt('<d>[[IC_CUT_FIRST]]</d>', declaration, R), /不得进入对白/);
  assert(cutProductionPrompt('<d>No cuts to my salary.</d>', declaration, R).includes('<d>No cuts to my salary.</d>'));
});

test('real keyframe orchestration and prepare/attach keep reference audio, both anchors and hard cut, with no lead-in or visible markers', async () => {
  const { p, shot, ctx } = fixture(); core.Shots.setRigFields(shot.id, { camera_rig: R });
  // Still files and generator/reviewer are test doubles, not generated media.
  for (const which of ['first', 'last']) put(p.id, 'frames/' + which + '.png');
  const sceneCamId = sceneCore.shotCamId(shot.id);
  const firstScene = put(p.id, sceneCore.mvRel(M.scene_id, '定稿', sceneCamId + '.png'));
  sceneCore.saveAccepted(p.id, M.scene_id, { overview: null, shots: { [shot.id]: { id: sceneCamId, file: firstScene, size: Buffer.byteLength('test-file'), sha256: crypto.createHash('sha256').update('test-file').digest('hex'), cam: { ...R.first, roll: R.first.roll || 0 }, site_ok: true } } });
  const made = [];
  const r = await rigAgent.runKeyframeRig(ctx, shot.id, { seeds: [7], deps: {
    compileKeyframeBrief: async (_ctx, input) => ({ prompt: input.sourcePrompt }),
    reviewSceneKeyframe: async () => ({ verdict: 'pass', failed: [] }),
    renderRig: async () => ({ dir: 'frames', first: { gray: 'frames/first.png', depth: 'frames/first.png', edge: 'frames/first.png' }, last: { gray: 'frames/last.png', depth: 'frames/last.png', edge: 'frames/last.png' }, meta: { first: { people_in_frame: [] }, last: { people_in_frame: [] } } }),
    generateKeyframe: async (_, pid, sid, which, views, options) => {
      made.push(which);
      if (which === 'first') assert.equal(options.init, core.resolveProjectPath(pid, firstScene));
      else assert.equal(options.init, undefined, 'first-camera scene image must not constrain the post-cut anchor');
      return { rel: 'frames/' + which + '.png' };
    },
    reviewKeyframe: async () => ({ verdict: 'pass', failed: [] }),
  } });
  assert.equal(r.applied, true); assert.deepEqual(made, ['first', 'last']);
  const line = '江澈，你这个学霸不来敬老师一杯吗？';
  core.Shots.update(shot.id, { dialogue: 'Han：' + line });
  const voiceRefs = await core.assembleShotReferences({ cfg: ctx.cfg, project: ctx.project, shot: core.Shots.get(shot.id), assets: core.Assets.list(p.id), upload: false });
  const voiceSlot = voiceRefs.references.findIndex((r) => r.type === 'audio') + 1;
  core.Shots.update(shot.id, { video_prompt: '__MINIMAX_H3_REF_' + voiceSlot + "__ is Han's voice (S1).\ndetailed_description:\n<d>" + line + '</d>\nThe whole shot is one continuous camera move from the opening frame to the final keyframe, with no cut and no dissolve.' });
  const prepared = await tools.prepareShotForRender(ctx, shot.id, { render: true });
  assert.equal(prepared.mode, 'reference'); assert(prepared.references.some((r) => r.type === 'audio'), 'Han voice survives reference assembly');
  assert(prepared.references.filter((r) => r.type === 'image').length >= 2, 'both character references survive');
  const references = structuredClone(prepared.references);
  await tools.attachShotKeyframes(ctx, prepared);
  assert.deepEqual(prepared.references, references);
  assert.deepEqual(prepared.keyframes.map((f) => f.frame_idx), [0, -1]);
  assert.equal(prepared.leadIn, 0); assert.match(prepared.prompt, /At exactly 2 seconds, make ONE hard editorial cut/);
  assert.match(prepared.prompt, /whole-shot final actor\/state anchor, not automatically the cut-entry state/);
  assert.match(prepared.prompt, /actors perform the authored intermediate action/);
  assert.match(prepared.prompt, /Follow the authored speech windows within their own segment/);
  assert.doesNotMatch(prepared.prompt, /dialogue uninterrupted across the cut|continuing off-screen/);
  assert(prepared.prompt.includes('<d>' + line + '</d>'));
  assert.doesNotMatch(prepared.prompt, /no cut|one continuous camera move|\[\[\/?IC_CUT_/i);
  assert.equal(mode.resolveShotVideoMode({ ...declaration, mode: '', first_frame_path: 'first', last_frame_path: 'last' }), 'reference');
  frames.clearFrame(p.id, shot.id, 'last');
  await assert.rejects(() => tools.attachShotKeyframes(ctx, { ...prepared, keyframes: [] }), /首、尾关键帧/);
});
