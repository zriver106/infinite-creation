// Isolated native API, compiler mocks and CPU geometry only. No live projects/GPU.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
import { resolveOrientations, preserveRigOrientations, orientationYaws } from '../lib/core/actor-orientation.js';
import { validateRig } from '../lib/core/camera-rig.js';
import { actorStateDiffers } from '../lib/core/actor-end-state.js';
import { withRigBackground } from '../lib/core/rig-background.js';
import { personOrientationFacing, spaceParagraph, facingMismatches } from '../lib/core/scene-mv.js';
installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-orientation-'));
writeTempIcConfig(tmp);
registerHooks({ resolve(spec, ctx, next) {
  if (spec.startsWith('@/')) return next(pathToFileURL(path.join(process.cwd(), spec.slice(2))).href, ctx);
  return next(spec === 'next/server' ? 'next/server.js' : spec, ctx);
} });
let core, blocking, renderer, route, keyframe, compiler;
before(async () => {
  core = await import('../lib/core/index.js'); blocking = await import('../lib/core/blocking.js');
  renderer = await import('../lib/core/scene-render.js'); route = await import('../app/api/projects/[id]/shots/[sid]/rig/route.js');
  keyframe = await import('../lib/agent/keyframe-rig.js'); compiler = await import('../lib/agent/keyframe-brief.js');
});
const orientation = { torso_yaw: 150, head_yaw: 90, gaze: { role: 'B', part: 'face' }, basis: 'Authored endpoint: A turns head toward B while staying in the same chair; torso angle separately approved.' };
const camera = { pos: [5,6], yaw:180, eye:1.6, pitch:-8, lens_mm:35 };
const M = { scene_id:'orientation-room', name:'Hall', room:{x0:0,y0:0,x1:12,y1:9,h:3}, openings:[], zones:[], items:[], seats:[{id:'T1-S1',table:'T1',at:[5,3],yaw:180}] };
const people = () => [{role:'A',x:5,y:3,yaw:180,pose:'sit',seat:'T1-S1',table:'T1'}, {role:'B',x:8,y:3,yaw:180,pose:'stand',offscreen:true}];
const rig = () => ({scene_id:M.scene_id,first:{...camera},last:{...camera},people:people(),bg_from_master:false,W:480,H:320});
function fixture() {
  const p = core.Projects.create({name:'orientation-fixture',auto_script:false});
  const a = core.Assets.create(p.id,{category:'scene',name:'Hall'});
  const file = path.join(core.projectDir(p.id),'scene_master',M.scene_id+'.json'); fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,JSON.stringify({...M,asset_ids:[a.id]}));
  const shot = core.Shots.create(p.id,{chapter:'test',idx:1,scene_ids:[a.id],camera:'FIXED',visual:'A保持原座，看向B；身体与头部分开核定。',duration:5});
  const doc = {chapter:'test',scenes:[{no:1,scene_id:M.scene_id,shots:[1,1],people:people().map(({x,y,...p})=>({...p,at:[x,y]})),empty:[],crowd:{per_table:0}}]};
  blocking.saveBlocking(p.id,doc); return {p,shot,doc};
}

test('orientation validates finite separate angles and unique offscreen gaze without deriving headings', () => {
  const ps = people(); ps[0].orientation = orientation; const before = structuredClone(ps);
  assert.deepEqual(resolveOrientations(ps).errors, []); assert.deepEqual(ps,before);
  const onlyGaze = {...ps[0],orientation:{gaze:{role:'B',part:'face'},basis:'look only'}};
  assert.deepEqual(orientationYaws(onlyGaze),{base:180,torso:180,head:180});
  assert.deepEqual(resolveOrientations([onlyGaze,ps[1]]).orientations[0].explicit,{torso:false,head:false,gaze:true});
  for (const o of [null,[],{...orientation,head_yaw:NaN},{...orientation,torso_yaw:'90'},{...orientation,basis:''},{head_yaw:90}, {basis:'empty'}, {...orientation,eye_yaw:20}, {...orientation,gaze:{role:'B',part:'eyes'}}]) {
    assert.ok(resolveOrientations([{...ps[0],orientation:o},ps[1]]).errors.length);
  }
  for (const target of ['A','missing']) assert.ok(resolveOrientations([{...ps[0],orientation:{...orientation,gaze:{role:target,part:'face'}}},ps[1]]).errors.length);
  assert.ok(resolveOrientations([...ps,ps[1]]).errors.length);
  const missingEnd = {...rig(),last:null,people:[{...ps[0],only:'last'},ps[1]]};
  assert.ok(validateRig(M,missingEnd).errors.some(e=>/orientation需要显式last/.test(e)));
});

