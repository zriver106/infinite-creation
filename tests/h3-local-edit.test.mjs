// Native builders with GPU/network replaced. No production project or images.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
import { validateH3LocalEdit } from '../lib/core/h3-local-edit.js';
installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-local-edit-'));
writeTempIcConfig(tmp); process.env.IC_MEDIA_DIR = path.join(tmp, 'projects');
globalThis.fetch = async () => assert.fail('No network or GPU');
const { generateH3Keyframe } = await import('../lib/core/keyframe-h3.js');
const { h3Render } = await import('../lib/core/h3-thread.js');
const { resolveProjectPath } = await import('../lib/core/refs.js');
const source = path.join(tmp, 'source.png'), identity = path.join(tmp, 'identity.png');
execFileSync('python', ['-c', 'from PIL import Image;import sys;Image.new("RGB",(64,48),(25,63,115)).save(sys.argv[1])', source]);
fs.copyFileSync(source, identity);
const bytes = fs.readFileSync(source);
const edit = { context: { x: 8, y: 8, width: 32, height: 32 }, inner: { x: 18, y: 16, width: 10, height: 12 }, feather: { left: 2, top: 2, right: 2, bottom: 2 }, workSize: { width: 64, height: 64 } };
function doubles(extra = {}) {
  const calls = { workflows: [], uploads: [], chat: [], options: [] };
  return { calls, deps: {
    chat: async (m) => { calls.chat.push(m); return { content: 'Edit the local wrist in <Picture 1>. Remove only the wristwatch, preserving pose and all surrounding content.' }; },
    uploadTaskInput: async (_cfg, file, name) => { calls.uploads.push({ file, name }); return name; },
    generateTask: async (_cfg, wf, options) => { calls.workflows.push(wf); calls.options.push(options); return { prompt_id: 'local-test', outputs: [{ filename: 'final.png' }] }; },
    downloadTaskOutput: async () => bytes, ...extra,
  } };
}
const run = (options = {}, deps) => generateH3Keyframe({}, 'isolated-local', 'shot', 'first', {}, { prompt: '去除本人右腕错误腕表，保留手与姿势。', init: source, localEdit: edit, ...options, deps });

test('strict pixel contract rejects invalid region/feather/resize before any external call', async () => {
  const proposal = validateH3LocalEdit({ context: { x: 140, y: 390, width: 160, height: 180 }, inner: { x: 182, y: 457, width: 53, height: 59 }, feather: { left: 6, top: 6, right: 6, bottom: 6 } }, { width: 1344, height: 768 });
  assert.deepEqual(proposal.workSize, { width: 960, height: 1088 });
  assert.deepEqual(proposal.restore_size, { width: 160, height: 180 });
  for (const invalid of [null, {}, { ...edit, context: { ...edit.context, x: .5 } }, { ...edit, context: { ...edit.context, width: 100 } }, { ...edit, inner: { ...edit.inner, x: 0 } }, { ...edit, inner: { ...edit.inner, width: 0 } }, { ...edit, feather: { ...edit.feather, left: -1 } }, { ...edit, feather: { ...edit.feather, left: 8 } }, { ...edit, workSize: { width: 63, height: 64 } }, { ...edit, workSize: { width: 4096, height: 4096 } }, { ...edit, arbitraryMask: [] }]) {
    const m = doubles({ chat: async () => assert.fail('invalid contract must reject before brain'), generateTask: async () => assert.fail('no GPU') });
    await assert.rejects(run({ localEdit: invalid }, m.deps), /localEdit/);
  }
  await assert.rejects(run({ init: '' }, doubles().deps), /必须显式提供/);
});

