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
const { runKeyframeRig, keyframePrompt, personPrompt } = await import('../lib/agent/keyframe-rig.js');
const { reviewPrompt, normalizeReview, REVIEW_KEYS } = await import('../lib/agent/keyframe-review.js');
const { acceptedKeyframeSceneBase } = await import('../lib/core/keyframe-scene-base.js');
const { keyframeMomentContext } = await import('../lib/core/keyframe-context.js');
const { transitionOfShot } = await import('../lib/core/shot-transition.js');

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
