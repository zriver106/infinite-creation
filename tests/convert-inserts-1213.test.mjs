import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-conv-'));
process.env.IC_DATA_DIR = TMP;
const core = await import('../lib/core/index.js');
const IC = await import('../lib/core/insert-convert.js');
const PW = await import('../lib/agent/prompt-write-mcp.js');
const RF = await import('../lib/agent/review-fix.js');
const OL = await import('../lib/core/offscreen-lines.js');

const SMS = '插入：「爸」「同学那边订了多少礼盒？」「明天仓里要不要留货？」。后座。韩子骁掏出手机，屏幕上是父亲的消息。';

test('分类与原文（总导 12-13 分类表）', () => {
  assert.equal(IC.classifyInsert(SMS), 'message');
  assert.equal(IC.classifyInsert('插入：「程晓棠 来电」。载体：江澈的手机屏幕'), 'call');
  assert.equal(IC.classifyInsert('插入：【当前累计交易次数：10】。光幕正面'), 'panel');
  assert.equal(IC.classifyInsert('插入：余额 4,736,218.50元。手机银行App'), 'money');
  assert.equal(IC.classifyInsert('插入：「6:00」。载体：江澈的手机锁屏'), 'time');
  assert.equal(IC.classifyInsert('插入：「乙方签字：江澈」。茶几上摊开的纸质购房合同'), 'paper');
  assert.deepEqual(IC.insertQuotes(SMS), ['爸', '同学那边订了多少礼盒？', '明天仓里要不要留货？']);
  assert.deepEqual(IC.insertQuotes('插入：已结清。手机屏幕插入镜'), ['已结清']);
});

test('转人物镜落库：标普通镜、清提示词、改硬切，下一镜不再接插入镜前一镜尾帧；保留的金额改 1.5 秒', () => {
  const p = core.Projects.create({ name: 'conv' });
  const ch = core.Chapters.list(p.id)[0];
  const hz = core.Assets.create(p.id, { category: 'character', name: '韩子骁' });
  core.Assets.update(hz.id, { image_path: 'assets/characters/hz.png' });
  const a = core.Shots.create(p.id, { chapter: ch.title, idx: 1, visual: '韩子骁上车', status: 'done', video_path: 'x.mp4', character_ids: [hz.id] });
  const b = core.Shots.create(p.id, { chapter: ch.title, idx: 2, visual: SMS, mode: 'ui_insert', duration: 2, video_prompt: 'old' });
  const c = core.Shots.create(p.id, { chapter: ch.title, idx: 3, visual: '许曼宁坐到他旁边', status: 'done' });
  const d = core.Shots.create(p.id, { chapter: ch.title, idx: 4, visual: '插入：「到账 9,000,000.00元」。手机', mode: 'ui_insert', duration: 2 });
  core.Shots.setCutIn(c.id, { state: 'head', reason: '接插入镜前一镜' });
  const plan = IC.planConvertInserts(core.Shots.list(p.id), { keepIds: [d.id] });
  assert.deepEqual(plan.convert.map((x) => x.shot.id), [b.id]); assert.deepEqual(plan.keep.map((x) => x.id), [d.id]);
  core.withWriteContext('t', () => IC.applyConvertInserts(p.id, ch.title, plan));
  const b2 = core.Shots.get(b.id);
  assert.equal(b2.mode, ''); assert.equal(b2.video_prompt, '');
  assert.deepEqual(b2.character_ids, [hz.id]); assert.equal(Number(b2.duration), 6);
  assert.equal(IC.isConvertPending(b2), true);
  assert.equal(JSON.parse(b2.cut_in).state, 'none');
  assert.equal(JSON.parse(core.Shots.get(c.id).cut_in).state, 'none');
  assert.equal(Number(core.Shots.get(d.id).duration), 1.5);
  // review-fix：转来的镜先改画面
  assert.equal(RF.needsVisual(b2), true);
  assert.equal(RF.needsVisual({ ...b2, visual: '后座，从韩子骁身后拍他手里的手机' }), false);
  assert.equal(IC.isInsertShot(core.Shots.get(a.id)), false);
});

test('S-030 念白行：发信人是人物名、原文一字不差（标点不计）', () => {
  const q = IC.insertQuotes(SMS); const names = ['韩子骁', '韩志成', '许曼宁'];
  assert.deepEqual(PW.checkVoiceLines('韩志成（短信）：同学那边订了多少礼盒？明天仓里要不要留货？', q, names).lines, ['韩志成（短信）：同学那边订了多少礼盒？明天仓里要不要留货？']);
  assert.match(PW.checkVoiceLines('韩志成（短信）：同学那边订了多少礼盒，你快说', q, names).error, /不在原插入镜/);
  assert.match(PW.checkVoiceLines('父亲（短信）：同学那边订了多少礼盒？', q, names).error, /不是本项目的人物名/);
  assert.match(PW.checkVoiceLines('韩志成：同学那边订了多少礼盒？', q, names).error, /格式/);
});

