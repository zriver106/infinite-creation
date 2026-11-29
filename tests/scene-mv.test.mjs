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
  assert.match(SM.personFacing(cam, { x: 1, y: 3, yaw: 90 }).zh, /身体斜后侧对镜头，身体朝向平面投影偏画面右/);
  const r = SM.spaceParagraph(M, { pos: [7, 1.5], eye: 1.6, yaw: 0, pitch: -12, lens_mm: 28 }, { refs: { overview: 'R1' }, people: [{ role: '甲', x: 7, y: 4, yaw: 0 }] });
  assert.match(r.zh, /甲.*背对镜头，在画面中间/);
  assert.equal(r.facings[0].kind, 'back');
  assert.equal(SM.facingMismatches('Jia sits, his face three-quarter to the camera.', r.facings, { 甲: ['Jia'] }).length, 1);
  assert.equal(SM.facingMismatches('Jia sits with his back to the camera.', r.facings, { 甲: ['Jia'] }).length, 0);
});

test('身体朝向不从演员列表顺序猜眼神，斜前角不夸成正脸', () => {
  const p = { role: '甲', x: 10, y: 14, yaw: 180, table: 'T1', pose: 'sit' };
  const others = [{ role: '乙', x: 9, y: 10 }, { role: '丙', x: 11, y: 10 }];
  const a = SM.personAnchor(M, p, others);
  assert.deepEqual(a, SM.personAnchor(M, p, others.slice().reverse()));
  assert.match(a.zh, /主桌的世界北侧.*身体朝向世界南/);
  assert.doesNotMatch(a.zh, /乙|丙/);
  const f = SM.personFacing({ pos: [0, 0], yaw: 0, lens_mm: 28 }, { x: 0, y: 3, yaw: 140 });
  assert.equal(f.kind, 'side');
  assert.match(f.zh, /斜前侧/);
  assert.doesNotMatch(f.en, /facing the camera|face turned/);
});

test('偏轴人物的朝向左右以透视射线求解，旋转世界与反机位均保持正确', () => {
  const project = (cam, p) => {
    const r = cam.yaw * Math.PI / 180;
    const x = p.x - cam.pos[0], y = p.y - cam.pos[1];
    return (x * Math.cos(r) - y * Math.sin(r)) / (x * Math.sin(r) + y * Math.cos(r));
  };
  for (const rotate of [0, 90, 180, 270]) {
    const r = rotate * Math.PI / 180;
    const cam = { pos: [0, 0], yaw: rotate, lens_mm: 18 };
    const p = { x: 3 * Math.cos(r) + 3 * Math.sin(r), y: -3 * Math.sin(r) + 3 * Math.cos(r), yaw: 25 + rotate };
    const h = p.yaw * Math.PI / 180;
    const next = { x: p.x + 0.1 * Math.sin(h), y: p.y + 0.1 * Math.cos(h) };
    assert.ok(project(cam, next) < project(cam, p));
    assert.match(SM.personFacing(cam, p).en, /projects toward frame left/);
  }
  const p = { x: 0, y: 0, yaw: 90 };
  assert.match(SM.personFacing({ pos: [0, -3], yaw: 0 }, p).en, /frame right/);
  assert.match(SM.personFacing({ pos: [0, 3], yaw: 180 }, p).en, /frame left/);
});

test('非零roll不猜人物投影左右，也不把未知位置误写为画外', () => {
  const cam = { pos: [0, 0], yaw: 0, roll: 15, lens_mm: 18 };
  const p = { role: '甲', x: 3, y: 3, yaw: 25 };
  const f = SM.personFacing(cam, p);
  assert.equal(f.placementUnknown, true);
  assert.equal(f.whereEn, '');
  assert.doesNotMatch(f.en, /frame (?:left|right)/);
  const r = SM.spaceParagraph(M, cam, { people: [p] });
  const actor = r.en.split(/(?<=\.)\s+/).find((s) => s.startsWith('甲 is'));
  assert.match(actor, /actual rolled projection/);
  assert.doesNotMatch(actor, /outside the frame/);
});

test('空间段分清世界座位、画面左右和整桌人数；不承诺全部宾客可见', () => {
  const master = { ...M, seats: [{ table: 'T1', at: [10, 14] }, { table: 'T1', at: [10, 11.2] }] };
  const p = { role: '甲', x: 10, y: 14, yaw: 180, pose: 'sit', table: 'T1' };
  const blocking = { people: [p], crowd: { seated_per_table: { T1: 10 } }, empty: [] };
  const south = SM.spaceParagraph(master, { pos: [10, 8], yaw: 0, lens_mm: 28 }, { people: [p], blocking });
  const north = SM.spaceParagraph(master, { pos: [10, 15.5], yaw: 180, lens_mm: 28 }, { people: [p], blocking });
  for (const r of [south, north]) {
    assert.match(r.zh, /主桌的世界北侧/);
    assert.match(r.en, /viewer-relative, never anatomical/);
    assert.match(r.en, /Body heading does not specify head orientation or gaze/);
    assert.match(r.en, /about 9 background people/);
    assert.match(r.en, /world occupancy, not a visible head count/);
    assert.doesNotMatch(r.en, /visible, with about/);
    assert.equal(SM.facingMismatches(r.en, r.facings).length, 0);
  }
  assert.equal(south.facings[0].kind, 'front');
  assert.equal(north.facings[0].kind, 'back');
  assert.doesNotMatch(SM.depthOf({ pos: [0, 0] }, { x: 2, y: 0 }).zh, /近景|前景/);
});

test('正前近处家具的中央投影不能被误写成后景', () => {
  const master = { exterior: true, room: { x0: -5, y0: -5, x1: 5, y1: 5 }, items: [{ name: '近处小桌', center: [0, 1] }] };
  const r = SM.spaceParagraph(master, { pos: [0, 0], yaw: 0, lens_mm: 28 });
  assert.match(r.zh, /画面中部方向是近处小桌/);
  assert.doesNotMatch(r.zh, /背景是近处小桌/);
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
  assert.equal(path.basename(r.file), r.tries[1].file, 'the second candidate has the fewest defects and valid framing');
});
