// 以定稿图为底局部修改某一格（总导 12-15：门前广场 A 格只去掉路人、取餐区 B 格同样处理）：
// 定稿格当 <Picture 1> 派本机 H3，审图过了替换这一格；资产主图是 2×2 的用新格重拼，单张的（就是 A）直接换；别的格不动。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-celledit-'));
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' }, agent: { runtime: 'claude' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_MEDIA_DIR = path.join(tmp, 'data', 'projects');
process.env.IC_DB_SQLITE_PATH = path.join(tmp, 'data', 'ic.db');
process.env.IC_CONFIG = cfgPath;

let core; let W; let AI; let H; let G; let RV;
before(async () => {
  core = await import('../lib/core/index.js');
  W = await import('../lib/core/asset-image-work.js');
  AI = await import('../lib/agent/asset-image.js');
  H = await import('../lib/core/h3-thread.js');
  G = await import('../lib/core/asset-gaps.js');
  RV = await import('../lib/agent/asset-image-review-mcp.js');
});
const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const solid = (f, c) => { fs.mkdirSync(path.dirname(f), { recursive: true }); ff(['-f', 'lavfi', '-i', 'testsrc=s=320x180:d=1,hue=s=0.6', '-vf', 'drawbox=c=' + c + ':t=fill', '-frames:v', '1', f]); return f; };
const grid = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); ff(['-f', 'lavfi', '-i', 'testsrc=s=320x180:d=1', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=1', '-f', 'lavfi', '-i', 'testsrc=s=320x180:d=1', '-f', 'lavfi', '-i', 'color=c=white:s=320x180:d=1', '-filter_complex', '[0][1]hstack[t];[2][3]hstack[u];[t][u]vstack', '-frames:v', '1', f]); return f; };
const single = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); ff(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=1', '-frames:v', '1', f]); return f; };
const touch = (src, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); ff(['-i', src, '-vf', 'drawbox=x=iw*0.7:y=ih*0.4:w=iw*0.05:h=ih*0.1:c=gray:t=fill', '-frames:v', '1', out]); return out; };
const waitFor = async (fn) => { for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } return fn(); };
const CHECKS = Object.fromEntries(['same_space', 'style_vs_sample', 'ethnicity', 'base_image', 'count_orientation', 'no_text', 'color_temp', 'appearance_vs_desc'].map((k) => [k, { ok: true, note: '看过' }]));

function setup(name, mainFile) {
  const p = core.Projects.create({ name: 'ce-' + Math.random().toString(36).slice(2, 6), auto_script: false });
  const a = core.Assets.create(p.id, { category: 'scene', name, description: '多视角定义图（_MV）：空场不带人' });
  const rel = 'assets/scenes/' + path.basename(mainFile);
  fs.mkdirSync(path.join(core.projectDir(p.id), 'assets', 'scenes'), { recursive: true });
  fs.copyFileSync(mainFile, path.join(core.projectDir(p.id), rel));
  core.Assets.update(a.id, { image_path: rel, status: 'done', source: 'h3' });
  G.mergeGapList(p.id, { items: [{ kind: 'scene', name, requirement: '多视角' }] });
  const doc = G.getGapList(p.id); doc.items[0].asset_id = a.id; fs.writeFileSync(path.join(core.projectDir(p.id), 'asset_gaps', 'gaps.json'), JSON.stringify(doc));
  return { p, a, rel };
}
function deps(p, sent, verdicts) {
  return {
    send: async (session, text, extra) => { sent.push({ session, text, extra }); return { ok: true, confirmed: true }; },
    put: async () => ({ ok: true }), list: async (d) => H.h3List(d), get: async (r, l) => H.h3Get(r, l), historyHas: async () => true,
    runReview: async ({ jobId }) => { const cp = core.Jobs.get(jobId).checkpoint; const v = verdicts.shift() || 'pass';
      fs.writeFileSync(RV.reviewResultPath(p.id, cp), JSON.stringify({ verdict: v, checks: CHECKS, return_note: v === 'return' ? '远处还剩一个人' : '' })); },
    agentId: 'claude', cellSpec: async () => ({ text: '' }),
  };
}

