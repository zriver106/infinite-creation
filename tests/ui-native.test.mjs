import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
installGpuGuard();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-ui-native-'));
writeTempIcConfig(temp);
registerHooks({ resolve(s, ctx, next) { return next(s.startsWith('@/') ? pathToFileURL(path.join(process.cwd(), s.slice(2))).href : s === 'next/server' ? 'next/server.js' : s, ctx); } });
let C, A, W, G, R, H, U, P, K, krRoute, assetRoute, refs, reviewModule, runner;
let brainResponse = null, brainRequest = null;
const uploads = new Map();
globalThis.fetch = async (url, options) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1:9/upload/')) {
    const file = options.body.get('image');
    uploads.set(file.name, Buffer.from(await file.arrayBuffer()));
    return new Response(JSON.stringify({ name: file.name, subfolder: '', type: 'input' }), { headers: { 'content-type': 'application/json' } });
  }
  if (u.startsWith('http://127.0.0.1:9/') && u.includes('/chat/completions') && brainResponse) {
    brainRequest = JSON.parse(options.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(brainResponse) }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } });
  }
  throw new Error('No production/GPU/network in UI test: ' + u);
};
before(async () => {
  C = await import('../lib/core/index.js'); A = await import('../lib/agent/asset-image.js'); W = await import('../lib/core/asset-image-work.js'); G = await import('../lib/core/asset-gaps.js'); R = await import('../lib/agent/asset-image-review-mcp.js'); H = await import('../lib/core/h3-thread.js'); U = await import('../lib/core/ui-master.js'); P = await import('../lib/agent/ui-projection.js'); K = await import('../lib/agent/keyframe-rig.js');
  krRoute = await import('../app/api/projects/[id]/shots/[sid]/rig/route.js'); assetRoute = await import('../app/api/projects/[id]/asset-images/route.js'); refs = await import('../lib/core/ui-reference.js'); reviewModule = await import('../lib/agent/keyframe-review.js'); runner = await import('../lib/core/workflow-runner.js');
});
function png(file, width, height, color = 'white', stripe = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('python', ['-c', 'from PIL import Image,ImageDraw;import sys;im=Image.new("RGB",(int(sys.argv[2]),int(sys.argv[3])),sys.argv[4]);d=ImageDraw.Draw(im);d.rectangle((40,40,70,150),fill="red") if sys.argv[5]=="yes" else None;im.save(sys.argv[1])', file, String(width), String(height), color, stripe ? 'yes' : 'no']);
  return file;
}
const literalList = ['添加好友', '韩子骁', '添加到通讯录'];
const uiResult = (spec, projected = false) => ({ state: spec.state, state_ok: true, flat_screen: true, no_extra: true, literals: spec.literals.map((s) => ({ expected: s, observed: s, ok: true })), ...(projected ? { geometry_ok: true, occlusion_ok: true, ownership_ok: true, readable: true } : {}) });
const frameReview = () => ({ verdict: 'pass', items: ['openings', 'costume', 'faces', 'props', 'positions'].map((key) => ({ key, ok: true, note: '' })) });
const req = (body) => new Request('http://test/action', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function fixture() {
  const p = C.Projects.create({ name: 'UI test', auto_script: false }); C.Chapters.create(p.id, { title: '第17章', script: '客人手机已打开添加好友页，韩子骁。' });
  const asset = C.Assets.create(p.id, { category: 'prop', name: 'test-screen-master' });
  G.mergeGapList(p.id, { items: [{ kind: 'prop', name: asset.name, requirement: '单一正视UI母版，待添加状态，文字：添加好友，韩子骁，添加到通讯录。', asset_id: asset.id }] });
  const shot = C.Shots.create(p.id, { chapter: '第17章', idx: 20, duration: 8, camera: 'CUT@3s', visual: '切后客人自然持自己的手机，待添加韩子骁，没有付款或成功状态。', sub_shots: '0-3s 客人前景；3-8s 手机好友页', prop_ids: [asset.id], mode: 'reference' });
  const spec = { kind: 'screen-ui', width: 256, height: 512, literals: literalList, state: 'add_contact_pending', basis: '源文韩子骁；添加好友/添加到通讯录为已核准控件文案', targets: [{ shot_id: shot.id, which: 'last' }] };
  const response = await assetRoute.POST(req({ action: 'configure_ui_master', asset_id: asset.id, spec }), { params: Promise.resolve({ id: p.id }) });
  assert.equal(response.status, 200);
  return { p, asset, shot, spec: U.uiMasterOf(C.Assets.get(asset.id)), root: C.projectDir(p.id), ctx: { projectId: p.id, cfg: C.loadConfig(), report: () => {} } };
}
async function adopted(f) {
  const sent = [], outbox = {};
  const deps = { agentId: 'claude', send: async (session, text, extra) => { sent.push({ session, text, extra }); return { confirmed: true }; }, put: async () => ({ ok: true }), list: async () => ({ ok: true, files: Object.keys(outbox).map((name) => ({ name })) }), get: async (remote, local) => { fs.mkdirSync(path.dirname(local), { recursive: true }); fs.copyFileSync(outbox[path.basename(remote)], local); return { ok: true }; }, runReview: async ({ jobId }) => {
    const cp = C.Jobs.get(jobId).checkpoint; assert.equal(cp.ui_master.spec.width, 256);
    const checks = Object.fromEntries(Object.keys(R.REVIEW_CHECKS).map((key) => [key, { ok: true, note: 'synthetic fixture only' }]));
    await R.runReviewExtraTool({ projectId: f.p.id, jobId }, 'view_candidate');
    await R.runReviewExtraTool({ projectId: f.p.id, jobId }, 'submit_review', { verdict: 'pass', checks, ui: uiResult(f.spec) });
  } };
  await A.setRunning(f.p.id, true, { allow: [f.asset.id] }); await A.tick(f.p.id, deps);
  assert.equal(sent[0].extra.ui_master.height, 512); assert.match(sent[0].text, /画面文字逐字清单/);
  const it = W.loadWork(f.p.id).items[f.asset.id];
  outbox[path.basename(it.out_file)] = png(path.join(temp, f.asset.id + '.png'), 256, 512, 'white', true);
  await A.tick(f.p.id, deps);
  for (let n = 0; n < 100 && W.loadWork(f.p.id).items[f.asset.id].status !== 'passed'; n++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(W.loadWork(f.p.id).items[f.asset.id].status, 'passed'); await A.setRunning(f.p.id, false);
  f.adopted = C.Assets.get(f.asset.id).params.ui_master.adopted;
  assert.equal(f.adopted.sha256, U.uiImageInfo(path.join(f.root, f.adopted.file)).sha256);
  return f;
}
async function candidate(f, duringGenerate = null) {
  const master = { scene_id: 'ui-room', name: 'Test hall', room: { x0: 0, y0: 0, x1: 12, y1: 12, h: 3 }, items: [], seats: [] };
  const smfile = path.join(f.root, 'scene_master/ui-room.json'); fs.mkdirSync(path.dirname(smfile), { recursive: true }); fs.writeFileSync(smfile, JSON.stringify(master));
  const first = { pos: [3, 2], eye: 1.4, yaw: 0, pitch: 0, roll: 0, lens_mm: 35 }, last = { ...first, pos: [5, 4], yaw: 270, lens_mm: 40 };
  C.Shots.setRigFields(f.shot.id, { camera_rig: { scene_id: 'ui-room', first, last, people: [], transition: { type: 'cut', at_seconds: 3 } } });
  png(path.join(f.root, 'frames/base.png'), 320, 240, '#17334f'); png(path.join(f.root, 'frames/gray.png'), 320, 240, 'gray');
  const views = { gray: 'frames/gray.png', edge: 'frames/gray.png', depth: 'frames/gray.png' };
  const result = await K.runKeyframeRig(f.ctx, f.shot.id, { apply: false, seeds: [7], deps: { compileKeyframeBrief: async (_ctx, input) => ({ prompt: input.sourcePrompt }), reviewSceneKeyframe: async () => frameReview(), renderRig: async () => ({ first: views, last: views, dir: 'frames', meta: { first: { size: [320, 240], people_in_frame: [] }, last: { size: [320, 240], people_in_frame: [] } } }), generateKeyframe: async () => { if (duringGenerate) await duringGenerate(f); return { rel: 'frames/base.png' }; }, reviewKeyframe: async () => frameReview() } });
  assert.equal(result.applied, false); assert.equal(result.review.last.chosen, ''); assert.deepEqual(result.review.last.ui_pending, [f.asset.id]);
  const c = result.review.last.candidates[0];
  f.input = { action: 'ui_preview', which: 'last', asset_id: f.asset.id, source: { ...c.source, ...U.uiImageInfo(path.join(f.root, c.rel)) }, camera: c.camera, master: { file: f.adopted.file, size: f.adopted.size, sha256: f.adopted.sha256 }, quad: [[120, 35], [200, 45], [190, 205], [110, 190]], viewport: { aspect: .5, basis: 'synthetic exact 1:2 test screen, not a production measurement' }, occlusion: { polygons: [[[130, 90], [150, 92], [147, 130], [127, 128]]] }, calibration_note: 'synthetic marked screen, no inferred production points' };
  return f;
}
const api = (f, body) => krRoute.POST(req(body), { params: Promise.resolve({ id: f.p.id, sid: f.shot.id }) });

test('explicit UI config and native dispatch→review→adopt retain dimensions, literal semantics and SHA', async () => {
  const f = await adopted(await fixture());
  assert.equal(f.adopted.semantic_sha256, U.uiHash(f.spec)); assert.ok(f.adopted.review_job);
  const wrong = await assetRoute.POST(req({ action: 'configure_ui_master', asset_id: f.asset.id, spec: { ...f.spec, literals: ['已付款'] } }), { params: Promise.resolve({ id: f.p.id }) });
  assert.equal(wrong.status, 400);
  const other = C.Assets.create(f.p.id, { category: 'prop', name: 'second-screen-master' });
  G.mergeGapList(f.p.id, { items: [{ kind: 'prop', name: other.name, requirement: literalList.join('，'), asset_id: other.id }] });
  C.Shots.update(f.shot.id, { prop_ids: [f.asset.id, other.id] });
  const collision = await assetRoute.POST(req({ action: 'configure_ui_master', asset_id: other.id, spec: f.spec }), { params: Promise.resolve({ id: f.p.id }) });
  assert.equal(collision.status, 400);
});
test('H3 actual workflow receives explicit portrait canvas and unchanged literal text; ordinary assets remain landscape', async () => {
  let workflow;
  const spec = U.uiMasterSpec({ kind: 'screen-ui', literals: literalList, state: 'add_contact_pending', basis: 'test', targets: [{ shot_id: 'test', which: 'last' }] });
  const deps = { cfg: {}, chat: async () => ({ content: 'Flat UI. 添加好友 韩子骁 添加到通讯录' }), generateTask: async (_, wf) => { workflow = wf; return { outputs: [{ filename: 'synthetic.png' }] }; }, downloadTaskOutput: async () => fs.readFileSync(png(path.join(temp, 'download.png'), 32, 32)) };
  await H.h3Render({ text: 'screen', kind: 'prop', outFile: 'tests/ui.png', ui_master: spec }, deps);
  assert.ok(Object.values(workflow).some((n) => n.inputs?.width === 768 && n.inputs?.height === 1536));
  await H.h3Render({ text: 'ordinary prop', kind: 'prop', outFile: 'tests/prop.png' }, deps);
  assert.ok(Object.values(workflow).some((n) => n.inputs?.width === 1344 && n.inputs?.height === 768));
  await assert.rejects(H.h3Render({ text: 'screen', kind: 'prop', outFile: 'tests/wrong.png', ui_master: spec }, { ...deps, chat: async () => ({ content: 'Add friend Han Zixiao' }) }), /韩子骁|缺少|画面文字/);
});

test('UI production dimensions stay in workflow parameters, not dispatch or final visual semantics', async () => {
  const spec = U.uiMasterSpec({ kind: 'screen-ui', width: 768, height: 1536, literals: literalList,
    state: 'add_contact_pending', basis: '审计来源：768×1536设计画布，设计比例1:2，并非手机实测', targets: [{ shot_id: 'test', which: 'last' }] });
  const original = JSON.stringify(spec); let workflow;
  assert.doesNotMatch(U.uiMasterNote(spec), /768|1536|1:2|审计来源/);
  const deps = { cfg: {}, chat: async (messages) => {
    const input = JSON.stringify(messages);
    assert.doesNotMatch(input, /768|1536|1:2|审计来源/);
    assert.match(input, /add_contact_pending/);
    for (const literal of literalList) assert.ok(input.includes(literal));
    // Simulate a rewrite that reintroduces the technical caption despite clean input.
    return { content: 'Flat add-contact-pending screen on a 768 × 1536 design canvas, aspect ratio 1:2. 添加好友 韩子骁 添加到通讯录. No success state.' };
  }, generateTask: async (_, wf) => { workflow = wf; return { outputs: [{ filename: 'mock-ui.png' }] }; },
  downloadTaskOutput: async () => fs.readFileSync(png(path.join(temp, 'semantic-ui-download.png'), 32, 32)) };
  const result = await H.h3Render({ text: '单一屏幕。\n文字/版式依据：审计来源 768×1536，设计比例1:2\n上一轮误画了768×1536，请去掉。', kind: 'prop', ui_master: spec, outFile: 'tests/ui-semantic.png' }, deps);
  const prompt = workflow['23:5'].inputs.prompt;
  assert.equal(prompt, result.prompt);
  assert.doesNotMatch(prompt, /768|1536|1:2|design canvas|aspect ratio/);
  assert.match(prompt, /add-contact-pending/);
  for (const literal of literalList) assert.ok(prompt.includes(literal));
  assert.ok(Object.values(workflow).some((n) => n.inputs?.width === 768 && n.inputs?.height === 1536));
  assert.equal(JSON.stringify(spec), original, 'full audit basis and production canvas remain untouched');
  assert.equal(fs.readFileSync(result.file + '.prompt.txt', 'utf8'), prompt);
  assert.equal(U.uiSemanticText('Drawable 768×1536 and 1:2', { ...spec, literals: ['768×1536', '1:2'] }), 'Drawable 768×1536 and 1:2', 'an explicit visible literal is not technical metadata');
  assert.equal(U.uiSemanticText('文字/版式依据：原文', { ...spec, literals: ['文字/版式依据：原文'] }), '文字/版式依据：原文');
  assert.equal(U.uiSemanticText('ordinary 768×1536 design canvas', null), 'ordinary 768×1536 design canvas');
  const editBase = png(path.join(temp, 'semantic-ui-edit-base.png'), 768, 1536);
  await H.h3Render({ text: 'Edit screen; design ratio 0.5.', kind: 'prop', ui_master: spec, images: [editBase], outFile: 'tests/ui-semantic-edit.png' }, {
    ...deps, uploadTaskInput: async (_cfg, file) => { assert.equal(file, editBase); return 'edit.png'; },
  });
  assert.equal(workflow['56'].inputs['resize_type.megapixels'], 768 * 1536 / 1048576);
  assert.doesNotMatch(workflow['32'].inputs.prompt, /768|1536|1:2|design canvas|aspect ratio/);
});
test('native preview uses actual candidate, inverse homography and foreground mask; full review precedes apply, original pixels survive', async () => {
  const f = await candidate(await adopted(await fixture()));
  C.Shots.setFrameAnchor(f.shot.id, { first_frame_path: 'frames/gray.png', first_frame_source: 'upload' });
  assert.throws(() => refs.assertUiReferenceReady(f.p.id, C.Shots.get(f.shot.id), C.Assets.get(f.asset.id)), /待本镜屏幕/);
  const response = await api(f, f.input); assert.equal(response.status, 200); const preview = await response.json();
  assert.equal(C.Shots.get(f.shot.id).last_frame_path, '');
  const receipt = JSON.parse(fs.readFileSync(path.join(f.root, preview.receipt), 'utf8'));
  assert.equal(receipt.transform.inverse_perspective.length, 8); assert.equal(receipt.mask.source_sha256, f.input.source.sha256);
  const pixels = JSON.parse(execFileSync('python', ['-c', 'from PIL import Image;import sys,json;b=Image.open(sys.argv[1]).convert("RGB");o=Image.open(sys.argv[2]).convert("RGB");m=Image.open(sys.argv[3]).convert("L");print(json.dumps({"outside":o.getpixel((10,10))==b.getpixel((10,10)),"finger":o.getpixel((138,110))==b.getpixel((138,110)),"screen":o.getpixel((170,150))!=b.getpixel((170,150)),"masked_all_original":all(o.getpixel((x,y))==b.getpixel((x,y)) for y in range(m.height) for x in range(m.width) if m.getpixel((x,y))>0)}))', path.join(f.root, f.input.source.file), path.join(f.root, receipt.output.file), path.join(f.root, receipt.mask.file)], { encoding: 'utf8' }));
  assert.deepEqual(pixels, { outside: true, finger: true, screen: true, masked_all_original: true });
  assert.equal((await api(f, { action: 'ui_apply', receipt: preview.receipt })).status, 400);
  brainResponse = { ...frameReview(), ui: uiResult(f.spec, true) };
  const reviewed = await api(f, { action: 'ui_review', receipt: preview.receipt }); const reviewedBody = await reviewed.json(); assert.equal(reviewed.status, 200, JSON.stringify(reviewedBody)); assert.equal(reviewedBody.review.verdict, 'pass');
  assert.ok(brainRequest.messages[1].content.filter((x) => x.type === 'image_url').length >= 4);
  assert.match(JSON.stringify(brainRequest.messages), /手指|逐字/);
  const applied = await api(f, { action: 'ui_apply', receipt: preview.receipt }); assert.equal(applied.status, 200);
  const shot = C.Shots.get(f.shot.id); assert.equal(shot.last_frame_path, preview.output.file); assert.equal(shot.first_frame_path, 'frames/gray.png');
  refs.assertUiReferenceReady(f.p.id, shot, C.Assets.get(f.asset.id));
  const scene = C.Assets.create(f.p.id, { category: 'scene', name: 'ordinary environment' });
  C.Assets.update(scene.id, { image_path: 'frames/gray.png' });
  const referenceShot = { ...shot, scene_ids: [scene.id] };
  const dry = await C.assembleShotReferences({ cfg: f.ctx.cfg, project: f.p, shot: referenceShot, assets: C.Assets.list(f.p.id), upload: false });
  assert.equal(dry.references.length, 1); assert.ok(!dry.references.some((r) => r.label.includes('test-screen-master')), 'raw UI must not become a cropped global prop reference');
  const tools = await import('../lib/agent/tools.js');
  const specs = await import('../lib/core/workflow-specs.js');
  const prepared = { shot, mode: 'reference', spec: specs.getDefaultSpecById('minimax_h3_r2v'), references: [], prompt: 'At three seconds an editorial cut reveals the phone.' };
  await tools.attachShotKeyframes(f.ctx, prepared);
  const lastGuide = prepared.keyframes.find((k) => k.frame_idx === -1);
  assert.equal(lastGuide.rel, preview.output.file);
  assert.deepEqual(uploads.get(lastGuide.filename), fs.readFileSync(path.join(f.root, preview.output.file)), 'actual uploaded endpoint bytes must be the reviewed projection');
  const wf = runner.buildWorkflow(prepared.spec, { positive_prompt: prepared.prompt, keyframes: prepared.keyframes });
  const guide = Object.values(wf).find((n) => n.class_type === 'MiniMaxH3AddGuide' && n.inputs.frame_idx === -1);
  assert.equal(wf[guide.inputs.image[0]].inputs.image, lastGuide.filename);
  const repeated = await api(f, f.input); assert.equal((await repeated.json()).reused, true);
  C.Shots.update(shot.id, { visual: shot.visual + ' Changed action.' });
  assert.throws(() => refs.assertUiReferenceReady(f.p.id, C.Shots.get(shot.id), C.Assets.get(f.asset.id)), /不匹配/);
  brainResponse = null;
});
test('native preview rejects stale source/master/camera, foreign file, uncalibrated ratio and unreviewable occlusion', async () => {
  const f = await candidate(await adopted(await fixture()));
  const cases = [{ source: { ...f.input.source, sha256: 'a'.repeat(64) } }, { master: { ...f.input.master, sha256: 'b'.repeat(64) } }, { camera: { ...f.input.camera, roll: 2 } }, { source: { ...f.input.source, file: '../outside.png' } }, { viewport: { aspect: .5 } }, { viewport: { aspect: .6, basis: 'different screen; no transparent letterbox exposing old UI' } }, { occlusion: { polygons: [] } }, { occlusion: { polygons: [[[0, 0], [319, 0], [319, 239], [0, 239]]] } }];
  for (const patch of cases) assert.equal((await api(f, { ...f.input, ...patch })).status, 400);
  assert.equal((await api(f, { ...f.input, opacity: .7 })).status, 400);
  assert.equal(C.Shots.get(f.shot.id).last_frame_path, '');
});

test('renderer refuses transparent masters instead of leaking old page pixels through holes', async () => {
  const render = await import('../lib/core/ui-projection.js');
  const base = png(path.join(temp, 'transparent-test-base.png'), 320, 240, 'blue');
  const master = path.join(temp, 'transparent-master.png');
  execFileSync('python', ['-c', 'from PIL import Image;import sys;Image.new("RGBA",(256,512),(255,255,255,0)).save(sys.argv[1])', master]);
  const plan = render.uiProjectionPlan({ width: 320, height: 240, quad: [[120, 35], [200, 45], [190, 205], [110, 190]], viewport: { aspect: .5, basis: 'synthetic' }, occlusion: { polygons: [], none_reason: 'synthetic no fingers' }, calibration_note: 'test only' });
  const directory = path.join(temp, 'reject-transparent-output');
  assert.throws(() => render.renderUiProjection({ source: { abs: base, ...U.uiImageInfo(base) }, master: { abs: master, ...U.uiImageInfo(master) }, outputDirectory: directory, plan }), /must be opaque/);
  assert.equal(fs.existsSync(path.join(directory, 'projected.png')), false);
});

test('candidate signature freezes generation inputs and rejects later source, master or crowd edits', async () => {
  const changedDuring = await candidate(await adopted(await fixture()), async (f) => { C.Shots.update(f.shot.id, { visual: 'Updated source while generation was awaited.' }); });
  const stale = await api(changedDuring, changedDuring.input); assert.equal(stale.status, 400); assert.match(JSON.stringify(await stale.json()), /依据已变化/);
  for (const change of ['master', 'crowd']) {
    const f = await candidate(await adopted(await fixture()));
    if (change === 'master') {
      const file = path.join(f.root, 'scene_master/ui-room.json'), m = JSON.parse(fs.readFileSync(file, 'utf8'));
      m.finish = { floor: 'changed material' }; fs.writeFileSync(file, JSON.stringify(m));
    } else {
      const b = await import('../lib/core/blocking.js');
      b.saveBlocking(f.p.id, { chapter: '第17章', scenes: [{ no: 1, scene_id: 'ui-room', shots: [20, 20], people: [], empty: [], crowd: { per_table: 1 } }] });
    }
    const response = await api(f, f.input); assert.equal(response.status, 400, change); assert.match(JSON.stringify(await response.json()), /依据已变化/);
  }
});
test('failed UI/whole-frame review leaves new candidate and originals, never regenerates or applies', async () => {
  const f = await candidate(await adopted(await fixture())), p = await (await api(f, f.input)).json();
  brainResponse = { ...frameReview(), ui: { ...uiResult(f.spec, true), literals: [] } };
  const reviewed = await (await api(f, { action: 'ui_review', receipt: p.receipt })).json();
  assert.ok(reviewed.review, JSON.stringify(reviewed));
  assert.equal(reviewed.review.verdict, 'fail'); assert.equal(reviewed.status, 'needs_human');
  assert.equal((await api(f, { action: 'ui_apply', receipt: p.receipt })).status, 400);
  assert.equal(C.Shots.get(f.shot.id).last_frame_path, '');
  assert.equal(U.uiImageInfo(path.join(f.root, f.input.source.file)).sha256, f.input.source.sha256);
  assert.ok(fs.existsSync(path.join(f.root, p.output.file))); brainResponse = null;
});
