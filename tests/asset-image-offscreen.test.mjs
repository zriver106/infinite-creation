// 出图计划只给入画过的人物派图（总导 12-10）：只在画外出声 / 只挂音色的人物不派；已派出的自动撤单；缺图单漏写 need_image 时按文字认。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-aimg-off-'));
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' }, agent: { runtime: 'claude' }, assetImage: { h3: false } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = cfgPath;
let core; let W; let AI; let G; let C;
before(async () => {
  core = await import('../lib/core/index.js');
  W = await import('../lib/core/asset-image-work.js');
  AI = await import('../lib/agent/asset-image.js');
  G = await import('../lib/core/asset-gaps.js');
  C = await import('../lib/core/onscreen-cast.js');
});

function fakeAm() {
  const sent = [];
  return { sent, send: async (session, text) => { sent.push({ session, text }); return { ok: true, confirmed: true }; }, put: async () => ({ ok: true }), list: async () => ({ ok: true, files: [] }), get: async () => ({ ok: false }), runReview: null, agentId: 'claude' };
}
function setup(name) {
  const p = core.Projects.create({ name, auto_script: false });
  core.Projects.setContextKey(p.id, W.THREADS_KEY, [{ name: '人物1', session: 's-person', lane: 'person' }]);
  return p;
}
function gaps(p, rows) {
  G.mergeGapList(p.id, { items: rows.map(({ asset_id, ...r }) => r) });
  const doc = G.getGapList(p.id);
  for (const r of rows) doc.items.find((x) => x.name === r.name).asset_id = r.asset_id;
  fs.writeFileSync(path.join(core.projectDir(p.id), 'asset_gaps', 'gaps.json'), JSON.stringify(doc));
}

test('分镜名单：某一刻入画就算入画；只在 offscreen 的算画外；追加写合并', () => {
  const p = setup('cast-1');
  const segs = [{ no: 1, moments: [{ characters: ['江澈'], offscreen: ['银行客服'] }, { characters: ['江澈', '夏宁'], offscreen: ['夏宁'] }] }];
  assert.deepEqual(C.castOfSegments(segs), { onscreen: ['江澈', '夏宁'], offscreen: ['银行客服'] });
  C.writeChapterCast(p.id, '第12章', segs);
  C.writeChapterCast(p.id, '第12章', [{ no: 2, moments: [{ characters: ['银行客服'] }] }], { merge: true });
  const c = C.readChapterCast(p.id, '第12章');
  assert.ok(c.onscreen.includes('银行客服')); assert.deepEqual(c.offscreen, []);
});

test('旧章没有名单：按台词推——只以电话那头说话、画面没写到他的算画外', () => {
  const names = { a: '江澈', b: '银行客服', c: '苏晴' };
  const shots = [
    { chapter: '第12章', character_ids: ['a', 'b'], dialogue: '江澈：你好\n银行客服（电话）：您好，这里是银行', visual: '江澈在车里接电话' },
    { chapter: '第12章', character_ids: ['a', 'c'], dialogue: '苏晴（电话）：喂', visual: '苏晴站在门口打电话，江澈回头' },
  ];
  const c = C.castOfShots(shots, (id) => names[id]);
  assert.deepEqual(c.offscreen, ['银行客服']);
  assert.ok(c.onscreen.includes('苏晴'), '画面写到了苏晴，算入画（宁可多派）');
});

test('出图计划：只在画外出声的人物不派；服装/光幕变体不按这个判；没进过分镜的照缺图单', async () => {
  const p = setup('cast-2');
  const kf = core.Assets.create(p.id, { category: 'character', name: '银行客服' });
  const lr = core.Assets.create(p.id, { category: 'character', name: '路人新' });
  const jc = core.Assets.create(p.id, { category: 'character', name: '江澈' });
  gaps(p, [
    { kind: 'character', name: '银行客服', requirement: '二十五岁女', asset_id: kf.id },
    { kind: 'character', name: '路人新', requirement: '五十岁男', asset_id: lr.id },
    { kind: 'character', name: '江澈', requirement: '主角', asset_id: jc.id },
  ]);
  C.writeChapterCast(p.id, '第12章', [{ no: 1, moments: [{ characters: ['江澈'], offscreen: ['银行客服'] }] }]);
  core.Shots.create(p.id, { idx: 1, chapter: '第12章', character_ids: [jc.id, kf.id], dialogue: '银行客服（电话）：您好' });
  const names = W.candidateRows(p.id).map((r) => r.name).sort();
  assert.deepEqual(names, ['江澈', '路人新']);
  const am = fakeAm();
  await AI.setRunning(p.id, true);
  await AI.tick(p.id, am);
  assert.ok(!am.sent.some((m) => m.text.includes('银行客服')), '银行客服不派');
});