test('（短信）算画外台词，发信人本人音色念', () => {
  assert.equal(OL.isOffscreenLine('韩志成（短信）：同学那边订了多少礼盒？'), true);
  assert.equal(OL.isOffscreenPersonLine('韩志成（短信）：同学那边订了多少礼盒？'), true);
});

test('画面以「插入：」开头的镜带 insert 条件，读改编规则书 S3', async () => {
  const RB = await import('../lib/core/rule-book.js');
  assert.ok(RB.shotConditions({ visual: SMS, mode: '' }, {}).has('insert'));
  assert.ok(!RB.shotConditions({ visual: '韩子骁上车' }, {}).has('insert'));
});

test('时长：短信留够发信人念完，金额 3 秒；念数字可用心声或系统一句（22-19 2 秒念 20 字太赶）', () => {
  assert.equal(IC.convertDuration({ visual: SMS, duration: 2 }, 'message'), 6);
  assert.equal(IC.convertDuration({ visual: '插入：余额 4,736,218.50元。', duration: 2 }, 'money'), 3);
  assert.equal(IC.convertDuration({ visual: '插入：「6:00」', duration: 2 }, 'time'), 3);
  const q = IC.insertQuotes('插入：余额 4,736,218.50元。'); const names = ['江澈'];
  assert.deepEqual(PW.checkVoiceLines('江澈（心声）：四百七十多万', q, names, { numberOk: true }).lines, ['江澈（心声）：四百七十多万']);
  assert.deepEqual(PW.checkVoiceLines('系统：余额四百七十三万六千', q, names, { numberOk: true }).lines, ['系统：余额四百七十三万六千']);
  assert.match(PW.checkVoiceLines('江澈（心声）：真不错啊', q, names, { numberOk: true }).error, /没有数字/);
  assert.deepEqual(PW.checkVoiceLines('江澈：四百七十多万', q, names, { numberOk: true }).lines, ['江澈：四百七十多万']);
  assert.match(PW.checkVoiceLines('江澈（心声）：四百七十多万', q, names).error, /格式/);
});

test('验收：（短信）台词算画外，不要求发信人在画里（22-19 误判）', async () => {
  const CQ = await import('../lib/agent/clip-qa.js');
  assert.deepEqual(CQ.dialogueLinesOfShot({ dialogue: '韩志成（短信）：同学那边订了多少礼盒？' }), ['韩志成（画外）：同学那边订了多少礼盒？']);
});

test('验收：分镜里有人，画里一个人都没有判空镜（panel 硬项，总导 12-13 24-28）', async () => {
  const CQ = await import('../lib/agent/clip-qa.js');
  const p = CQ.qaPrompt({ space: 'x', faceNames: ['江澈'], faceImages: 1 });
  assert.match(String(p.text || p), /④分镜写了江澈在场/);
});

test('转出来的画面要拍到人、不只拍手、不写数字（12-13 26-6、26-20、6-16）', () => {
  const e = PW.convertVisualError;
  assert.match(e('视线切。接待台面上，一部刚挂断的手机平放着，屏幕亮着。', ['江澈']), /没写到本镜的人物/);
  assert.match(e('人行道上，江澈手里的手机亮着地图，只见握着它的手指。', ['江澈']), /只拍了手/);
  assert.match(e('江澈身后略高处，锁屏亮着，时间 14:52。', ['江澈']), /14:52/);
  assert.equal(e('江澈身后略高处过肩，他看一眼亮着的锁屏（字后期合成），拇指一按熄屏，抬头。', ['江澈']), '');
});

