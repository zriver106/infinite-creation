// 分镜 + 时刻 → 子镜头装段（需求定稿第三节；总导 12-06 定格式）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-segpack-'));
process.env.IC_DATA_DIR = TMP;
process.env.IC_STAGE_GUARDS = '1';
const SP = await import('../lib/core/segment-pack.js');
const core = await import('../lib/core/index.js');
const tools = await import('../lib/agent/tools.js');
const SG = await import('../lib/agent/stage-guards.js');

const mk = (s, extra = {}) => ({ seconds: s, visual: '画面' + s, camera: '中景，平视', characters: ['林远'], blocking: [{ who: '林远', at: '案板前', facing: '门', pose: '站' }], ...extra });

test('段数 = 总秒数 ÷ 15 进一、平均分；只在时刻之间切；屏幕字必见单独成插入镜；分镜内后续段衔接首帧', () => {
  const seg = { no: 1, scene_name: '【第1场｜白天｜后厨】', scene: '后厨', link_state: { state: '无需衔接', reason: '开场' },
    moments: [mk(3, { costumes: { 林远: '学徒工服' } }), mk(4), mk(5), mk(4), mk(2, { must_see: '黄金', must_see_kind: 'screen', characters: [] }), mk(6), mk(6), mk(6), mk(2)] };
  const r = SP.packSegments({ chapter: '第1章', segments: [seg] });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.shots.map((s) => s.duration), [7, 9, 2, 12, 8]);
  assert.equal(r.shots[2].mode, 'ui_insert'); assert.match(r.shots[2].visual, /^插入：黄金/);
  assert.deepEqual(r.shots.map((s) => s.link_state.state), ['无需衔接', '衔接首帧', '无需衔接', '衔接首帧', '衔接首帧']);
  assert.deepEqual(r.shots[3].costumes, ['学徒工服'], '服装同章继承');
  assert.match(r.shots[0].sub_shots, /^0-3s：画面3｜中景，平视\n3-7s：画面4/);
  assert.deepEqual(r.plans[0].blocking.start, [{ who: '林远', at: '案板前', facing: '门', pose: '站' }]);
});

test('碰到上限多拆一段：一段最多 2 个说话人', () => {
  const seg = { no: 1, scene_name: 'x', scene: 'y', moments: [mk(4, { dialogue: ['甲：一'] }), mk(4, { dialogue: ['乙：二'] }), mk(4, { dialogue: ['丙：三'] })] };
  const r = SP.packSegments({ chapter: '第1章', segments: [seg] });
  assert.equal(r.shots.length, 2);
  for (const s of r.shots) assert.ok(new Set(s.dialogue.split('\n').filter(Boolean).map((l) => l.split('：')[0])).size <= 2);
});

test('格式校验：时刻 1–6 秒、台词带说话人、每秒不超 5.5 字、must_see_kind', () => {
  const e = SP.validateSegments([{ no: 1, scene_name: 'x', scene: 'y', moments: [{ seconds: 7, visual: 'a' }, { seconds: 2, visual: 'b', dialogue: ['没说话人'] }, { seconds: 1, visual: 'c', dialogue: ['甲：一二三四五六七八'] }, { seconds: 2, visual: 'd', must_see: '黄金' }] }]);
  assert.equal(e.length, 4);
});

test('set_storyboard(segments)：装段写库，带分镜号、站位、衔接；资产库没有的名字记进 pending_names，不拒', async () => {
  const p = core.Projects.create({ name: 'seg' });
  const ch = core.Chapters.list(p.id)[0];
  core.Chapters.update(ch.id, { script: '【第1场｜白天｜后厨】\n周经理：发什么呆？工钱扣三百！' });
  core.withWriteContext('t', () => core.Assets.create(p.id, { category: 'character', name: '林远' }));
  const ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jseg', chapter: ch.title, renderDisabled: true });
  SG.noteSkillServed(ctx, 'script-rules');
  const out = await tools.runTool(ctx, 'set_storyboard', { chapter: ch.title, segments: [
    { no: 1, scene_name: '【第1场｜白天｜后厨】', scene: '饭馆·后厨', link_state: { state: '无需衔接', reason: '本集第一场' },
      moments: [mk(4), mk(6, { characters: ['林远', '周经理'], dialogue: ['周经理：发什么呆？工钱扣三百！'] }), mk(6), mk(4)] },
  ] });
  assert.match(out, /1 个分镜装成 2 个子镜头/);
  assert.match(out, /资产库还没有/);
  const shots = core.Shots.list(p.id).filter((s) => s.chapter === ch.title);
  assert.equal(shots.length, 2);
  assert.ok(shots.every((s) => s.segment_no === 1));
  assert.match(shots[0].blocking, /案板前/);
  const pend = JSON.parse(shots[0].pending_names);
  assert.ok(pend['人物'].includes('周经理') && pend['场景'].includes('饭馆·后厨'));
  assert.ok(String(shots[1].cut_in || '').includes('head'), '分镜内第二段衔接首帧');
});

