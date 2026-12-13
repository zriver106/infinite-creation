// 本机 H3-Image 线程（总导 11-28：资产出图默认走它，am 留作备用）：工作区读写、派单改写提示词出图（文生图 / 编辑多图）、
// 编排里默认派给 H3 线程（参考图走本机路径、不传 am）、am 单退回改走 H3。GPU / LLM 用替身。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-aimg-h3-'));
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
const png = (f, color = 'gray') => { fs.mkdirSync(path.dirname(f), { recursive: true }); execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=64x36', '-frames:v', '1', f]); return f; };
const waitFor = async (fn) => { for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } return fn(); };

test('无字手机视频派单不把已审资产名称生成为屏幕标题，内置和技能模板一致', () => {
  const row = { name: '江澈的手机·饭局视频（UI母版）', kind: 'prop', requirement: '手机外观照已审「江澈的手机·屏幕·银行到账短信·正视UI母版」；屏幕＝竖拍短视频，是图像，不是字。屏幕上不写任何可读字（无字幕、无标题、无说明）；只留进度条和暂停图标。' };
  for (const template of ['', '只画「{名称}」\n{要画什么}']) {
    const dispatch = W.buildDispatchText(row, { step: 'main', round: 4, template, kind: 'prop' });
    assert.match(dispatch, /这是无字 UI 母版/);
    assert.match(dispatch, /手机竖放/);
    assert.doesNotMatch(dispatch, /屏幕字（不带引号）|屏幕字逐字照写|顶部标题栏/);
  }
  assert.equal(W.uiElementHint(row.requirement), '');
});

test('有字 UI 排除底图名称，保留实际余额、付款正文和正文中的方括号', () => {
  const requirement = '手机外观照已审「江澈的手机·银行短信」；以「旧手机」为底；参照「手机正面」。顶部大字「付款成功」，金额「398.00」，正文「【灵石+100】」连【】一起写。';
  assert.equal(W.screenTextLine(requirement), '屏幕字（不带引号）：付款成功 / 398.00 / 【灵石+100】');
  const dispatch = W.buildDispatchText({ name: '手机付款（UI母版）', kind: 'prop', requirement }, { step: 'main', round: 1 });
  assert.match(dispatch, /屏幕字逐字照写/);
  assert.match(dispatch, /付款成功 \/ 398.00 \/ 【灵石\+100】/);
  assert.equal(W.uiElementHint('照已审「手机A」，参考「手机B」'), '');
});

test('缺省三个车道都有 H3 线程（人物 / 场景 / 道具UI；12-12 起每车道可多条），am 只当备用', () => {
  const t = H.h3Threads();
  assert.deepEqual([...new Set(t.map((x) => x.lane))], ['person', 'scene', 'prop']);
  assert.ok(t.every(H.isH3Thread));
  assert.equal(H.amAlso(), false);
  assert.deepEqual(H.h3Threads({ assetImage: { h3: false } }), []);
});

test('UI 改写保留原文自带括号，不能与审图的逐字要求相反', async () => {
  const text = '系统角色 UI 母版，每个【】一行，标记符号照原著保留：\n母版字：【交易系统】\n母版字：【当前累计交易次数：100】\n母版字：【祛病丸】服之可消灾除病。';
  let instruction = '';
  const output = 'The screen shows exactly: 【交易系统】\n【当前累计交易次数：100】\n【祛病丸】服之可消灾除病。';
  const result = await H.h3Render({ text, outFile: 'workspace/ic_out/literal_ui.png', kind: 'prop' }, {
    chat: async (messages) => { instruction = messages[1].content; return { content: output }; },
    generateTask: async (_cfg, wf) => {
      assert.ok(JSON.stringify(wf).includes('【当前累计交易次数：100】'), '原文符号传入生图工作流');
      return { outputs: [{ filename: 'literal.png' }] };
    },
    downloadTaskOutput: async () => fs.readFileSync(png(path.join(tmp, 'literal.png'))),
  });
  assert.ok(instruction.endsWith(text), '派单正文没有被预处理删除标点');
  assert.match(instruction, /必须保留正文中的这些符号，不能删掉/);
  assert.doesNotMatch(instruction, /绝不加引号、书名号、方括号/);
  assert.equal(result.prompt, output);
  assert.equal(fs.readFileSync(result.file + '.prompt.txt', 'utf8'), output);
});