test('已派出的只出声人物：自动撤单（在途的作废并通知原线程，需人工的直接撤），已通过的不动', async () => {
  const p = setup('cast-3');
  const a1 = core.Assets.create(p.id, { category: 'character', name: '买家' });
  const a2 = core.Assets.create(p.id, { category: 'character', name: '路人甲' });
  const a3 = core.Assets.create(p.id, { category: 'character', name: '路人乙' });
  gaps(p, [
    { kind: 'character', name: '买家', requirement: '【只建人物槽挂音色，不出图、不派 am】电话那头', need_image: false, image_requirement: 'none', reason: '只出声', asset_id: a1.id },
    { kind: 'character', name: '路人甲', requirement: '远景背景人', asset_id: a2.id },
    { kind: 'character', name: '路人乙', requirement: '远景背景人', asset_id: a3.id },
  ]);
  C.writeChapterCast(p.id, '第24章', [{ no: 1, moments: [{ characters: [], offscreen: ['路人甲', '路人乙'] }] }]);
  core.Shots.create(p.id, { idx: 1, chapter: '第24章', character_ids: [a2.id, a3.id], dialogue: '路人甲：好臭' });
  const w = W.loadWork(p.id);
  w.running = true;
  w.items[a1.id] = { name: '买家', lane: 'person', thread: '人物1', status: 'needs_human', round: 1, step: 'main', history: [] };
  w.items[a2.id] = { name: '路人甲', lane: 'person', thread: '人物1', status: 'sent', prefix: a2.id.slice(0, 8) + '_main_r1', round: 1, step: 'main', sent_at: Date.now(), history: [] };
  w.items[a3.id] = { name: '路人乙', lane: 'person', thread: '人物1', status: 'passed', round: 1, step: 'main', history: [] };
  w.threads = { 人物1: { current: a2.id } };
  W.saveWork(p.id, w);
  const am = fakeAm();
  await AI.tick(p.id, am);
  const w2 = W.loadWork(p.id);
  assert.equal(w2.items[a1.id].status, 'withdrawn');
  assert.equal(w2.items[a2.id].status, 'withdrawn');
  assert.ok(w2.voided_prefixes.includes(a2.id.slice(0, 8) + '_main_r1'));
  assert.ok(am.sent.some((m) => m.text.startsWith('【作废】「路人甲」')));
  assert.equal(w2.items[a3.id].status, 'passed');
  assert.equal(w2.threads['人物1'].current, null);
  await AI.tick(p.id, am);
  assert.equal(am.sent.filter((m) => m.text.includes('路人甲')).length, 1, '撤过的不再撤、不再派');
});

test('缺图单漏写 need_image：要求里写了不出图 / 挂音色 → 不出图、只建音色槽；「不出图标」不误认', () => {
  const p = setup('cast-4');
  G.mergeGapList(p.id, { items: [
    { kind: 'character', name: '客户经理', requirement: '【只建人物槽挂音色，不出图、不派 am】第24章电话那头' },
    { kind: 'prop', name: '手机', requirement: '屏幕上不出图标，纯色' },
  ] });
  const doc = G.getGapList(p.id);
  const kf = doc.items.find((x) => x.name === '客户经理');
  assert.equal(kf.need_image, false); assert.equal(kf.image_requirement, 'none'); assert.ok(G.isImageOptionalCharacterRow(kf));
  assert.equal(doc.items.find((x) => x.name === '手机').need_image, true);
});
