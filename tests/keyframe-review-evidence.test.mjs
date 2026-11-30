import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {installGpuGuard,writeTempIcConfig} from './helpers/gpu-guard.mjs';
installGpuGuard();
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ic-review-evidence-'));
writeTempIcConfig(dir);
globalThis.fetch=async()=>{throw new Error('No network/GPU');};
const {reviewKeyframe,reviewPrompt,REVIEW_KEYS}=await import('../lib/agent/keyframe-review.js');
const png=path.join(dir,'frame.png');
fs.writeFileSync(png,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lN8AAAAASUVORK5CYII=','base64'));
test('missing gray or middle identity fails before vision instead of shifting later slots',async()=>{
 let called=0;
 const deps={brainChat:async()=>{called++;return {content:JSON.stringify({items:REVIEW_KEYS.map(key=>({key,ok:true}))})};}};
 for(const input of [
  {imageAbs:png,grayAbs:''},
  {imageAbs:png,grayAbs:png,costumes:[{name:'甲',refAbs:''},{name:'乙',refAbs:png}]},
  {imageAbs:png,grayAbs:png,uiProjection:{masterAbs:'',sourceAbs:png}},
 ])await assert.rejects(reviewKeyframe({cfg:{}},{which:'first',...input},deps),/审图证据缺失/);
 assert.equal(called,0);
});
test('final review checks identity and cumulative degradation while scene remains identity agnostic',()=>{
 const final=reviewPrompt({which:'first',costumes:[{name:'甲',refAbs:png}]});
 assert.match(final,/甲（定妆图 3）/);assert.match(final,/不能仅凭衣服颜色把错误人物当作通过/);
 assert.match(final,/未编辑人物的五官、表情及环境细节是否退化/);
 const scene=reviewPrompt({which:'first',stage:'scene'});
 assert.match(scene,/不因未绑定脸退回/);assert.doesNotMatch(scene,/每名具名人物按上述姓名对应的定妆图核/);
});

test('scene and final review distinguish proxy head visibility from real foreground occlusion without excusing confirmed errors',()=>{
 for(const stage of ['scene','final']) {
  const prompt=reviewPrompt({which:'first',stage});
  assert.match(prompt,/世界占员、座位和总人数不得增减/);
  assert.match(prompt,/代理头盒露边或头中心入画不等于真人必露/);
  assert.match(prompt,/前景真实头发、头姿及前后深度/);
  assert.match(prompt,/源文要求可读而未读清/);
  assert.match(prompt,/明确无遮挡的应在位置为空/);
  assert.match(prompt,/无法判定的写不确定，不据此补头或移动人物/);
  assert.match(prompt,/不豁免已确认的移位、数量错误或无依据新增人物/);
 }
});
