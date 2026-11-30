import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-keyframe-context-'));
writeTempIcConfig(tmp);
globalThis.fetch = async () => assert.fail('No network/model calls in keyframe context tests');
const core = await import('../lib/core/index.js');
const scene = await import('../lib/core/scene-mv.js');
const { runKeyframeRig, keyframePrompt, personPrompt, castOfShot } = await import('../lib/agent/keyframe-rig.js');
const { compileKeyframeBrief } = await import('../lib/agent/keyframe-brief.js');
const { reviewKeyframe, reviewPrompt, normalizeReview, REVIEW_KEYS } = await import('../lib/agent/keyframe-review.js');
const { acceptedKeyframeSceneBase } = await import('../lib/core/keyframe-scene-base.js');
const { keyframeMomentContext } = await import('../lib/core/keyframe-context.js');
const { transitionOfShot } = await import('../lib/core/shot-transition.js');
const { renderRig } = await import('../lib/core/scene-render.js');

const sceneId = 'keyframe-material';
const cam = { pos: [10, 2], eye: 1.6, yaw: 0, pitch: -3, lens_mm: 35, roll: 4 };
const M = { scene_id: sceneId, name: 'Archive room', room: { x0: 0, y0: 0, x1: 20, y1: 20, h: 4 },
  finish: { material: 'warm beige silk panels and walnut trim', '桌面·初态': 'sealed case, no document outside', '桌面·末态': 'opened case, document beside it' },
  openings: [{ id: 'D1', name: 'Archive door', kind: 'door', side: 'north', from: 9, to: 11, detail: 'two door leaves with copper handles' }],
  items: [{ id: 'F1', name: '花卉背景墙', center: [10, 19], detail: 'botanical flowers, no lettering' }] };
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
function put(pid, rel, bytes = 'fixture') {
  const abs = path.join(core.projectDir(pid), rel); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, bytes); return abs;
}
function fixture({ camera = 'FIXED·中景', last = cam, approval = true } = {}) {
  const p = core.Projects.create({ name: 'keyframe materials test', auto_script: false });
  put(p.id, 'scene_master/' + sceneId + '.json', JSON.stringify(M));
  const prop = core.Assets.create(p.id, { category: 'prop', name: 'Archive case', description: 'A small cobalt case with a silver clasp; closed at first, opened at the end.' });
  const other = core.Assets.create(p.id, { category: 'prop', name: 'UNBOUND CAMERA', description: 'Must never enter this shot' });
  const actor = core.Assets.create(p.id, { category: 'character', name: 'Lin', description: 'Reference-defined face and dark green outfit' });
  put(p.id, 'actor.png'); core.Assets.update(actor.id, { image_path: 'actor.png' });
  const shot = core.Shots.create(p.id, { camera, chapter: 'test', idx: 1, duration: 6,
    visual: 'Lin initially rests a hand beside the closed cobalt case. At the end Lin opens it and places its document beside it.',
    sub_shots: '0-3s: the case is closed and no document is outside. 3-6s: Lin opens the case and lays the document beside it.',
    character_ids: [actor.id], prop_ids: [prop.id, prop.id] });
  const rig = { scene_id: sceneId, first: { ...cam, desc: 'Lin is standing beside the closed case at the opening.' }, last: last && { ...last, desc: 'Lin is standing beside the open case and its document at the ending.' },
    people: [{ role: 'Lin', x: 10, y: 8, yaw: 180, pose: 'stand' }], transition: transitionOfShot(shot) };
  core.Shots.setRigFields(shot.id, { camera_rig: rig });
  const id = scene.shotCamId(shot.id), file = scene.mvRel(sceneId, '定稿', id + '.png');
  const bytes = Buffer.from('accepted empty-room bytes'); const abs = put(p.id, file, bytes);
  put(p.id, scene.mvRel(sceneId, '白模', id, '机位.json'), JSON.stringify(cam));
  const entry = { id, file, size: bytes.length, sha256: sha(bytes), cam, site_ok: approval };
  scene.saveAccepted(p.id, sceneId, { shots: { [shot.id]: entry } });
  return { p, shot: core.Shots.get(shot.id), rig, entry, abs, bytes, other };
}
function doubles(f) {
  const generations = [], reviews = [];
  return { generations, reviews, deps: {
    compileKeyframeBrief: async (_ctx, input) => ({ prompt: input.sourcePrompt, source_hash: 'mock-brief-source' }),
    reviewSceneKeyframe: async () => ({ verdict: 'pass', failed: [] }),
    renderRig: async () => {
      const out = { dir: 'mock-frames', meta: {} };
      for (const which of ['first', 'last']) if (f.rig[which]) {
        const rel = 'mock-frames/' + which + '.png'; put(f.p.id, rel);
        out[which] = { gray: rel, depth: rel, edge: rel };
        out.meta[which] = { size: [1280, 720], people_in_frame: [{ role: 'Lin', u: .5, box: [.3, .2, .7, .9] }] };
      }
      return out;
    },
    generateKeyframe: async (_cfg, _pid, _sid, which, _views, opts) => {
      generations.push({ which, ...opts }); const rel = 'mock-candidates/' + which + '-' + opts.tag + '.png'; put(f.p.id, rel); return { rel, prompt: opts.prompt, prompt_id: 'mock-' + opts.tag, reference_roles: [{ slot: 'image1', role: opts.refAbs.length ? 'identity' : 'layout', source: 'mock-source', sha256: 'mock-hash' }] };
    },
    reviewKeyframe: async (_ctx, input) => { reviews.push(input); return normalizeReview({ items: REVIEW_KEYS.map((key) => ({ key, ok: true })) }); },
  } };
}
const run = (f, d) => runKeyframeRig({ projectId: f.p.id, cfg: { generation: { leadInAuto: false, chainFirstFrameAuto: false } } }, f.shot.id, { seeds: [7], apply: false, deps: d.deps });

