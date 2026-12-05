// 场景多视角（手册 13 号第六、八节；总导 11-28）：机位表、空间说明段、过审记录与绑定硬检查、审图结论、出图修图循环（GPU / LLM 用替身）。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-scenemv-'));
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');

let SM; let AG;
before(async () => {
  SM = await import('../lib/core/scene-mv.js');
  AG = await import('../lib/agent/scene-mv.js');
});

// 宴会厅式母本：西墙落地窗，南墙宾客门，东墙传菜门；两张桌
const M = {
  scene_id: 'X-厅', name: '测试宴会厅', room: { x0: 0, y0: 0, x1: 20, y1: 16, h: 4.2 },
  finish: { 档次: '五星级', 主材: '地毯、硬包墙', '桌面·开席': '满桌热菜', source: '推定' },
  openings: [{ id: 'M1', name: '宾客门', side: 'south', kind: 'door', from: 6, to: 8 }, { id: 'M2', name: '传菜门', side: 'east', kind: 'door', from: 13, to: 14 }, { id: 'W1', name: '西墙落地窗', side: 'west', kind: 'window', from: 2, to: 14 }],
  zones: [{ id: '进门空地', name: '进门空地', x0: 5, y0: 0, x1: 14, y1: 4.7 }],
  items: [{ id: 'F01', name: 'T1 主桌', center: [10, 12.6] }, { id: 'F07', name: 'T7 门边桌（南排西）', center: [3.5, 3] }, { id: 'C1', name: '椅 T1-S1', center: [10, 14] }, { id: 'F09', name: 'T1 主桌·桌面（直径 2.4）（圆面近似）', center: [10, 12.6] }],
};

test('四角总览：四个角、朝房间中心、俯拍、不高过吊顶', () => {
  const cams = SM.overviewCams(M);
  assert.deepEqual(cams.map((c) => c.id), ['O1', 'O2', 'O3', 'O4']);
  for (const c of cams) { assert.ok(c.pitch <= -18 && c.pitch >= -40); assert.ok(c.eye <= M.room.h - 0.3); assert.equal(c.lens_mm, 18); }
  assert.ok(cams[0].yaw > 0 && cams[0].yaw < 90);   // 西南角望东北
});

test('物件名：去编号、去括号、部件和单椅不列', () => {
  assert.equal(SM.cleanName('T1 主桌'), '主桌');
  assert.equal(SM.cleanName('T7 门边桌（南排西）'), '门边桌');
  assert.equal(SM.cleanName('T4 中排西'), '中排西桌');
  assert.equal(SM.cleanName('椅 T1-S1'), '');
  assert.equal(SM.cleanName('T1 主桌·桌面（直径 2.4）（圆面近似）'), '');
});

test('空间说明段：方位字、左右背景、镜头背后的墙不出现；不写坐标数字和编号', () => {
  const cam = { pos: [7, 1.5], eye: 1.6, yaw: 0, pitch: -12, lens_mm: 28 };
  const r = SM.spaceParagraph(M, cam, { refs: { overview: '__MINIMAX_H3_REF_3__', shot: '__MINIMAX_H3_REF_4__' }, people: [{ role: '甲', x: 4, y: 3.5, yaw: 45 }, { role: 'bg', x: 1, y: 1, yaw: 0 }] });
  assert.match(r.zh, /参考图 __MINIMAX_H3_REF_3__ 是测试宴会厅的多视角总图，只用来确定空间布局/);
  assert.match(r.zh, /镜头位于房间南侧的进门空地，朝向北/);
  assert.match(r.zh, /画面左侧是西墙（西墙落地窗）/);
  assert.match(r.zh, /镜头背后是.*南墙（实墙，只有宾客门）.*画面中不出现/);
  assert.match(r.zh, /甲在门边桌旁/);
  assert.doesNotMatch(r.zh, /bg/);
  const noRefs = r.zh.replace(/__MINIMAX_H3_REF_\d+__/g, '');
  assert.doesNotMatch(noRefs, /\d|T\d|P\d/);
  assert.match(r.en, /Behind the camera is .*south wall/);
});

test('高度俯仰的说法：没写平视就不说平视', () => {
  assert.equal(SM.heightWords({ pitch: 0, eye: 1.6 }).zh, '约人眼高度');
  assert.equal(SM.heightWords({ pitch: 0, eye: 1.6 }, 'eye').zh, '平视');
  assert.equal(SM.heightWords({ pitch: -30, eye: 2.6 }).zh, '高机位俯拍');
  assert.equal(SM.heightWords({ pitch: 12, eye: 0.8 }).zh, '低机位仰拍');
});

test('美术提示词：材质来自母本 finish，随剧情变的桌面摆设不写；补窗修正保留窗墙', () => {
  const p = SM.artPrompt(M, { walls: 'W' });
  assert.match(p, /五星级/); assert.doesNotMatch(p, /满桌热菜/); assert.doesNotMatch(p, /推定/);
  const fix = SM.wallFixPrompt(M, { pos: [10, 2], yaw: 0, lens_mm: 18 });
  assert.match(fix, /Keep the windows on the west wall/);
  assert.match(fix, /north/);
});