test('torso changes coupled to authored arm owner or target reject; head-only changes and empty arms remain compatible', () => {
  const arm = {left:{target:{role:'B'}}};
  const ps = people(); ps[0].arm_contacts = arm;
  ps[0].orientation = {head_yaw:90,basis:'head only'};
  assert.deepEqual(resolveOrientations(ps).errors,[]);
  ps[0].orientation.torso_yaw = 170; assert.match(resolveOrientations(ps).errors.join(),/arm_contacts/);
  delete ps[0].orientation.torso_yaw; ps[1].orientation = {torso_yaw:170,basis:'target turns'};
  assert.match(resolveOrientations(ps).errors.join(),/arm_contacts/);
  ps[0].arm_contacts = {}; assert.deepEqual(resolveOrientations(ps).errors,[]);
});

test('endpoint ownership preserves explicit release and never leaks orientation or gaze across endpoints', () => {
  const ps=people(), first={...ps[0],orientation,only:'first'}, last={...ps[0],orientation:{},only:'last'};
  const mapped=preserveRigOrientations(ps,[first,last]);
  assert.deepEqual(mapped.find(p=>p.role==='A'&&p.only==='first').orientation,orientation);
  assert.deepEqual(mapped.find(p=>p.role==='A'&&p.only==='last').orientation,{});
  const clearOnly=preserveRigOrientations(ps,[last]);
  assert.equal(Object.hasOwn(clearOnly.find(p=>p.role==='A'&&p.only==='first'),'orientation'),false);
  assert.deepEqual(clearOnly.find(p=>p.role==='A'&&p.only==='last').orientation,{});
  assert.throws(()=>preserveRigOrientations(ps,[first,first]),/重复/);
  assert.throws(()=>preserveRigOrientations([], [first]),/不能静默丢弃/);
  assert.equal(actorStateDiffers(ps[0],{...ps[0],orientation:{head_yaw:90,basis:'head only'}}),true);
});

test('blocking normalization, head-only destination, completion and background preserve endpoints and offscreen target', () => {
  const {p,shot,doc}=fixture(); doc.scenes[0].people[0].orientation={};
  doc.scenes[0].people[0].to={orientation};
  const normalized=blocking.normalizeBlocking(p.id,doc); assert.deepEqual(normalized.errors,[]);
  blocking.saveBlocking(p.id,normalized.doc);
  const bk=blocking.blockingForShot(p.id,shot);
  assert.equal(bk.people[0].to.yaw,180); assert.equal(bk.people[0].to.pose,'sit'); assert.equal(bk.people[0].to.seat,'T1-S1');
  const completed=blocking.completeFixedActorRig(shot,{...rig(),last:null,people:[]},bk);
  for(const k of ['pos','yaw','eye','pitch','lens_mm']) assert.deepEqual(completed.first[k],completed.last[k]);
  assert.deepEqual(completed.people.find(p=>p.role==='A'&&p.only==='first').orientation,{});
  assert.deepEqual(completed.people.find(p=>p.role==='A'&&p.only==='last').orientation,orientation);
  assert.ok(completed.people.some(p=>p.role==='B'&&p.offscreen),'gaze target remains in world contract, no demand to show it');
  const full=withRigBackground(M,completed,bk); assert.deepEqual(full.people,completed.people);
  assert.equal(validateRig(M,full,{shot}).ok,true);
  assert.match(blocking.blockingBrief(bk),/下身基准/);
  const bad=structuredClone(doc); bad.scenes[0].people[0].orientation={head_yaw:Infinity,basis:'bad'};
  assert.ok(blocking.normalizeBlocking(p.id,bad).errors.length);
  const absentTarget=structuredClone(doc); absentTarget.scenes[0].shots=[1,3]; absentTarget.scenes[0].people[1].shots=[1,1];
  assert.match(blocking.normalizeBlocking(p.id,absentTarget).errors.join(),/镜2.*目光目标/);
  const draft=blocking.fromDraftFormat(p.id,[{chapter:'test',scene:1,scene_master:M.scene_id,shots:[1,1],entries:[{role:'A',kind:'seat',ref:'T1-S1',orientation}],moves:[]}]);
  assert.deepEqual(draft.scenes[0].people[0].orientation,orientation);
});