test('普通 UI 仍排除派单和审核的包装符号，非 UI 仍不画文字', () => {
  const req = H.promptRequest('UI 母版；屏幕字：余额 / 779180；标记符号不入图。\n【退回】余额照写。', { kind: 'prop' });
  assert.match(req, /默认不把派单标题.*标记画进图/);
  assert.match(req, /不额外添加引号、书名号或方括号/);
  assert.match(H.promptRequest('无字竹茶盘', { kind: 'prop' }), /不写任何画面里的文字/);
});

test('无字视频 UI 不把引用资产名强制变成标题，仍保留原始派单供模型辨别', () => {
  const source = 'UI母版：手机外观照已审「江澈的手机·屏幕·银行到账短信·正视UI母版」。屏幕是饭局视频，只留进度条和暂停图标，不写任何可读字。';
  const req = H.promptRequest(source, { kind: 'prop' });
  assert.ok(req.endsWith(source));
  assert.match(req, /资产名称、参考图名称、文件名和角色名.*不是要显示的文字/);
  assert.match(req, /必须按无字 UI 执行/);
  assert.doesNotMatch(req, /（「屏幕字：」那一行，或【】「」里的字）/);
});

test('工作区：put / list / get，路径不许出工作区', () => {
  const src = png(path.join(tmp, 'w.png'));
  assert.equal(H.h3Put(src, 'workspace/ic_refs/a.png').ok, true);
  const ls = H.h3List('workspace/ic_refs');
  assert.ok(ls.files.some((f) => f.name === 'a.png' && f.modifiedAt));
  assert.equal(H.h3Get('workspace/ic_refs/a.png', path.join(tmp, 'back.png')).ok, true);
  assert.equal(H.h3Put(src, '../evil.png').ok, false);
});

test('出图：没附图走文生图（16:9）；附两张走编辑，第二张接 <Picture 2>；提示词由派单改写、存一份', async () => {
  const wfs = [];
  const deps = {
    chat: async (m) => ({ content: 'Photorealistic character sheet of a man. Edit <Picture 1> as needed.' }),
    uploadTaskInput: async (cfg, f, name) => name,
    generateTask: async (cfg, wf) => { wfs.push(wf); return { outputs: [{ filename: 'x.png' }] }; },
    downloadTaskOutput: async () => fs.readFileSync(png(path.join(tmp, 'gen.png'))),
  };
  const r1 = await H.h3Render({ text: '【要画什么】江澈', outFile: 'workspace/ic_out/A_r1_江澈.png', images: [], kind: 'character' }, deps);
  assert.ok(fs.existsSync(r1.file)); assert.ok(fs.existsSync(r1.file + '.prompt.txt'));
  const t2i = wfs[0]; const cond = Object.values(t2i).find((n) => n.class_type === 'MiniMaxH3ImageConditioning');
  assert.equal(cond.inputs.width * 9, cond.inputs.height * 16, '文生图画布必须精确 16:9');
  assert.equal(cond.inputs.width % 32, 0); assert.equal(cond.inputs.height % 32, 0);
  const a = png(path.join(tmp, 'ref1.png')); const b = png(path.join(tmp, 'ref2.png'));
  await H.h3Render({ text: 'x', outFile: 'workspace/ic_out/B_r2.png', images: [a, b], kind: 'scene' }, deps);
  const ed = wfs[1];
  assert.ok(ed['32'].inputs['images.image_2'], '第二张接进条件节点');
  const resize = ed['56'].inputs;
  assert.equal(resize.resize_type, 'scale dimensions');
  assert.equal(resize['resize_type.width'], cond.inputs.width);
  assert.equal(resize['resize_type.height'], cond.inputs.height);
  assert.equal(resize['resize_type.crop'], 'disabled', '底图完整保留，不能裁掉空间锚点');
  assert.equal(resize['resize_type.megapixels'], undefined);
  assert.deepEqual(ed['48'].inputs.input, ['56', 0]);
  assert.equal(resize['resize_type.width'] % ed['48'].inputs['resize_type.multiple'], 0);
  assert.equal(resize['resize_type.height'] % ed['48'].inputs['resize_type.multiple'], 0);
  assert.deepEqual(ed['50'].inputs.image, ['48', 0]);
  assert.deepEqual(ed['32'].inputs.width, ['50', 0]);
  assert.deepEqual(ed['32'].inputs.height, ['50', 1]);
});