test('过审记录：文件在、大小对得上才算；绑定硬检查拦没过审的和别的镜的', () => {
  const pid = 'p-mv';
  const dir = SM.mvDir(pid, 'X-厅'); fs.mkdirSync(path.join(dir, '定稿'), { recursive: true });
  fs.writeFileSync(path.join(dir, '总图.png'), 'x'.repeat(100));
  fs.writeFileSync(path.join(dir, '定稿', 'S_aaaaaaaa.png'), 'y'.repeat(50));
  assert.equal(SM.mvOverviewFor(pid, 'X-厅'), null);
  SM.saveAccepted(pid, 'X-厅', { overview: { file: SM.mvRel('X-厅', '总图.png'), size: 100 }, shots: { 'aaaaaaaa-1': { file: SM.mvRel('X-厅', '定稿', 'S_aaaaaaaa.png'), size: 50 } }, failed: {} });
  assert.ok(SM.mvOverviewFor(pid, 'X-厅'));
  assert.ok(SM.mvShotImageFor(pid, 'X-厅', 'aaaaaaaa-1'));
  const assets = { ov: { name: '总图', params: { kind: SM.MV_KIND.overview, scene_id: 'X-厅' } }, sh: { name: '镜图', params: { kind: SM.MV_KIND.shot, scene_id: 'X-厅', shot_id: 'aaaaaaaa-1' } }, other: { name: '普通场景', params: {} } };
  const get = (id) => assets[id];
  assert.deepEqual(SM.mvBindingErrors(pid, 'aaaaaaaa-1', ['ov', 'sh', 'other'], get), []);
  assert.equal(SM.mvBindingErrors(pid, 'bbbb', ['sh'], get).length, 1);
  fs.writeFileSync(path.join(dir, '总图.png'), 'changed');   // 图被换过
  assert.equal(SM.mvBindingErrors(pid, 'aaaaaaaa-1', ['ov'], get).length, 1);
});

test('审图结论规整：缺项算不过，以各项为准', () => {
  const r = AG.normalizeMvReview({ verdict: 'pass', items: [{ key: 'framing', ok: true }, { key: 'structure', ok: true }, { key: 'openings', ok: false, note: '北墙多了窗' }] });
  assert.equal(r.verdict, 'fail');
  assert.ok(r.failed.includes('openings') && r.failed.includes('clean'));
});

test('出图修图循环：只有门窗不过 → 二次编辑抹窗；取景不过 → 降噪重画；都过就停', async () => {
  const calls = [];
  const h3Edit = async (cfg, inAbs, outAbs, prompt, opt) => { calls.push({ out: path.basename(outAbs), denoise: opt.denoise || 1, wallfix: /must not exist/.test(prompt) }); fs.writeFileSync(outAbs, 'img'); return outAbs; };
  const seq = [['openings'], []];
  const review = async () => { const f = seq.shift(); return { verdict: f.length ? 'fail' : 'pass', failed: f, items: f.map((k) => ({ key: k, ok: false, note: '' })) }; };
  const out = path.join(tmp, 'art'); fs.mkdirSync(out, { recursive: true });
  const cam = { pos: [10, 2], yaw: 0, lens_mm: 18, pitch: -20, eye: 2.6 };
  const r = await AG.artOne({ cfg: {} }, M, cam, path.join(tmp, 'w.png'), path.join(out, 'O1'), { h3Edit, review });
  assert.equal(r.ok, true);
  assert.deepEqual(calls.map((c) => c.wallfix), [false, true]);
  const seq2 = [['framing'], []]; calls.length = 0;
  const r2 = await AG.artOne({ cfg: {} }, M, cam, path.join(tmp, 'w.png'), path.join(out, 'S1'), { h3Edit, review: async () => { const f = seq2.shift(); return { verdict: f.length ? 'fail' : 'pass', failed: f, items: [] }; } });
  assert.equal(r2.ok, true);
  assert.equal(calls[1].denoise, 0.8);
  const r3 = await AG.artOne({ cfg: {} }, M, cam, path.join(tmp, 'w.png'), path.join(out, 'S2'), { h3Edit, review: async () => ({ verdict: 'fail', failed: ['structure'], items: [] }) });
  assert.equal(r3.ok, false); assert.equal(r3.tries.length, 4);
});

test('空间段不在提示词里：系统补到 detailed_description 开头（不拦截）；已经在就不动', () => {
  const core = '__MINIMAX_H3_REF_3__ is the multi-view overview sheet of this location: x. The camera stands in the south side.';
  const p = 'subject_definitions:\nA\n\ndetailed_description:\nBody text.';
  const r = SM.ensureSpaceParagraph(p, core);
  assert.equal(r.added, true);
  assert.match(r.text, /detailed_description:\n__MINIMAX_H3_REF_3__ is the multi-view[\s\S]*\nBody text\./);
  const r2 = SM.ensureSpaceParagraph(r.text, core);
  assert.equal(r2.added, false); assert.equal(r2.text, r.text);
});

test('规则书条件 scene_mv：本镜地点有过审总图才算（F6 按需加载）', async () => {
  const RB = await import('../lib/core/rule-book.js');
  const shot = { project_id: 'p-none', scene_ids: [], character_ids: [], camera_rig: JSON.stringify({ scene_id: 'X-厅', first: { pos: [1, 1], yaw: 0 } }) };
  assert.equal(RB.shotConditions(shot, {}).has('scene_mv'), false);
  assert.equal(RB.shotConditions(shot, {}, { sceneMv: true }).has('scene_mv'), true);
  // p-mv 在上面那条测试里登记过总图（大小被改过 → 不算过审）
  const pid = 'p-mv2'; const dir = SM.mvDir(pid, 'X-厅'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '总图.png'), 'z'.repeat(10));
  SM.saveAccepted(pid, 'X-厅', { overview: { file: SM.mvRel('X-厅', '总图.png'), size: 10 }, shots: {}, failed: {} });
  assert.equal(RB.shotConditions({ ...shot, project_id: pid }, {}).has('scene_mv'), true);
  assert.equal(SM.mvSceneOfShot(pid, { ...shot, project_id: pid }), 'X-厅');
});