test('visible cast identity and current wardrobe remain paired through native scene compilation and audit', async () => {
  const f = fixture();
  const lin = core.Assets.get(f.shot.character_ids[0]);
  core.Assets.update(lin.id, { description: '青年男性，瘦高体型；身份旧照穿红外套' });
  const mei = core.Assets.create(f.p.id, { category: 'character', name: 'Mei', description: '青年女性，纤细体型；身份旧照穿蓝衬衫', image_path: 'actor.png' });
  const off = core.Assets.create(f.p.id, { category: 'character', name: 'Offscreen', description: '画外人物穿紫衣' });
  const white = core.Assets.create(f.p.id, { category: 'costume', parent_id: lin.id, name: 'Lin current', description: '白色短袖与黑色短裤', image_path: 'actor.png' });
  const dress = core.Assets.create(f.p.id, { category: 'costume', parent_id: mei.id, name: 'Mei current', description: '香槟色连衣裙', image_path: 'actor.png' });
  for (const a of [mei, off, white, dress]) core.Assets.update(a.id, { image_path: 'actor.png' });
  f.shot = core.Shots.create(f.p.id, { camera: 'FIXED·中景', chapter: 'test', idx: 2, duration: 6,
    visual: 'Lin坐着，Mei站在其后方。', sub_shots: '两人保持原位。',
    character_ids: [lin.id, mei.id, off.id], costume_ids: [white.id, dress.id], prop_ids: [] });
  f.rig = { ...f.rig, last: null, people: [{ role: 'Lin', x: 10, y: 8, yaw: 180, pose: 'sit' }, { role: 'Mei', x: 11, y: 8, yaw: 180, pose: 'stand' }] };
  core.Shots.setRigFields(f.shot.id, { camera_rig: f.rig });
  const cast = castOfShot(f.p.id, f.shot);
  assert.equal(cast[0].identity_description, '青年男性，瘦高体型；身份旧照穿红外套');
  assert.equal(cast[0].desc, white.description);
  assert.equal(cast[1].identity_description, mei.description);
  assert.equal(cast[1].desc, dress.description);
  const d = doubles(f), baseRender = d.deps.renderRig;
  d.deps.renderRig = async () => {
    const result = await baseRender();
    result.meta.first.people_in_frame = [{ role: 'Lin', u: .2, box: [.1,.2,.3,.9] }, { role: 'Mei', u: .8, box: [.7,.2,.9,.9] }];
    return result;
  };
  let compilerInput, reviewInput;
  d.deps.compileKeyframeBrief = (ctx, input) => compileKeyframeBrief(ctx, input, { brainChat: async (_cfg, messages) => {
    assert.match(messages[0].content, /同一句绑定姓名、画面位置/);
    assert.match(messages[0].content, /世界总在场人数不等于全部必须入画/);
    compilerInput = JSON.parse(Array.isArray(messages[1].content) ? messages[1].content[0].text : messages[1].content);
    return { content: JSON.stringify({ stage: 'scene', which: 'first', moment: '两人保持初态。', spatial: '保持原位和遮挡。',
      appearance: 'Lin在画面左侧坐着，青年男性瘦高体型，穿白色短袖与黑色短裤；Mei在画面右侧站着，青年女性纤细体型，穿香槟色连衣裙。',
      action: '两人保持源文静态表演。', props: '桌面物品保持原样。', visible_text: [] }) };
  } });
  d.deps.reviewSceneKeyframe = async (_ctx, input) => { reviewInput = input; return { verdict: 'fail', failed: ['end isolated test at scene gate'] }; };
  await run(f, d);
  const checkMapping = (text) => {
    assert.match(text, /Lin: seated on the left of the frame;[^\n]*青年男性[^\n]*current wardrobe for this same person: 白色短袖与黑色短裤/);
    assert.match(text, /Mei: standing on the right of the frame;[^\n]*青年女性[^\n]*current wardrobe for this same person: 香槟色连衣裙/);
    assert.doesNotMatch(text, /Offscreen:|identity-neutral placeholder/);
  };
  checkMapping(compilerInput.sourcePrompt);
  assert.deepEqual(compilerInput.bodyFrameEvidence.map((p) => p.role), ['Lin', 'Mei']);
  assert.ok(compilerInput.bodyFrameEvidence.every((p) => p.placementUnknown), 'fixture camera roll must not invent frame heading');
  assert.ok(d.generations[0].prompt.includes('横向投影未确定，不猜左右朝向'));
  checkMapping(reviewInput.sceneContext);
  assert.match(compilerInput.sourcePrompt, /Current wardrobe overrides any older clothing/);
  assert.match(d.generations[0].prompt, /Lin在画面左侧坐着，青年男性瘦高体型，穿白色短袖与黑色短裤/);
});

