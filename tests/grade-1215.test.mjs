// 本机调色（总导 12-15）：只剩光色不对的局部修改格不再交 H3 重画，按五档本机调颜色和明暗，像素位置不动；最多两档。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-grade-'));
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
const cps = [];
function deps(p, sent, verdicts) {
  return {
    send: async (session, text, extra) => { sent.push({ session, text, extra }); return { ok: true, confirmed: true }; },
    put: async () => ({ ok: true }), list: async (d) => H.h3List(d), get: async (r, l) => H.h3Get(r, l), historyHas: async () => true,
    runReview: async ({ jobId }) => { const cp = core.Jobs.get(jobId).checkpoint; const v = verdicts.shift() || 'pass';
      const o = typeof v === 'string' ? { verdict: v } : v; cps.push(cp);
      fs.writeFileSync(RV.reviewResultPath(p.id, cp), JSON.stringify({ checks: CHECKS, return_note: o.verdict === 'return' ? '天色还是白天' : '', ...o })); },
    agentId: 'claude', cellSpec: async () => ({ text: '' }),
  };
}


const GEO = { item: '几何对原图', expected: '只有要改的地方变了', seen: '建筑、长椅、灯位置都没动', ok: true };

test('五档调色：只改颜色和明暗，尺寸不变、轮廓不挪；档名不对报错', async () => {
  const G2 = await import('../lib/agent/asset-grade.js');
  const s = single(path.join(tmp, 'gs.png'));
  for (const p of G2.GRADE_NAMES) {
    const r = G2.gradeImage(s, path.join(tmp, 'gs_' + p + '.png'), p, 2);
    const d = AI.geometryDrift(s, r.out);
    assert.ok(d.drift < AI.EDIT_DRIFT_MAX, p + ' drift=' + d.drift);
    const sz = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', r.out]).toString().trim();
    assert.equal(sz, '640,360');
  }
  assert.throws(() => G2.gradeImage(s, path.join(tmp, 'x.png'), '黄昏', 1), /没有这一档/);
});

test('局部修改审图判「几何、内容对，只剩光色」填 grade：不再派 H3，本机调色后再审；夜景审图带「像夜里吗」；过了替换', async () => {
  const { p, a, rel } = setup('L09_MV·步道·多视角定义图', single(path.join(tmp, 'n1.png')));
  await AI.cellEdit(p.id, a.id, { note: '天色和光线改成夜八点多，天空深藏青、路灯亮', step: 'A' });
  const sent = []; cps.length = 0;
  const d = deps(p, sent, [{ verdict: 'return', grade: '夜景路灯', checklist: [GEO] }, 'pass']);
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, d);
  touch(single(path.join(tmp, 'n1b.png')), path.join(H.h3Root(), sent[0].extra.outFile));
  await AI.tick(p.id, d);
  const it = await waitFor(() => { const x = W.loadWork(p.id).items[a.id + '#editA']; return x && x.status === 'passed' && x; });
  assert.ok(it, '调色后审过');
  assert.equal(sent.length, 1, '没有再派 H3');
  assert.deepEqual({ preset: cps[1].grade.preset, level: cps[1].grade.level }, { preset: '夜景路灯', level: 1 });
  assert.match(path.basename(it.file), /_grade_夜景路灯1\.png$/);
  assert.notEqual(core.Assets.get(a.id).image_path, rel);
  const prompt = RV.buildReviewAgentPrompt({ project: { name: 'x' }, cp: cps[1] }).join ? RV.buildReviewAgentPrompt({ project: { name: 'x' }, cp: cps[1] }).join('\n') : String(RV.buildReviewAgentPrompt({ project: { name: 'x' }, cp: cps[1] }));
  assert.match(prompt, /像夜里吗/);
  await AI.setRunning(p.id, false);
});

test('调色最多两档：两次都不够就需人工；调过色退回却没填 grade（毛病不在光色）也需人工', async () => {
  const { p, a } = setup('L10_MV·露台·多视角定义图', single(path.join(tmp, 'n2.png')));
  await AI.cellEdit(p.id, a.id, { note: '改成夜里', step: 'A' });
  const sent = []; cps.length = 0;
  const R = { verdict: 'return', grade: '夜景路灯', checklist: [GEO] };
  const d = deps(p, sent, [R, R, R]);
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, d);
  touch(single(path.join(tmp, 'n2b.png')), path.join(H.h3Root(), sent[0].extra.outFile));
  await AI.tick(p.id, d);
  const it = await waitFor(() => { const x = W.loadWork(p.id).items[a.id + '#editA']; return x && x.status === 'needs_human' && x; });
  assert.ok(it); assert.match(it.note, /本机调色 2 次仍不过/); assert.equal(sent.length, 1);
  assert.equal(it.history.filter((h) => h.action === 'graded').length, 2);
  await AI.setRunning(p.id, false);

  const b = setup('L11_MV·院门·多视角定义图', single(path.join(tmp, 'n3.png')));
  await AI.cellEdit(b.p.id, b.a.id, { note: '改成夜里', step: 'A' });
  const sent2 = [];
  const d2 = deps(b.p, sent2, [R, { verdict: 'return', return_note: '门牌字变了' }]);
  await AI.setRunning(b.p.id, true);
  await AI.tick(b.p.id, d2);
  touch(single(path.join(tmp, 'n3b.png')), path.join(H.h3Root(), sent2[0].extra.outFile));
  await AI.tick(b.p.id, d2);
  const it2 = await waitFor(() => { const x = W.loadWork(b.p.id).items[b.a.id + '#editA']; return x && x.status === 'needs_human' && x; });
  assert.ok(it2); assert.equal(sent2.length, 1);
  await AI.setRunning(b.p.id, false);
});