test('四角总览避开内墙：外框角落在高大实体里时，取可走区域里离角最近、能看到中心的点', () => {
  const L = { ...M, room: { x0: 0, y0: 0, x1: 32, y1: 28, h: 9 }, items: [{ id: 'SW', name: '楼体西', box: [0, 22.2, 0, 11.8, 28, 9] }, { id: 'SE', name: '楼体东', box: [20.2, 22.2, 0, 32, 28, 9] }, { id: 'NW', name: '北墙西段', box: [0, 22, 0, 12, 22.2, 9] }] };
  const cams = SM.overviewCams(L);
  const o4 = cams.find((c) => c.id === 'O4');
  assert.ok(o4.pos[1] < 22, '西北角机位应落在北墙内侧，实际 ' + o4.pos);
  assert.ok(o4.yaw > 90 && o4.yaw < 180);
});

test('镜头前方被挡：贴着工位隔断的低机位判被挡，正常机位不算', async () => {
  const CR = await import('../lib/core/camera-rig.js');
  const W = { room: { x0: 0, y0: 0, x1: 12, y1: 10, h: 2.8 }, workstations: { desk: { w: 1.4, d: 0.7, h: 0.75, partition_h: 1.15 }, rows: [{ id: 'R3', y: 5.05 }], cols: [{ id: 'E1', x: 6 }] }, items: [] };
  assert.ok(CR.nearBlockRatio(W, { pos: [4.8, 3.9], eye: 0.55, yaw: 24, lens_mm: 70 }) > CR.NEAR_BLOCK_MAX);
  assert.equal(CR.nearBlockRatio(W, { pos: [4.8, 8], eye: 1.3, yaw: 180, lens_mm: 28 }), 0);
});

test('多视角资产绑进 scene_ids 时也认得出母本（IC 自动绑定会绑总图）', async () => {
  const core = await import('../lib/core/index.js');
  const SMs = await import('../lib/core/scene-master.js');
  const pid = core.Projects.create({ name: 'mv-bind' }).id;
  const dir = SMs.sceneMasterDir(pid); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'X-厅.json'), JSON.stringify({ ...M, asset_ids: [] }));
  const a = core.Assets.create(pid, { category: 'scene', name: '测试宴会厅·多视角总图' });
  core.Assets.update(a.id, { params: { kind: SM.MV_KIND.overview, scene_id: 'X-厅' } });
  assert.equal((SMs.sceneMasterForAsset(pid, a.id) || {}).scene_id, 'X-厅');
});

test('空间段被写手译成英文（中文名换成英文）也算带了，不再补第二份', () => {
  const core = '__MINIMAX_H3_REF_2__ is the multi-view overview sheet of this location: x. On the left of the frame: 门边桌.';
  const p = 'detailed_description:\n__MINIMAX_H3_REF_2__ is the multi-view overview sheet of this location: x. On the left of the frame: the door-side table.\nBody.';
  const r = SM.ensureSpaceParagraph(p, core);
  assert.equal(r.added, false); assert.equal(r.text, p);
});

test('空间段规范化后包含（空白、标点不同）也算带了', () => {
  const core = '__MINIMAX_H3_REF_9__ is the overview: a, b.  On the left: x.';
  const r = SM.ensureSpaceParagraph('detailed_description:\n__MINIMAX_H3_REF_9__ is the overview a b On the left x\nBody', core);
  assert.equal(r.added, false);
});

test('有过审总图的地点：阶段变体、_MV 由总图接管（自动绑定换成总图、缺件单不列），总图本身不算', async () => {
  const core = await import('../lib/core/index.js');
  const SMs = await import('../lib/core/scene-master.js');
  const pid = core.Projects.create({ name: 'mv-variant' }).id;
  const base = core.Assets.create(pid, { category: 'scene', name: '厅·空场' });
  const variant = core.Assets.create(pid, { category: 'scene', name: '厅·傍晚零星住客' });
  const dir = SMs.sceneMasterDir(pid); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'X-厅.json'), JSON.stringify({ ...M, asset_ids: [base.id, variant.id] }));
  const ov = core.Assets.create(pid, { category: 'scene', name: '厅·多视角总图' });
  core.Assets.update(ov.id, { params: { kind: SM.MV_KIND.overview, scene_id: 'X-厅' } });
  const all = () => core.Assets.list(pid); const get = (x) => core.Assets.get(x);
  assert.equal(SM.mvOverviewAssetFor(pid, variant.id, { getAsset: get, listAssets: all }), '', '总图没过审前不接管');
  fs.mkdirSync(SM.mvDir(pid, 'X-厅'), { recursive: true }); fs.writeFileSync(path.join(SM.mvDir(pid, 'X-厅'), '总图.png'), 'q'.repeat(20));
  SM.saveAccepted(pid, 'X-厅', { overview: { file: SM.mvRel('X-厅', '总图.png'), size: 20 }, shots: {}, failed: {} });
  assert.equal(SM.mvOverviewAssetFor(pid, variant.id, { getAsset: get, listAssets: all }), ov.id);
  assert.equal(SM.mvOverviewAssetFor(pid, ov.id, { getAsset: get, listAssets: all }), '');
});

