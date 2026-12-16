// 以定稿图为底局部修改某一格（总导 12-15：门前广场 A 格只去掉路人、取餐区 B 格同样处理）：
// 定稿格当 <Picture 1> 派本机 H3，审图过了替换这一格；资产主图是 2×2 的用新格重拼，单张的（就是 A）直接换；别的格不动。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-twostage-'));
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
const single = (f, src = 'testsrc2=s=640x360:d=1') => { fs.mkdirSync(path.dirname(f), { recursive: true }); ff(['-f', 'lavfi', '-i', src, '-frames:v', '1', f]); return f; };
const touch = (src, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); ff(['-i', src, '-vf', 'drawbox=x=iw*0.7:y=ih*0.4:w=iw*0.05:h=ih*0.1:c=gray:t=fill', '-frames:v', '1', out]); return out; };
const waitFor = async (fn) => { for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } return fn(); };
const CHECKS = Object.fromEntries(['same_space', 'style_vs_sample', 'ethnicity', 'base_image', 'count_orientation', 'no_text', 'color_temp', 'appearance_vs_desc'].map((k) => [k, { ok: true, note: '看过' }]));
const row = (item, ok) => ({ item, expected: 'x', seen: '看到了', ok });

test('B/C 两段走：方向不对从头重画；方向对了锁成底图，之后只在底图上局部改，过了就是这一格的定稿', async () => {
  const name = 'L05_MV·城市公交车·车内（通用）·多视角定义图';
  const p = core.Projects.create({ name: 'ts-' + Math.random().toString(36).slice(2, 6), auto_script: false });
  const a = core.Assets.create(p.id, { category: 'scene', name, description: '多视角定义图（_MV）：空场不带人' });
  G.mergeGapList(p.id, { items: [{ kind: 'scene', name, requirement: '多视角' }] });
  const doc = G.getGapList(p.id); doc.items[0].asset_id = a.id; fs.writeFileSync(path.join(core.projectDir(p.id), 'asset_gaps', 'gaps.json'), JSON.stringify(doc));
  const A = single(path.join(tmp, 'A.png'));
  const w = W.loadWork(p.id);
  w.items[a.id] = { name, lane: 'scene', steps: ['A'], stepIdx: 0, step: 'A', round: 1, approved: { A, C: A, D: A }, returns: [], history: [], status: 'parallel', thread: '', children: [a.id + '#B'] };
  w.items[a.id + '#B'] = { name, lane: 'scene', steps: ['B'], stepIdx: 0, step: 'B', round: 1, approved: { A }, returns: [], history: [], parent: a.id, status: 'next_step', thread: '' };
  W.saveWork(p.id, w);
  const sent = []; const cps = [];
  const reviews = [
    { verdict: 'return', checklist: [row('方向', false)], return_note: '机位朝前了，要朝车尾' },
    { verdict: 'return', checklist: [row('方向', true), row('座位数', false)], return_note: '中门前多两个座位，删掉' },
    { verdict: 'pass', checklist: [row('方向', true), row('几何对原图', true)] },
  ];
  const d = {
    send: async (session, text, extra) => { sent.push({ session, text, extra }); return { ok: true, confirmed: true }; },
    put: async () => ({ ok: true }), list: async (x) => H.h3List(x), get: async (r, l) => H.h3Get(r, l), historyHas: async () => true,
    runReview: async ({ jobId }) => { const cp = core.Jobs.get(jobId).checkpoint; cps.push(cp); fs.writeFileSync(RV.reviewResultPath(p.id, cp), JSON.stringify({ checks: CHECKS, ...reviews.shift() })); },
    agentId: 'claude', cellSpec: async () => ({ text: '' }),
  };
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, d);
  assert.equal(sent.length, 1); assert.equal(sent[0].extra.images.length, 0, '第 1 轮从头画');
  single(path.join(H.h3Root(), sent[0].extra.outFile), 'mandelbrot=s=640x360');
  await AI.tick(p.id, d);
  await waitFor(() => sent.length === 2);
  assert.ok(cps[0].two_stage, '审图知道要先判方向'); assert.ok(!cps[0].edit);
  // 方向不对：第 2 轮还是从头画，没有锁
  assert.equal(sent[1].extra.images.length, 0); assert.doesNotMatch(sent[1].text, /局部修改/);
  assert.equal(W.loadWork(p.id).items[a.id + '#B'].lock, undefined);
  const r2 = single(path.join(H.h3Root(), sent[1].extra.outFile), 'testsrc=s=640x360:d=1');
  await AI.tick(p.id, d);
  await waitFor(() => sent.length === 3);
  // 方向对了、细节退回：锁成底图，第 3 轮在它上面局部改
  const it3 = W.loadWork(p.id).items[a.id + '#B'];
  assert.ok(it3.lock && fs.existsSync(it3.lock.src)); assert.equal(it3.lock.round, 2);
  assert.equal(sent[2].extra.images.length, 1); assert.equal(sent[2].extra.images[0], it3.lock.src);
  assert.match(sent[2].text, /局部修改/); assert.match(sent[2].text, /锁定的底图/); assert.match(sent[2].text, /多两个座位/);
  assert.match(path.basename(sent[2].extra.outFile), /_lockB_r3_/);
  touch(r2, path.join(H.h3Root(), sent[2].extra.outFile));
  await AI.tick(p.id, d);
  await waitFor(() => W.loadWork(p.id).items[a.id].approved.B);
  assert.ok(cps[2].edit && cps[2].locked_base, '局部改那一轮按局部修改审'); assert.ok(cps[2].approved.ORIG && cps[2].approved.OVERLAY && cps[2].approved.DIFF);
  assert.ok(cps[2].edit_drift < AI.EDIT_DRIFT_MAX);
  assert.match(path.basename(W.loadWork(p.id).items[a.id].approved.B), /_lockB_r3_/);
  await AI.setRunning(p.id, false);
});