test('2×2 的 B 格：定稿格当 <Picture 1>，只改意见；审图退回一轮仍以原图为底；过了用新 B 重拼主图，A/C/D 不动', async () => {
  const { p, a, rel } = setup('L04_MV·取餐区·多视角定义图', grid(path.join(tmp, 'g.png')));
  await assert.rejects(AI.cellEdit(p.id, a.id, { note: '', step: 'B' }), /要写改什么/);
  const r = await AI.cellEdit(p.id, a.id, { note: '窗外广场上的行人全部去掉', step: 'B' });
  assert.equal(r.asset_id, a.id + '#editB');
  await assert.rejects(AI.cellEdit(p.id, a.id, { note: 'x', step: 'B' }), /还在进行/);
  const sent = []; const d = deps(p, sent, ['return', 'pass']);
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, d);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].extra.images.length, 1); assert.equal(sent[0].extra.images[0], r.src, '定稿 B 格当 <Picture 1>');
  assert.match(sent[0].text, /局部修改/); assert.match(sent[0].text, /行人全部去掉/); assert.match(sent[0].text, /空场/);
  assert.match(path.basename(sent[0].extra.outFile), /_editBe1_r1_/);
  touch(r.src, path.join(H.h3Root(), sent[0].extra.outFile));
  await AI.tick(p.id, d);
  // 退回：第 2 轮仍拿原图，带审图意见
  await waitFor(() => sent.length === 2);
  assert.equal(sent[1].extra.images[0], r.src); assert.match(sent[1].text, /远处还剩一个人/); assert.match(path.basename(sent[1].extra.outFile), /_editBe1_r2_/);
  touch(r.src, path.join(H.h3Root(), sent[1].extra.outFile));
  await AI.tick(p.id, d);
  const it = await waitFor(() => { const x = W.loadWork(p.id).items[a.id + '#editB']; return x && x.status === 'passed' ? x : null; });
  assert.ok(it, '审过');
  const a2 = core.Assets.get(a.id);
  assert.notEqual(a2.image_path, rel); assert.ok((a2.versions || []).includes(rel), '旧主图留在 versions');
  assert.equal(W.mvSingleView(path.join(core.projectDir(p.id), a2.image_path)), false, '主图仍是 2×2');
  assert.deepEqual(Object.keys(W.loadWork(p.id).items).sort(), [a.id + '#editB'], '没有派别的格');
  assert.ok(fs.existsSync(RV.reviewResultPath(p.id, { asset_id: a.id, step: 'B', round: 2, edit: true })));
  await AI.setRunning(p.id, false);
});

test('单张主图（就是 A）：改 A 直接换主图；母单在并行出图也照样能改，母单 A 格换新、状态不动', async () => {
  const { p, a } = setup('L03_MV·门前广场·多视角定义图', single(path.join(tmp, 's.png')));
  const w = W.loadWork(p.id);
  const mainAbs = path.join(core.projectDir(p.id), core.Assets.get(a.id).image_path);
  w.items[a.id] = { name: 'L03_MV·门前广场·多视角定义图', lane: 'scene', steps: ['A', 'B', 'C', 'D'], stepIdx: 0, step: 'A', round: 1, approved: { A: mainAbs, C: mainAbs, D: mainAbs }, returns: [], history: [], status: 'parallel', thread: 'H3·场景' };
  W.saveWork(p.id, w);
  const r = await AI.cellEdit(p.id, a.id, { note: '候车亭后面的路人去掉', step: 'A' });
  assert.equal(r.src, mainAbs);
  const sent = []; const d = deps(p, sent, ['pass']);
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, d);
  assert.equal(sent.length, 1); assert.equal(sent[0].extra.images[0], mainAbs);
  touch(mainAbs, path.join(H.h3Root(), sent[0].extra.outFile));
  await AI.tick(p.id, d);
  await waitFor(() => (W.loadWork(p.id).items[a.id + '#editA'] || {}).status === 'passed');
  const par = W.loadWork(p.id).items[a.id];
  assert.equal(par.status, 'parallel'); assert.notEqual(par.approved.A, mainAbs); assert.equal(par.approved.C, mainAbs);
  assert.notEqual(path.join(core.projectDir(p.id), core.Assets.get(a.id).image_path), mainAbs, '主图换新');
  await AI.setRunning(p.id, false);
});

test('没有定稿图的格、不是 _MV 的行不能局部修改', async () => {
  const { p, a } = setup('L03_MV·门前广场·多视角定义图', single(path.join(tmp, 's2.png')));
  await assert.rejects(AI.cellEdit(p.id, a.id, { note: 'x', step: 'B' }), /还没有定稿图/);
  await assert.rejects(AI.cellEdit(p.id, a.id, { note: 'x', step: 'main' }), /只用于 _MV/);
});