test('没绑人的插入镜：同场同地点接上一镜的人；跨场按原文写到的人；都查不出就不转、退回（总导 12-13）', () => {
  const p = core.Projects.create({ name: 'conv-owner' });
  const ch = core.Chapters.list(p.id)[0];
  const jc = core.Assets.create(p.id, { category: 'character', name: '江澈' });
  const hz = core.Assets.create(p.id, { category: 'character', name: '韩志成' });
  for (const a of [jc, hz]) core.Assets.update(a.id, { image_path: 'assets/characters/' + a.id + '.png' });   // 补人只绑出过图的
  const sa = core.Assets.create(p.id, { category: 'scene', name: '服务大厅' });
  const sb = core.Assets.create(p.id, { category: 'scene', name: '人行道' });
  const mk = (idx, o) => core.Shots.create(p.id, { chapter: ch.title, idx, duration: 2, ...o });
  mk(1, { visual: '江澈在接待台挂断电话', scene_name: '服务大厅·日', scene_ids: [sa.id], character_ids: [jc.id] });
  const s2 = mk(2, { visual: '插入：通话时长「02:00」。台面上的手机', scene_name: '服务大厅·日', scene_ids: [sa.id], mode: 'ui_insert' });
  mk(3, { visual: '韩志成在大厅门口抽烟', scene_name: '服务大厅·日', scene_ids: [sa.id], character_ids: [hz.id] });
  const s4 = mk(4, { visual: '插入：地图「步行一公里」。手机地图', scene_name: '人行道·日', scene_ids: [sb.id], mode: 'ui_insert' });
  const s5 = mk(5, { visual: '插入：地图「到了」。江澈手里的手机', scene_name: '人行道·日', scene_ids: [sb.id], mode: 'ui_insert' });
  const plan = IC.planConvertInserts(core.Shots.list(p.id), {});
  const r = core.withWriteContext('t', () => IC.applyConvertInserts(p.id, ch.title, plan));
  assert.deepEqual(core.Shots.get(s2.id).character_ids, [jc.id]);            // 同场：接上一镜
  assert.deepEqual(r.owner_from_rewrite.map((u) => u.id), [s4.id]);            // 跨场、原文没写人：照样转，交给分镜改写定人
  assert.equal(core.Shots.get(s4.id).mode, '');
  assert.deepEqual(core.Shots.get(s4.id).character_ids, []);                   // 没把上一场的韩志成带过来
  assert.deepEqual(core.Shots.get(s5.id).character_ids, [jc.id]);             // 上一镜同场但没人：按原文写到的江澈
});

test('转出来的 sub_shots 不留屏幕数字和【必见】字条（12-13 14-9 验收照字条要余额读得清）', () => {
  const e = PW.convertVisualError; const V = '江澈坐在沙发上，低头看手机，屏幕亮着，字后期合成。';
  assert.match(e(V, ['江澈'], '0-2s：江澈身后略高处推近手机｜【必见：余额 4,7xx,xxx.xx元（四百七十多万）】'), /必见/);
  assert.equal(e(V, ['江澈'], '0-2s：江澈身后略高处推近手机，屏幕字后期合成。｜2-3s：近景，他眉头一动。'), '');
});

test('只绑了系统的面板镜也补人；S-029 按人名比，变体资产不算加人；数字念白不限金额时间（12-13 24-28、26-20、26-6 存稿一直被退）', () => {
  const p = core.Projects.create({ name: 'conv-sys' });
  const ch = core.Chapters.list(p.id)[0];
  const jc = core.Assets.create(p.id, { category: 'character', name: '江澈' });
  const jc2 = core.Assets.create(p.id, { category: 'character', name: '江澈·第一天装' });
  const sys = core.Assets.create(p.id, { category: 'character', name: '系统' });
  const sa = core.Assets.create(p.id, { category: 'scene', name: '客房' });
  const mk = (idx, o) => core.Shots.create(p.id, { chapter: ch.title, idx, duration: 2, scene_name: '客房·夜', scene_ids: [sa.id], ...o });
  mk(1, { visual: '江澈坐在书桌前', character_ids: [jc.id] });
  const s2 = mk(2, { visual: '插入：【当前累计交易次数：13】。光幕', character_ids: [sys.id], mode: 'ui_insert' });
  const r = core.withWriteContext('t', () => IC.applyConvertInserts(p.id, ch.title, IC.planConvertInserts(core.Shots.list(p.id), {})));
  assert.deepEqual(r.owner_from_rewrite, []);
  assert.deepEqual(core.Shots.get(s2.id).character_ids.sort(), [sys.id, jc.id].sort());
  assert.deepEqual(PW.newPeopleInVisual('插入：光幕', '江澈坐在书桌前看光幕', [jc2.id], [jc, jc2, sys]), []);
  assert.deepEqual(PW.newPeopleInVisual('插入：光幕', '许曼宁走进来', [jc.id], [jc, core.Assets.create(p.id, { category: 'character', name: '许曼宁' })]), ['许曼宁']);
});