test('native set and GET preserve local orientation; world yaw remains authoritative and no chapter change occurs', async () => {
  const {p,shot}=fixture(), ctx={params:Promise.resolve({id:p.id,sid:shot.id})}, r=rig();
  r.people[0]={...r.people[0],orientation};
  const response=await route.POST(new Request('http://test/rig',{method:'POST',body:JSON.stringify({action:'set',rig:r})}),ctx);
  assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
  const get=await route.GET(new Request('http://test/rig'),ctx); assert.equal(get.status,200); assert.match(JSON.stringify(await get.json()),/head_yaw/);
  assert.deepEqual(JSON.parse(core.Shots.get(shot.id).camera_rig).people[0].orientation,orientation);
  assert.equal(blocking.blockingForShot(p.id,shot).people[0].orientation,undefined);
  const invalid=structuredClone(r); invalid.people[0].orientation.gaze.role='missing';
  const rejected=await route.POST(new Request('http://test/rig',{method:'POST',body:JSON.stringify({action:'set',rig:invalid})}),ctx);
  assert.equal(rejected.status,400);assert.deepEqual(JSON.parse(core.Shots.get(shot.id).camera_rig).people[0].orientation,orientation);
  r.people[0].yaw=89;
  const wrong=await route.POST(new Request('http://test/rig',{method:'POST',body:JSON.stringify({action:'set',rig:r})}),ctx);
  assert.equal(wrong.status,400);
});

test('CPU geometry keeps base and limbs unchanged for head-only turn, preserves legacy, and does not solve gaze', () => {
  const script=`import sys;sys.path.insert(0,'tools/scene_render');import rig_render as r
for pose in ('sit','stand'):
 p={'x':5,'y':3,'yaw':180,'pose':pose,'role':'A'}
 old=r.person_faces(p); empty=r.person_faces(dict(p,orientation={}))
 assert old==empty
 explicit=r.person_faces(dict(p,orientation={'torso_yaw':180,'head_yaw':180,'basis':'same'}))
 assert explicit==old
 head=r.person_faces(dict(p,orientation={'head_yaw':90,'basis':'head'}))
 below=lambda faces,h:[f for f in faces if max(v[2] for v in f[0])<=h]
 h=1.12 if pose=='sit' else 1.5
 assert below(head,h)==below(old,h) and head!=old
 torso=r.person_faces(dict(p,orientation={'torso_yaw':150,'head_yaw':180,'basis':'torso'}))
 h=.62 if pose=='sit' else .92
 assert below(torso,h)==below(old,h) and torso!=old
 gaze=r.person_faces(dict(p,orientation={'gaze':{'role':'B','part':'face'},'basis':'look only'}))
 assert gaze==old
print('legacy and independent components verified')`;
  assert.match(execFileSync('python',['-X','utf8','-c',script],{encoding:'utf8'}),/verified/);
});

