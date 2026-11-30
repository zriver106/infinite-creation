// Native builders with GPU/network replaced. No production project or images.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
import { validateH3LocalEdit, createH3ProtectionMask, verifyH3LocalPixels } from '../lib/core/h3-local-edit.js';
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

function poseGuideFixture() {
  const file = path.join(tmp, 'pose-' + crypto.randomUUID() + '.png');
  fs.copyFileSync(source, file);
  return { file, sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    project_id: 'isolated-local', shot_id: 'shot', which: 'first', source_rig_sha256: 'a'.repeat(64),
    basis: 'CPU same-camera endpoint proxy; author verified the unchanged seat and target body heading against the source rig.' };
}

test('explicit local pose guide reaches actual h3Render in its own frozen semantic slot without replacing current or identity', async () => {
  for (const refs of [[], [identity]]) {
    const guide = poseGuideFixture(), m = doubles(); let jobSeen;
    const result = await run({ refAbs: refs, localPoseGuide: guide }, { ...m.deps,
      h3Render: async (job, deps) => { jobSeen = job; return h3Render(job, deps); },
    });
    assert.deepEqual(result.reference_roles.map(r => r.role), refs.length ? ['current', 'identity', 'pose'] : ['current', 'pose']);
    const role = result.reference_roles.at(-1), slot = refs.length + 2;
    assert.equal(role.slot, 'image' + slot); assert.equal(role.source, guide.file); assert.notEqual(role.snapshot, guide.file);
    assert.equal(role.sha256, guide.sha256); assert.deepEqual(fs.readFileSync(role.snapshot), bytes);
    assert.equal(role.width, 64); assert.equal(role.height, 48);
    assert.equal(role.provenance.source_rig_sha256, guide.source_rig_sha256);
    assert.equal(role.provenance.basis, guide.basis);
    assert.deepEqual(jobSeen.images, result.reference_roles.map(r => r.snapshot));
    assert.match(jobSeen.text, new RegExp('<Picture ' + slot + '>：同镜同端点同机位'));
    assert.match(jobSeen.text, /不是身份图、完整动作图或硬控制/);
    assert.match(jobSeen.text, /人物原座、位置、占员和摄像机仍以Picture 1/);
    assert.match(jobSeen.text, /不推断眼神、手指和接触/);
    assert.doesNotMatch(jobSeen.text, /a{64}|CPU same-camera/, 'audit provenance is not visual prompt text');
    assert.deepEqual(m.calls.uploads.map(r => r.file), jobSeen.images);
    const wf = m.calls.workflows[0];
    assert.deepEqual(wf['32'].inputs.images?.image_1 || wf['32'].inputs['images.image_1'], ['201', 0]);
    assert.deepEqual(wf['32'].inputs['images.image_' + slot], [String(102 + (slot - 2) * 3), 0]);
    assert.deepEqual(wf['206'].inputs, { destination: ['45', 0], source: ['203', 0], x: 18, y: 16, resize_source: false, mask: ['205', 0] });
    assert.equal(result.controls.edge_strength, 0); assert.equal(result.controls.depth_strength, 0);
    const receipt = JSON.parse(fs.readFileSync(resolveProjectPath('isolated-local', result.receipt), 'utf8'));
    assert.deepEqual(receipt.reference_roles.at(-1), role);
  }
});

test('local pose guide refuses missing, foreign, unversioned and nonlocal inputs before model calls', async () => {
  const guide = poseGuideFixture(), noCall = doubles({ chat: async () => assert.fail('invalid guide must not reach brain') }).deps;
  for (const invalid of [null, '', { ...guide, file: '' }, { ...guide, file: 'https://example.test/pose.png' },
    { ...guide, file: path.join(tmp, 'missing-guide.png') }, { ...guide, file: tmp },
    { ...guide, shot_id: 'another-shot' }, { ...guide, project_id: 'another-project' }, { ...guide, which: 'last' },
    { ...guide, source_rig_sha256: '' }, { ...guide, basis: '' }, { ...guide, sha256: 'b'.repeat(64) }]) {
    await assert.rejects(run({ localPoseGuide: invalid }, noCall), /localPoseGuide|参考图不存在/);
  }
  await assert.rejects(run({ localEdit: undefined, localPoseGuide: guide }, noCall), /localPoseGuide/);
});