test('「」原文不许丢：自己打的用（打字）念，标签不用念，带数字的由念数字那句交代（总导 12-13 22-21）', () => {
  const names = ['韩子骁', '韩志成', '江澈'];
  const req = PW.requiredQuotes('插入：「爸」「同学那边订了多少礼盒？」「明天仓里要不要留货？」', 'message', names);
  assert.deepEqual(req, ['同学那边订了多少礼盒？', '明天仓里要不要留货？']);
  assert.deepEqual(PW.requiredQuotes('插入：「江澈 来电」', 'call', names), []);
  assert.deepEqual(PW.requiredQuotes('插入：「冒个泡！」「班长威武」「同学聚会」', 'message', names), ['冒个泡！', '班长威武']);
  const r21 = PW.requiredQuotes('插入：「还没定。」韩子骁打字回复', 'message', names);
  assert.deepEqual(PW.missingQuotes(r21, []), ['还没定。']);
  const vl = PW.checkVoiceLines('韩子骁（打字）：还没定。', ['还没定。'], names);
  assert.equal(vl.error, ''); assert.deepEqual(PW.missingQuotes(r21, vl.lines), []);
  assert.deepEqual(PW.missingQuotes(['入账 2,310,000.00元'], ['江澈：入账二百三十一万']), []);
  assert.deepEqual(PW.missingQuotes(['入账 2,310,000.00元'], []), ['入账 2,310,000.00元']);
  assert.equal(PW.checkVoiceLines('江澈（念）：乙方签字：江澈', ['乙方签字：江澈'], names).error, '');
});

test('原镜没绑人又查不出是谁：照样转，交给分镜改写定人（总导 12-13 4-30）', () => {
  const p = core.Projects.create({ name: 'conv-own2' });
  const ch = core.Chapters.list(p.id)[0];
  const hz = core.Assets.create(p.id, { category: 'character', name: '韩志成' });
  core.Shots.create(p.id, { chapter: ch.title, idx: 1, visual: '韩志成抽烟', scene_name: '大厅', character_ids: [hz.id], duration: 2 });
  const s2 = core.Shots.create(p.id, { chapter: ch.title, idx: 2, visual: '插入：地图「步行一公里」。手机地图', scene_name: '人行道', mode: 'ui_insert', duration: 2 });
  const r = core.withWriteContext('t', () => IC.applyConvertInserts(p.id, ch.title, IC.planConvertInserts(core.Shots.list(p.id), {})));
  assert.deepEqual(r.converted.map((x) => x.id), [s2.id]);
  assert.deepEqual(r.owner_from_rewrite.map((x) => x.id), [s2.id]);
  assert.equal(core.Shots.get(s2.id).mode, ''); assert.deepEqual(core.Shots.get(s2.id).character_ids, []);
});

test('review-fix 被取消：等子任务时一起停掉子任务（12-13 取消后写稿还在跑）', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../lib/agent/review-fix.js', import.meta.url), 'utf8');
  assert.match(src, /deps\.stopChild\(id\)/);
  assert.match(src, /const stopFlag = isAborted\(job\.id\)/);
});

test('承接连带在哪儿停：硬切的不重出，已对着上一镜现选片出过两条的不再出（总导 12-13 第6章一镜带出五镜）', () => {
  const head = { id: 'a', cut_in: JSON.stringify({ state: 'head' }) }, none = { id: 'b', cut_in: JSON.stringify({ state: 'none' }) }, tried = { id: 'c', cut_in: JSON.stringify({ state: 'head' }) };
  const deps = { listVideos: (sid) => (sid === 'c' ? [{ lead_in_from: 'old' }, { lead_in_from: 'v' }, { lead_in_from: 'v' }] : [{ lead_in_from: 'old' }, { lead_in_from: 'v' }]) };
  const out = RF.staleToRerender([{ shot: head, current: 'v' }, { shot: none, current: 'v' }, { shot: tried, current: 'v' }, { shot: head, current: 'v', cross: true }], deps);
  assert.deepEqual(out.map((x) => x.shot.id), ['a']);
});

test('承接过期已试满两条：兜底真把接新尾帧的最轻一条选上，不留接旧尾帧那条（总导 12-13）', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const p = core.Projects.create({ name: 'stale-settle' });
  const ch = core.Chapters.list(p.id)[0];
  const a = core.Shots.create(p.id, { chapter: ch.title, idx: 1, visual: 'A' });
  const b = core.Shots.create(p.id, { chapter: ch.title, idx: 2, visual: 'B' });
  core.Shots.setCutIn(b.id, { state: 'head', reason: '接上一镜' });
  const aOld = core.ShotVideos.create(p.id, a.id, { idx: 0, video_path: 'shots/a0.mp4' });
  const aNew = core.ShotVideos.create(p.id, a.id, { idx: 1, video_path: 'shots/a1.mp4' });
  core.ShotVideos.setSelected(a.id, aNew.id);
  const bOld = core.ShotVideos.create(p.id, b.id, { idx: 0, video_path: 'shots/b0.mp4', lead_in_frames: 8, lead_in_from: aOld.id });
  core.ShotVideos.setSelected(b.id, bOld.id);
  const b1 = core.ShotVideos.create(p.id, b.id, { idx: 1, video_path: 'shots/b1.mp4', lead_in_frames: 8, lead_in_from: aNew.id });
  const b2 = core.ShotVideos.create(p.id, b.id, { idx: 2, video_path: 'shots/b2.mp4', lead_in_frames: 8, lead_in_from: aNew.id });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-')); const qa = (id, items) => fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ items }));
  qa(bOld.id, [{ key: 'blocking', ok: true }]);                                     // 旧片验收最好，但接的是旧尾帧
  qa(b1.id, [{ key: 'blocking', ok: false }, { key: 'crowd', ok: false }]);
  qa(b2.id, [{ key: 'blocking', ok: false }]);                                       // 新片里最轻
  const deps = { qaFile: (_p, id) => path.join(dir, id + '.json') };
  const x = { shot: core.Shots.get(b.id), current: aNew.id };
  const r = RF.settleStaleByFallback({ projectId: p.id }, deps, x);
  assert.equal(r.status, 'fallback');
  assert.equal(core.ShotVideos.selectedForShot(b.id).id, b2.id);
  assert.equal(RF.staleToSettle([x], { listVideos: (sid) => core.ShotVideos.listByShot(sid) }).length, 1);
  assert.equal(RF.staleToRerender([x], { listVideos: (sid) => core.ShotVideos.listByShot(sid) }).length, 0);
});