test('failed scene stops before identity passes and the other endpoint; full evidence stays available to review', async () => {
  const f = fixture(), d = doubles(f); const compiled = [], baseReviews = [];
  d.deps.compileKeyframeBrief = async (_ctx, input) => { compiled.push(input); return { prompt: '明确单帧视觉指令', source_hash: 'test-source-sha' }; };
  d.deps.reviewSceneKeyframe = async (_ctx, input) => { baseReviews.push(input); return { verdict: 'fail', failed: ['接触主语反了'] }; };
  const before = core.Shots.get(f.shot.id);
  const result = await runKeyframeRig({ projectId: f.p.id, cfg: { generation: { leadInAuto: false, chainFirstFrameAuto: false } } }, f.shot.id, { seeds: [7, 11], apply: true, deps: d.deps });
  assert.equal(d.generations.length, 1, 'no seed fishing, identity edits or last endpoint after bad scene');
  assert.equal(d.generations[0].prompt, '明确单帧视觉指令');
  assert.equal(compiled.length, 1); assert.equal(compiled[0].stage, 'scene');
  assert.ok(compiled[0].sourceContext.includes(f.shot.visual));
  assert.ok(baseReviews[0].sceneContext.includes(f.shot.visual));
  assert.equal(baseReviews[0].stage, 'scene'); assert.deepEqual(baseReviews[0].costumes, []);
  assert.equal(result.review.first.stopped_at, 'scene'); assert.equal(result.review.last, null);
  assert.equal(result.review.first.candidates[0].generation_trace[0].brief.source_hash, 'test-source-sha');
  assert.equal(result.applied, false); assert.equal(result.review.verdict, 'fail');
  const after = core.Shots.get(f.shot.id);
  for (const key of ['first_frame_path','last_frame_path','first_frame_source','last_frame_source']) assert.equal(after[key], before[key]);
});

