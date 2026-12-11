// 12-11 门岗 _MV 没过审，却给三镜写了机位，出片会多送按机位现渲的白模站位图。
// 没出成过审机位图的镜，机位还原到跑之前；另给机位接口加「清掉」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const mv = fs.readFileSync(new URL('../lib/agent/scene-mv.js', import.meta.url), 'utf8');
const rig = fs.readFileSync(new URL('../app/api/projects/[id]/shots/[sid]/rig/route.js', import.meta.url), 'utf8');
const db = fs.readFileSync(new URL('../lib/core/db.js', import.meta.url), 'utf8');

test('多视角：跑前记机位，没过审（含兜底）的镜还原', () => {
  assert.match(mv, /const rigBefore = new Map\(/);
  assert.match(mv, /shotOut\.filter\(\(x\) => x\.ok && !x\.fallback\)/);
  assert.match(mv, /Shots\.setRigFields\(s\.id, \{ camera_rig: was \}\)/);
  assert.ok(mv.indexOf('const rigBefore') < mv.indexOf("say('第' + s.idx + '镜落机位')"), '记在落机位之前');
  assert.ok(mv.indexOf('camera_rig: was') < mv.indexOf('saveAccepted(ctx.projectId, sceneId, rec)'), '还原在收尾之前');
});
test('机位接口有 clear；清空机位不把提示词标过期', () => {
  assert.match(rig, /action === 'clear'/);
  assert.match(rig, /setRigFields\(sid, \{ camera_rig: '' \}\)/);
  assert.match(db, /!\(fields\.camera_rig === '' \|\| fields\.camera_rig === null\)/);
});
