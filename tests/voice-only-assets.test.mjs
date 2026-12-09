// 原生资产分析 → 建槽 → 图片/音色依赖检查。全部落在临时目录，不调模型或真实项目。
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-voice-only-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');
fs.writeFileSync(process.env.IC_CONFIG, JSON.stringify({
  llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'unused' },
  comfyui: { url: 'http://127.0.0.1:9' },
}));
let core; let gaps; let am; let ac; let render;
before(async () => {
  core = await import('../lib/core/index.js');
  gaps = await import('../lib/core/asset-gaps.js');
  am = await import('../lib/agent/asset-analyze-mcp.js');
  ac = await import('../lib/agent/asset-check.js');
  render = await import('../lib/agent/tools.js');
});
const row = (name, extra = {}) => ({ kind: 'character', name, need_image: false,
  image_requirement: 'none', reason: '戏份说明：电话角色只出声，不出人物板', ...extra });
function project() {
  const p = core.Projects.create({ name: 'voice-only-isolated', auto_script: false });
  core.Projects.setContextKey(p.id, 'asset_mode', 'gap-list');
  core.Projects.setContextKey(p.id, 'asset_root', path.join(tmp, 'empty-source'));
  return p.id;
}
function put(pid, rel, bytes = 'test') {
  const f = path.join(core.projectDir(pid), rel);
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, bytes); return rel;
}
async function save(pid, items) {
  return JSON.parse(await am.runAssetAnalyzeExtraTool({ projectId: pid, jobId: 'isolated-test' }, 'save_gap_list', { items }));
}
async function slots(pid) {
  return JSON.parse(await am.runAssetAnalyzeExtraTool({ projectId: pid, jobId: 'isolated-test' }, 'create_asset_slots', {}));
}

test('原生无人物板角色建槽，仍缺音色；童声就绪后可出片，成年音色不被借用或覆盖', async () => {
  const pid = project();
  const adult = core.Assets.create(pid, { category: 'character', name: '江澈', voice_desc: '成年男声' });
  core.Assets.update(adult.id, { voice_ref: put(pid, 'assets/voice/adult.wav'), source: 'uploaded' });
  const before = core.Assets.get(adult.id);
  await save(pid, [row('童年江澈', { reason: '回忆只建立独立童声音色槽，外观由既有年龄变体负责', voice_desc: '七岁男童，清亮稚嫩的童声' })]);
  await slots(pid);
  const child = core.Assets.list(pid, 'character').find((a) => a.name === '童年江澈');
  assert.ok(child);
  assert.equal(child.image_path, ''); assert.equal(child.voice_ref, '');
  assert.match(child.voice_desc, /男童/);
  const stages = await import('../lib/agent/stages.js');
  core.Projects.setContextKey(pid, 'asset_mode', 'auto');
  const stageTodo = stages.pendingByStage(pid, '', { assetIds: [child.id] });
  assert.equal(stageTodo.image.todo, 0); assert.equal(stageTodo.llm.assetTodo, 0);
  assert.equal(stageTodo.tts.todo, 1, '免图角色仍需原生音色阶段');
  core.Projects.setContextKey(pid, 'asset_mode', 'gap-list');
  assert.equal(core.Assets.get(adult.id).voice_ref, before.voice_ref);
  assert.equal(core.Assets.get(adult.id).source, before.source);
  const scene = core.Assets.create(pid, { category: 'scene', name: '老家院子' });
  core.Assets.update(scene.id, { status: 'done', image_path: put(pid, 'assets/scenes/yard.png') });
  core.Chapters.create(pid, { title: '第24章', script: '【第1场｜日｜老家院子】\n童年江澈：爷爷，我来了。' });
  const shot = core.Shots.create(pid, { chapter: '第24章', idx: 1,
    character_ids: [child.id], scene_ids: [scene.id], dialogue: '童年江澈：爷爷，我来了。' });
  let check = ac.checkChapterAssets(pid, '第24章');
  assert.ok(check.missing.some((x) => x.type === 'voice' && x.name === '童年江澈' && x.voice_policy === 'ic_generate'));
  assert.ok(!check.missing.some((x) => x.type === 'character'));
  assert.equal(check.ok.find((x) => x.asset_id === child.id).image_requirement, 'none');
  assert.deepEqual(check.voice_plan.map((x) => x.asset_id), [child.id]);
  core.Assets.update(child.id, { voice_ref: put(pid, 'assets/voice/child.wav') });
  check = ac.checkChapterAssets(pid, '第24章');
  assert.equal(check.state, 'complete');
  assert.deepEqual(render.pendingShotAssets({ projectId: pid }, shot, new Map(core.Assets.list(pid).map((x) => [x.id, x]))), []);
  const refs = await core.assembleShotReferences({ cfg: {}, project: core.Projects.get(pid), shot,
    assets: core.Assets.list(pid), upload: false });
  assert.ok(refs.references.some((r) => r.type === 'audio' && r.label.includes('童年江澈')));
  assert.ok(!refs.references.some((r) => r.type === 'image' && r.label.includes('童年江澈')));
  assert.ok(!refs.references.some((r) => /adult/.test(r.filename || '')));
  assert.equal(core.Assets.get(adult.id).voice_ref, before.voice_ref);
  const voiceBefore = core.Assets.get(child.id);
  await save(pid, [row('童年江澈', { voice_desc: '这次分析另写的声音说明' })]);
  await slots(pid);
  assert.equal(core.Assets.list(pid, 'character').length, 2, '重跑复用原人物 ID');
  assert.equal(core.Assets.get(child.id).voice_ref, voiceBefore.voice_ref);
  assert.equal(core.Assets.get(child.id).voice_desc, voiceBefore.voice_desc);
});