test('改了就作废：有提示词的镜改了绑定 / 站位 / 机位就标过期，出片口拦；重写提示词后放行', async () => {
  const p = core.Projects.create({ name: 'stale' });
  const ch = core.Chapters.list(p.id)[0];
  const a = core.withWriteContext('t', () => core.Assets.create(p.id, { category: 'character', name: '甲' }));
  const s = core.Shots.create(p.id, { chapter: ch.title, idx: 1, visual: 'x', video_prompt: '旧提示词', blocking: '' });
  core.Shots.setPlanFields(s.id, { blocking: { start: [{ who: '甲', at: '门口' }] } });
  assert.equal(core.Shots.get(s.id).plan_stale, '', '第一次写站位不算改');
  core.Shots.update(s.id, { character_ids: [a.id] });
  const st = JSON.parse(core.Shots.get(s.id).plan_stale);
  assert.deepEqual(st.what, ['绑定']);
  core.Shots.setPlanFields(s.id, { blocking: { start: [{ who: '甲', at: '窗边' }] } });
  assert.deepEqual(JSON.parse(core.Shots.get(s.id).plan_stale).what, ['绑定', '站位']);
  const ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jst' });
  await assert.rejects(tools.prepareShotForRender(ctx, s.id), /绑定、站位改过/);
  core.Shots.setPlanFields(s.id, { plan_stale: '' });
  assert.equal(core.Shots.get(s.id).plan_stale, '');
});

test('提示词按场做时 get_chapter 带上一章最后一个生成段的结尾状态；上一章没生成段标待出', async () => {
  const p = core.Projects.create({ name: 'prevend' });
  const c1 = core.Chapters.list(p.id)[0];
  core.Chapters.update(c1.id, { script: '【第1场｜夜｜后厨】\n[画面：林远关灯。]\n【衔接→下一集】承接' });
  const c2 = core.Chapters.create(p.id, { title: '第2章', script: '【第1场｜夜｜后厨】\n[画面：林远摸黑出门。]' });
  const ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jpe', chapter: c2.title }); ctx.planMode = true;
  let r = JSON.parse(await tools.runTool(ctx, 'get_chapter', { chapter: c2.title }));
  assert.equal(r.prev_chapter_end.status, '待出'); assert.match(r.prev_chapter_end.last_scene_script, /林远关灯/);
  const s = core.Shots.create(p.id, { chapter: c1.title, idx: 1, scene_name: '【第1场｜夜｜后厨】', camera: '中景；近景，门口', sub_shots: '0-3s：林远关灯' });
  core.Shots.setPlanFields(s.id, { segment_no: 1, blocking: { start: [{ who: '林远', at: '灶台边' }], moves: [] } });
  r = JSON.parse(await tools.runTool(ctx, 'get_chapter', { chapter: c2.title }));
  assert.equal(r.prev_chapter_end.status, '已出'); assert.equal(r.prev_chapter_end.camera, '近景，门口'); assert.match(r.prev_chapter_end.last_moment, /林远关灯/);
  assert.equal(r.prev_chapter_end.blocking.start[0].at, '灶台边');
});