test('queued local pose guide reads frozen bytes and records original drift as unusable reference evidence', async () => {
  const guide = poseGuideFixture(), registered = [];
  const result = await run({ localPoseGuide: guide }, doubles({
    uploadTaskInput: async (_cfg, file, name) => { registered.push(file); return name; },
    generateTask: async () => {
      fs.writeFileSync(guide.file, 'changed while waiting for backend');
      assert.notEqual(registered[1], guide.file);
      assert.deepEqual(fs.readFileSync(registered[1]), bytes, 'backend reupload must consume snapshot, not mutable source');
      return { prompt_id: 'guide-queue', outputs: [{ filename: 'out.png' }] };
    },
  }).deps);
  assert.equal(result.reference_integrity.ok, false);
  assert.equal(result.reference_integrity.changed[0].slot, 'image2');
  assert.equal(result.reference_integrity.changed[0].kind, 'source');
});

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

const sourceSha = () => crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');
const protectedEdit = () => ({ ...edit, protection: { source_sha256: sourceSha(), polygons: [[[19,17],[23,17],[23,22],[19,22]]] } });

test('protected local workflow binds source SHA, freezes a red-channel composite-only mask after feather, preserves model slots', async () => {
  const m = doubles(); const result = await run({ localEdit: protectedEdit(), refAbs: [identity] }, m.deps);
  const wf = m.calls.workflows[0], mask = result.protection_mask;
  assert.deepEqual(result.reference_roles.map(r => r.slot), ['image1','image2','composite_mask']);
  assert.deepEqual(wf['32'].inputs['images.image_1'], ['201',0]); assert.deepEqual(wf['32'].inputs['images.image_2'], ['102',0]);
  assert.equal(wf['32'].inputs['images.image_3'], undefined);
  assert.deepEqual(wf['207'], { class_type:'LoadImageMask', inputs:{image:mask.uploaded_name,channel:'red'} });
  assert.deepEqual(wf['208'], { class_type:'MaskComposite', inputs:{destination:['205',0],source:['207',0],x:0,y:0,operation:'subtract'} });
  assert.deepEqual(wf['206'].inputs.mask,['208',0]);
  assert.equal(m.calls.uploads[2].file,mask.snapshot); assert.notEqual(mask.source,mask.snapshot);
  assert.equal(mask.width,edit.inner.width); assert.equal(mask.height,edit.inner.height); assert.ok(mask.protected_pixels_in_inner>0);
  assert.equal(mask.sha256,crypto.createHash('sha256').update(fs.readFileSync(mask.snapshot)).digest('hex'));
  assert.equal(result.pixel_preservation.ok,true); assert.equal(result.pixel_preservation.protected_changed_pixels,0);
  assert.equal(result.pixel_preservation.outside_inner_changed_pixels,0);
  assert.equal(result.reference_integrity.ok,true);
});

test('invalid polygon/SHA and entirely protected region fail before brain or GPU',async()=>{
  const good=protectedEdit();
  const bad=[{}, {...good.protection,source_sha256:'0'.repeat(64)}, {...good.protection,polygons:[]},
    {...good.protection,polygons:[[[18,16],[20,16]]]}, {...good.protection,polygons:[[[18,16],[20.1,16],[20,20]]]},
    {...good.protection,polygons:[[[18,16],[64,16],[20,20]]]}, {...good.protection,polygons:[[[18,16],[20,16],[22,16]]]},
    {...good.protection,polygons:[[[18,16],[24,24],[18,24],[24,16],[25,20]]]},
    {...good.protection,polygons:[[[18,16],[24,16],[24,24],[18,16]]]},
    {...good.protection,polygons:[[[0,0],[3,0],[3,3],[0,3]]]},
    {...good.protection,polygons:[[[18,16],[28,16],[28,28],[18,28]]]}];
  for(const protection of bad) await assert.rejects(run({localEdit:{...edit,protection}},doubles({chat:async()=>assert.fail('invalid protection reached brain')}).deps));
});