test('补人只绑本场出过图的定妆，连服装；没出图的笼统资产不绑（总导 12-13 13-3）', () => {
  const chars = [{ id: 'gen', name: '江澈', image_path: '' }, { id: 'jc', name: '江澈', image_path: 'assets/characters/jc.png' }, { id: 'sys', name: '系统', image_path: 'x.png' }];
  const byId = new Map([['cos1', { id: 'cos1', parent_id: 'jc' }], ['cosX', { id: 'cosX', parent_id: 'other' }]]);
  const sc = { scene_name: '车内' };
  const s1 = { id: 's1', idx: 1, ...sc, character_ids: ['jc'], costume_ids: ['cos1', 'cosX'] };
  const s2 = { id: 's2', idx: 2, ...sc, character_ids: [], visual: '插入' };
  const s3 = { id: 's3', idx: 3, ...sc, character_ids: [], visual: '江澈低头看手机' };
  const r = IC.ownerBinding(s3, s2, chars, [s1, s2, s3], byId);
  assert.deepEqual(r.character_ids, ['jc']);
  assert.deepEqual(r.costume_ids, ['cos1']);
  // 本场没出现过：取出过图的，不取笼统资产
  const r2 = IC.ownerBinding({ id: 'x', idx: 9, scene_name: '别处', visual: '江澈接电话' }, null, chars, [], byId);
  assert.deepEqual(r2.character_ids, ['jc']);
  // 只有没出图的：不绑
  assert.equal(IC.ownerBinding({ id: 'y', idx: 9, scene_name: '别处', visual: '江澈接电话' }, null, [chars[0]], [], byId), null);
});

test('同一批转镜：后一镜看前一镜补过人的样子（13-2、13-3 一起转）', () => {
  const p = core.Projects.create({ name: 'owner-chain' });
  const ch = core.Chapters.list(p.id)[0];
  const jc = core.Assets.create(p.id, { category: 'character', name: '江澈' });
  core.Assets.update(jc.id, { image_path: 'assets/characters/jc.png', status: 'done' });
  core.Assets.create(p.id, { category: 'character', name: '江澈' });            // 笼统、没出图
  const cos = core.Assets.create(p.id, { category: 'costume', name: '江澈·西装', parent_id: jc.id });
  const a = core.Shots.create(p.id, { chapter: ch.title, idx: 1, visual: '江澈开车', scene_name: '车内', character_ids: [jc.id], costume_ids: [cos.id] });
  const b = core.Shots.create(p.id, { chapter: ch.title, idx: 2, visual: '插入：短信', scene_name: '车内' });
  const c = core.Shots.create(p.id, { chapter: ch.title, idx: 3, visual: '插入：江澈手机上一行字', scene_name: '车内' });
  IC.applyConvertInserts(p.id, ch.title, { convert: [{ shot: core.Shots.get(b.id), kind: 'message' }, { shot: core.Shots.get(c.id), kind: 'message' }], keep: [] });
  for (const id of [b.id, c.id]) { const s = core.Shots.get(id); assert.deepEqual(s.character_ids, [jc.id]); assert.deepEqual(s.costume_ids, [cos.id]); }
});

test('缺资产的出片失败直接停、走补图，不再抽下一条', () => {
  assert.equal(RF.isMissingAssets('分镜 3 依赖的资产尚未生成完成，请先生成资产图/服装再生成视频：江澈·角色', {}), true);
  assert.equal(RF.isMissingAssets('缺图：资产「江澈」还没出图', {}), true);
  assert.equal(RF.isMissingAssets('ComfyUI 断开', { error: '' }), false);
});

