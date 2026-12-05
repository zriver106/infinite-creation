// 场景替身（总导 12-05）＋ get_chapter 给出 costume_base 清单
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
import { scenePlaces, sceneStandIns } from '../lib/core/scene-standin.js';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-standin-'));
writeTempIcConfig(tmp);
let core, tools;
before(async () => { core = await import('../lib/core/index.js'); tools = await import('../lib/agent/tools.js'); });

test('场头拆地点：去括号、场次前缀、回忆前缀，「·」后是区域，与／和 拆多个', () => {
  assert.deepEqual(scenePlaces('【第1场｜上午｜江澈公司办公室】'), ['江澈公司办公室']);
  assert.deepEqual(scenePlaces('酒店大堂与楼梯间'), ['酒店大堂', '楼梯间']);
  assert.deepEqual(scenePlaces('奥迪4S店展厅（下午，空旷明亮）'), ['奥迪4S店展厅']);
  assert.deepEqual(scenePlaces('第4场·大堂'), ['大堂']);
  assert.deepEqual(scenePlaces('奥迪4S店展厅·A4洽谈桌'), ['奥迪4S店展厅']);
});

test('场景替身：酒店大堂绑消防楼梯间报出；换叫法的同一地点不报；别名可消', () => {
  const A = [{ id: 's1', name: '滨海大学附近酒店·消防楼梯间', description: '一口气爬五楼' },
    { id: 's2', name: '正泰百货·一楼收银出口区＋南出口门外·多视角总图', description: '' },
    { id: 's3', name: '鹭城第二医院·急诊门外街道·中午', description: '' }];
  assert.deepEqual(sceneStandIns({ scene_name: '酒店大堂与楼梯间', scene_ids: ['s1'] }, A), ['酒店大堂']);
  assert.deepEqual(sceneStandIns({ scene_name: '市民广场正泰百货·南出口门外（下午）', scene_ids: ['s2'] }, A), []);
  assert.deepEqual(sceneStandIns({ scene_name: '二院外街道', scene_ids: ['s3'] }, A), []);
  A[0].params = { aliases: ['酒店大堂'] };
  assert.deepEqual(sceneStandIns({ scene_name: '酒店大堂与楼梯间', scene_ids: ['s1'] }, A), []);
  assert.deepEqual(sceneStandIns({ scene_name: '酒店大堂', scene_ids: [] }, A), [], '没绑场景不归这条管');
});

test('get_chapter 给出本章 costume_base 清单（人物名＋镜号范围）', async () => {
  const p = core.Projects.create({ name: '基础形象', auto_script: false });
  core.Chapters.create(p.id, { title: '第22章', script: '剧本' });
  const c = core.Assets.create(p.id, { category: 'character', name: '班长' });
  core.Projects.setContextKey(p.id, 'costume_base', [{ character_id: c.id.slice(0, 8), chapter: 22, from: 3, to: 9, note: '图未到' }, { character_id: c.id.slice(0, 8), chapter: 21 }]);
  const ctx = tools.createToolRuntime({ projectId: p.id, chapter: '第22章' });
  const r = JSON.parse(await tools.runTool(ctx, 'get_chapter', { chapter: '第22章' }));
  assert.deepEqual(r.costume_base, [{ character: '班长', shots: '3–9', note: '图未到' }]);
  assert.match(r.costume_base_note, /costumes 可以留空照写/);
});