test('frozen protection mask drift is rejected before submission or marked unusable after queued generation',async()=>{
  const changedUpload=doubles({uploadTaskInput:async(_cfg,file,name)=>{if(name.endsWith('_protection.png'))fs.appendFileSync(file,'changed');return name;}});
  await assert.rejects(run({localEdit:protectedEdit()},changedUpload.deps),/保护mask.*变化/);
  let snapshotBytes;
  const changedQueued=doubles({generateTask:async(_cfg,wf)=>{
    const upload=changedQueued.calls.uploads.find(r=>r.name===wf['207'].inputs.image);
    snapshotBytes=fs.readFileSync(upload.file);
    fs.writeFileSync(upload.file.replace('.snapshot.png',''),bytes);
    assert.deepEqual(fs.readFileSync(upload.file),snapshotBytes,'backend re-upload must read frozen snapshot');
    return {outputs:[{filename:'out.png'}]};
  }});
  const result=await run({localEdit:protectedEdit()},changedQueued.deps);
  assert.equal(result.reference_integrity.ok,false);assert.equal(result.pixel_preservation.ok,true);
});

test('runtime decoded-pixel verification rejects changed protected pixels and outside-inner pixels',async()=>{
  for(const point of [[20,19],[0,0]]) {
    const file=path.join(tmp,'changed-'+point.join('-')+'.png');
    execFileSync('python',['-c','from PIL import Image;import sys;im=Image.open(sys.argv[1]);im.putpixel((int(sys.argv[3]),int(sys.argv[4])),(200,0,0));im.save(sys.argv[2])',source,file,...point.map(String)]);
    await assert.rejects(run({localEdit:protectedEdit()},doubles({downloadTaskOutput:async()=>fs.readFileSync(file)}).deps),/保护区或inner外像素变化/);
  }
});

test('native CPU red mask subtraction preserves polygon including feather edge plus every pixel outside inner', (t) => {
  const comfy=process.env.IC_COMFY_ROOT||path.resolve('..','ComfyUI');
  const python=path.join(comfy,'.venv','Scripts','python.exe');
  if(!fs.existsSync(python))return t.skip('local Comfy CPU Python not installed');
  const input={...protectedEdit(),protection:{source_sha256:sourceSha(),polygons:[[[18,16],[22,16],[22,20],[20,18],[18,20]],[[25,24],[29,24],[29,30],[25,30]]]}};
  const spec=validateH3LocalEdit(input,{width:64,height:48,sha256:sourceSha()});
  const maskFile=path.join(tmp,'cpu-protection.png'); createH3ProtectionMask(spec,maskFile);
  const output=path.join(tmp,'cpu-composite.png');
  const script=`import ast,sys,types,torch,numpy as np,json
from pathlib import Path
from PIL import Image,ImageDraw
root=Path(sys.argv[1]);spec=json.loads(sys.argv[4])
IO=types.SimpleNamespace(ComfyNode=object,NodeOutput=lambda x:(x,))
comfy=types.SimpleNamespace(utils=types.SimpleNamespace(repeat_to_batch_size=lambda x,n:x),model_management=types.SimpleNamespace(intermediate_device=lambda:torch.device('cpu')))
class LoadImage:
 def load_image(self,file):
  im=torch.from_numpy(np.array(Image.open(file).convert('RGB')).astype(np.float32)/255).unsqueeze(0)
  return im,torch.zeros(im.shape[:3])
scope={'torch':torch,'IO':IO,'comfy':comfy,'LoadImage':LoadImage}
def load(file,names):
 tree=ast.parse((root/file).read_text(encoding='utf-8-sig'));selected=[n for n in tree.body if isinstance(n,(ast.ClassDef,ast.FunctionDef)) and n.name in names];assert len(selected)==len(names)
 exec(compile(ast.Module(body=selected,type_ignores=[]),str(file),'exec'),scope)
load('node_helpers.py',['image_alpha_fix']);scope['node_helpers']=types.SimpleNamespace(image_alpha_fix=scope['image_alpha_fix'])
load('nodes.py',['LoadImageMask'])
load('comfy_extras/nodes_mask.py',['composite','ImageCompositeMasked','SolidMask','FeatherMask','MaskComposite'])
original=torch.from_numpy(np.array(Image.open(sys.argv[5]).convert('RGB')).astype(np.float32)/255).unsqueeze(0);before=original.clone()
mask=scope['SolidMask'].execute(1,10,12)[0];mask=scope['FeatherMask'].execute(mask,2,2,2,2)[0]
protection=scope['LoadImageMask']().load_image_mask(sys.argv[2],'red')[0]
mask=scope['MaskComposite'].execute(mask,protection,0,0,'subtract')[0]
assert torch.count_nonzero(mask[protection==1])==0
changed=torch.full((1,12,10,3),.93,device='cpu')
result=scope['ImageCompositeMasked'].execute(original,changed,18,16,False,mask)[0]
full=Image.new('L',(64,48),0);draw=ImageDraw.Draw(full)
for p in spec['protection']['polygons']:draw.polygon([tuple(q) for q in p],fill=255)
protected=torch.from_numpy(np.array(full)>0);outside=torch.ones((48,64),dtype=torch.bool);outside[16:28,18:28]=False
assert torch.equal(original,before)
assert torch.equal(result[:,protected,:],before[:,protected,:]);assert torch.equal(result[:,outside,:],before[:,outside,:])
assert not torch.equal(result,before)
Image.fromarray(np.clip(255*result[0].numpy(),0,255).astype(np.uint8)).save(sys.argv[3])
print('native protected and outside-inner pixels unchanged')`;
  assert.match(execFileSync(python,['-X','utf8','-c',script,comfy,maskFile,output,JSON.stringify(spec),source],{encoding:'utf8',timeout:30000,env:{...process.env,CUDA_VISIBLE_DEVICES:''}}),/unchanged/);
  assert.equal(verifyH3LocalPixels(spec,source,output).ok,true);
});

