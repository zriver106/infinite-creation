// 复制项目做测试副本（总导 12-04）：临时数据目录，不碰真库。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-copy-'));
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = cfgPath;

test('复制项目：资产换新 id、父子关系照映射、章节和剧本、文件里的 id 改写、交付关掉；原项目不动', async () => {
  const core = await import('../lib/core/index.js');
  const { copyProjectForTest } = await import('../lib/core/project-copy.js');
  const p = core.Projects.create({ name: '原项目', chapters: [{ title: '第1章', novel: '原著一', script: '剧本一' }, { title: '第2章', novel: '原著二', script: '剧本二' }] });
  core.Projects.update(p.id, { context: { delivery_enabled: true, delivery_dir: 'D:/交付' } });
  const ch = core.Assets.create(p.id, { category: 'character', name: '江澈' });
  const co = core.Assets.create(p.id, { category: 'costume', name: '江澈·T恤', parent_id: ch.id });
  core.Assets.update(co.id, { image_path: 'assets/a.png', params: { character_id: ch.id } });
  const dir = core.projectDir(p.id);
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true }); fs.writeFileSync(path.join(dir, 'assets', 'a.png'), 'x');
  fs.mkdirSync(path.join(dir, 'scene_master', 'L01', 'mv'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scene_master', 'L01.json'), JSON.stringify({ asset_ids: [ch.id] }));
  fs.writeFileSync(path.join(dir, 'scene_master', 'L01', 'mv', 'big.png'), 'x');
  const r = copyProjectForTest(p.id, { name: '副本', chapters: ['第1章'] });
  assert.equal(r.chapters, 1); assert.equal(r.assets, 2);
  const na = core.Assets.list(r.project_id);
  const nch = na.find((a) => a.name === '江澈'); const nco = na.find((a) => a.name === '江澈·T恤');
  assert.notEqual(nch.id, ch.id); assert.equal(nco.parent_id, nch.id); assert.equal(nco.params.character_id, nch.id); assert.equal(nco.image_path, 'assets/a.png');
  const nd = core.projectDir(r.project_id);
  assert.ok(fs.existsSync(path.join(nd, 'assets', 'a.png')));
  assert.ok(!fs.existsSync(path.join(nd, 'scene_master', 'L01', 'mv')), '多视角出图不复制');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(nd, 'scene_master', 'L01.json'), 'utf8')).asset_ids, [nch.id]);
  const np = core.Projects.get(r.project_id);
  assert.equal(np.context.delivery_enabled, false); assert.equal(np.context.delivery_dir, '');
  assert.deepEqual(core.Chapters.list(r.project_id).map((c) => [c.title, c.script]), [['第1章', '剧本一']]);
  assert.equal(core.Projects.get(p.id).context.delivery_dir, 'D:/交付', '原项目不动');
  assert.equal(core.Assets.list(p.id).length, 2);
});

test('复制项目：指定的章节一个都没对上就报错，不建空章', async () => {
  const core = await import('../lib/core/index.js');
  const { copyProjectForTest } = await import('../lib/core/project-copy.js');
  const p = core.Projects.create({ name: '原2', chapters: [{ title: '第1章', novel: 'x' }] });
  const before = core.Projects.list().length;
  assert.throws(() => copyProjectForTest(p.id, { name: 'y', chapters: ['???'] }), /一个都没找到/);
  assert.equal(core.Projects.list().length, before, '没有建出新项目');
});

test('liveAssets：作废镜的机位场景图不算；归档、〔作废〕的不算', async () => {
  const core = await import('../lib/core/index.js');
  const { liveAssets } = await import('../lib/core/asset-archive.js');
  const p = core.Projects.create({ name: 'live', chapters: [{ title: '第1章', novel: 'x' }] });
  const s1 = core.Shots.create(p.id, { chapter: '第1章', idx: 1, visual: 'v' });
  const s2 = core.Shots.create(p.id, { chapter: '第1章', idx: 2, visual: 'v' });
  core.Shots.retire(s1.id, { reason: 't' });
  const mk = (name, params) => { const a = core.Assets.create(p.id, { category: 'scene', name }); core.Assets.update(a.id, { params }); return a; };
  mk('厅·第1章第1镜机位场景图', { kind: 'shot_scene', shot_id: s1.id });
  const keep = mk('厅·第1章第1镜机位场景图', { kind: 'shot_scene', shot_id: s2.id });
  const old = core.Assets.create(p.id, { category: 'character', name: '江澈〔作废·同名重复〕' });
  const arch = core.Assets.create(p.id, { category: 'character', name: '许曼宁' });
  core.Projects.update(p.id, { context: { archived_asset_ids: [arch.id] } });
  const ids = liveAssets(p.id).map((a) => a.id);
  assert.deepEqual(ids, [keep.id]);
  assert.ok(!ids.includes(old.id));
});