test('scene and person compilation use their own endpoint body state rather than repeating first heading', async () => {
  const f = fixture(), d = doubles(f), inputs = [];
  f.rig.first = { ...f.rig.first, roll: 0 };
  f.rig.last = { ...f.rig.last, roll: 0 };
  f.rig.people = [{ role: 'Lin', x: 10, y: 8, yaw: 90, pose: 'stand', only: 'first' },
    { role: 'Lin', x: 10, y: 8, yaw: 270, pose: 'stand', only: 'last' }];
  core.Shots.setRigFields(f.shot.id, { camera_rig: f.rig });
  d.deps.compileKeyframeBrief = async (_ctx, input) => { inputs.push(input); return { prompt: input.sourcePrompt }; };
  await run(f, d);
  assert.deepEqual(inputs.map((x) => [x.which, x.stage]), [['first', 'scene'], ['first', 'person'], ['last', 'scene'], ['last', 'person']]);
  for (const input of inputs) {
    assert.equal(input.bodyFrameEvidence.length, 1);
    assert.equal(input.bodyFrameEvidence[0].role, 'Lin');
    assert.equal(input.bodyFrameEvidence[0].placementUnknown, false);
    assert.match(input.bodyFrameEvidence[0].zh, input.which === 'first' ? /投影偏画面右/ : /投影偏画面左/);
  }
});

test('explicit H3 routes keep compile slots, per-pass engines, final review and apply:false intact', async () => {
  for (const engine of [undefined, 'qwen', 'h3', 'h3-scene']) {
    const f = fixture({ last: null }), d = doubles(f), compiled = [], calls = [];
    const baseGen = d.deps.generateKeyframe;
    for (const [key, name] of [['generateKeyframe', 'qwen'], ['generateH3Keyframe', 'h3']]) {
      d.deps[key] = async (...args) => { calls.push({ engine: name, opts: args[5] }); return { ...await baseGen(...args), engine: name, edit_scope: name === 'h3' ? 'full-frame' : 'mask' }; };
    }
    d.deps.compileKeyframeBrief = async (_ctx, input) => { compiled.push(input); return { prompt: input.sourcePrompt }; };
    const result = await runKeyframeRig({ projectId: f.p.id, cfg: { generation: { leadInAuto: false } } }, f.shot.id, { engine, seeds: [7], apply: false, deps: d.deps });
    const expected = engine === 'h3' ? ['h3','h3'] : engine === 'h3-scene' ? ['h3','qwen'] : ['qwen','qwen'];
    assert.deepEqual(calls.map((x) => x.engine), expected);
    assert.deepEqual(result.review.first.candidates[0].generation_trace.map((x) => x.engine), expected);
    assert.deepEqual(compiled[1].imageRoles, engine === 'h3' ? { image1: 'current', image2: 'identity', image3: 'layout' } : { image1: 'identity', image2: 'layout', image3: 'current' });
    if (engine === 'h3') {
      assert.equal(calls[1].opts.mask, undefined);
      assert.match(compiled[1].sourcePrompt, /reference image 2/);
      assert.match(compiled[1].sourcePrompt, /full-frame editing with no hard rectangle mask/);
    } else assert.ok(Array.isArray(calls[1].opts.mask));
    assert.equal(d.reviews.length, 1, 'final audit always runs');
    assert.equal(result.review.verdict, 'pass'); assert.equal(result.applied, false);
    assert.equal(core.Shots.get(f.shot.id).first_frame_path, f.shot.first_frame_path);
  }
});