test('转出来的镜 sub_shots 的【必见】不许写屏幕字：中文数字金额、「」字条也拦（12-13 14-9）', () => {
  const v = '江澈坐在沙发上低头看手机，余额页亮着，字后期合成。';
  assert.match(PW.convertVisualError(v, ['江澈'], '0-2s：江澈看手机｜近景｜【必见：余额 四百七十多万】｜江澈（心声）：四百七十多万。'), /必见/);
  assert.match(PW.convertVisualError(v, ['江澈'], '0-2s：江澈看手机｜近景｜【必见：「已结清」】'), /必见/);
  assert.equal(PW.convertVisualError(v, ['江澈'], '0-2s：江澈看手机｜近景｜【必见：江澈的侧脸和亮着的手机】｜江澈（心声）：四百七十多万。'), '');
});

test('金额转镜念白只有心声就退回，系统声或出声放行（S-030 第 4 条，总导 12-13 14-9）', () => {
  assert.match(PW.moneyVoiceError('money', ['江澈（心声）：四百七十多万。']), /心声/);
  assert.equal(PW.moneyVoiceError('money', ['系统：余额四百七十多万。']), '');
  assert.equal(PW.moneyVoiceError('money', ['江澈：四百七十多万。']), '');
  assert.equal(PW.moneyVoiceError('message', ['江澈（心声）：还没定。']), '');
});

test('不带人数的背景人群也要整群定色；「空工位」不把整句当没人（12-13 4-23 群演撞韩志成浅蓝衬衫）', () => {
  const t = '__MINIMAX_H3_REF_1__ is Han Zhicheng, a middle-aged man: light blue long-sleeved shirt. Behind him, softly blurred, Jiang Che\'s own empty workstation: the chair pushed in; the other lunch-break colleagues sit further away, out of focus.';
  assert.equal(PW.crowdPaletteProblems(t)[0].kind, 'no_palette');
  assert.equal(PW.unlockedCrowdSentences(t).length, 1);
  assert.deepEqual(PW.crowdPaletteProblems('Jiang Che sits in the driver\'s seat; the other seats hold no people.'), []);
  assert.deepEqual(PW.crowdPaletteProblems('People are solid: nobody passes through the tables or other people.'), []);
  assert.deepEqual(PW.crowdPaletteProblems('About fifty other guests sit around, all in warm earth tones and soft colours.'), []);
});

test('同章忙：review-fix 排队等，不直接失败；两个都在等时先等的先上（总导 12-13 13-3）', async () => {
  const JR = await import('../lib/agent/job-runner.js');
  const p = core.Projects.create({ name: 'busy-wait' });
  const a = core.Jobs.create({ projectId: p.id, type: 'review-fix', checkpoint: { chapter: '第1章' } });
  const b = core.Jobs.create({ projectId: p.id, type: 'regenerate', checkpoint: { chapter: '第1章' } });
  assert.equal(JR.activeJobOfChapter(p.id, '第1章', { ignore: a.id }).id, b.id);    // b 在干活：占章
  JR.markChapterWait(b.id, true);
  assert.equal(JR.activeJobOfChapter(p.id, '第1章', { ignore: a.id }).id, b.id);   // a 还没排队：b 排在前面，照样算占章（先来先上）
  JR.markChapterWait(a.id, true);                                                    // a 后等
  assert.equal(JR.activeJobOfChapter(p.id, '第1章', { ignore: a.id }).id, b.id);     // 先等的 b 先上
  assert.equal(JR.activeJobOfChapter(p.id, '第1章', { ignore: b.id }), undefined);
  JR.markChapterWait(a.id, false); JR.markChapterWait(b.id, false);
  // submitWhenChapterFree：忙两次再成功
  let n = 0; const marks = [];
  const deps = { wait: async () => {}, markWait: (id, on) => marks.push(on), busyPollMs: 1 };
  const r = await RF.submitWhenChapterFree(deps, {}, async () => { if (n++ < 2) throw Object.assign(new Error('busy'), { code: 'CHAPTER_BUSY' }); return { job: { id: 'w' } }; }, 'x');
  assert.equal(r.job.id, 'w'); assert.equal(n, 3); assert.equal(marks.at(-1), false);
  await assert.rejects(RF.submitWhenChapterFree(deps, {}, async () => { throw new Error('别的错'); }, 'x'), /别的错/);
});