test('人工指定调色 grade_cell：以定稿格为底直接调、进审图，审过替换', async () => {
  const { p, a, rel } = setup('L12_MV·广场·多视角定义图', single(path.join(tmp, 'n4.png')));
  await assert.rejects(AI.gradeCell(p.id, a.id, { step: 'A', preset: '黄昏' }), /preset 只能是/);
  cps.length = 0;
  const r = await AI.gradeCell(p.id, a.id, { step: 'A', preset: '傍晚' }, deps(p, [], ['pass']));
  assert.equal(r.asset_id, a.id + '#editA');
  await waitFor(() => (W.loadWork(p.id).items[a.id + '#editA'] || {}).status === 'passed');
  assert.equal(cps[0].grade.preset, '傍晚');
  assert.notEqual(core.Assets.get(a.id).image_path, rel);
});

test('审图结论：grade 只用在局部修改、要配 return、几何行要过；夜景判过要写「像夜里吗」且天空、墙、灯都写到', () => {
  const base = { checks: CHECKS };
  assert.match(RV.validateReview({ ...base, verdict: 'return', grade: '夜景路灯', return_note: 'x' }, { step: 'A', isMv: true, isScene: true }) || '', /只用在局部修改/);
  assert.match(RV.validateReview({ ...base, verdict: 'return', grade: '夜景路灯', return_note: 'x', checklist: [{ ...GEO, ok: false }] }, { step: 'A', isMv: true, isScene: true, edit: true }) || '', /几何对原图这一行过了/);
  const chg = { item: '逐条改动', expected: '天色改夜', seen: '天空由白变深藏青', ok: true };
  const nightRow = { item: '像夜里吗', expected: '夜空、墙暗、灯晕', seen: '天空深藏青，白墙压暗不发亮，路灯一圈暖光', ok: true };
  assert.match(RV.validateReview({ ...base, verdict: 'pass', checklist: [GEO, chg] }, { step: 'A', isMv: true, isScene: true, edit: true, night: true }) || '', /像夜里吗/);
  assert.equal(RV.validateReview({ ...base, verdict: 'pass', checklist: [GEO, chg, nightRow] }, { step: 'A', isMv: true, isScene: true, edit: true, night: true }) || '', '');
});

test('采用以前轮次 approve round=N：只认审图判过、轮廓挪位卡也过的那一轮；采用后替换（12-15 龙津小区 C 格被旧卡误退）', async () => {
  const { p, a, rel } = setup('L13_MV·步道夜·多视角定义图', single(path.join(tmp, 'n5.png')));
  await AI.cellEdit(p.id, a.id, { note: '改成夜里', step: 'A' });
  const sent = [];
  // 第 1 轮审图判过却被（模拟的旧卡）退回：直接把结论写成 pass 再人为退一轮
  const d = deps(p, sent, ['return', { verdict: 'return', return_note: '还是不行' }]);
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, d);
  touch(single(path.join(tmp, 'n5b.png')), path.join(H.h3Root(), sent[0].extra.outFile));
  await AI.tick(p.id, d);
  await waitFor(() => sent.length === 2);
  touch(single(path.join(tmp, 'n5c.png')), path.join(H.h3Root(), sent[1].extra.outFile));
  await AI.tick(p.id, d);
  await waitFor(() => { const x = W.loadWork(p.id).items[a.id + '#editA']; return x && x.round === 3 && x.status === 'sent'; });
  await AI.setRunning(p.id, false);
  const key = a.id + '#editA';
  const w = W.loadWork(p.id); w.items[key].status = 'needs_human'; W.saveWork(p.id, w);
  const dir = path.join(core.projectDir(p.id), 'asset_gaps', 'rounds', a.id);
  await assert.rejects(AI.manualApprove(p.id, key, { reason: 'x', step: 'A', round: 2 }), /没有判过/);
  // 越过审图采用（总导 12-15）：要带 geometry_checked 和像样的理由
  await assert.rejects(AI.manualApprove(p.id, key, { reason: 'x', step: 'A', round: 2, override: true }), /越过审图/);
  await assert.rejects(AI.manualApprove(p.id, key, { reason: '短', step: 'A', round: 2, override: true, geometry_checked: true }), /越过审图/);
  const r1 = path.join(dir, 'review_edit_A_r1.json'); const j = JSON.parse(fs.readFileSync(r1, 'utf8')); j.verdict = 'pass'; fs.writeFileSync(r1, JSON.stringify(j));
  await assert.rejects(AI.manualApprove(p.id, key, { reason: 'x', step: 'A', round: 5 }), /要小于/);
  const r = await AI.manualApprove(p.id, key, { reason: '审图判过，被旧卡误退', step: 'A', round: 1 });
  assert.equal(r.adopted_round, 1); assert.ok(r.drift < AI.EDIT_DRIFT_MAX);
  const it = W.loadWork(p.id).items[key];
  assert.equal(it.status, 'passed'); assert.match(path.basename(it.file), /^A_r1_/);
  assert.notEqual(core.Assets.get(a.id).image_path, rel);
  assert.ok(fs.existsSync(path.join(dir, 'review_A_r1_adopt.json')));
});