test('H3 error never falls back, failed scene stops every route, and stale H3 output cannot be adopted', async () => {
  const ctx = (f) => ({ projectId: f.p.id, cfg: { generation: { leadInAuto: false } } });
  const f = fixture({ last: null }), d = doubles(f);
  d.deps.generateH3Keyframe = async () => { throw new Error('H3 unavailable'); };
  d.deps.generateKeyframe = async () => assert.fail('no automatic Qwen fallback');
  await assert.rejects(runKeyframeRig(ctx(f), f.shot.id, { engine: 'h3', deps: d.deps }), /H3 unavailable/);
  for (const engine of ['h3', 'h3-scene']) {
    const x = fixture(), mock = doubles(x); mock.deps.generateH3Keyframe = mock.deps.generateKeyframe;
    mock.deps.generateKeyframe = async () => assert.fail('failed scene must not reach masked person pass');
    mock.deps.reviewSceneKeyframe = async () => ({ verdict: 'fail', failed: ['wrong pose'] });
    const result = await runKeyframeRig(ctx(x), x.shot.id, { engine, apply: true, deps: mock.deps });
    assert.equal(mock.generations.length, 1); assert.equal(result.review.last, null); assert.equal(result.applied, false);
  }
  const x = fixture({ last: null }), mock = doubles(x), generate = mock.deps.generateKeyframe;
  mock.deps.generateH3Keyframe = async (...args) => { core.Shots.update(x.shot.id, { visual: 'changed while generating' }); return generate(...args); };
  const stale = await runKeyframeRig(ctx(x), x.shot.id, { engine: 'h3', apply: true, deps: mock.deps });
  assert.equal(stale.review.verdict, 'fail'); assert.match(stale.review.stale_source, /变化/); assert.equal(stale.applied, false);
  await assert.rejects(runKeyframeRig({}, 'missing', { engine: 'auto' }), /engine/);
});

test('cancellation during successful final review preserves candidate evidence but never applies any engine', async () => {
  for (const engine of ['qwen', 'h3', 'h3-scene']) {
    const f = fixture(), d = doubles(f); let aborted = false;
    d.deps.generateH3Keyframe = d.deps.generateKeyframe;
    d.deps.reviewKeyframe = async () => { await Promise.resolve(); aborted = true; return normalizeReview({ items: REVIEW_KEYS.map((key) => ({ key, ok: true })) }); };
    const before = core.Shots.get(f.shot.id);
    const result = await runKeyframeRig({ projectId: f.p.id, cfg: { generation: { leadInAuto: false } }, isAborted: () => aborted }, f.shot.id, { engine, apply: true, deps: d.deps });
    assert.equal(result.applied, false); assert.equal(result.review.applied, false); assert.equal(result.review.verdict, 'fail');
    assert.equal(result.review.cancelled, true); assert.equal(result.review.cancelled_stage, 'final-review');
    assert.equal(result.review.first.chosen, ''); assert.equal(result.review.last, null);
    assert.equal(result.review.first.candidates[0].review.verdict, 'pass', 'keep actual review result, do not falsify it');
    assert.ok(fs.existsSync(core.resolveProjectPath(f.p.id, result.review.first.candidates[0].rel)));
    assert.equal(d.generations.length, 2, 'cancel stops remaining endpoints/seeds');
    const receipt = JSON.parse(fs.readFileSync(core.resolveProjectPath(f.p.id, result.rendered.dir + '/review.json'), 'utf8'));
    assert.equal(receipt.cancelled, true); assert.equal(receipt.applied, false);
    const after = core.Shots.get(f.shot.id);
    for (const field of ['first_frame_path', 'last_frame_path', 'first_frame_source', 'last_frame_source']) assert.equal(after[field], before[field]);
  }
});