test('人物相对镜头的朝向写进空间段；提示词朝向和它不一致能比出来（只用来记 WARN）', () => {
  const cam = { pos: [0, 0], yaw: 0, lens_mm: 28 };
  assert.equal(SM.personFacing(cam, { x: 0, y: 3, yaw: 180 }).kind, 'front');
  assert.equal(SM.personFacing(cam, { x: 0, y: 3, yaw: 0 }).kind, 'back');
  assert.match(SM.personFacing(cam, { x: 1, y: 3, yaw: 90 }).zh, /侧身，脸朝画面右/);
  const r = SM.spaceParagraph(M, { pos: [7, 1.5], eye: 1.6, yaw: 0, pitch: -12, lens_mm: 28 }, { refs: { overview: 'R1' }, people: [{ role: '甲', x: 7, y: 4, yaw: 0 }] });
  assert.match(r.zh, /甲.*背对镜头，在画面中间/);
  assert.equal(r.facings[0].kind, 'back');
  assert.equal(SM.facingMismatches('Jia sits, his face three-quarter to the camera.', r.facings, { 甲: ['Jia'] }).length, 1);
  assert.equal(SM.facingMismatches('Jia sits with his back to the camera.', r.facings, { 甲: ['Jia'] }).length, 0);
});

test('站位验收：送出片要验收过；退回的记意见', () => {
  const pid = 'p-site'; const dir = SM.mvDir(pid, 'X-厅'); fs.mkdirSync(path.join(dir, '定稿'), { recursive: true });
  fs.writeFileSync(path.join(dir, '总图.png'), 'o'.repeat(30)); fs.writeFileSync(path.join(dir, '定稿', 'S_a.png'), 's'.repeat(40));
  SM.saveAccepted(pid, 'X-厅', { overview: { file: SM.mvRel('X-厅', '总图.png'), size: 30, site_ok: false }, shots: { a1: { file: SM.mvRel('X-厅', '定稿', 'S_a.png'), size: 40, site_ok: false } }, failed: {} });
  assert.ok(SM.mvOverviewFor(pid, 'X-厅'), '过审了，绑定 / 规则条件照认');
  assert.equal(SM.mvOverviewFor(pid, 'X-厅', { site: true }), null, '没验收不送出片');
  const r = SM.setSiteCheck(pid, 'X-厅', [{ id: 'overview', ok: true }, { id: 'a1', ok: false, note: '牡丹墙没画' }]);
  assert.deepEqual(r.passed, ['overview']); assert.equal(r.rejected[0].note, '牡丹墙没画');
  assert.ok(SM.mvOverviewFor(pid, 'X-厅', { site: true }));
  assert.equal(SM.mvShotImageFor(pid, 'X-厅', 'a1', { site: true }), null);
});

test('美术提示词：画面里的标志陈设照母本说明写、桌数按座位分组算', () => {
  const M2 = { ...M, items: [...M.items, { id: 'F09', name: '牡丹背景墙', detail: '整幅牡丹工笔画，胡桃木框' }, { id: 'F09a', name: '牡丹背景墙（宽 6）', box: [7, 15.8, 0.6, 13, 16, 3] }], seats: [{ id: 'T1-S1', table: 'T1', at: [10, 14], yaw: 180 }, { id: 'T7-S1', table: 'T7', at: [3, 3], yaw: 0 }] };
  assert.match(SM.featureNote(M2, { pos: [10, 6], yaw: 0, lens_mm: 28 }), /牡丹背景墙（整幅牡丹工笔画，胡桃木框） straight ahead/);
  assert.equal(SM.featureNote(M2, { pos: [10, 6], yaw: 180, lens_mm: 28 }), '');
  assert.match(SM.countHint(M2), /tables: exactly 2 in the whole room/);
});

test('单镜空场图兜底：几次都没过时取毛病最少、取景没错的一张，标 fallback', async () => {
  const h3Edit = async (cfg, i, o) => { fs.writeFileSync(o, 'x'); return o; };
  const seq = [['structure', 'openings'], ['openings'], ['framing'], ['structure', 'material']];
  const r = await AG.artOne({ cfg: {} }, M, { pos: [10, 2], yaw: 0, lens_mm: 18, pitch: -20, eye: 2.6 }, path.join(tmp, 'w.png'), path.join(tmp, 'art', 'FB'), { h3Edit, review: async () => { const f = seq.shift() || ['structure']; return { verdict: 'fail', failed: f, items: [] }; } }, '', { maxTries: 4, fallback: true });
  assert.equal(r.ok, true); assert.equal(r.fallback, true);
  assert.match(path.basename(r.file), /wallfix|s11/);
});