test('按名字回填：资产建好后，拆镜时记下的名字绑回子镜头，没建的照留', async () => {
  const PN = await import('../lib/core/pending-names.js');
  const p = core.Projects.create({ name: 'pend' });
  const ch = core.Chapters.list(p.id)[0];
  const s = core.Shots.create(p.id, { chapter: ch.title, idx: 1, visual: 'x' });
  core.Shots.setPlanFields(s.id, { pending_names: { 人物: ['周经理', '小吴'], 场景: ['饭馆·后厨'] } });
  const a = core.withWriteContext('t', () => core.Assets.create(p.id, { category: 'character', name: '周经理' }));
  const sc = core.withWriteContext('t', () => core.Assets.create(p.id, { category: 'scene', name: '饭馆·后厨' }));
  const r = PN.bindPendingNames(p.id);
  assert.equal(r.bound.length, 1);
  const after = core.Shots.get(s.id);
  assert.deepEqual(after.character_ids, [a.id]); assert.deepEqual(after.scene_ids, [sc.id]);
  assert.deepEqual(JSON.parse(after.pending_names), { 人物: ['小吴'] });
});

test('分镜第一段没标 link_state：不替写手填，存盘后按剧本【衔接】判；标了的以写手为准', () => {
  const seg = (ls) => ({ no: 1, scene_name: 'x', scene: 'y', ...(ls ? { link_state: ls } : {}), moments: [mk(4)] });
  assert.equal(SP.packSegments({ chapter: '第2章', segments: [seg(null)] }).shots[0].link_state, undefined);
  assert.equal(SP.packSegments({ chapter: '第2章', segments: [seg({ state: '衔接首帧', reason: '接上一集' })] }).shots[0].link_state.state, '衔接首帧');
});

test('屏幕字插入镜：时长压到 2 秒，时间轴也按 2 秒写（验收 12-06）', () => {
  const r = SP.packSegments({ chapter: '第1章', segments: [{ no: 1, scene_name: 'x', scene: 'y', moments: [mk(4), mk(4, { must_see: '黄金', must_see_kind: 'screen', characters: [] })] }] });
  const ins = r.shots.find((s) => s.mode === 'ui_insert');
  assert.equal(ins.duration, 2); assert.match(ins.sub_shots, /^0-2s：/);
});

test('分镜里有、剧本里没写到的人物、道具、地点：提示「剧本里没有」（只报不拦）', () => {
  const script = '【第1场｜白天｜后厨】\n在场：林远\n[画面：林远拿起手机。]';
  const assets = [{ id: 'a', name: '林远' }, { id: 'b', name: '周经理' }, { id: 'c', name: '林远的手机' }, { id: 'd', name: '金条' }];
  const shots = [{ idx: 1, scene_name: '【第1场｜白天｜后厨】', character_ids: ['a', 'b'], prop_ids: ['c', 'd'], pending_names: JSON.stringify({ 道具: ['算盘'] }) }, { idx: 2, scene_name: '【第2场｜夜｜天台】', character_ids: ['a'], prop_ids: [] }];
  const out = SG.storyboardNotInScript(script, shots, assets).join('\n');
  assert.match(out, /人物「周经理」剧本里没有/); assert.match(out, /道具「金条」/); assert.match(out, /道具「算盘」/); assert.match(out, /地点「天台」/);
  assert.doesNotMatch(out, /林远的手机|「林远」|后厨/);
});

