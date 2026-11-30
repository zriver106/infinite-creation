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