test('编排：缺省派给 H3 线程，参考图走本机路径不传 am；回图在 H3 工作区，下一拍收图审图写回', async () => {
  const p = core.Projects.create({ name: 'h3-1', auto_script: false });
  const jc = core.Assets.create(p.id, { category: 'character', name: '江澈' });
  const cos = core.Assets.create(p.id, { category: 'costume', name: '江澈·T恤装', parent_id: jc.id });
  core.Assets.update(cos.id, { image_path: 'assets/old.png' }); png(path.join(core.projectDir(p.id), 'assets', 'old.png'));
  G.mergeGapList(p.id, { items: [{ kind: 'costume', name: '江澈·T恤装', requirement: '灰蓝T恤' }] });
  const doc = G.getGapList(p.id); doc.items[0].asset_id = cos.id; doc.items[0].base_ref = { asset_id: cos.id };
  fs.writeFileSync(path.join(core.projectDir(p.id), 'asset_gaps', 'gaps.json'), JSON.stringify(doc));
  const sent = []; const puts = [];
  const deps = {
    send: async (session, text, extra) => { sent.push({ session, text, extra }); return { ok: true, confirmed: true }; },
    put: async (l, r) => { puts.push(r); return { ok: true }; },
    list: async (dir) => H.h3List(dir), get: async (r, l) => H.h3Get(r, l), historyHas: async () => true,
    runReview: async ({ jobId }) => { const cp = core.Jobs.get(jobId).checkpoint; fs.writeFileSync(RV.reviewResultPath(p.id, cp), JSON.stringify({ verdict: 'pass', checks: Object.fromEntries(['same_space', 'style_vs_sample', 'ethnicity', 'base_image', 'count_orientation', 'no_text', 'color_temp', 'appearance_vs_desc'].map((k) => [k, { ok: true, note: '看过' }])) })); },
    agentId: 'claude', cellSpec: async () => ({ text: '' }),
  };
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, deps);
  assert.equal(sent.length, 1); assert.ok(sent[0].session.startsWith(H.H3_SESSION_PREFIX));
  assert.ok(sent[0].extra.outFile); assert.equal(puts.length, 0, 'H3 线程不往 am 工作区传图');
  assert.equal(sent[0].extra.images.length, 1, '底图作为 <Picture 1> 走本机路径');
  const it = W.loadWork(p.id).items[cos.id]; assert.equal(it.thread, 'H3·人物');
  png(path.join(H.h3Root(), sent[0].extra.outFile));   // 本机 H3 出好的图
  await AI.tick(p.id, deps);
  assert.ok(await waitFor(() => W.loadWork(p.id).items[cos.id].status === 'passed'));
  assert.notEqual(core.Assets.get(cos.id).image_path, 'assets/old.png');
  await AI.setRunning(p.id, false);
});