test('提示词按场做：plan_scene 一场一场落库，镜号接着排；剧本每场都规划过才作废旧镜，没写完就新段作废、旧镜挪回', async () => {
  const PWM = await import('../lib/agent/prompt-write-mcp.js');
  const PR = await import('../lib/agent/plan-run.js');
  const mkp = (name) => {
    const p = core.Projects.create({ name });
    const ch = core.Chapters.list(p.id)[0];
    core.Chapters.update(ch.id, { script: '【第1场｜白天｜后厨】\n林远：在吗？\n【第2场｜白天｜大堂】\n周经理：扣钱！' });
    const old = core.Shots.create(p.id, { chapter: ch.title, idx: 1, visual: '旧镜' });
    return { p, ch, old };
  };
  const moments = (line) => [mk(4, { dialogue: [line] }), mk(4)];
  // 写完两场
  let { p, ch, old } = mkp('plan-ok');
  PWM._resetPromptWriteSession(); PWM.notePromptWriteToolCall('skill', { name: 'h3-prompt-writing' });
  let ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jplan1', chapter: ch.title, renderDisabled: true }); ctx.planMode = true;
  SG.noteSkillServed(ctx, 'h3-prompt-writing');
  const r1 = JSON.parse(await PWM.runPromptWriteExtraTool(ctx, 'plan_scene', { scene_no: 1, scene_name: '【第1场｜白天｜后厨】', scene: '后厨', moments: moments('林远：在吗？') }));
  assert.equal(r1.segments.length, 1); assert.equal(r1.segments[0].idx, 1);
  assert.equal(core.Shots.get(old.id).idx, 1 + PR.PLAN_SHIFT, '旧镜先挪到后面');
  const r2 = JSON.parse(await PWM.runPromptWriteExtraTool(ctx, 'plan_scene', { scene_no: 2, scene_name: '【第2场｜白天｜大堂】', scene: '大堂', moments: moments('周经理：扣钱！') }));
  assert.equal(r2.segments[0].idx, 2);
  const fin = PR.finishPlanRun(p.id, 'jplan1');
  assert.equal(fin.complete, true); assert.equal(fin.retired, 1);
  assert.deepEqual(core.Shots.list(p.id).filter((s) => s.chapter === ch.title).map((s) => [s.idx, s.segment_no]), [[1, 1], [2, 2]]);
  // 只写了一场
  ({ p, ch, old } = mkp('plan-partial'));
  ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jplan2', chapter: ch.title, renderDisabled: true }); ctx.planMode = true;
  SG.noteSkillServed(ctx, 'h3-prompt-writing');
  await PWM.runPromptWriteExtraTool(ctx, 'plan_scene', { scene_no: 1, scene_name: '【第1场｜白天｜后厨】', scene: '后厨', moments: moments('林远：在吗？') });
  const f2 = PR.finishPlanRun(p.id, 'jplan2');
  assert.equal(f2.complete, false); assert.deepEqual(f2.missing, [2]);
  const left = core.Shots.list(p.id).filter((s) => s.chapter === ch.title);
  assert.deepEqual(left.map((s) => [s.id, s.idx]), [[old.id, 1]], '新段作废，旧镜挪回原号');
});

test('装段：一段要读的规则超预算（too_dense）就在时刻之间多切一段（验收 12-06 第 7 段）', () => {
  const seg = { no: 1, scene_name: 'x', scene: 'y', moments: [mk(5, { visual: '【表现】Q版小火车' }), mk(5, { visual: '系统声响起' }), mk(5, { visual: '他心想' })] };
  const ruleCost = (shot) => /Q版/.test(shot.visual) && /系统/.test(shot.visual);
  assert.equal(SP.packSegments({ chapter: '第1章', segments: [seg] }).shots.length, 1, '不算规则时 15 秒一段');
  const r = SP.packSegments({ chapter: '第1章', segments: [seg] }, undefined, { ruleCost });
  assert.equal(r.shots.length, 2);
  assert.ok(r.shots.every((s) => !(/Q版/.test(s.visual) && /系统/.test(s.visual))));
});

test('too_dense 自动拆段：段内时刻之间拆成两段，后一段新 shot 衔接首帧，后面的段镜号顺延，别的段不动', async () => {
  const SS = await import('../lib/core/shot-split.js');
  const p = core.Projects.create({ name: 'split' });
  const ch = core.Chapters.list(p.id)[0];
  const s7 = core.Shots.create(p.id, { chapter: ch.title, idx: 7, duration: 15, visual: 'x', dialogue: '系统：主人我在！\n江澈（OS）：默念也行。',
    sub_shots: '0-5s：【表现】Q版小火车｜近景\n5-10s：系统声响起，光幕浮出｜中景｜系统：主人我在！\n10-15s：江澈抿嘴｜近景｜江澈（OS）：默念也行。' });
  const s8 = core.Shots.create(p.id, { chapter: ch.title, idx: 8, visual: '下一段', video_path: 'shots/x.mp4', status: 'done' });
  const cost = (x) => /Q版/.test(x.visual) && /系统/.test(x.visual);
  const r = SS.splitTooDenseShot(p.id, core.Shots.get(s7.id), cost);
  assert.ok(r);
  assert.equal(r.first.duration, 5); assert.equal(r.second.duration, 10); assert.equal(r.second.idx, 8);
  assert.match(r.second.sub_shots, /^0-5s：系统声响起/);
  assert.equal(r.first.dialogue, ''); assert.match(r.second.dialogue, /主人我在[\s\S]*默念也行/);
  assert.match(r.second.cut_in, /head/);
  const after = core.Shots.get(s8.id);
  assert.equal(after.idx, 9); assert.equal(after.video_path, 'shots/x.mp4', '别的段不作废');
});