test('采用以前轮次：要改的一块面积大、挪位卡不过的，人工核过几何带 geometry_checked 才能采用，且审图几何行要判过（12-15 后院 C 第 3 轮）', async () => {
  const { p, a } = setup('L14_MV·后院·多视角定义图', single(path.join(tmp, 'n6.png')));
  await AI.cellEdit(p.id, a.id, { note: '两盆高树冠改成矮圆冠', step: 'A' });
  const sent = [];
  const d = deps(p, sent, ['return', 'return']);
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, d);
  const big = path.join(H.h3Root(), sent[0].extra.outFile); fs.mkdirSync(path.dirname(big), { recursive: true });
  ff(['-f', 'lavfi', '-i', 'mandelbrot=s=640x360', '-frames:v', '1', big]);
  await AI.tick(p.id, d);
  await waitFor(() => sent.length === 2);
  await AI.setRunning(p.id, false);
  const key = a.id + '#editA';
  const w = W.loadWork(p.id); w.items[key].status = 'needs_human'; W.saveWork(p.id, w);
  const dir = path.join(core.projectDir(p.id), 'asset_gaps', 'rounds', a.id);
  const r1 = path.join(dir, 'review_edit_A_r1.json'); const j = JSON.parse(fs.readFileSync(r1, 'utf8')); j.verdict = 'pass'; fs.writeFileSync(r1, JSON.stringify(j));
  await assert.rejects(AI.manualApprove(p.id, key, { reason: 'x', step: 'A', round: 1 }), /geometry_checked/);
  await assert.rejects(AI.manualApprove(p.id, key, { reason: 'x', step: 'A', round: 1, geometry_checked: true }), /几何对原图/);
  j.checklist = [GEO]; fs.writeFileSync(r1, JSON.stringify(j));
  const r = await AI.manualApprove(p.id, key, { reason: '并排核过几何没动', step: 'A', round: 1, geometry_checked: true });
  assert.equal(r.adopted_round, 1); assert.ok(r.drift >= AI.EDIT_DRIFT_MAX);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'review_A_r1_adopt.json'), 'utf8')).geometry_checked, true);
});

test('_MV 母单停在拼板核对（需人工）：某格局部修改审过后自动用新格重拼、再核一次；也能人工重拼（12-15 L01 走廊）', async () => {
  const { p, a } = setup('L15_MV·走廊·多视角定义图', single(path.join(tmp, 'm0.png')));
  const cells = Object.fromEntries(['A', 'B', 'C', 'D'].map((s, i) => [s, single(path.join(tmp, 'mc' + i + '.png'))]));
  const w = W.loadWork(p.id);
  w.items[a.id] = { name: 'L15_MV·走廊·多视角定义图', lane: '场景', steps: ['A', 'B', 'C', 'D'], stepIdx: 3, step: 'compose', round: 1, compose_round: 1, status: 'needs_human', approved: cells, returns: [], history: [], file: path.join(tmp, 'm0.png') };
  W.saveWork(p.id, w);
  await assert.rejects(AI.recompose(p.id, 'nope'), /只用于 _MV/);
  await AI.cellEdit(p.id, a.id, { note: '饮水机挪到侧门前面', step: 'B' });
  const sent = []; cps.length = 0;
  const d = deps(p, sent, ['pass', 'return']);
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, d);
  touch(cells.B, path.join(H.h3Root(), sent[0].extra.outFile));
  await AI.tick(p.id, d);
  const par = await waitFor(() => { const x = W.loadWork(p.id).items[a.id]; return x && x.round === 2 && x; });
  assert.ok(par, '重拼了');
  assert.equal(par.step, 'compose');
  assert.ok(par.history.some((h) => h.action === 'recompose_after_edit'));
  assert.notEqual(par.approved.B, cells.B, 'B 换成了改过的格');
  await waitFor(() => cps.length >= 2);
  assert.equal(cps[1].step, 'compose');
  await AI.setRunning(p.id, false);
});