test('审图：B/C 从头画的一轮要写「方向」一行；方向不过不能判过', () => {
  const ck = Object.fromEntries(['same_space', 'style_vs_sample', 'ethnicity', 'base_image', 'count_orientation', 'no_text', 'color_temp', 'appearance_vs_desc'].map((k) => [k, { ok: k === 'ethnicity' || k === 'base_image' || k === 'appearance_vs_desc' ? 'na' : true, note: 'x' }]));
  const rows = [row('墙', true), row('窗', true), row('门', true)];
  assert.match(RV.validateReview({ verdict: 'return', checks: ck, checklist: rows, return_note: 'x' }, { step: 'B', isMv: true, twoStage: true }), /方向/);
  assert.match(RV.validateReview({ verdict: 'pass', checks: ck, checklist: [row('方向', false), ...rows] }, { step: 'B', isMv: true, twoStage: true }), /只能是 return/);
  assert.equal(RV.validateReview({ verdict: 'pass', checks: ck, checklist: [row('方向', true), ...rows] }, { step: 'B', isMv: true, twoStage: true }), '');
});

test('提示词写的机位朝向：camera … looking / facing 北东南西', async () => {
  const R = await import('../lib/core/refs.js');
  assert.equal(R.promptYaw('The camera stands by the glass railing, looking west across the corridor.'), 270);
  assert.equal(R.promptYaw('[Shot 1] 0-5s: the camera stands on the window side, facing him and looking south, eye level'), 180);
  assert.equal(R.promptYaw('Jiang Che looks north. No camera direction here.'), null);
  assert.equal(R.promptYaw(''), null);
});

test('有锚点照片就不送空场底图（底图是 _MV A 格，朝向固定，反打镜会被它带偏）；没锚点照旧送', async () => {
  const R = await import('../lib/core/refs.js');
  const refs = [{ type: 'image', label: '江澈' }, { type: 'image', emptyPlate: true, label: '上班满员（场景背景，空场底图）' }, { type: 'image', sceneMv: 'anchor', label: '本地点照片（朝南拍）' }];
  assert.deepEqual(R.dropPlatesWithAnchors(refs), ['上班满员（场景背景，空场底图）']);
  assert.equal(refs.length, 2); assert.ok(!refs.some((r) => r.emptyPlate));
  const refs2 = [{ type: 'image', label: '江澈' }, { type: 'image', emptyPlate: true, label: '底图' }];
  assert.deepEqual(R.dropPlatesWithAnchors(refs2), []); assert.equal(refs2.length, 2);
});