test('scene-review cancellation stops identity editing; stale H3 reference receipt also forbids adoption', async () => {
  for (const scenario of ['cancel-scene', 'stale-generation', 'stale-during-final-review']) {
    const f = fixture(), d = doubles(f), baseGen = d.deps.generateKeyframe; let aborted = false;
    const source = put(f.p.id, 'reference-source.png', Buffer.from('original ref'));
    const snapshot = put(f.p.id, 'reference-snapshot.png', Buffer.from('original ref'));
    d.deps.generateH3Keyframe = async (...args) => ({ ...await baseGen(...args),
      reference_roles: [{ slot: 'image1', source, snapshot, sha256: sha(Buffer.from('original ref')), size: 12 }],
      reference_integrity: scenario === 'stale-generation' ? { ok: false, changed: [{ kind: 'source' }] } : { ok: true, changed: [] },
    });
    d.deps.reviewSceneKeyframe = async () => { if (scenario === 'cancel-scene') aborted = true; return { verdict: 'pass', failed: [] }; };
    if (scenario === 'stale-during-final-review') d.deps.reviewKeyframe = async () => {
      fs.writeFileSync(source, 'changed after generation');
      return normalizeReview({ items: REVIEW_KEYS.map((key) => ({ key, ok: true })) });
    };
    const result = await runKeyframeRig({ projectId: f.p.id, cfg: { generation: { leadInAuto: false } }, isAborted: () => aborted }, f.shot.id, { engine: 'h3', apply: true, deps: d.deps });
    assert.equal(result.applied, false); assert.equal(result.review.verdict, 'fail');
    assert.equal(result.review.last, null);
    assert.equal(result.review.first.candidates.length, 1);
    if (scenario === 'cancel-scene') assert.equal(result.review.cancelled_stage, 'scene-review');
    else assert.equal(result.review.stale_references.ok, false);
    if (scenario !== 'stale-during-final-review') assert.equal(d.generations.length, 1);
  }
});

test('scene audit defers identity likeness without weakening anatomy, contact or posture', () => {
  const prompt = reviewPrompt({ stage: 'scene', which: 'first', people: [{role:'Lin',u:.5}], sceneContext: 'Lin holds Mei by the waist using Lin own left arm.' });
  assert.match(prompt, /不能仍是方块人/); assert.match(prompt, /不按具体身份长相退回/);
  assert.match(prompt, /座位、朝向、前后遮挡、谁的哪只手接触谁/);
  assert.doesNotMatch(prompt, /无剧中人物/);
});

test('native audit never adopts parseable pass JSON from a failed or truncated response', async () => {
  const f = fixture(); const abs = put(f.p.id, 'review-test.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jkwoAAAAASUVORK5CYII=', 'base64'));
  const content = JSON.stringify({ items: REVIEW_KEYS.map(key => ({ key, ok: true })) });
  for (const failure of [{isError:true},{finishReason:'length'}]) {
    const rv = await reviewKeyframe({ cfg:{} }, { which:'first', stage:'scene', imageAbs:abs, grayAbs:abs }, { brainChat:async()=>({content,...failure}) });
    assert.equal(rv.verdict,'fail'); assert.equal(rv.items.every(i=>!i.ok),true);
  }
});

test('each native whitebox render preserves prior source images and rig receipt', async () => {
  const f = fixture(); let iteration = 0;
  const renderer = async (_py, args) => {
    const dir = args[3]; iteration++;
    for (const which of ['first','last']) {
      fs.mkdirSync(path.join(dir, which), { recursive: true });
      for (const file of ['灰模.png','深度.png','线稿.png']) fs.writeFileSync(path.join(dir,which,file), 'render-' + iteration);
    }
    fs.writeFileSync(path.join(dir,'meta.json'), '{}');
  };
  const a = await renderRig(f.p.id, f.shot.id, f.rig, { run: renderer });
  const b = await renderRig(f.p.id, f.shot.id, f.rig, { run: renderer });
  assert.notEqual(a.dir,b.dir); assert.notEqual(a.first.gray,b.first.gray);
  assert.equal(fs.readFileSync(core.resolveProjectPath(f.p.id,a.first.gray),'utf8'),'render-1');
  assert.equal(fs.readFileSync(core.resolveProjectPath(f.p.id,b.first.gray),'utf8'),'render-2');
  assert.ok(fs.existsSync(core.resolveProjectPath(f.p.id,a.dir+'/rig.json')));
});