test('actual native route snapshots original, edits cropped context, restores only inner and saves once', async () => {
  for (const refs of [[], [identity]]) {
    const m = doubles(); const result = await run({ refAbs: refs, seed: 0, jobId: 'local-job' }, m.deps); const wf = m.calls.workflows[0];
    assert.deepEqual(result.reference_roles.map(r => r.role), refs.length ? ['current', 'identity'] : ['current']);
    assert.deepEqual(m.calls.uploads.map(r => r.file), result.reference_roles.map(r => r.snapshot));
    assert.equal(wf['45'].inputs.image, m.calls.uploads[0].name);
    assert.deepEqual(wf['200'], { class_type: 'ImageCrop', inputs: { image: ['45', 0], ...edit.context } });
    assert.deepEqual(wf['201'].inputs, { image: ['200', 0], upscale_method: 'lanczos', width: 64, height: 64, crop: 'disabled' });
    assert.deepEqual(wf['32'].inputs['images.image_1'], ['201', 0]);
    assert.deepEqual(wf['50'].inputs.image, ['201', 0]);
    assert.equal(wf['56'], undefined); assert.equal(wf['48'], undefined);
    assert.deepEqual(wf['202'].inputs, { image: ['42', 0], upscale_method: 'lanczos', width: 32, height: 32, crop: 'disabled' });
    assert.deepEqual(wf['203'].inputs, { image: ['202', 0], width: 10, height: 12, x: 10, y: 8 });
    assert.deepEqual(wf['204'].inputs, { value: 1, width: 10, height: 12 });
    assert.deepEqual(wf['205'].inputs, { mask: ['204', 0], ...edit.feather });
    assert.deepEqual(wf['206'].inputs, { destination: ['45', 0], source: ['203', 0], x: 18, y: 16, resize_source: false, mask: ['205', 0] });
    assert.deepEqual(wf['9'].inputs.images, ['206', 0]);
    assert.equal(Object.values(wf).filter(n => n.class_type === 'SaveImage').length, 1);
    assert.equal(wf['38'].inputs.seed, 0); assert.equal(m.calls.options[0].jobId, 'local-job');
    if (refs.length) assert.deepEqual(wf['32'].inputs['images.image_2'], ['102', 0]);
    assert.equal(wf['32'].inputs['images.image_3'], undefined);
    assert.match(m.calls.chat[0][1].content, /局部上下文编辑/); assert.doesNotMatch(m.calls.chat[0][1].content, /960|1088|localEdit|"x"/);
    assert.equal(result.W, 64); assert.equal(result.H, 48); assert.equal(result.edit_scope, 'local-pixel-composite');
    assert.equal(result.controls.mode, 'local-edit-context');
    assert.equal(result.reference_integrity.ok, true); assert.equal(result.localEdit.mask.outside_inner, 0);
    const receipt = JSON.parse(fs.readFileSync(resolveProjectPath('isolated-local', result.receipt), 'utf8'));
    assert.deepEqual(receipt.localEdit.inner, edit.inner); assert.deepEqual(receipt.localEdit.source_size, { width: 64, height: 48 });
    assert.deepEqual(receipt.reference_roles[0].model_crop, edit.context);
  }
});

test('local cancellation, wrong output size, and immutable source version remain fail-closed', async () => {
  let aborted = false;
  const m = doubles({ generateTask: async (_cfg, _wf, options) => { assert.equal(options.isAborted(), false); aborted = true; return { outputs: [{ filename: 'out.png' }] }; }, downloadTaskOutput: async () => assert.fail('cancel before download') });
  await assert.rejects(run({ isAborted: () => aborted }, m.deps), /取消/);
  const onePixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVuoAAAAASUVORK5CYII=', 'base64');
  await assert.rejects(run({}, doubles({ downloadTaskOutput: async () => onePixel }).deps), /尺寸与原图不一致/);
  const queued = doubles({ generateTask: async () => { fs.writeFileSync(source, 'replacement'); return { outputs: [{ filename: 'out.png' }] }; } });
  try {
    const result = await run({}, queued.deps);
    assert.equal(result.reference_integrity.ok, false);
    assert.deepEqual(fs.readFileSync(result.reference_roles[0].snapshot), bytes);
  } finally { fs.writeFileSync(source, bytes); }
});