test('人工退回带 lock：B 格最新一轮的图锁成底图，下一轮以它为 <Picture 1> 局部改', async () => {
  const name = 'L08_MV·沿街人行道·多视角定义图';
  const p = core.Projects.create({ name: 'tl-' + Math.random().toString(36).slice(2, 6), auto_script: false });
  const a = core.Assets.create(p.id, { category: 'scene', name, description: '多视角定义图（_MV）：空场不带人' });
  G.mergeGapList(p.id, { items: [{ kind: 'scene', name, requirement: '多视角' }] });
  const doc = G.getGapList(p.id); doc.items[0].asset_id = a.id; fs.writeFileSync(path.join(core.projectDir(p.id), 'asset_gaps', 'gaps.json'), JSON.stringify(doc));
  const A = single(path.join(tmp, 'A2.png')); const last = single(path.join(tmp, 'B_r3.png'), 'testsrc=s=640x360:d=1');
  const w = W.loadWork(p.id);
  w.items[a.id] = { name, lane: 'scene', steps: ['A'], stepIdx: 0, step: 'A', round: 1, approved: { A, C: A, D: A }, returns: [], history: [], status: 'parallel', thread: '', children: [a.id + '#B'] };
  w.items[a.id + '#B'] = { name, lane: 'scene', steps: ['B'], stepIdx: 0, step: 'B', round: 3, file: last, approved: { A }, returns: [], history: [], parent: a.id, status: 'needs_human', thread: '' };
  W.saveWork(p.id, w);
  const sent = [];
  const d = { send: async (s, text, extra) => { sent.push({ text, extra }); return { ok: true, confirmed: true }; }, put: async () => ({ ok: true }), list: async (x) => H.h3List(x), get: async (r, l) => H.h3Get(r, l), historyHas: async () => true, runReview: async () => {}, agentId: 'claude', cellSpec: async () => ({ text: '' }) };
  await assert.rejects(AI.manualReturn(p.id, a.id, { note: 'x', step: 'A', lock: true }, d), /B\/C/);
  const r = await AI.manualReturn(p.id, a.id + '#B', { note: '画里的人全部去掉，方向、地面、天色、树池不动', lock: true }, d);
  assert.ok(r.locked_from && fs.existsSync(r.locked_from));
  assert.equal(sent.length, 1); assert.equal(sent[0].extra.images[0], r.locked_from);
  assert.match(sent[0].text, /锁定的底图/); assert.match(sent[0].text, /人全部去掉/);
  assert.match(path.basename(sent[0].extra.outFile), /_lockB_r4_/);
});

test('人工退回 lock_round：锁更早一轮（第 5–7 轮方向又错了，锁方向对的第 2 轮）；没有那一轮报错', async () => {
  const name = 'L10_MV·门前广场·多视角定义图';
  const p = core.Projects.create({ name: 'tr-' + Math.random().toString(36).slice(2, 6), auto_script: false });
  const a = core.Assets.create(p.id, { category: 'scene', name, description: '多视角定义图（_MV）：空场不带人' });
  G.mergeGapList(p.id, { items: [{ kind: 'scene', name, requirement: '多视角' }] });
  const doc = G.getGapList(p.id); doc.items[0].asset_id = a.id; fs.writeFileSync(path.join(core.projectDir(p.id), 'asset_gaps', 'gaps.json'), JSON.stringify(doc));
  const A = single(path.join(tmp, 'A4.png')); const last = single(path.join(tmp, 'B_r5.png'), 'testsrc=s=640x360:d=1');
  const rdir = path.join(core.projectDir(p.id), 'asset_gaps', 'rounds', a.id); fs.mkdirSync(rdir, { recursive: true });
  fs.copyFileSync(A, path.join(rdir, 'B_r2_' + a.id.slice(0, 8) + '_B_r2_x.png'));
  const w = W.loadWork(p.id);
  w.items[a.id] = { name, lane: 'scene', steps: ['A'], stepIdx: 0, step: 'A', round: 1, approved: { A, C: A, D: A }, returns: [], history: [], status: 'parallel', thread: '', children: [a.id + '#B'] };
  w.items[a.id + '#B'] = { name, lane: 'scene', steps: ['B'], stepIdx: 0, step: 'B', round: 5, file: last, approved: { A }, returns: [], history: [], parent: a.id, status: 'needs_human', thread: '' };
  W.saveWork(p.id, w);
  const sent = [];
  const d = { send: async (s, text, extra) => { sent.push({ text, extra }); return { ok: true, confirmed: true }; }, put: async () => ({ ok: true }), list: async (x) => H.h3List(x), get: async (r, l) => H.h3Get(r, l), historyHas: async () => true, runReview: async () => ({ verdict: 'pass' }) };
  await assert.rejects(AI.manualReturn(p.id, a.id + '#B', { note: 'x', lock: true, lock_round: 9 }, d), /第 9 轮/);
  const r = await AI.manualReturn(p.id, a.id + '#B', { note: '西侧补一棵行道树和矮花坛，其余不动', lock: true, lock_round: 2 }, d);
  assert.equal(path.basename(r.locked_from), 'lock_B_r2.png');
  assert.equal(sent[sent.length - 1].extra.images[0], r.locked_from);
});