test('叠图比对：交回的图构图变了（相似度低于 0.80），审图判过也不替换，以原图为底退回再改；审图看得到原图、叠图、差异图', async () => {
  const { p, a, rel } = setup('L03_MV·门前广场·多视角定义图', single(path.join(tmp, 's3.png')));
  const r = await AI.cellEdit(p.id, a.id, { note: '路人去掉', step: 'A' });
  const sent = []; const cps = [];
  const d = deps(p, sent, ['pass', 'pass']);
  const rr = d.runReview; d.runReview = async (x) => { cps.push(core.Jobs.get(x.jobId).checkpoint); return rr(x); };
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, d);
  // 交回一张完全不同的图（重新构图）
  const other = path.join(H.h3Root(), sent[0].extra.outFile); fs.mkdirSync(path.dirname(other), { recursive: true });
  ff(['-f', 'lavfi', '-i', 'mandelbrot=s=640x360', '-frames:v', '1', other]);
  await AI.tick(p.id, d);
  await waitFor(() => sent.length === 2);
  assert.ok(cps[0].approved.ORIG && cps[0].approved.OVERLAY && cps[0].approved.DIFF, '原图、叠图、差异图都给审图');
  for (const k of ['CMP1', 'CMP2', 'CMP3', 'CMP4']) assert.ok(cps[0].approved[k] && fs.existsSync(cps[0].approved[k]), k + ' 原图新图并排');
  assert.ok(cps[0].edit_drift >= AI.EDIT_DRIFT_MAX, '重新构图：轮廓挪位超线');
  assert.match(sent[1].text, /挪了位置/); assert.match(sent[1].text, /【要改的（原要求，照做）】路人去掉/); assert.equal(sent[1].extra.images[0], r.src, '还是以原图为底');
  assert.equal(core.Assets.get(a.id).image_path, rel, '主图没换');
  // 第二轮交回只改一小块：替换
  touch(r.src, path.join(H.h3Root(), sent[1].extra.outFile));
  await AI.tick(p.id, d);
  await waitFor(() => (W.loadWork(p.id).items[a.id + '#editA'] || {}).status === 'passed');
  assert.ok(cps[1].edit_drift < AI.EDIT_DRIFT_MAX);
  assert.notEqual(core.Assets.get(a.id).image_path, rel);
  await AI.setRunning(p.id, false);
});

test('局部修改判过要写「几何对原图」一行，不过就只能退回', () => {
  const ck = Object.fromEntries(['same_space', 'style_vs_sample', 'ethnicity', 'base_image', 'count_orientation', 'no_text', 'color_temp', 'appearance_vs_desc'].map((k) => [k, { ok: k === 'ethnicity' || k === 'base_image' || k === 'appearance_vs_desc' ? 'na' : true, note: 'x' }]));
  const rows = [{ item: '墙', expected: 'x', seen: 'x', ok: true }, { item: '窗', expected: 'x', seen: 'x', ok: true }, { item: '门', expected: 'x', seen: 'x', ok: true }];
  assert.match(RV.validateReview({ verdict: 'pass', checks: ck, checklist: rows }, { step: 'A', isMv: true, edit: true }), /几何对原图/);
  assert.match(RV.validateReview({ verdict: 'pass', checks: ck, checklist: [...rows, { item: '几何对原图', expected: 'x', seen: '台阶左移', ok: false }] }, { step: 'A', isMv: true, edit: true }), /只能是 return/);
  const geo = { item: '几何对原图', expected: 'x', seen: '只有路人处变了', ok: true };
  assert.match(RV.validateReview({ verdict: 'pass', checks: ck, checklist: [...rows, geo] }, { step: 'A', isMv: true, edit: true }), /逐条改动/);
  assert.match(RV.validateReview({ verdict: 'pass', checks: ck, checklist: [...rows, geo, { item: '逐条改动', expected: '去掉候选亭后面的人', seen: 'CMP2 右边新图里那两个人还在', ok: false }] }, { step: 'A', isMv: true, edit: true }), /没改到/);
  assert.equal(RV.validateReview({ verdict: 'pass', checks: ck, checklist: [...rows, geo, { item: '逐条改动', expected: '去掉候选亭后面的人', seen: 'CMP2：原图候选亭后面两个人，新图那里是铺地和树干', ok: true }] }, { step: 'A', isMv: true, edit: true }), '');
});