test('ControlNet 美术（站位 12-04）：深度＋线稿锁几何、参考镜＋总图定材质；工作流节点连线齐全', async () => {
  const wf = AG.qwenCnWorkflow({ prompt: 'p', depth: 'd.png', edge: 'e.png', refs: ['r0.png', 'r1.png'], seed: 9 });
  const ids = new Set(Object.keys(wf));
  for (const [k, n] of Object.entries(wf)) for (const v of Object.values(n.inputs)) if (Array.isArray(v) && typeof v[0] === 'string') assert.ok(ids.has(v[0]), k + ' 引用了不存在的节点 ' + v[0]);
  assert.equal(wf['12'].class_type, 'QwenImageDiffsynthControlnet'); assert.equal(wf['11'].inputs.name, AG.QWEN_CN.depth);
  assert.equal(wf['22'].inputs.model[0], '12'); assert.equal(wf['21'].inputs.name, AG.QWEN_CN.canny);
  assert.deepEqual(wf['30'].inputs.image1, ['61', 0]); assert.deepEqual(wf['30'].inputs.image2, ['63', 0]);
  assert.equal(wf['50'].inputs.seed, 9); assert.equal(wf['50'].inputs.model[0], '22');
  assert.ok(!('image1' in AG.qwenCnWorkflow({ prompt: 'p', depth: 'd', edge: 'e' })['30'].inputs));
  assert.equal(AG.cnRefNote(0), ''); assert.match(AG.cnRefNote(2), /image 2 show this same room/);
});

test('artOne 选 qwen_cn：白模目录有深度、线稿就走 ControlNet 并带参考图；缺了退回 H3 图生图', async () => {
  const wdir = path.join(tmp, 'cnw', 'S9'); fs.mkdirSync(wdir, { recursive: true });
  for (const f of ['白模.png', '深度.png', '线稿.png']) fs.writeFileSync(path.join(wdir, f), 'x');
  const calls = [];
  const qwenCnEdit = async (cfg, a) => { calls.push(['cn', path.basename(a.depthAbs), path.basename(a.edgeAbs), a.refAbs.length]); fs.writeFileSync(a.outAbs, 'img'); return a.outAbs; };
  const h3Edit = async (cfg, inAbs, outAbs) => { calls.push(['h3', path.basename(inAbs)]); fs.writeFileSync(outAbs, 'img'); return outAbs; };
  const cam = { pos: [10, 2], yaw: 0, lens_mm: 28, pitch: -5, eye: 1.5 };
  const r = await AG.artOne({ cfg: {} }, M, cam, path.join(wdir, '白模.png'), path.join(tmp, 'cnw', 'art_S9'), { qwenCnEdit, h3Edit, review: async () => ({ verdict: 'pass', failed: [], items: [] }) }, 'ref.png', { engine: 'qwen_cn', genRefs: ['a.png', 'b.png'] });
  assert.equal(r.ok, true); assert.deepEqual(calls, [['cn', '深度.png', '线稿.png', 2]]); assert.match(r.tries[0].how, /^cn/);
  fs.unlinkSync(path.join(wdir, '深度.png')); calls.length = 0;
  await AG.artOne({ cfg: {} }, M, cam, path.join(wdir, '白模.png'), path.join(tmp, 'cnw', 'art_S9b'), { qwenCnEdit, h3Edit, review: async () => ({ verdict: 'pass', failed: [], items: [] }) }, '', { engine: 'qwen_cn' });
  assert.deepEqual(calls, [['h3', '白模.png']]);
});

test('跨镜参考：同地点过了站位验收、机位最近朝向相近的一镜；转角超过 60° 的不要', async () => {
  const pid = 'p-ref'; const sid = 'L-厅';
  const dir = SM.mvDir(pid, sid); fs.mkdirSync(path.join(dir, '定稿'), { recursive: true });
  const mk = (n) => { const f = path.join(dir, '定稿', n + '.png'); fs.writeFileSync(f, 'png-' + n); return { file: SM.mvRel(sid, '定稿', n + '.png'), size: fs.statSync(f).size }; };
  SM.saveAccepted(pid, sid, { overview: { ...mk('总图'), site_ok: true }, shots: {
    a: { ...mk('a'), site_ok: true, cam: { pos: [5, 5], yaw: 0 } },
    b: { ...mk('b'), site_ok: true, cam: { pos: [9, 5], yaw: 10 } },
    c: { ...mk('c'), site_ok: true, cam: { pos: [5.2, 5], yaw: 120 } },
    d: { ...mk('d'), site_ok: false, cam: { pos: [5, 5], yaw: 0 } },
  } });
  const r = SM.siteRefsFor(pid, sid, { pos: [5.5, 5], yaw: 5 }, { exclude: 'zz' });
  assert.equal(r.near.shot_id, 'a'); assert.match(r.overview, /总图\.png$/);
  assert.equal(SM.siteRefsFor(pid, sid, { pos: [5.5, 5], yaw: 5 }, { exclude: 'a' }).near.shot_id, 'b');
  assert.equal(SM.siteRefsFor(pid, sid, { pos: [5, 5], yaw: 200 }).near, null);
});