test('心声嘴动单列一项：只有带心声／电话／画外的镜才查，说话人项不再管心声的嘴（总导 12-13）', async () => {
  const QA = await import('../lib/agent/clip-qa.js');
  assert.ok(QA.qaKeysFor({ lines: ['江澈（心声）：四百七十多万。'] }).includes('lipsync'));
  assert.ok(QA.qaKeysFor({ lines: ['许曼宁（电话）：还没定。'] }).includes('lipsync'));
  assert.ok(!QA.qaKeysFor({ lines: ['江澈（出声）：走吧。'] }).includes('lipsync'));
  assert.ok(QA.QA_KEYS.includes('lipsync'));
});

test('道具本体写着「屏幕内容另有 UI 母版」不算 UI 母版；合同、名片不再带这句（12-13 小孟的合同卡在派单）', async () => {
  const W = await import('../lib/core/asset-image-work.js');
  const PA = await import('../lib/core/prop-autoslot.js');
  assert.equal(W.isUiRow({ name: '小孟的合同', requirement: '道具「小孟的合同」：一叠白色 A4 打印纸；屏幕内容另有 UI 母版，不画在这张里。' }), false);
  assert.equal(W.isUiRow({ name: '江澈的手机·屏幕·余额·正视UI母版', requirement: '' }), true);
  assert.equal(W.isUiRow({ name: '余额页', requirement: 'UI 母版：屏幕字：余额' }), true);
  assert.doesNotMatch(PA.propRequirement({ name: '小孟的合同', noun: '合同', owner: '小孟' }), /UI 母版/);
  assert.match(PA.propRequirement({ name: '江澈的手机', noun: '手机', owner: '江澈' }), /UI 母版/);
});

test('启动时接上出图循环：在跑的项目都起循环，循环表挂 globalThis（总导 12-13 重启后不派单）', async () => {
  const AI = await import('../lib/agent/asset-image.js');
  assert.equal(typeof AI.ensureAllLoops, 'function');
  assert.equal(AI.ensureAllLoops(() => []), 0);
  assert.ok(globalThis.__icAssetImageLoops instanceof Map);
  const src = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(src, /ensureAllLoops\(\)/); assert.match(src, /ensureWaitResume\(\)/);
});

test('S-029 扩到道具：改写新加的手持道具要是原镜或本场已绑的；屏幕母版那台设备不算新（总导 12-13 14-27 小孟的合同）', async () => {
  const PW = await import('../lib/agent/prompt-write-mcp.js');
  const names = ['江澈', '小孟', '顾闻山'];
  const oldT = '插入：「转账成功 1,000,000.00元」。手机银行App转账结果页。';
  const newT = oldT + '直接切。江澈抬眼，顾闻山看着他，小孟在一旁手里捏着合同。';
  const r = PW.newPropsInVisual(oldT, newT, names, ['江澈的合同']);
  assert.equal(r.length, 1); assert.equal(r[0].name, '小孟的合同'); assert.deepEqual(r[0].existing, ['江澈的合同']);
  // 本场已绑同一个人的这件：放行
  assert.equal(PW.newPropsInVisual(oldT, newT, names, ['小孟的合同']).length, 0);
  // 原镜就写着：放行
  assert.equal(PW.newPropsInVisual('小孟手里捏着合同。', newT, names, []).length, 0);
  // 转镜写出谁拿着那部亮着屏幕的手机：屏幕母版的设备，放行
  assert.equal(PW.newPropsInVisual(oldT, '顾闻山手里握着手机，屏幕亮着。', names, [], ['手机']).length, 0);
  assert.equal(PW.newPropsInVisual(oldT, '顾闻山手里握着手机，屏幕亮着。', names, []).length, 1);
});

test('关过单的道具不再被自动建槽、绑回；改写写回它就退回（总导 12-13 14-27 关单后又被绑回）', async () => {
  const G = await import('../lib/core/asset-gaps.js');
  const PA = await import('../lib/core/prop-autoslot.js');
  const p = core.Projects.create({ name: 'closed' });
  const ch = core.Chapters.list(p.id)[0];
  core.Chapters.update(ch.id, { script: '小孟拿着合同站在一旁。' });
  const xm = core.Assets.create(p.id, { category: 'character', name: '小孟', description: '' });
  core.Assets.update(xm.id, { image_path: 'x.png', status: 'done' });
  G.mergeGapList(p.id, { items: [{ kind: 'prop', name: '小孟的合同', requirement: '道具' }] });
  const made = G.createAssetSlots(p.id, {});
  const aid = (made.doc.items || []).find((x) => x.name === '小孟的合同').asset_id;
  core.Assets.update(aid, { status: 'archived', error: '关单（无现役镜引用）：测试' });
  const s = core.Shots.create(p.id, { chapter: ch.title, idx: 1, visual: '小孟在一旁手里捏着合同。', character_ids: [xm.id] });
  const r = PA.autoPropSlots(p.id, { chapter: ch.title });
  assert.deepEqual(r.bound, []); assert.deepEqual(r.slots, []);
  assert.ok(r.skipped.some((x) => x.why === '道具已关单'));
  assert.ok(!(core.Shots.get(s.id).prop_ids || []).includes(aid));
  // 缺图单那一行再建槽：不复用已关单的、也不另建
  const again = G.createAssetSlots(p.id, {});
  assert.ok(again.skipped.some((x) => x.name === '小孟的合同' && x.reason === '已关单'));
  assert.equal(core.Assets.list(p.id).filter((a) => a.name === '小孟的合同').length, 1);
  // S-029：原稿里有、但已关单的道具照样算新加
  const np = PW.newPropsInVisual('小孟在一旁手里捏着合同。', '小孟在一旁手里捏着合同。', ['小孟'], [], [], ['小孟的合同']);
  assert.equal(np.length, 1);
});