test('屏幕字 UI 母版自动合成：没绑有图母版的插入镜，合成一张、建成 UI 母版资产并绑上；光幕 / 手机版式按画面判断', async () => {
  const UM = await import('../lib/core/ui-master-compose.js');
  const p = core.Projects.create({ name: 'uicomp' });
  const ch = core.Chapters.list(p.id)[0];
  const phone = core.withWriteContext('t', () => core.Assets.create(p.id, { category: 'prop', name: '江澈的手机' }));
  const s = core.Shots.create(p.id, { chapter: ch.title, idx: 1, mode: 'ui_insert', duration: 2, visual: '插入：肥肠盖浇饭 ¥8。手机屏幕停在最便宜的一家。', prop_ids: [phone.id] });
  const calls = [];
  const run = (py, args) => { calls.push(args); fs.mkdirSync(path.dirname(args[4]), { recursive: true }); fs.writeFileSync(args[4], 'png'); };
  const r = UM.ensureUiMaster(p.id, core.Shots.get(s.id), { run });
  assert.equal(r.composed, true); assert.equal(r.kind, 'phone');
  assert.deepEqual(calls[0].slice(5), ['肥肠盖浇饭', '¥8']);
  assert.equal(r.asset.name, '江澈的手机·屏幕·肥肠盖浇饭¥8·正视UI母版');
  assert.ok(core.Shots.get(s.id).prop_ids.includes(r.asset.id));
  assert.equal(UM.ensureUiMaster(p.id, core.Shots.get(s.id), { run }).composed, false, '有图了不再合成');
  assert.equal(UM.kindOf({ visual: '插入：【交易系统】。光幕上的字。' }, []), 'panel');
});

test('待审的旧版合成母版（没有折行记录、版式旧判法）作废并按现行代码重合成（12-12 1-16、1-26、4-30 自动审卡住）', async () => {
  const UM = await import('../lib/core/ui-master-compose.js');
  const p = core.Projects.create({ name: 'uirecomp' });
  const ch = core.Chapters.list(p.id)[0];
  const run = (py, args) => { fs.mkdirSync(path.dirname(args[4]), { recursive: true }); fs.writeFileSync(args[4], 'png'); };
  const old = core.withWriteContext('t', () => { const a = core.Assets.create(p.id, { category: 'prop', name: '手机·屏幕·宝宝 来电·正视UI母版' });
    return core.Assets.update(a.id, { image_path: 'assets/props/old.png', status: 'review', params: { ui_master: { auto: true, v: 3, kind: 'phone', text: '宝宝 来电' } } }); });
  const s = core.Shots.create(p.id, { chapter: ch.title, idx: 1, mode: 'ui_insert', duration: 2, visual: '插入：宝宝 来电。桌上手机亮着全屏来电界面，下方挂断和接听按钮。', prop_ids: [old.id] });
  const r = UM.ensureUiMaster(p.id, core.Shots.get(s.id), { run, register: () => {} });
  assert.equal(r.composed, true); assert.equal(r.kind, 'call');
  assert.equal(core.Assets.get(old.id).status, 'archived');
  assert.ok(core.Shots.get(s.id).prop_ids.includes(r.asset.id)); assert.ok(!core.Shots.get(s.id).prop_ids.includes(old.id));
  assert.equal(UM.ensureUiMaster(p.id, core.Shots.get(s.id), { run, register: () => {} }).composed, false, '现行版本的待审母版不再重合');
});