test('近似机位复用（站位 12-04 实测放宽）：沿视线前移 ≤2.5 米、横移 ≤0.3 米、转角 ≤10° 就复用；后退、更广焦段不复用', () => {
  // 大堂参照第11镜 (16,3.3) 朝北 30mm；房间北墙 y=20
  const room = { x0: 0, y0: 0, x1: 30, y1: 20 };
  const near = { shot_id: 's11', turn: 0, cam: { pos: [16, 3.3], yaw: 0, lens_mm: 30 } };
  const p3 = SM.reusePlan({ pos: [16, 4.5], yaw: 0, lens_mm: 30 }, near, { room });
  assert.equal(p3.from, 's11'); assert.equal(p3.forward, 1.2); assert.equal(p3.lateral, 0);
  assert.ok(Math.abs(p3.crop - (16.7 - 1.2) / 16.7) < 0.002, String(p3.crop));      // 到北墙 16.7 米，前移 1.2 米
  const p5 = SM.reusePlan({ pos: [16, 5.5], yaw: 0, lens_mm: 35 }, near, { room });
  assert.ok(p5 && p5.crop < p3.crop);                                                // 前移 2.2 米＋焦段 35：推得更近
  assert.ok(SM.reusePlan({ pos: [16.1, 5.0], yaw: 0, lens_mm: 30 }, near, { room }));  // 横移 0.1
  assert.equal(SM.reusePlan({ pos: [16, 2.5], yaw: 0, lens_mm: 32 }, near, { room }), null);   // 后退 0.8：裁不出
  assert.equal(SM.reusePlan({ pos: [16.6, 4.5], yaw: 0, lens_mm: 30 }, near, { room }), null); // 横移 0.6
  assert.equal(SM.reusePlan({ pos: [16, 7], yaw: 0, lens_mm: 30 }, near, { room }), null);     // 前移 3.7
  assert.equal(SM.reusePlan({ pos: [16, 4.5], yaw: 0, lens_mm: 24 }, near, { room }), null);   // 更广
  assert.equal(SM.reusePlan({ pos: [16, 4.5], yaw: 15, lens_mm: 30 }, { ...near, turn: 15 }, { room }), null);
  // 站位指定的不看位移（后退也照用，只要焦段裁得出）
  assert.ok(SM.reusePlan({ pos: [16, 2.5], yaw: 0, lens_mm: 32 }, near, { room, manual: true }));
  assert.equal(SM.distToWall(room, [16, 3.3], 0), 16.7); assert.equal(SM.distToWall(room, [16, 3.3], 90), 14);
});

test('复用候选：所有过了站位验收的镜里找，取横移最小的；复用图本身不再当来源', async () => {
  const pid = 'p-reuse'; const sid = 'L-堂';
  const dir = SM.mvDir(pid, sid); fs.mkdirSync(path.join(dir, '定稿'), { recursive: true });
  const mk = (n) => { const f = path.join(dir, '定稿', n + '.png'); fs.writeFileSync(f, 'png-' + n); return { file: SM.mvRel(sid, '定稿', n + '.png'), size: fs.statSync(f).size }; };
  SM.saveAccepted(pid, sid, { shots: {
    s11: { ...mk('s11'), site_ok: true, cam: { pos: [16, 3.3], yaw: 0, lens_mm: 30 } },
    s2: { ...mk('s2'), site_ok: true, cam: { pos: [16.2, 3.3], yaw: 0, lens_mm: 30 } },
    s9: { ...mk('s9'), site_ok: true, reused_from: 's11', cam: { pos: [16, 4.4], yaw: 0, lens_mm: 30 } },
  } });
  const r = SM.findReuse(pid, sid, { pos: [16, 4.5], yaw: 0, lens_mm: 30 }, { room: { x0: 0, y0: 0, x1: 30, y1: 20 } });
  assert.equal(r.near.shot_id, 's11'); assert.equal(r.plan.forward, 1.2);
  assert.equal(SM.findReuse(pid, sid, { pos: [20, 4.5], yaw: 0, lens_mm: 30 }, {}), null);
});

test('美术输入：有材质光照图就用它、按配置降噪；退回白模时全量重画；提示词正面写无字装饰墙', async () => {
  const wdir = path.join(tmp, 'litw', 'S7'); fs.mkdirSync(wdir, { recursive: true });
  for (const f of ['白模.png', '材质光照.png']) fs.writeFileSync(path.join(wdir, f), 'x');
  const calls = [];
  const h3Edit = async (cfg, inAbs, outAbs, prompt, o) => { calls.push([path.basename(inAbs), o.denoise, /base materials and lighting/.test(prompt)]); fs.writeFileSync(outAbs, 'img'); return outAbs; };
  const cam = { pos: [10, 2], yaw: 0, lens_mm: 28, pitch: -5, eye: 1.5 };
  await AG.artOne({ cfg: { sceneMv: { artDenoise: 0.6 } } }, M, cam, path.join(wdir, '白模.png'), path.join(tmp, 'litw', 'a'), { h3Edit, review: async () => ({ verdict: 'pass', failed: [], items: [] }) });
  assert.deepEqual(calls, [['材质光照.png', 0.6, true]]);
  calls.length = 0;
  await AG.artOne({ cfg: { sceneMv: { artInput: 'white' } } }, M, cam, path.join(wdir, '白模.png'), path.join(tmp, 'litw', 'b'), { h3Edit, review: async () => ({ verdict: 'pass', failed: [], items: [] }) });
  assert.deepEqual(calls, [['白模.png', 1, false]]);
  const ap = SM.artPrompt(M, {});
  assert.doesNotMatch(ap, /no text|no logos/); assert.match(ap, /plain decorative surfaces/);
});