test('CPU endpoint/reverse-camera evidence preserves world directions; released endpoint image is exactly legacy', async () => {
  const {p}=fixture(), r=rig(); r.people=[{...r.people[0],orientation,only:'first'},{...r.people[0],orientation:{},only:'last'},r.people[1]];
  const rendered=await renderer.renderRig(p.id,'orientation-cpu',r);
  await assert.rejects(renderer.renderRig(p.id,'orientation-invalid',{...r,last:null}),/尾端orientation/);
  const legacy=await renderer.renderRig(p.id,'orientation-legacy',rig());
  const reverse=await renderer.renderRig(p.id,'orientation-reverse',{...r,first:{...camera,pos:[5,.5],yaw:0}});
  const a=rendered.meta.first.orientations[0],b=reverse.meta.first.orientations[0];
  assert.equal(a.base_yaw,180);assert.equal(a.torso_yaw,150);assert.equal(a.head_yaw,90);
  assert.deepEqual(a.screen.head.world_tip,b.screen.head.world_tip);
  assert.notDeepEqual(a.screen.head.uv,b.screen.head.uv);
  assert.deepEqual(rendered.meta.last.orientations,[]);
  const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(core.resolveProjectPath(p.id,f))).digest('hex');
  assert.equal(hash(rendered.last.gray),hash(legacy.last.gray));
  assert.notEqual(hash(rendered.first.gray),hash(legacy.first.gray));
});

test('projection and text reader distinguish lower body, torso, head and gaze under reverse views', () => {
  const p={...people()[0],orientation};
  const a=personOrientationFacing(camera,p),b=personOrientationFacing({...camera,pos:[5,.5],yaw:0},p);
  assert.notEqual(a.zh,b.zh); assert.match(a.zh,/下身基准.*上身.*头部.*目光目标：B/);
  assert.equal(p.yaw,180); assert.equal(p.orientation.head_yaw,90);
  assert.doesNotMatch(personOrientationFacing({...camera,roll:10},p).zh,/偏画面[左右]/);
  const space=spaceParagraph(M,camera,{people:[p]});
  assert.match(space.en,/lower-body basis.*upper torso.*head.*gaze target/);
  assert.deepEqual(facingMismatches(space.en,space.facings),[]);
  assert.ok(facingMismatches('A lower-body basis: body facing the camera.',space.facings).length);
});

test('native run delivers distinct orientation through actual compiler and full review; scene failure still stops', async () => {
  const {p,shot}=fixture(),r=rig();r.people[0].orientation=orientation;core.Shots.setRigFields(shot.id,{camera_rig:r});
  let compiled=0,reviewed=0;
  const result=await keyframe.runKeyframeRig({projectId:p.id,cfg:{generation:{leadInAuto:false,chainFirstFrameAuto:false}}},shot.id,{seeds:[7],apply:false,deps:{
    compileKeyframeBrief:(ctx,input)=>compiler.compileKeyframeBrief(ctx,input,{brainChat:async(_cfg,messages)=>{
      compiled++;assert.match(input.sourceContext,/EXPLICIT ORIENTATION PROXIES/);assert.match(input.sourceContext,/不证明眼神/);
      assert.equal(input.bodyFrameEvidence.find(x=>x.role==='A').orientationExplicit,true);
      assert.deepEqual(input.bodyFrameEvidence.find(x=>x.role==='A').orientationOwnership,{head:true,gaze:true});
      assert.match(input.bodyFrameEvidence.find(x=>x.role==='A').zh,/下身基准.*上身.*头部.*目光目标：B/);
      assert.match(messages[0].content,/不合并成全身面朝目标/);
      return {content:JSON.stringify({stage:'scene',which:'first',moment:'当前初态。',spatial:'A在原座，B在画外。',appearance:'保持当期服装。',action:'保持自然表演。',props:'无新增道具。',visible_text:[]})};
    }}),
    generateKeyframe:async(_cfg,pid,_sid,_which,_views,opts)=>{
      assert.match(opts.prompt,/下身基准.*上身.*头部.*目光目标：B/);assert.doesNotMatch(opts.prompt,/150|180|90/);
      const rel='orientation-mock.png';fs.writeFileSync(path.join(core.projectDir(pid),rel),'test mock only');return {rel,seed:7};
    },
    reviewSceneKeyframe:async(_ctx,input)=>{reviewed++;assert.match(input.sceneContext,/EXPLICIT ORIENTATION PROXIES/);assert.match(input.sceneContext,/关节、膝足/);return {verdict:'fail',failed:['test failure must stop']};},
    reviewKeyframe:async()=>assert.fail('scene failure must stop final review'),
  }});
  assert.equal(compiled,1);assert.equal(reviewed,1);assert.equal(result.applied,false);
});
