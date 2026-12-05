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