test('空场审图附四块放大图 Z1–Z4；人工退回重新给 MAX_ROUNDS 轮，第 6 轮退回一次不直接停在需人工', async () => {
  const name = 'L09_MV·门前广场·多视角定义图';
  const p = core.Projects.create({ name: 'tz-' + Math.random().toString(36).slice(2, 6), auto_script: false });
  const a = core.Assets.create(p.id, { category: 'scene', name, description: '多视角定义图（_MV）：空场不带人' });
  G.mergeGapList(p.id, { items: [{ kind: 'scene', name, requirement: '多视角' }] });
  const doc = G.getGapList(p.id); doc.items[0].asset_id = a.id; fs.writeFileSync(path.join(core.projectDir(p.id), 'asset_gaps', 'gaps.json'), JSON.stringify(doc));
  const A = single(path.join(tmp, 'A3.png')); const last = single(path.join(tmp, 'B_r6.png'), 'testsrc=s=640x360:d=1');
  const w = W.loadWork(p.id);
  w.items[a.id] = { name, lane: 'scene', steps: ['A'], stepIdx: 0, step: 'A', round: 1, approved: { A, C: A, D: A }, returns: [], history: [], status: 'parallel', thread: '', children: [a.id + '#B'] };
  w.items[a.id + '#B'] = { name, lane: 'scene', steps: ['B'], stepIdx: 0, step: 'B', round: 6, file: last, approved: { A }, returns: [], history: [], parent: a.id, status: 'needs_human', thread: '' };
  W.saveWork(p.id, w);
  const sent = []; const cps = [];
  const reviews = [{ verdict: 'return', checklist: [row('方向', false)], return_note: '朝向错' }];
  const d = { send: async (s, text, extra) => { sent.push({ text, extra }); return { ok: true, confirmed: true }; }, put: async () => ({ ok: true }), list: async (x) => H.h3List(x), get: async (r, l) => H.h3Get(r, l), historyHas: async () => true,
    runReview: async ({ jobId }) => { const cp = core.Jobs.get(jobId).checkpoint; cps.push(cp); fs.writeFileSync(RV.reviewResultPath(p.id, cp), JSON.stringify({ checks: CHECKS, ...reviews.shift() })); }, agentId: 'claude', cellSpec: async () => ({ text: '' }) };
  await AI.setRunning(p.id, true);
  await AI.manualReturn(p.id, a.id + '#B', { note: '从头画，先把方向画对' }, d);
  assert.equal(sent.length, 1);
  single(path.join(H.h3Root(), sent[0].extra.outFile), 'mandelbrot=s=640x360');
  await AI.tick(p.id, d);
  await waitFor(() => sent.length === 2);
  for (const k of ['Z1', 'Z2', 'Z3', 'Z4']) assert.ok(cps[0].approved[k] && fs.existsSync(cps[0].approved[k]), k);
  assert.equal(W.loadWork(p.id).items[a.id + '#B'].round, 8, '退回后接着出第 8 轮，没停在需人工');
  await AI.setRunning(p.id, false);
});