test('native keyframe chain shares exact moment, bound props, full narrative, materials and details with generation and review', async () => {
  const f = fixture(), d = doubles(f); const result = await run(f, d);
  assert.equal(d.reviews.length, 2);
  for (const input of d.reviews) {
    assert.equal(input.props.length, 1, 'only bound unique props');
    assert.match(input.props[0], /small cobalt case with a silver clasp/);
    const prompt = reviewPrompt(input);
    assert.ok(prompt.includes(f.shot.visual)); assert.ok(prompt.includes(f.shot.sub_shots));
    assert.match(prompt, /warm beige silk panels and walnut trim/);
    assert.match(prompt, /two door leaves with copper handles/);
    assert.match(prompt, /botanical flowers/);
    assert.match(prompt, /不把后续道具提前放到首帧/);
    assert.match(prompt, /互斥选项，不可同时画出/);
    assert.match(input.sceneContext, input.which === 'first' ? /CURRENT STILL \/ 当前单张：first/ : /CURRENT STILL \/ 当前单张：last/);
    assert.match(input.sceneContext, /WHITEBOX SPATIAL CONTRACT/);
    assert.match(input.sceneContext, /own left\/right belongs to that person/);
    assert.match(input.sceneContext, /CURRENT ENDPOINT SPATIAL EVIDENCE/);
    assert.match(prompt, /本人哪只手接触谁的哪一侧/);
    assert.match(prompt, /只是投影，不是可见性证明/);
    assert.ok(input.sceneContext.includes(f.rig[input.which].desc));
    for (const g of d.generations.filter((g) => g.which === input.which)) assert.ok(g.prompt.includes(input.sceneContext), 'both scene and person pass receive exact same scoped evidence');
    assert.doesNotMatch(prompt, /UNBOUND CAMERA|常规办公小物件.*一律放过/);
  }
  assert.ok(d.generations.every((g) => !/ordinary colleague|plain casual|young man|his outfit/.test(g.prompt)));
  assert.ok(d.generations.every((g) => g.spatialReferences === true));
  for (const g of d.generations.filter((g) => g.tag !== 'scene')) {
    assert.match(g.prompt, /The only person to edit is Lin/);
    assert.match(g.prompt, /Other people or limbs overlapping this rectangle remain unchanged/);
    assert.doesNotMatch(g.prompt, /marked area there is exactly one person/);
  }
  for (const which of ['first', 'last']) {
    const trace = result.review[which].candidates[0].generation_trace;
    assert.deepEqual(trace.map((t) => t.pass), ['scene', 'person:Lin']);
    assert.ok(trace.every((t) => t.prompt.includes('WHITEBOX SPATIAL CONTRACT') && t.reference_roles[0].sha256 === 'mock-hash'));
  }
});

test('verified identical FIXED camera reuses approved empty-room bytes for both endpoints', async () => {
  const f = fixture(), d = doubles(f); await run(f, d);
  const scenePasses = d.generations.filter((g) => g.tag === 'scene');
  assert.equal(scenePasses.length, 2);
  assert.ok(scenePasses.every((g) => g.init === f.abs && g.denoise === .65));
});

test('MOVE and CUT with different camera use approved first base only; no last reuse', async () => {
  for (const camera of ['MOVE·镜头缓推', 'CUT@3s · 切到近景']) {
    const f = fixture({ camera, last: { ...cam, pos: [10, 2.5], lens_mm: 40 } }), d = doubles(f); await run(f, d);
    assert.equal(d.generations.find((g) => g.which === 'first' && g.tag === 'scene').init, f.abs);
    assert.equal(d.generations.find((g) => g.which === 'last' && g.tag === 'scene').init, undefined);
  }
});

test('same-size replacement, stale camera, legacy size-only approval and unapproved image never initialize native keyframes', async () => {
  for (const mode of ['hash', 'cam', 'legacy', 'unapproved', 'roll']) {
    const f = fixture(), e = { ...f.entry };
    if (mode === 'hash') fs.writeFileSync(f.abs, Buffer.alloc(f.bytes.length, 120));
    if (mode === 'cam') e.cam = { ...cam, yaw: 5 };
    if (mode === 'legacy') delete e.sha256;
    if (mode === 'unapproved') e.site_ok = false;
    if (mode === 'roll') e.cam = { ...cam, roll: 0 };
    scene.saveAccepted(f.p.id, sceneId, { shots: { [f.shot.id]: e } });
    const d = doubles(f); await run(f, d);
    assert.ok(d.generations.filter((g) => g.tag === 'scene').every((g) => g.init === undefined), mode);
  }
});