test('本轮不出图不等于免图；场景、变体和基础形象引用不能冒充无人物板角色', async () => {
  const pid = project();
  const actor = core.Assets.create(pid, { category: 'character', name: '必须有形象的主角' });
  await save(pid, [{ kind: 'character', name: actor.name, asset_id: actor.id, need_image: false, reason: '复用已有图' }]);
  assert.equal(ac.imageState(pid, actor), 'no_image');
  assert.deepEqual(render.pendingShotAssets({ projectId: pid }, { character_ids: [actor.id] }, new Map([[actor.id, actor]])), [actor.name + '·角色']);
  await save(pid, [{ kind: 'character', name: '暂不制作的新人物', need_image: false, reason: '本轮不出图' }]);
  await slots(pid);
  assert.equal(core.Assets.list(pid).length, 1, '普通 false 行仍不新建槽');
  for (const invalid of [row('场景不能免图', { kind: 'scene' }), row('主角·年龄变体'), row('无理由', { reason: '' }),
    row('依赖其他基础图', { base_ref: { asset_id: actor.id } }), row('同时要求出图', { need_image: true })]) {
    await assert.rejects(save(pid, [invalid]), /image_requirement:none/);
  }
});

test('撤回免图口径或作废原行后，检查与渲染依赖同步恢复，缺场景仍拦截', async () => {
  const pid = project();
  await save(pid, [row('客服')]); await slots(pid);
  const actor = core.Assets.list(pid, 'character')[0];
  const scene = core.Assets.create(pid, { category: 'scene', name: '缺图场景' });
  const byId = () => new Map(core.Assets.list(pid).map((a) => [a.id, a]));
  const shot = { character_ids: [actor.id], scene_ids: [scene.id] };
  assert.deepEqual(render.pendingShotAssets({ projectId: pid }, shot, byId()), ['缺图场景·场景']);
  await save(pid, [row('客服', { image_requirement: 'required', reason: '改为正面出镜，必须固定形象' })]);
  assert.equal(ac.imageState(pid, actor), 'no_image');
  assert.equal(render.pendingShotAssets({ projectId: pid }, shot, byId()).length, 2);
  await save(pid, [row('客服')]);
  gaps.mergeGapList(pid, { voids: [{ name: '客服', kind: 'character', reason: '口径作废' }] });
  assert.equal(ac.imageState(pid, actor), 'no_image');
  assert.equal(render.pendingShotAssets({ projectId: pid }, shot, byId()).length, 2);
});

test('大型缺图单可精确读完整目标行或分页，筛选不改源文件', async () => {
  const pid = project();
  const items = Array.from({ length: 120 }, (_, i) => ({ kind: 'prop', name: '道具' + i,
    asset_id: 'asset-' + i, requirement: '完整要求'.repeat(200) + '结尾' + i }));
  await save(pid, items);
  const f = path.join(core.projectDir(pid), 'asset_gaps/gaps.json');
  const before = fs.readFileSync(f, 'utf8');
  const read = async (args) => JSON.parse(await am.runAssetAnalyzeExtraTool({ projectId: pid }, 'get_gap_list', args));
  const target = await read({ asset_ids: ['asset-119'] });
  assert.equal(target.items.length, 1); assert.equal(target.items[0].requirement, items[119].requirement);
  const byName = await read({ names: ['道具118'], kind: 'prop' });
  assert.equal(byName.items[0].name, '道具118');
  const first = await read({ limit: 40 }); const second = await read({ offset: first.next_offset, limit: 40 });
  assert.equal(first.total, 120); assert.equal(first.returned, 40); assert.equal(first.next_offset, 40);
  assert.equal(second.items[0].name, '道具40');
  const last = await read({ offset: 80, limit: 40 }); assert.equal(last.next_offset, null);
  assert.deepEqual((await read({ names: ['不存在'] })).items, []);
  assert.equal(fs.readFileSync(f, 'utf8'), before);
});