test('资产增量同步：新增的建、改过的覆盖、文件跟着复制、重复同步不出第二份、不碰章节；老副本没有映射按名字认', async () => {
  const core = await import('../lib/core/index.js');
  const { copyProjectForTest } = await import('../lib/core/project-copy.js');
  const { syncAssetsFrom } = await import('../lib/core/asset-sync.js');
  const src = core.Projects.create({ name: '源', chapters: [{ title: '第1章', novel: 'n' }] });
  const ch = core.Assets.create(src.id, { category: 'character', name: '江澈' });
  const r = copyProjectForTest(src.id, { name: '副本', withScripts: false });
  await new Promise((ok) => setTimeout(ok, 5));
  // 源里后补：新人物＋她的服装（带图），改江澈描述
  const nw = core.Assets.create(src.id, { category: 'character', name: '店员' });
  const co = core.Assets.create(src.id, { category: 'costume', name: '店员·制服', parent_id: nw.id });
  fs.mkdirSync(path.join(core.projectDir(src.id), 'assets', 'costumes'), { recursive: true });
  fs.writeFileSync(path.join(core.projectDir(src.id), 'assets', 'costumes', 'c.png'), 'png');
  core.Assets.update(co.id, { image_path: 'assets/costumes/c.png', params: { character_id: nw.id } });
  core.Assets.update(ch.id, { description: '新描述' });
  const dry = syncAssetsFrom(r.project_id, { source: src.id, dryRun: true });
  assert.equal(dry.create, 2); assert.equal(dry.update, 1);
  assert.equal(core.Assets.list(r.project_id).length, 1, 'dry 不写');
  const done = syncAssetsFrom(r.project_id, { source: src.id });
  const ta = core.Assets.list(r.project_id);
  const tn = ta.find((a) => a.name === '店员'); const tc = ta.find((a) => a.name === '店员·制服');
  assert.equal(tc.parent_id, tn.id); assert.equal(tc.params.character_id, tn.id);
  assert.ok(fs.existsSync(path.join(core.projectDir(r.project_id), 'assets', 'costumes', 'c.png')));
  assert.equal(ta.find((a) => a.name === '江澈').description, '新描述');
  const again = syncAssetsFrom(r.project_id, { source: src.id });
  assert.equal(again.created, 0); assert.equal(core.Assets.list(r.project_id).length, 3, '重复同步不出第二份');
  assert.equal(core.Chapters.list(r.project_id).length, 1);
  // 老副本：清掉映射后按名字认，不重复建
  core.Projects.setContextKey(r.project_id, 'asset_sync', null);
  const old = syncAssetsFrom(r.project_id, { source: src.id, dryRun: true, since: Date.now() + 1000 });
  assert.equal(old.matched_by_name, 3); assert.equal(old.create, 0);
});

test('resolveBaseRef：以「X」为底、照 X 版优先于登记的 base_ref；base_ref 缺 project_id 当本项目', async () => {
  const core = await import('../lib/core/index.js');
  const { resolveBaseRef } = await import('../lib/core/asset-image-work.js');
  const p = core.Projects.create({ name: 'base', chapters: [{ title: '第1章', novel: 'x' }] });
  const car = core.Assets.create(p.id, { category: 'prop', name: '白色奥迪A6' });
  const red = core.Assets.create(p.id, { category: 'prop', name: '白色奥迪A6·车头挂红带' });
  assert.equal(resolveBaseRef(p.id, { asset_id: red.id, requirement: '以审过的「白色奥迪A6」为底，只加红带' }).asset_id, car.id);
  const sys = core.Assets.create(p.id, { category: 'character', name: '系统' });
  const a = core.Assets.create(p.id, { category: 'costume', name: '系统·光幕A版·面板', parent_id: sys.id });
  const e = core.Assets.create(p.id, { category: 'costume', name: '系统·光幕E版·冷却', parent_id: sys.id });
  const r = resolveBaseRef(p.id, { asset_id: e.id, requirement: 'UI 母版，外观照 A 版', base_ref: { asset_id: sys.id, role: 'face' } });
  assert.equal(r.asset_id, a.id); assert.equal(r.project_id, p.id);
  const r2 = resolveBaseRef(p.id, { asset_id: e.id, requirement: '', base_ref: { asset_id: sys.id } });
  assert.equal(r2.project_id, p.id, '缺 project_id 补成本项目');
});

test('baseReady：底图是本项目资产、还没出图 → 先不派；有图或没有底图 → 可以派', async () => {
  const core = await import('../lib/core/index.js');
  const { baseReady } = await import('../lib/core/asset-image-work.js');
  const p = core.Projects.create({ name: 'bw', chapters: [{ title: '第1章', novel: 'x' }] });
  const ch = core.Assets.create(p.id, { category: 'character', name: '青年' });
  const co = core.Assets.create(p.id, { category: 'costume', name: '青年·4S店', parent_id: ch.id });
  const row = { asset_id: co.id, requirement: '', base_ref: { asset_id: ch.id, role: 'face' } };
  assert.equal(baseReady(p.id, row), false);
  core.Assets.update(ch.id, { image_path: 'assets/characters/q.png' });
  assert.equal(baseReady(p.id, row), true);
  assert.equal(baseReady(p.id, { asset_id: co.id, requirement: '' }), true);
});

test('资产同步：源里归档、〔作废〕的不建；已同步的后来归档了，副本里一并归档', async () => {
  const core = await import('../lib/core/index.js');
  const { copyProjectForTest } = await import('../lib/core/project-copy.js');
  const { syncAssetsFrom } = await import('../lib/core/asset-sync.js');
  const src = core.Projects.create({ name: '源2', chapters: [{ title: '第1章', novel: 'n' }] });
  const keep = core.Assets.create(src.id, { category: 'character', name: '甲' });
  const r = copyProjectForTest(src.id, { name: '副本2', withScripts: false });
  core.Assets.create(src.id, { category: 'character', name: '甲〔作废·同名重复〕' });
  core.Projects.setContextKey(src.id, 'archived_asset_ids', [keep.id]);
  const dry = syncAssetsFrom(r.project_id, { source: src.id, dryRun: true });
  assert.equal(dry.create, 0); assert.equal(dry.skipped_archived, 2); assert.equal(dry.archive_in_target, 1);
  syncAssetsFrom(r.project_id, { source: src.id });
  const tgtKeep = core.Assets.list(r.project_id).find((a) => a.name === '甲');
  assert.ok((core.Projects.get(r.project_id).context.archived_asset_ids || []).includes(tgtKeep.id));
});