test('同一格再局部修改一次：上一次的审图结论挪开，不当成这次的「过」；出图文件名带第几次修改（12-15 广场 A）', async () => {
  const { p, a } = setup('L03_MV·门前广场·多视角定义图', single(path.join(tmp, 's2.png')));
  const sent = []; const verdicts = ['pass', 'return', 'pass'];
  // 像审图 MCP 一样：结论文件已经在就交不上
  const d = { ...deps(p, sent, []), runReview: async ({ jobId }) => { const cp = core.Jobs.get(jobId).checkpoint; const f = RV.reviewResultPath(p.id, cp);
    if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ verdict: verdicts.shift(), checks: CHECKS, return_note: '候车亭后面那两个人还在' })); } };
  await AI.cellEdit(p.id, a.id, { note: '候车亭后面的路人去掉', step: 'A' });
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, d);
  const src1 = path.join(core.projectDir(p.id), core.Assets.get(a.id).image_path);
  touch(src1, path.join(H.h3Root(), sent[0].extra.outFile));
  await AI.tick(p.id, d);
  await waitFor(() => (W.loadWork(p.id).items[a.id + '#editA'] || {}).status === 'passed');
  const r2 = await AI.cellEdit(p.id, a.id, { note: '候车亭玻璃顶正上方远处那两个人去掉', step: 'A' });
  assert.equal(W.loadWork(p.id).items[a.id + '#editA'].edit.seq, 2);
  await AI.tick(p.id, d);
  await waitFor(() => sent.length === 2);
  assert.match(path.basename(sent[1].extra.outFile), /_editAe2_r1_/);
  touch(r2.src, path.join(H.h3Root(), sent[1].extra.outFile));
  await AI.tick(p.id, d);
  await waitFor(() => sent.length === 3);
  const it = W.loadWork(p.id).items[a.id + '#editA'];
  assert.equal(it.round, 2, '这次审图判的是退回，不是读到上一次的过');
  assert.match(sent[2].text, /那两个人还在/);
  const dir = path.dirname(RV.reviewResultPath(p.id, { asset_id: a.id, step: 'A', round: 1, edit: true }));
  assert.ok(fs.readdirSync(dir).some((f) => /^review_edit_A_r1\.old_\d+\.json$/.test(f)), '旧结论留着，没删');
  await AI.setRunning(p.id, false);
});

test('裁块修图：只把框住的一块放大送 H3，改好缩回贴回原图；尺寸不变、框外不动；审图要看 CROP 并排、写「接缝」一行（总导 12-15）', async () => {
  assert.throws(() => AI.normRegion({ x: 0.9, y: 0.5, w: 0.2, h: 0.1 }), /超出/);
  assert.throws(() => AI.normRegion({ x: 0.1, y: 0.1, w: 0.7, h: 0.1 }), /太大/);
  assert.equal(AI.normRegion(null), null);
  const b = AI.cropBox({ x: 0.85, y: 0.5, w: 0.1, h: 0.06 }, 1536, 864);
  assert.ok(Math.abs(b.w / b.h - 16 / 9) < 0.02 && b.x + b.w <= 1536 && b.y + b.h <= 864 && b.fr === 0 && b.fl > 0, '贴右边：右侧不留过渡');
  const { p, a } = setup('L03_MV·门前广场·多视角定义图', single(path.join(tmp, 's3.png')));
  const r = await AI.cellEdit(p.id, a.id, { note: '候车亭玻璃顶正上方远处那两个人去掉', step: 'A', region: { x: 0.8, y: 0.45, w: 0.12, h: 0.1 } });
  assert.deepEqual(r.region, { x: 0.8, y: 0.45, w: 0.12, h: 0.1 });
  const sent = []; const d = deps(p, sent, ['pass']);
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, d);
  assert.equal(sent.length, 1);
  const img = sent[0].extra.images[0];
  assert.notEqual(img, r.src); assert.match(path.basename(img), /^crop_A_e1_r1/); assert.deepEqual(AI.imageSize(img), { W: 1280, H: 720 });
  assert.match(sent[0].text, /裁出来、放大的一小块/); assert.match(sent[0].text, /从左往右 \d+%–\d+%、从上往下 \d+%–\d+%/);
  // H3 交回改好的放大块：中间涂成灰
  const out = path.join(H.h3Root(), sent[0].extra.outFile); fs.mkdirSync(path.dirname(out), { recursive: true });
  ff(['-i', img, '-vf', 'drawbox=x=iw*0.4:y=ih*0.4:w=iw*0.2:h=ih*0.2:c=gray:t=fill', '-frames:v', '1', out]);
  await AI.tick(p.id, d);
  const it = await waitFor(() => { const x = W.loadWork(p.id).items[a.id + '#editA']; return x && x.status === 'passed' ? x : null; });
  assert.ok(it, '审过');
  assert.match(path.basename(it.file), /_pasted_/); assert.ok(it.raw_file && fs.existsSync(it.raw_file));
  assert.deepEqual(AI.imageSize(it.file), AI.imageSize(r.src), '贴回后尺寸和原图一样');
  // 框外不动：左上角一块逐像素一样
  const px = (f) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', f, '-vf', 'crop=120:80:0:0,format=gray', '-f', 'rawvideo', 'pipe:1']);
  assert.ok(px(it.file).equals(px(r.src)), '框外像素不变');
  await AI.setRunning(p.id, false);
});