test('protection CPU tool resolves from configured repository ROOT, independent of cwd, and rejects missing runtime script',async()=>{
  const {ROOT}=await import('../lib/core/config.js');
  const spec=validateH3LocalEdit(protectedEdit(),{width:64,height:48,sha256:sourceSha()});
  const cwd=process.cwd(),stat=fs.statSync,expected=path.join(ROOT,'tools','h3_local_mask.py');
  try {
    process.chdir(tmp);
    const mask=createH3ProtectionMask(spec,path.join(tmp,'different-cwd-mask.png'));
    assert.ok(mask.protected_pixels_in_inner>0);
    fs.statSync=(file,...args)=>file===expected?{isFile:()=>false}:stat(file,...args);
    assert.throws(()=>createH3ProtectionMask(spec,path.join(tmp,'missing-tool-mask.png')),/生产运行工具缺失/);
  } finally {process.chdir(cwd);fs.statSync=stat;}
});

test('authored local pose edit reaches actual h3Render text without a blanket pose lock while preserving unaffected content and pixel scope',async()=>{
  const instruction='只将指定人物的胸口转向画面右侧，保持座位、其他人物和场景。';
  const m=doubles();let actualText;
  const result=await run({prompt:instruction,localEdit:protectedEdit()}, {...m.deps,h3Render:async(job,deps)=>{actualText=job.text;return h3Render(job,deps);}});
  assert.ok(actualText.startsWith(instruction));
  assert.match(actualText,/包括指令明确要求的人物姿态改变/);
  assert.match(actualText,/未明确要求改变的姿势和其他人物保持原样/);
  assert.match(actualText,/机位、相对构图与场景不变/);
  assert.doesNotMatch(actualText,/不改人物姿势|保持该视图的姿势/);
  assert.ok(m.calls.chat[0][1].content.includes(actualText),'real render rewrite receives the same authored contract');
  assert.deepEqual(result.localEdit.inner,edit.inner);
  assert.deepEqual(m.calls.workflows[0]['206'].inputs.mask,['208',0]);
  assert.equal(result.pixel_preservation.ok,true);
});
