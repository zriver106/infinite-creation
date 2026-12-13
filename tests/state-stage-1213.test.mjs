// 状态图跨阶段自动检查（总导 12-13；J-015 第 6 条）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-stage-'));
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { url: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');
const core = await import('../lib/core/index.js');
const S = await import('../lib/core/state-stage.js');
const ac = await import('../lib/agent/asset-check.js');

test('阶段判定：洗掉优先；苗头和满身同写是变化中', () => {
  assert.equal(S.stageOf('江澈浑身糊满灰褐泥膜，跑出浴室'), 'full');
  assert.equal(S.stageOf('手臂上渗出一点点灰色'), 'start');
  assert.equal(S.stageOf('从手臂渗出一点点，到浑身糊满'), null);
  assert.equal(S.stageOf('冲掉满身泥，干干净净走出来'), 'clean');
  assert.equal(S.stageOf('他坐在床边'), null);
});

test('同一张状态图跨阶段、洗掉后还绑脏图：章节资产检查报进缺图单', () => {
  const p = core.Projects.create({ name: 'stage', auto_script: false });
  core.Chapters.create(p.id, { title: '第24章' });
  const jc = core.Assets.create(p.id, { category: 'character', name: '江澈' });
  const dirty = core.Assets.create(p.id, { category: 'costume', name: '江澈·洗筋排灰褐污垢', parent_id: jc.id });
  const clothes = core.Assets.create(p.id, { category: 'costume', name: '江澈·白T短裤装', parent_id: jc.id });
  core.Shots.create(p.id, { chapter: '第24章', idx: 3, character_ids: [jc.id], costume_ids: [dirty.id], visual: '江澈手臂上渗出一点点灰色' });
  core.Shots.create(p.id, { chapter: '第24章', idx: 7, character_ids: [jc.id], costume_ids: [dirty.id], visual: '江澈浑身糊满灰褐泥膜，冲出门' });
  core.Shots.create(p.id, { chapter: '第24章', idx: 9, character_ids: [jc.id], costume_ids: [clothes.id], visual: '江澈冲掉满身泥，干干净净' });
  const probs = S.stateStageProblems(core.Shots.list(p.id), new Map(core.Assets.list(p.id).map((a) => [a.id, a])));
  assert.equal(probs.length, 1); assert.equal(probs[0].kind, 'multi_stage');
  const r = ac.checkChapterAssets(p.id, '第24章');
  const m = r.missing.filter((x) => x.reason === 'state_stage');
  assert.equal(m.length, 1); assert.match(m[0].name, /苗头阶段/); assert.deepEqual(m[0].shots, [3, 7]); assert.equal(m[0].owner, '江澈');
  core.Shots.create(p.id, { chapter: '第24章', idx: 11, character_ids: [jc.id], costume_ids: [dirty.id], visual: '洗完澡出来，干干净净' });
  const r2 = ac.checkChapterAssets(p.id, '第24章');
  assert.ok(r2.missing.some((x) => x.reason === 'state_stage' && /洗掉阶段/.test(x.name)));
});