test('hash-backed legacy camera needs matching actual whitebox evidence for its missing roll', () => {
  const f = fixture(); const { roll, ...oldCam } = cam;
  scene.saveAccepted(f.p.id, sceneId, { shots: { [f.shot.id]: { ...f.entry, cam: oldCam } } });
  assert.equal(acceptedKeyframeSceneBase(f.p.id, sceneId, f.shot, f.rig, 'first').abs, f.abs);
  put(f.p.id, scene.mvRel(sceneId, '白模', f.entry.id, '机位.json'), JSON.stringify({ ...cam, roll: 0 }));
  assert.equal(acceptedKeyframeSceneBase(f.p.id, sceneId, f.shot, f.rig, 'first'), null);
});

test('non-generic prompt is gender-neutral and missing current prop phase remains model-readable uncertainty', () => {
  const context = keyframeMomentContext({ shot: { visual: 'A sealed object remains offscreen.', sub_shots: [] }, which: 'first', props: ['sealed object'], master: M });
  const prompt = keyframePrompt({ cast: [{ name: 'A', pose: 'sit' }], sceneContext: context });
  assert.doesNotMatch(prompt, /\bhe\b|\bhis\b|ordinary colleague|plain casual/);
  assert.match(context, /不明确的状态保留不确定性/);
  assert.match(context, /不是要求每件在首尾都出现/);
});

test('story UI is preserved from exact source evidence; mutually exclusive table phases are not fixed materials', () => {
  const master = { ...M, finish: { ...M.finish, '不画': '场景装饰可读字、横幅' } };
  const context = keyframeMomentContext({ shot: { visual: '手机好友页显示韩子骁。未给出金额，不新增金额。', sub_shots: '0-2s 好友页；2-4s 收起手机' }, which: 'first', moment: '好友页仍在屏幕上', master, props: ['手机：好友页姓名韩子骁'] });
  const prompts = [keyframePrompt({ sceneContext: context }), personPrompt({ name: 'Lin', pose: 'sit' }, '', context), reviewPrompt({ which: 'first', props: ['手机：好友页姓名韩子骁'], sceneContext: context })];
  for (const prompt of prompts) {
    assert.match(prompt, /韩子骁/);
    assert.match(prompt, /Preserve physical writing and story UI explicitly required/);
    assert.match(prompt, /Exact text, names and amounts must come from supplied evidence/);
    assert.doesNotMatch(prompt, /No text, no logos/);
  }
  const fixedMaterials = context.split('\n').find((line) => line.includes('母本固定材质'));
  assert.match(fixedMaterials, /warm beige silk panels/);
  assert.doesNotMatch(fixedMaterials, /sealed case|opened case|桌面/);
  assert.match(context, /互斥选项，不可同时画出/);
});


test('text-only plan still accepts bound actors before identity images exist', async () => {
  const f = fixture();
  core.Assets.update(f.shot.character_ids[0], { image_path: '' });
  const asset = core.Assets.create(f.p.id, { category: 'scene', name: 'planning room' });
  put(f.p.id, 'scene_master/' + sceneId + '.json', JSON.stringify({ ...M, asset_ids: [asset.id] }));
  core.Shots.update(f.shot.id, { scene_ids: [asset.id] });
  const { planRig } = await import('../lib/agent/keyframe-rig.js');
  let calls = 0;
  await planRig({ projectId: f.p.id, cfg: { generation: { leadInAuto: false } } }, f.shot.id, { brainChat: async () => { calls++; return { content: JSON.stringify({ ...f.rig, last: null }) }; } });
  assert.ok(calls > 0, 'planning must reach text reasoning without image dependencies');
});