test('屏幕字插入镜不写提示词：write_shot_video_prompt、update_shot、缺提示词计数都跳过（总导 12-07）', async () => {
  const PW = await import('../lib/agent/prompt-write.js');
  const p = core.Projects.create({ name: 'uiskip' });
  const ch = core.Chapters.list(p.id)[0];
  const s = core.Shots.create(p.id, { chapter: ch.title, idx: 1, mode: 'ui_insert', duration: 2, visual: '插入：黄金。' });
  const ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jui' });
  await assert.rejects(tools.runTool(ctx, 'write_shot_video_prompt', { shot_id: s.id }), /不写视频提示词/);
  await assert.rejects(tools.runTool(ctx, 'update_shot', { shot_id: s.id, video_prompt: 'Semi-realistic 3D animated' }), /不写视频提示词/);
  assert.equal(PW.chapterPromptGap([core.Shots.get(s.id)]).missing, 0);
});

test('装段：本段第一个时刻写「直接切」的标无需衔接，接着演的照标衔接首帧', () => {
  const six = (o) => [mk(6, o), mk(6)];
  const seg = { no: 1, scene_name: 'x', scene: 'y', moments: [...six(), ...six({ visual: '直接切。周经理抬头。' }), ...six({ visual: '同一镜头继续。周经理坐下。' })] };
  const r = SP.packSegments({ chapter: '第2章', segments: [seg] });
  const cut = r.shots.filter((s, i) => i > 0 && /^直接切/.test(s.visual)); const go = r.shots.filter((s, i) => i > 0 && !/^直接切/.test(s.visual));
  assert.ok(cut.length && go.length);
  assert.ok(cut.every((s) => s.link_state.state === '无需衔接')); assert.ok(go.every((s) => s.link_state.state === '衔接首帧'));
});

test('set_storyboard(segments) 只交一部分分镜（第 22 章分批交、单段试写）：整批拒，已写的不作废', async () => {
  const p = core.Projects.create({ name: 'segpart' });
  const ch = core.Chapters.list(p.id)[0];
  core.Chapters.update(ch.id, { script: '【第1场｜白天｜后厨】\n周经理：发什么呆？工钱扣三百！' });
  const ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jsegp', chapter: ch.title, renderDisabled: true });
  SG.noteSkillServed(ctx, 'script-rules');
  const seg = (no) => ({ no, scene_name: '【第1场｜白天｜后厨】', scene: '饭馆·后厨', moments: [mk(4), mk(4)] });
  await tools.runTool(ctx, 'set_storyboard', { chapter: ch.title, segments: [seg(1), seg(2)] });
  const before = core.Shots.list(p.id).filter((s) => s.chapter === ch.title && s.status !== 'obsolete').length;
  await assert.rejects(tools.runTool(ctx, 'set_storyboard', { chapter: ch.title, segments: [seg(7)] }), /一次写全章/);
  assert.equal(core.Shots.list(p.id).filter((s) => s.chapter === ch.title && s.status !== 'obsolete').length, before);
});

test('屏幕字必见带台词：插入镜开关关着时不拦（12-13 对账：G-005 让台词同时刻说出来）', async () => {
  const { validateSegments } = await import('../lib/core/segment-pack.js');
  const segs = [{ scene: 'S1', moments: [{ seconds: 3, visual: '江澈看手机', dialogue: '江澈：三百块？', must_see: '【余额 300】', must_see_kind: 'screen' }] }];
  const errs = validateSegments(segs);
  assert.ok(!errs.some((e) => /单独装成/.test(e)), errs.join('；'));
});