test('S-029 不把写明不入画、只提名字的人算加人（12-13 空跑误判 4 条）', () => {
  const chars = [{ id: 'z', name: '赵景程' }, { id: 'c', name: '程晓棠' }, { id: 'j', name: '江澈' }];
  assert.deepEqual(PW.newPeopleInVisual('江澈坐着。', '赵景程和女友在驾驶门外更西侧，在画框左侧外，这一镜不入画。江澈坐着。', ['j'], chars), []);
  assert.deepEqual(PW.newPeopleInVisual('江澈坐着。', '江澈看着和程晓棠的聊天框里那张位置卡。', ['j'], chars), []);
  assert.deepEqual(PW.newPeopleInVisual('江澈坐着。', '程晓棠推门进来，站在江澈身后。', ['j'], chars), ['程晓棠']);
});

test('D-001：提示词写光幕的退回，否定句不算（总导 12-13 12-21）', () => {
  assert.deepEqual(PW.panelWords('__MINIMAX_H3_REF_3__ is the layout reference of the system\'s floating screen, added in post.'), ["system's floating screen"]);
  assert.ok(PW.panelWords('a translucent cyan-blue holographic panel with a thin gold border floats beside him.').length);
  assert.deepEqual(PW.panelWords('No system panel is anywhere in the frame. He looks up; the upper part of the frame stays open background.'), []);
  assert.deepEqual(PW.panelWords('eyes down on the glowing screen of his phone.'), []);
});

test('人工解绑过的道具不再自动绑回；道具没图、本镜已有选用片的不绑（12-16 第9章24镜）', async () => {
  const PA = await import('../lib/core/prop-autoslot.js');
  const { withWriteContext } = await import('../lib/core/changelog.js');
  const p = core.Projects.create({ name: 'unbound' });
  const ch = core.Chapters.list(p.id)[0];
  core.Chapters.update(ch.id, { script: '小孟拿着合同站在一旁。' });
  const xm = core.Assets.create(p.id, { category: 'character', name: '小孟', description: '' });
  const ht = core.Assets.create(p.id, { category: 'prop', name: '小孟的合同', description: '道具' });
  core.Assets.update(ht.id, { image_path: 'h.png', status: 'done' });
  const mk = (idx, prop_ids) => core.Shots.create(p.id, { chapter: ch.title, idx, visual: '小孟在一旁手里捏着合同。', character_ids: [xm.id], prop_ids });
  const s1 = mk(1, [ht.id]); const s2 = mk(2, []);
  const patch = (id, prop_ids) => withWriteContext('PATCH /api/projects/:id/shots/:sid', () => core.Shots.update(id, { prop_ids }));
  patch(s1.id, []);
  let r = PA.autoPropSlots(p.id, { chapter: ch.title });
  assert.deepEqual(r.bound.map((x) => x.idx), [2]);
  assert.ok(r.skipped.some((x) => x.idx === 1 && x.why === '人工解绑过'));
  // 又绑回过再由别的来源去掉：不算人工解绑
  patch(s1.id, [ht.id]); core.Shots.update(s1.id, { prop_ids: [] });
  r = PA.autoPropSlots(p.id, { chapter: ch.title });
  assert.deepEqual(r.bound.map((x) => x.idx), [1]);
  // 没图：有选用片的镜不绑，没出过片的照绑（先等图）
  core.Assets.update(ht.id, { image_path: '' });
  core.Shots.update(s1.id, { prop_ids: [] }); core.Shots.update(s2.id, { prop_ids: [] });
  const v = core.ShotVideos.create(p.id, s1.id, { video_path: 'shots/a.mp4' });
  core.ShotVideos.setSelected(s1.id, v.id);
  r = PA.autoPropSlots(p.id, { chapter: ch.title });
  assert.deepEqual(r.bound.map((x) => x.idx), [2]);
  assert.ok(r.skipped.some((x) => x.idx === 1 && /还没图/.test(x.why)));
});
