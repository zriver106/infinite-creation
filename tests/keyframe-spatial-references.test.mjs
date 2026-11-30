// Real native workflow builder; uploads, GPU and download are isolated substitutes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-spatial-refs-'));
writeTempIcConfig(tmp);
globalThis.fetch = async () => { throw new Error('Unexpected network in spatial-reference test'); };
const { generateKeyframe, KEYFRAME_DEFAULTS } = await import('../lib/core/keyframe-gen.js');
const { resolveProjectPath } = await import('../lib/core/refs.js');
const files = {};
for (const kind of ['edge', 'depth', 'gray', 'identity', 'current', 'extra']) {
  files[kind] = path.join(tmp, kind + '.png');
  fs.writeFileSync(files[kind], 'isolated fixture bytes: ' + kind);
}
const views = { edge: files.edge, depth: files.depth, gray: files.gray };
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
async function run(options = {}, overrideViews = views) {
  const uploads = new Map(); let wf, generated = 0;
  const deps = {
    uploadTaskInput: async (_cfg, abs, name) => { uploads.set(name, abs); return name; },
    generateTask: async (_cfg, workflow) => { wf = workflow; generated++; return { prompt_id: 'isolated', outputs: [{ filename: 'result.png' }] }; },
    downloadTaskOutput: async () => Buffer.from('isolated mock output'),
  };
  const result = await generateKeyframe({}, 'spatial-test', 'shot', 'first', overrideViews, { prompt: 'Native endpoint action.', ...options, deps });
  const slots = [1, 2, 3].flatMap((i) => {
    const link = wf[9].inputs['image' + i];
    return link ? [{ slot: 'image' + i, source: uploads.get(wf[link[0]].inputs.image) }] : [];
  });
  assert.equal(generated, 1);
  assert.equal(wf[9].inputs.prompt, result.prompt);
  assert.equal(fs.readFileSync(resolveProjectPath('spatial-test', result.rel), 'utf8'), 'isolated mock output');
  assert.equal(wf[12].inputs.steps, KEYFRAME_DEFAULTS.steps);
  assert.equal(wf[12].inputs.cfg, KEYFRAME_DEFAULTS.cfg);
  assert.equal(wf[8].inputs.strength, options.spatialReferences ? 0 : KEYFRAME_DEFAULTS.edge_strength);
  assert.equal(wf[23].inputs.strength, options.spatialReferences ? 0 : KEYFRAME_DEFAULTS.depth_strength);
  for (const r of result.reference_roles) {
    assert.deepEqual(slots.find((s) => s.slot === r.slot), { slot: r.slot, source: r.source });
    assert.equal(r.sha256, sha(r.source));
    assert.equal(r.size, fs.statSync(r.source).size);
    assert.ok(result.prompt.includes(r.slot + '：'));
    assert.ok(r.purpose.length > 40, 'full role contract remains in audit receipt');
  }
  return { result, slots, wf, uploads };
}

test('scene semantic pass encodes layout and latent without cuboid hard controls', async () => {
  const { result, slots, wf, uploads } = await run({ spatialReferences: true });
  assert.deepEqual(slots, [{ slot: 'image1', source: files.gray }]);
  assert.deepEqual(result.reference_roles.map((r) => r.role), ['layout']);
  assert.equal(uploads.get(wf[15].inputs.image), files.gray);
  assert.equal(wf[12].inputs.denoise, KEYFRAME_DEFAULTS.denoise);
  assert.match(result.prompt, /^Native endpoint action\./);
  assert.match(result.prompt, /不复制方块外形或颜色/);
  assert.match(result.reference_roles[0].purpose, /Neutral arms do not specify hands or contact/);
  assert.match(result.reference_roles[0].purpose, /Only explicitly validated arm-contact proxies/);
  assert.match(result.reference_roles[0].purpose, /not proof of fingers, garment quality, head turns or eye gaze/);
});

test('person pass uses identity/layout/current exact slots and preserves mask/denoise', async () => {
  const { result, slots, wf, uploads } = await run({ spatialReferences: true, refAbs: [files.identity], init: files.current, mask: [0.2, 0.3, 0.6, 0.9], denoise: 1.0 });
  assert.deepEqual(slots.map((s) => s.source), [files.identity, files.gray, files.current]);
  assert.deepEqual(result.reference_roles.map((r) => r.role), ['identity', 'layout', 'current']);
  assert.equal(uploads.get(wf[15].inputs.image), files.current);
  assert.deepEqual(wf[12].inputs.latent_image, ['43', 0]);
  assert.equal(wf[12].inputs.denoise, 1.0);
  assert.match(result.prompt, /不复制参考姿势/);
  assert.match(result.prompt, /当前动作与状态以正文为准/);
});

test('scene with accepted init gets layout/current, not an invented identity slot', async () => {
  const { result, slots } = await run({ spatialReferences: true, init: files.current });
  assert.deepEqual(slots.map((s) => s.source), [files.gray, files.current]);
  assert.deepEqual(result.reference_roles.map((r) => r.role), ['layout', 'current']);
});

test('init identical to layout is not duplicated, including a byte-identical copy', async () => {
  const copy = path.join(tmp, 'same-layout.png'); fs.copyFileSync(files.gray, copy);
  for (const init of [files.gray, copy]) {
    const { result, slots } = await run({ spatialReferences: true, refAbs: [files.identity], init });
    assert.deepEqual(slots.map((s) => s.source), [files.identity, files.gray]);
    assert.deepEqual(result.reference_roles.map((r) => r.role), ['identity', 'layout']);
  }
});

test('extra identities and missing layout reject before any upload or GPU call', async () => {
  const deps = { uploadTaskInput: async () => assert.fail('must reject before upload'), generateTask: async () => assert.fail('must reject before GPU') };
  await assert.rejects(generateKeyframe({}, 'p', 's', 'first', views, { spatialReferences: true, refAbs: [files.identity, files.extra], deps }), /最多允许一张/);
  await assert.rejects(generateKeyframe({}, 'p', 's', 'first', { edge: files.edge }, { spatialReferences: true, deps }), /缺少白模/);
});

test('legacy default retains prompt, identity-only encoder slots and init behavior', async () => {
  const { result, slots, wf, uploads } = await run({ refAbs: [files.identity, files.extra], init: files.current });
  assert.deepEqual(slots.map((s) => s.source), [files.identity, files.extra]);
  assert.equal(result.prompt, 'Native endpoint action.');
  assert.deepEqual(result.reference_roles, []);
  assert.equal(uploads.get(wf[15].inputs.image), files.current);
  const scene = await run();
  assert.deepEqual(scene.slots, []);
});

test('semantic source changed during upload is rejected before GPU', async () => {
  const changing = path.join(tmp, 'changing.png'); fs.writeFileSync(changing, 'before');
  const deps = {
    uploadTaskInput: async (_cfg, abs, name) => { if (name.includes('image1_layout')) fs.writeFileSync(abs, 'after'); return name; },
    generateTask: async () => assert.fail('changed reference must not reach GPU'),
  };
  await assert.rejects(generateKeyframe({}, 'p', 's', 'first', { ...views, gray: changing }, { spatialReferences: true, deps }), /上传期间发生变化/);
});