test('交图截断：不收不审不计轮次，下一拍重取；补全后照常收图', async () => {
  const full = png(path.join(tmp, 'full.png'));
  const cut = path.join(tmp, 'cut.png'); fs.writeFileSync(cut, fs.readFileSync(full).subarray(0, Math.floor(fs.statSync(full).size / 2)));
  assert.equal(W.imageComplete(full), true); assert.equal(W.imageComplete(cut), false);
  const p = core.Projects.create({ name: 'h3-cut', auto_script: false });
  const prop = core.Assets.create(p.id, { category: 'prop', name: '礼盒彩页' });
  G.mergeGapList(p.id, { items: [{ kind: 'prop', name: '礼盒彩页', requirement: '彩页' }] });
  const doc = G.getGapList(p.id); doc.items[0].asset_id = prop.id; fs.writeFileSync(path.join(core.projectDir(p.id), 'asset_gaps', 'gaps.json'), JSON.stringify(doc));
  let reviews = 0; const sent = [];
  const deps = { send: async (s0, t, e) => { sent.push(e); return { ok: true, confirmed: true }; }, put: async () => ({ ok: true }), list: async (d) => H.h3List(d), get: async (r, l) => H.h3Get(r, l), historyHas: async () => true, runReview: async () => { reviews++; }, agentId: 'claude', cellSpec: async () => ({ text: '' }) };
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, deps);
  const out = path.join(H.h3Root(), sent[0].outFile); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.copyFileSync(cut, out);
  await AI.tick(p.id, deps);
  let it = W.loadWork(p.id).items[prop.id];
  assert.equal(it.round, 1); assert.equal(it.incomplete, 1); assert.equal(reviews, 0); assert.notEqual(it.status, 'reviewing');
  fs.copyFileSync(full, out);
  await AI.tick(p.id, deps);
  it = W.loadWork(p.id).items[prop.id];
  assert.ok(it.file && fs.existsSync(it.file)); assert.equal(it.incomplete, 0);
  await AI.setRunning(p.id, false);
});

test('并发：tick 卡在收图时人工 start/allow，tick 写回不覆盖人工改动（站位 11-28）', async () => {
  const p = core.Projects.create({ name: 'h3-lock', auto_script: false });
  const prop = core.Assets.create(p.id, { category: 'prop', name: '彩页' });
  G.mergeGapList(p.id, { items: [{ kind: 'prop', name: '彩页', requirement: 'x' }] });
  const doc = G.getGapList(p.id); doc.items[0].asset_id = prop.id; fs.writeFileSync(path.join(core.projectDir(p.id), 'asset_gaps', 'gaps.json'), JSON.stringify(doc));
  let release; const slow = new Promise((r) => { release = r; });
  const deps = { send: async () => ({ ok: true, confirmed: true }), put: async () => ({ ok: true }), list: async () => { await slow; return { ok: true, files: [] }; }, get: async () => ({ ok: false }), historyHas: async () => true, runReview: async () => {}, agentId: 'claude', cellSpec: async () => ({ text: '' }) };
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, deps);                       // 先派出去，下一拍会卡在收图
  const t = AI.tick(p.id, deps);                   // 卡住
  const s = AI.setRunning(p.id, true, { allow: ['a1', 'a2', prop.id] });   // 人工在这时改 allow
  release(); await t; await s;
  assert.deepEqual(W.loadWork(p.id).allow, ['a1', 'a2', prop.id]);
  await AI.setRunning(p.id, false);
});

test('服装单：人物在本项目已有主图，底图改用这张（同一张脸），不用前作旧图', async () => {
  const p = core.Projects.create({ name: 'h3-face', auto_script: false });
  const old = core.Projects.create({ name: 'old-proj', auto_script: false });
  const oldA = core.Assets.create(old.id, { category: 'costume', name: '旧服装', parent_id: core.Assets.create(old.id, { category: 'character', name: '何' }).id });
  const ch = core.Assets.create(p.id, { category: 'character', name: '何启航' });
  core.Assets.update(ch.id, { image_path: 'assets/he.png' }); png(path.join(core.projectDir(p.id), 'assets', 'he.png'));
  const cos = core.Assets.create(p.id, { category: 'costume', name: '何启航·聚会装', parent_id: ch.id });
  G.mergeGapList(p.id, { items: [{ kind: 'costume', name: '何启航·聚会装', requirement: '西装' }] });
  const doc = G.getGapList(p.id); doc.items[0].asset_id = cos.id; doc.items[0].base_ref = { asset_id: oldA.id };
  fs.writeFileSync(path.join(core.projectDir(p.id), 'asset_gaps', 'gaps.json'), JSON.stringify(doc));
  W.applyStageBaseRefs(p.id);
  assert.equal(G.getGapList(p.id).items[0].base_ref.asset_id, ch.id);
});