test('fix-1221-storyboard-speed：统一 spokenDialogueChars 口径、dialoguePreview 报错与超 33 字双时刻拆分闭环', async () => {
  // 1) 长说话人名 + 括号标注 + 标点换行：原始 length=58 > 44，但真实发音字数=35 <= 44（8秒上限）→ 不再误报超速
  const longPrefixDialogue = [
    '许曼宁（视频里）：你看看人家现在过得什么日子，别再装了！',
    '江澈（自语）：行啊，既然这样，那今天就彻底算清楚。',
  ].join('\n');
  assert.ok(longPrefixDialogue.length > 44, '原始长度应大于 44');
  assert.equal(SP.spokenDialogueChars(longPrefixDialogue), 32);

  const p = core.Projects.create({ name: 'speed-unify' });
  const ch = core.Chapters.list(p.id)[0];
  const ep3LongLine = '韩子骁：啧啧啧，我说江澈，现在不是大学了，人得认清现实。你要曼宁跟你一辈子窝在十平的小屋里？';
  core.Chapters.update(ch.id, {
    script: [
      '【第1场｜白天｜商场门前】',
      '许曼宁（视频里）：你看看人家现在过得什么日子，别再装了！',
      '江澈（自语）：行啊，既然这样，那今天就彻底算清楚。',
      ep3LongLine,
    ].join('\n'),
  });
  const ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jspeed', chapter: ch.title, renderDisabled: true });
  SG.noteSkillServed(ctx, 'script-rules');

  // 2) set_storyboard(segments) 带长说话人前缀 + 42字长句按标点拆到两个相邻时刻（均带原说话人前缀）→ 一次性通过
  const out = await tools.runTool(ctx, 'set_storyboard', {
    chapter: ch.title,
    segments: [
      {
        no: 1, scene_name: '【第1场｜白天｜商场门前】', scene: '商场门前',
        moments: [
          mk(4, { characters: ['许曼宁'], dialogue: ['许曼宁（视频里）：你看看人家现在过得什么日子，别再装了！'] }),
          mk(4, { characters: ['江澈'], dialogue: ['江澈（自语）：行啊，既然这样，那今天就彻底算清楚。'] }),
        ],
      },
      {
        no: 2, scene_name: '【第1场｜白天｜商场门前】', scene: '商场门前',
        moments: [
          mk(4, { characters: ['韩子骁'], dialogue: ['韩子骁：啧啧啧，我说江澈，现在不是大学了，人得认清现实。'] }),
          mk(4, { characters: ['韩子骁'], dialogue: ['韩子骁：你要曼宁跟你一辈子窝在十平的小屋里？'] }),
        ],
      },
    ],
  });
  assert.match(out, /2 个分镜装成 2 个子镜头/);

  // update_shot 同样按 spokenDialogueChars 放行（不再按原始字符串长度误拒）
  const saved = core.Shots.list(p.id).filter((s) => s.chapter === ch.title);
  await tools.runTool(ctx, 'update_shot', { shot_id: saved[0].id, duration: 8, dialogue: longPrefixDialogue });

  // 3) 真超速时 set_storyboard 报错JSON必含 dialoguePreview；validateSegments 必含双时刻带说话人拆分引导
  const p2 = core.Projects.create({ name: 'speed-preview' });
  const ch2 = core.Chapters.list(p2.id)[0];
  const fastLine = '韩子骁：一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十';
  core.Chapters.update(ch2.id, { script: '【第1场｜白天｜商场门前】\n' + fastLine });
  const ctx2 = tools.createToolRuntime({ projectId: p2.id, jobId: 'jspeed2', chapter: ch2.title, renderDisabled: true });
  SG.noteSkillServed(ctx2, 'script-rules');
  await assert.rejects(
    tools.runTool(ctx2, 'set_storyboard', { chapter: ch2.title, shots: [{ idx: 1, duration: 3, visual: 'a', camera: '近景，平视', sub_shots: '0-3s：a｜近景', dialogue: fastLine }] }),
    (err) => /dialoguePreview/.test(err.message) && /一二三四五六七八九十/.test(err.message),
  );

  const vErrs = SP.validateSegments([{
    no: 1, scene_name: '【第1场｜白天｜商场门前】', scene: '商场门前',
    moments: [
      { seconds: 6, visual: '韩子骁冷笑', dialogue: [ep3LongLine] },
      { seconds: 3, visual: '韩子骁继续说', dialogue: ['你要曼宁跟你一辈子窝在十平的小屋里？'] },
    ],
  }]);
  assert.ok(vErrs.some((e) => /超过 33 字/.test(e) && /相邻两个时刻/.test(e) && /保留原说话人前缀/.test(e)), vErrs.join(' | '));
  assert.ok(vErrs.some((e) => /续段也必须带原说话人前缀/.test(e)), vErrs.join(' | '));

  // 4) checkDialogueAgainstScript 对拆成两行均带原说话人的同一句剧本长台词 100% 放行
  const splitTwoLines = '韩子骁：啧啧啧，我说江澈，现在不是大学了，人得认清现实。\n韩子骁：你要曼宁跟你一辈子窝在十平的小屋里？';
  assert.equal(SG.checkDialogueAgainstScript(splitTwoLines, ep3LongLine).errors.length, 0);
});
