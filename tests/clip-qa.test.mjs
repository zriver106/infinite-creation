import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-clip-qa-')); writeTempIcConfig(tmp);
globalThis.fetch = async () => { throw new Error('No network/GPU in QA tests'); };
const core = await import('../lib/core/index.js');
const { spaceOfShot } = await import('../lib/agent/prompt-write-mcp.js');
const { qaClip, qaClipInBackground, QA_KEYS } = await import('../lib/agent/clip-qa.js');
const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVuoAAAAASUVORK5CYII=', 'base64');
function put(pid, rel, data) { const file = path.join(core.projectDir(pid), rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return rel; }
function fixture() {
  const project = core.Projects.create({ name: 'isolated QA fixture' });
  const actor = core.Assets.create(project.id, { category: 'character', name: 'Actor' });
  core.Assets.update(actor.id, { image_path: put(project.id, 'assets/actor.png', bytes) });
  const shot = core.Shots.create(project.id, { chapter: 'test', idx: 1, camera: 'FIXED', duration: 11,
    visual: 'Actor保持原座，右手从杯身移到桌沿；杯底一直在桌面。不可新增人物或餐盘。',
    sub_shots: '0–1s松杯，1–11s手留桌沿，固定机位。', character_ids: [actor.id] });
  const cam = { pos: [4,.5], yaw: 0, eye: 1.5, pitch: -3, lens_mm: 28 };
  const rig = { scene_id: 'room', first: { ...cam, desc: '手贴杯身，杯底在桌面' }, last: { ...cam, desc: '手留桌沿，杯在原处' },
    people: [{ role: 'Actor', x:4, y:3, yaw:180, pose:'sit' }], bg_from_master:false };
  put(project.id, 'scene_master/room.json', JSON.stringify({scene_id:'room',name:'Room',room:{x0:0,y0:0,x1:8,y1:6,h:3},seats:[],items:[],openings:[],scene_notes:'墙面是软包，不是镜面。'}));
  put(project.id, 'blocking/test.json', JSON.stringify({ chapter:'test', scenes:[{no:1,scene_id:'room',shots:[1,1],people:[{role:'Actor',at:[4,3],yaw:180,pose:'sit'}],empty:[],crowd:{per_table:0}}] }));
  core.Shots.setRigFields(shot.id, { camera_rig:rig });
  core.Shots.setFrameAnchor(shot.id, { first_frame_path:put(project.id, 'frames/first.png', bytes), first_frame_source:'upload' });
  const video = put(project.id,'shots/candidate.mp4','mock video; decoder injected');
  return {project,shot:core.Shots.get(shot.id),video,ctx:{projectId:project.id,cfg:{}}};
}
const good = () => ({ content:JSON.stringify({verdict:'pass',items:QA_KEYS.map(key=>({key,ok:true,note:'mock reviewed'}))}) });
const baseDeps = () => ({probe:async()=>({duration:10.8333}),extract:async(_video,file)=>fs.writeFileSync(file,bytes),chat:async()=>good()});

test('real upload:false assembly with adopted first and fixed identical pose has no prompt space but still runs visual QA and saves report',async()=>{
  const f=fixture();const before=core.Shots.get(f.shot.id);
  const {references}=await core.assembleShotReferences({cfg:{},project:f.project,shot:f.shot,assets:core.Assets.list(f.project.id),upload:false});
  assert.equal(references.some(r=>r.sceneMv==='overview'),false);assert.equal(spaceOfShot(f.project.id,f.shot,references),null);
  let input;const deps=baseDeps();deps.chat=async(_cfg,messages)=>{input=messages;return good();};
  const result=await qaClip(f.ctx,f.shot,f.video,'qa-fixed',references,deps);
  assert.equal(result.status,'completed');assert.equal(result.verdict,'pass');assert.equal(result.frames.length,3);
  assert.equal(result.basis.kind,'rig_and_authoritative_source');
  const text=JSON.stringify(input);assert.match(text,/右手从杯身移到桌沿/);assert.match(text,/手留桌沿/);assert.match(text,/软包/);
  assert.equal((text.match(/image_url/g)||[]).length,6,'three image blocks, each type and field');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(core.projectDir(f.project.id),'frames/qa/qa-fixed.json'),'utf8')),result);
  assert.deepEqual(core.Shots.get(f.shot.id),before,'QA never changes candidate selection or shot');
});

test('unavailable evidence, missing video, probe/extract failure and brain error are recorded rather than passed or silently skipped',async()=>{
  const schemaCases = {
    'valid-json-wrong-schema': {}, 'error-schema': {error:'cannot inspect'},
    'partial-schema': {items:[{key:'blocking',ok:true}]},
    'duplicate-schema': {items:[...QA_KEYS.map(key=>({key,ok:true})),{key:'blocking',ok:true}]},
    'wrong-type-schema': {items:QA_KEYS.map(key=>({key,ok:key==='blocking'?'true':true}))},
  };
  for(const kind of ['no-rig','missing','probe','partial','zero','chat','error-json','bad-json','disabled','stale-blocking',...Object.keys(schemaCases)]){
    const f=fixture(),deps=baseDeps();let calls=0;deps.chat=async()=>{calls++;if(kind==='chat')throw Error('offline');if(kind==='error-json')return {...good(),isError:true};if(kind==='bad-json')return {content:'not json'};if(Object.hasOwn(schemaCases,kind))return {content:JSON.stringify(schemaCases[kind])};return good();};
    if(kind==='no-rig')f.shot.camera_rig=null;
    if(kind==='missing')fs.unlinkSync(path.join(core.projectDir(f.project.id),f.video));
    if(kind==='probe')deps.probe=async()=>{throw Error('cannot probe');};
    if(kind==='partial'||kind==='zero')deps.extract=async(_v,file)=>{if(kind==='zero'||file.endsWith('_b.jpg'))throw Error('cannot extract');fs.writeFileSync(file,bytes);};
    if(kind==='disabled')f.ctx.cfg={generation:{clipQa:false}};
    if(kind==='stale-blocking'){const rig=JSON.parse(f.shot.camera_rig);rig.people[0].x=6;f.shot.camera_rig=JSON.stringify(rig);}
    const result=await qaClip(f.ctx,f.shot,f.video,'qa-'+kind,[],deps);
    assert.equal(result.verdict,'unavailable',kind);assert.equal(result.status,'unavailable');assert.ok(result.failed.length);
    assert.ok(fs.existsSync(path.join(core.projectDir(f.project.id),'frames/qa/qa-'+kind+'.json')));
    if(kind==='partial'){assert.equal(result.frames.length,2);assert.equal(result.frame_errors.length,1);assert.match(result.frame_errors[0].file,/_b.jpg$/);}
    if(Object.hasOwn(schemaCases,kind)){assert.equal(calls,1);assert.match(result.failed.join(' '),/结构不完整/);}
    else if(!['chat','error-json','bad-json'].includes(kind))assert.equal(calls,0,kind);
  }
});

test('background progress distinguishes unavailable from content failure',async()=>{
  const f=fixture();f.ctx.cfg={generation:{clipQa:false}};let detail='';f.ctx.report=p=>{detail=p.detail;};
  qaClipInBackground(f.ctx,f.shot,f.video,'qa-background',[]);
  for(let n=0;n<20&&!detail;n++)await new Promise(r=>setTimeout(r,5));
  assert.match(detail,/未完成/);assert.doesNotMatch(detail,/有问题|采样画面过/);
  const report=JSON.parse(fs.readFileSync(path.join(core.projectDir(f.project.id),'frames/qa/qa-background.json'),'utf8'));
  assert.equal(report.verdict,'unavailable');
});