test('explicit local results remain unique; ordinary H3 stays on existing full-frame workflow', async () => {
  const a = await run({}, doubles().deps), b = await run({}, doubles().deps);
  assert.notEqual(a.rel, b.rel); assert.deepEqual(fs.readFileSync(resolveProjectPath('isolated-local', a.rel)), bytes);
  const m = doubles(); const result = await h3Render({ text: 'single scene', kind: 'scene', images: [source], strictInputs: true, outFile: 'legacy-local-test/' + Date.now() + '.png', overwrite: false }, m.deps);
  const wf = m.calls.workflows[0]; assert.equal(wf['200'], undefined); assert.equal(wf['56'].class_type, 'ResizeImageMaskNode');
  assert.deepEqual(wf['9'].inputs.images, ['42', 0]); assert.equal(result.localEdit, undefined);
});

test('installed native crop/feather/composite math preserves every pixel outside inner (CPU only)', (t) => {
  const comfy = process.env.IC_COMFY_ROOT || path.resolve('..', 'ComfyUI');
  const python = path.join(comfy, '.venv', 'Scripts', 'python.exe');
  if (!fs.existsSync(python)) return t.skip('local Comfy CPU Python is not installed');
  // Extract only the installed pure pixel functions, never import Comfy's model
  // loader/device bootstrap or execute a graph. All tensors explicitly use CPU.
  const script = `import ast,sys,types,torch,numpy as np
from pathlib import Path
root=Path(sys.argv[1])
IO=types.SimpleNamespace(ComfyNode=object,NodeOutput=lambda x:(x,))
comfy=types.SimpleNamespace(utils=types.SimpleNamespace(repeat_to_batch_size=lambda x,n:x),model_management=types.SimpleNamespace(intermediate_device=lambda:torch.device('cpu')))
scope={'torch':torch,'IO':IO,'comfy':comfy}
def load(file,names):
 tree=ast.parse((root/file).read_text(encoding='utf-8-sig'))
 selected=[n for n in tree.body if isinstance(n,(ast.ClassDef,ast.FunctionDef)) and n.name in names]
 assert len(selected)==len(names)
 exec(compile(ast.Module(body=selected,type_ignores=[]),str(file),'exec'),scope)
load('node_helpers.py',['image_alpha_fix'])
scope['node_helpers']=types.SimpleNamespace(image_alpha_fix=scope['image_alpha_fix'])
load('comfy_extras/nodes_mask.py',['composite','ImageCompositeMasked','SolidMask','FeatherMask'])
load('comfy_extras/nodes_images.py',['ImageCrop'])
original=(torch.arange(64*48*3,device='cpu').reshape(1,48,64,3)%256).float()/255
before=original.clone()
edited_context=torch.full((1,32,32,3),.93,device='cpu')
inner=scope['ImageCrop'].execute(edited_context,10,12,10,8)[0]
mask=scope['SolidMask'].execute(1,10,12)[0]
mask=scope['FeatherMask'].execute(mask,2,2,2,2)[0]
result=scope['ImageCompositeMasked'].execute(original,inner,18,16,False,mask)[0]
outside=torch.ones((48,64),dtype=torch.bool,device='cpu');outside[16:28,18:28]=False
assert torch.equal(original,before), 'native composite mutated original'
assert torch.equal(result[:,outside,:],before[:,outside,:]), 'changed pixels outside I'
assert not torch.equal(result[:,16:28,18:28,:],before[:,16:28,18:28,:])
assert float(mask[0,0,0])==.25 and float(mask[0,3,3])==1
saved=np.clip(255*result.numpy(),0,255).astype(np.uint8)
base=np.clip(255*before.numpy(),0,255).astype(np.uint8)
assert np.array_equal(saved[:,outside.numpy(),:],base[:,outside.numpy(),:])
print('native CPU composite: zero changed pixels outside inner')
`;
  const output = execFileSync(python, ['-X', 'utf8', '-c', script, comfy], { encoding: 'utf8', timeout: 30000, env: { ...process.env, CUDA_VISIBLE_DEVICES: '', PYTORCH_ENABLE_MPS_FALLBACK: '1' } });
  assert.match(output, /zero changed pixels outside inner/);
});