test('标志陈设固定英文（站位 12-04 牡丹墙）：一次译定写进 names_en、各镜逐字复用；参考镜优先看得到同一件陈设的', async () => {
  const MF = { ...M, items: [...M.items, { id: 'F20', name: '牡丹背景墙', center: [10, 15.9], detail: '北墙通幅牡丹画' }] };
  const cam = { pos: [10, 6], yaw: 0, lens_mm: 28 };
  assert.match(SM.featureNote(MF, cam), /牡丹背景墙（北墙通幅牡丹画）/);
  const fixed = 'a framed colorful Chinese gongbi painting of pink and rose-red peonies';
  assert.match(SM.featureNote(MF, cam, { 'feature:牡丹背景墙': fixed }), new RegExp(fixed));
  let asked = null;
  const got = await SM.ensureFeaturesEn('p-feat', 'X-厅', MF, async (msgs) => { asked = msgs[1].content; return { content: JSON.stringify({ 牡丹背景墙: fixed + '.' }) }; });
  assert.equal(got['feature:牡丹背景墙'], fixed); assert.match(asked, /gongbi/);
  const again = await SM.ensureFeaturesEn('p-feat', 'X-厅', MF, async () => { throw new Error('不该再译'); });
  assert.equal(again['feature:牡丹背景墙'], fixed);
  assert.deepEqual(SM.featuresInView(MF, cam), ['牡丹背景墙']);
  assert.deepEqual(SM.featuresInView(MF, { pos: [10, 6], yaw: 180, lens_mm: 28 }), []);
});

test('母本主材底色：只收已知表面、RGB 夹到 0–255；译名表忽略 palette 对象', async () => {
  const { cleanPalette, toEnglishNames } = await import('../lib/core/scene-mv.js');
  assert.deepEqual(cleanPalette({ floor: [120, 30.4, 300], wall: [1, 2], bogus: [1, 2, 3], chair: ['90', 40, -5] }), { floor: [120, 30, 255], chair: [90, 40, 0] });
  assert.equal(toEnglishNames('palette 主桌', { palette: { sig: 'x', rgb: {} }, 主桌: 'the main table' }), 'palette the main table');
});

test('新地点锚定镜取看得最全的一镜；材质说明带上工位家具做法', async () => {
  const { pickAnchor, finishText } = await import('../lib/core/scene-mv.js');
  const M = { room: { x0: 0, y0: 0, x1: 10, y1: 10, h: 3 }, finish: { wall: '白墙' }, workstations: { detail: '浅灰布面低隔板、黑显示器' } };
  const near = { kind: 'shot', shot_id: 'a', pos: [5, 8], yaw: 0, lens_mm: 35 };   // 离北墙 2 米
  const wide = { kind: 'shot', shot_id: 'b', pos: [5, 1], yaw: 0, lens_mm: 24 };   // 离北墙 9 米、广角
  assert.equal(pickAnchor(M, [near, wide]).shot_id, 'b');
  assert.match(finishText(M), /工位（每个工位同款，各镜一样）：浅灰布面低隔板/);
});

test('手动沿用：本镜焦段略广（≤15%）照用原图不裁；广太多才不行', async () => {
  const { reusePlan } = await import('../lib/core/scene-mv.js');
  const near = { shot_id: 'a', cam: { pos: [12.9, 5.8], yaw: 0, lens_mm: 32 } };
  const cam = { pos: [12.6, 7], yaw: 0, lens_mm: 30 };
  assert.equal(reusePlan(cam, near), null, '自动找不复用更广的');
  const p = reusePlan(cam, near, { manual: true, room: { x0: 0, x1: 20, y0: 0, y1: 16 } });
  assert.ok(p && p.crop <= 1 && p.crop > 0.9, JSON.stringify(p));   // 前移 1.2 米的推进抵掉一部分焦段差
  assert.equal(reusePlan({ ...cam, lens_mm: 24 }, near, { manual: true }), null);
});

