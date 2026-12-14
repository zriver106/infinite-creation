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

test('出片口按阶段换绑：画面写苗头、绑的是满身那张 → 换「（苗头阶段）」；已对的、正在变化的、洗掉的不换（总导 12-13 24-7）', async () => {
  const { stageSwaps, assetStage } = await import('../lib/core/state-stage.js');
  const full = { id: 'f', category: 'costume', name: '江澈·洗筋排灰褐污垢', image_path: 'f.png' };
  const start = { id: 's', category: 'costume', name: '江澈·洗筋排灰褐污垢（苗头阶段）', image_path: 's.png' };
  const shirt = { id: 't', category: 'costume', name: '江澈·白T恤' };
  assert.equal(assetStage(full), 'full'); assert.equal(assetStage(start), 'start');
  const s7 = { costume_ids: JSON.stringify(['f', 't']), visual: '江澈手臂上开始冒出零星灰褐色小点' };
  const sw = stageSwaps(s7, [full, shirt]);
  assert.equal(sw.length, 1); assert.equal(sw[0].target, start.name); assert.equal(sw[0].have, null, '还没出图：进缺图单');
  assert.equal(stageSwaps(s7, [full, start, shirt])[0].have.id, 's');
  assert.equal(stageSwaps({ costume_ids: ['s'], visual: '江澈手臂渗出零星灰点' }, [full, start]).length, 0, '已是苗头图');
  assert.equal(stageSwaps({ costume_ids: ['f'], visual: '江澈浑身糊满灰褐污垢' }, [full, start]).length, 0, '满身绑满身');
  const back = stageSwaps({ costume_ids: ['s'], visual: '江澈浑身糊满灰褐污垢' }, [full, start]);
  assert.equal(back.length, 1); assert.equal(back[0].have.id, 'f', '写满身却绑苗头：换回');
  assert.equal(stageSwaps({ costume_ids: ['f'], visual: '江澈皮肤先冒出零星灰点，几秒后浑身糊满' }, [full, start]).length, 0, '一镜里从苗头到满身＝正在变化，不换');
  assert.equal(stageSwaps({ costume_ids: ['f'], visual: '江澈把污垢冲干净' }, [full, start]).length, 0, '洗掉的只报不换');
  assert.equal(stageSwaps({ costume_ids: ['t'], visual: '零星灰点' }, [shirt]).length, 0, '不是状态图不管');
});

test('苗头阶段图以干净那身为底（12-13 24-7 三轮擦不干净）', async () => {
  const { cleanBaseOf, startSlotRow } = await import('../lib/core/state-stage.js');
  const full = { id: 'f', name: '江澈·洗筋排灰褐污垢', category: 'costume', image_path: 'x.png', description: '以「江澈·同学聚会白T短裤装」定稿为底：白T…' };
  const clean = { id: 'c', name: '江澈·同学聚会白T短裤装', category: 'costume', image_path: 'c.png' };
  assert.equal(cleanBaseOf(full, [full, clean]).id, 'c');
  assert.equal(cleanBaseOf(full, [full, { ...clean, image_path: '' }]), null);
  const row = startSlotRow('p', full, '他手臂上冒出一点灰', '第24章第 7 镜', clean);
  assert.equal(row.base_ref.asset_id, 'c');
  assert.equal(row.name, '江澈·洗筋排灰褐污垢（苗头阶段）');
  assert.match(row.requirement, /以「江澈·同学聚会白T短裤装」为底.*颜色和质地照「江澈·洗筋排灰褐污垢」/);
  assert.equal(startSlotRow('p', full, '', 'x').base_ref.asset_id, 'f');
});