test('裁块修图判过要写「接缝」一行', () => {
  const ck = CHECKS; const rows = [{ item: '空场', expected: '无人', seen: 'Z1–Z4 逐块看过没有人', ok: true }];
  const base = [...rows, { item: '几何对原图', expected: 'x', seen: '只有框里变了', ok: true }, { item: '逐条改动', expected: '去人', seen: 'CROP：原图两个人，新图是铺地', ok: true }];
  assert.match(RV.validateReview({ verdict: 'pass', checks: ck, checklist: base }, { step: 'A', isMv: true, edit: true, crop: true }), /接缝/);
  assert.match(RV.validateReview({ verdict: 'pass', checks: ck, checklist: [...base, { item: '接缝', expected: '看不出', seen: '右上角有一道亮边', ok: false }] }, { step: 'A', isMv: true, edit: true, crop: true }), /看得出来/);
  assert.equal(RV.validateReview({ verdict: 'pass', checks: ck, checklist: [...base, { item: '接缝', expected: '看不出', seen: 'CROP 右边四周看不出方框和色差', ok: true }] }, { step: 'A', isMv: true, edit: true, crop: true }), '');
});

test('checklist 包成对象、换了字段名也收；收不到时报出收到的是什么（12-15 龙津小区 C 格连交 6 次被拒）', () => {
  const row = { item: '长椅', expected: '居中', seen: '居中', ok: true };
  assert.deepEqual(RV.normalizeReviewArgs({ checklist: { rows: [row] } }).checklist, [row]);
  assert.deepEqual(RV.normalizeReviewArgs({ check_list: [row] }).checklist, [row]);
  assert.deepEqual(RV.normalizeReviewArgs({ checklist: { 长椅: { expected: '居中', seen: '居中', ok: true } } }).checklist, [row]);
  assert.match(RV.validateReview({ verdict: 'return', checks: CHECKS, checklist: '长椅：居中' }, { step: 'C', isMv: true }), /收到的是一段文字/);
  assert.match(RV.validateReview({ verdict: 'return', checks: CHECKS }, { step: 'C', isMv: true }), /没有 checklist 这个字段/);
});

test('只改光：整张压暗偏冷，几何没动，轮廓挪位不超线、不误退；派单开头不再写「天色、光线、色调都不动」（12-15 龙津小区 C 格）', async () => {
  const base = single(path.join(tmp, 'light.png'));
  const dark = path.join(tmp, 'light_dark.png'); ff(['-i', base, '-vf', 'curves=all=0/0 0.5/0.15 1/0.6,colortemperature=temperature=12000', '-frames:v', '1', dark]);
  const moved = path.join(tmp, 'light_moved.png'); ff(['-i', base, '-vf', 'crop=iw*0.8:ih*0.8:iw*0.15:ih*0.1,scale=640:360', '-frames:v', '1', moved]);
  const d1 = AI.geometryDrift(base, dark); const d2 = AI.geometryDrift(base, moved);
  assert.ok(d1.drift < AI.EDIT_DRIFT_MAX, '只改光 drift=' + d1.drift.toFixed(2));
  assert.ok(d2.drift >= AI.EDIT_DRIFT_MAX, '挪了机位 drift=' + d2.drift.toFixed(2));
  assert.equal(AI.asksLight({ request: '只改一处：天色和光线。照 A 格改成夜八点多：天空深藏青' }), true);
  assert.equal(AI.asksLight({ request: '前排座椅浅色皮质、白天暖色阳光，保留。后排座椅改回布面' }), false);
  const row = { name: 'L09_MV·步道·夜', asset_id: 'x' };
  assert.doesNotMatch(AI.editDispatchText(row, { step: 'C', round: 5, lock: { src: 'a', round: 4, request: '天色和光线改成夜里：天空深藏青' } }, 'o.png'), /天色、光线方向、色调都不动/);
  assert.match(AI.editDispatchText(row, { step: 'C', round: 5, lock: { src: 'a', round: 4, request: '后排座椅改回布面' } }, 'o.png'), /天色、光线方向、色调都不动/);
});