test('锚定视角（views）：只给 views 不跑镜，走白模→出图→审图，审过等站位验收、验收过才写回资产图、退回恢复原图；审图没过不写', async () => {
  const core = await import('../lib/core/index.js');
  const { sceneMasterDir } = await import('../lib/core/scene-master.js');
  const p = core.Projects.create({ name: 'views', chapters: [{ title: '第1章', novel: 'x' }] });
  const a = core.Assets.create(p.id, { category: 'scene', name: '测试宴会厅·空场主视角' });
  const dir = sceneMasterDir(p.id); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'X-厅.json'), JSON.stringify(M));
  const png = Buffer.alloc(9000, 1);
  const runPy = async (_py, args) => {
    const script = path.basename(String(args[0]));
    if (script === 'run_whitebox.py') {
      for (const c of JSON.parse(fs.readFileSync(args[2], 'utf8'))) { const d = path.join(args[3], c.id); fs.mkdirSync(d, { recursive: true }); for (const f of ['白模.png', '材质光照.png', '深度.png', '线稿.png']) fs.writeFileSync(path.join(d, f), png); fs.writeFileSync(path.join(d, '机位.json'), JSON.stringify(c)); }
      const pd = path.join(args[3], '平面图'); fs.mkdirSync(pd, { recursive: true }); fs.writeFileSync(path.join(pd, '白模.png'), png);
    } else if (script === 'color_match.py') {
      const out = args[2]; fs.mkdirSync(out, { recursive: true });
      for (const f of [args[1], ...args.slice(3)]) fs.copyFileSync(f, path.join(out, path.basename(f)));
    }
    return '';
  };
  const edits = [];
  const deps = (verdict) => ({ runPy, h3Edit: async (_c, _in, out) => { edits.push(out); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, png); return out; },
    review: async () => ({ verdict, failed: verdict === 'pass' ? [] : ['structure'], items: [] }), ensurePalette: async () => ({}), ensureFeaturesEn: async () => ({}), hasSiteAccepted: () => true });
  const ctx = { projectId: p.id, cfg: {}, report: () => {}, isAborted: () => false };
  const views = [{ asset_id: a.id, pos: [10, 2], yaw: 0, eye: 1.6, lens_mm: 28 }];
  const bad = await AG.runSceneMv(ctx, 'X-厅', { method: 'legacy', shotIds: [], skipOverview: true, plan: false, views, deps: deps('fail') });
  assert.equal(bad.views[0].ok, false); assert.equal(core.Assets.get(a.id).image_path || '', '', '审图没过不写回');
  const r = await AG.runSceneMv(ctx, 'X-厅', { method: 'legacy', shotIds: [], skipOverview: true, plan: false, views, deps: deps('pass') });
  assert.equal(r.shots.length, 0, '只给 views 不跑镜');
  assert.equal(r.views.length, 1); assert.equal(r.views[0].ok, true); assert.equal(r.views[0].pending_site_check, true);
  assert.equal(core.Assets.get(a.id).image_path || '', '', '审图过了也先等站位验收，不写资产（站位 12-04）');
  const SMc = await import('../lib/core/scene-mv.js');
  const vk = r.views[0].id;
  // 站位按资产 id 退回：rejected 里带机位和意见，资产不动
  const rj = SMc.setSiteCheck(p.id, 'X-厅', [{ id: a.id, ok: false, note: '中部多出一个接待台' }], { Assets: core.Assets });
  assert.equal(rj.rejected[0].id, vk); assert.equal(rj.rejected[0].kind, 'view'); assert.deepEqual(rj.rejected[0].cam.pos, [10, 2]);
  assert.equal(core.Assets.get(a.id).image_path || '', '');
  // 验收过：写回资产
  const ok = SMc.setSiteCheck(p.id, 'X-厅', [{ id: vk, ok: true }], { Assets: core.Assets });
  assert.deepEqual(ok.passed, [vk]);
  const got = core.Assets.get(a.id);
  assert.match(got.image_path, /^assets\/scenes\/.*空场主视角.*\.png$/);
  assert.ok(fs.existsSync(path.join(core.projectDir(p.id), got.image_path)));
  assert.equal(got.params.scene_mv_view.cam.yaw, 0);
  assert.ok(edits.every((f) => /V_/.test(path.basename(f))), '只出了锚定视角这一张');
  // 写回之后再退回：资产恢复成写回前（空、pending）
  SMc.setSiteCheck(p.id, 'X-厅', [{ id: vk, ok: false, note: '重看又不对' }], { Assets: core.Assets });
  const back = core.Assets.get(a.id);
  assert.equal(back.image_path || '', ''); assert.equal(back.status, 'pending'); assert.equal((back.params || {}).scene_mv_view, undefined);
});

test('上线前已经写进资产的锚定视角（没有验收记录）：按 V_ 退回也能恢复资产（站位 12-04 L12 主视角）', async () => {
  const core = await import('../lib/core/index.js');
  const SMc = await import('../lib/core/scene-mv.js');
  const p = core.Projects.create({ name: 'views-legacy' });
  const a = core.Assets.create(p.id, { category: 'scene', name: '展厅·空场主视角' });
  core.Assets.update(a.id, { image_path: 'assets/scenes/x.png', status: 'done', source: 'scene_mv', params: { scene_mv_view: { scene_id: 'Y-厅', cam: { pos: [15, 1.5], yaw: 0, eye: 1.6, lens_mm: 24 } } } });
  const r = SMc.setSiteCheck(p.id, 'Y-厅', [{ id: 'V_' + a.id.slice(0, 8), ok: false, note: '多出接待台' }], { Assets: core.Assets });
  assert.equal(r.rejected.length, 1); assert.deepEqual(r.rejected[0].cam.pos, [15, 1.5]);
  const g = core.Assets.get(a.id);
  assert.equal(g.image_path || '', ''); assert.equal(g.status, 'pending');
});

test('重试时把前几张审出的毛病带给后面的审图和出图（站位 12-04：lit7 审出多出接待台，lit11 同一张台还在却判了 pass）', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-artone-'));
  const white = path.join(d, '白模.png'); fs.writeFileSync(white, Buffer.alloc(100, 1));
  const seen = []; const prompts = [];
  let n = 0;
  const deps = {
    h3Edit: async (_c, _in, out, prompt) => { prompts.push(prompt); fs.writeFileSync(out, Buffer.alloc(100, 2)); return out; },
    review: async (_c, _M, _cam, walls) => { seen.push(walls); n++; return n === 1 ? { verdict: 'fail', failed: ['structure'], items: [{ key: 'structure', ok: false, note: '中部多出白色弧形接待台' }] } : { verdict: 'pass', failed: [], items: [] }; },
  };
  const ctx = { projectId: 'p-artone', cfg: { sceneMv: { artEngine: 'h3_edit', artInput: 'white' } }, report: () => {}, isAborted: () => false };
  const r = await AG.artOne(ctx, M, { id: 'V_x', kind: 'view', pos: [10, 2], yaw: 0, eye: 1.6, lens_mm: 28 }, white, path.join(d, 'V_x'), deps);
  assert.equal(r.ok, true);
  assert.ok(!/前几张审图/.test(seen[0]));
  assert.match(seen[1], /前几张审图已经指出.*中部多出白色弧形接待台/);
  assert.match(prompts[1], /do not repeat them: 中部多出白色弧形接待台/);
});
