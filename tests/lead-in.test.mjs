// 承接上一镜 22 帧（Andy 11-26）：出片帧数、何时承接、工作流注入（LoadVideo → GetVideoComponents → AddGuide 带 audio_vae）、
// 候选记 lead_in_frames、导出输入换成剪掉开头的文件、分镜开关接口、brief 字段。临时数据目录，不碰真库、不起 GPU、不跑 ffmpeg。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-leadin-'));
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = cfgPath;
const ROOT = process.cwd();
registerHooks({ resolve(spec, ctx, next) {
  if (spec.startsWith('@/')) return next(pathToFileURL(path.join(ROOT, spec.slice(2))).href, ctx);
  if (spec === 'next/server') return next('next/server.js', ctx);
  return next(spec, ctx);
} });
let core; let L; let WR; let WS; let pwm;
before(async () => {
  core = await import('../lib/core/index.js');
  L = await import('../lib/core/lead-in.js');
  WR = await import('../lib/core/workflow-runner.js');
  WS = await import('../lib/core/workflow-specs.js');
  pwm = await import('../lib/agent/prompt-write-mcp.js');
});

test('出片帧数：总帧数对齐 17k+5，正文 = 总帧数 − 22（17 的倍数），seconds = 总帧数 / 24', () => {
  for (const d of [3, 5, 6, 8, 10, 12, 15]) {
    const p = L.leadInRenderPlan(d);
    assert.equal(p.totalFrames % 17, 5, d + ' 秒');
    assert.equal(p.contentFrames, p.totalFrames - 22);
    assert.equal(p.contentFrames % 17, 0);
    assert.ok(Math.abs(p.contentSeconds - d) <= 0.36, d + ' 秒正文 ' + p.contentSeconds);
    assert.equal(p.seconds, p.totalFrames / 24);
  }
  assert.deepEqual(L.leadInRenderPlan(6), { totalFrames: 158, contentFrames: 136, seconds: 158 / 24, contentSeconds: 136 / 24 });
});

test('何时承接（Andy 12-05：衔接状态）：衔接首帧接 22 帧；无需衔接、没标都不接；手动接 / 不接；用首帧图的不叠', () => {
  const prev = { idx: 1, scene_ids: ['s1'], visual: '江澈坐在工位' };
  const L2 = (state) => JSON.stringify({ state, reason: 'r' });
  assert.equal(L.leadInDecision({ idx: 2, scene_ids: ['s1'], visual: '江澈站起来', cut_in: L2('head') }, prev).on, true);
  assert.equal(L.leadInDecision({ idx: 2, scene_ids: ['s1'], visual: '江澈站起来', cut_in: L2('none') }, prev).on, false);
  assert.equal(L.leadInDecision({ idx: 2, scene_ids: ['s1'], visual: '江澈站起来' }, prev).on, false, '没标：同地点也不接（不按物理规则）');
  assert.equal(L.leadInDecision({ idx: 2, scene_ids: ['s1'], first_frame_source: 'prev_clip22' }, prev).on, true, '手动接');
  assert.equal(L.leadInDecision({ idx: 2, scene_ids: ['s2'], first_frame_source: 'prev_clip22' }, prev).on, false, '手动接但换了地点：不接（站位 12-04）');
  assert.equal(L.leadInDecision({ idx: 2, scene_ids: ['s1'], first_frame_source: 'none', cut_in: L2('head') }, prev).on, true, '衔接状态是唯一口径：标了衔接首帧就接，旧开关 none 不再压过它（手动不接现在会同时写成无需衔接）');
  assert.equal(L.leadInDecision({ idx: 2, scene_ids: ['s1'], first_frame_source: 'prev_shot' }, prev).on, false, '用了首帧图');
  assert.equal(L.leadInDecision({ idx: 1, scene_ids: ['s1'] }, null).on, false, '本章第一镜');
});

test('工作流注入：片段走 LoadVideo → GetVideoComponents → AddGuide（vae + audio_vae + image + audio，frame_idx=0）；规格缺 audioVae 报错', () => {
  const spec = WS.DEFAULT_SPECS.find((s) => s.id === 'minimax_h3_r2v');
  assert.deepEqual(WS.DEFAULT_SPECS.find((s) => s.id === 'minimax_h3_r2v_upscale').keyframes.audioVae, ['257', 3]);
  const kc = spec.keyframes;
  assert.deepEqual(kc.audioVae, ['13', 3]);
  const wf = { 13: { class_type: 'MiniMaxH3EasyOutput', inputs: {} }, 4: { class_type: 'BasicGuider', inputs: { conditioning: ['13', 0] } } };
  WR.injectKeyframes(wf, { keyframes: kc }, [{ clip: 'ic_leadin.mov', frame_idx: 0 }, { filename: 'last.png', frame_idx: -1 }]);
  const byClass = (c) => Object.entries(wf).filter(([, n]) => n.class_type === c);
  const [[lvId, lv]] = byClass('LoadVideo');
  assert.equal(lv.inputs.file, 'ic_leadin.mov');
  const [[gcId, gc]] = byClass('GetVideoComponents');
  assert.deepEqual(gc.inputs.video, [lvId, 0]);
  const guides = byClass('MiniMaxH3AddGuide');
  assert.equal(guides.length, 2);
  const clipGuide = guides.find(([, n]) => n.inputs.audio)[1];
  assert.deepEqual(clipGuide.inputs.image, [gcId, 0]); assert.deepEqual(clipGuide.inputs.audio, [gcId, 1]);
  assert.deepEqual(clipGuide.inputs.audio_vae, ['13', 3]); assert.deepEqual(clipGuide.inputs.vae, ['13', 2]); assert.equal(clipGuide.inputs.frame_idx, 0);
  assert.deepEqual(clipGuide.inputs.positive, ['13', 0], '片段锚在最前');
  const lastGuideId = guides.find(([, n]) => !n.inputs.audio)[0];
  assert.deepEqual(wf[4].inputs.conditioning, [lastGuideId, 0], 'BasicGuider 接最后一个 AddGuide');
  const wf2 = { 13: { class_type: 'MiniMaxH3EasyOutput', inputs: {} }, 4: { class_type: 'BasicGuider', inputs: {} } };
  assert.throws(() => WR.injectKeyframes(wf2, { keyframes: { ...kc, audioVae: undefined } }, [{ clip: 'x.mov' }]), /audioVae/);
});

test('候选记 lead_in_frames，按 shots.video_path 取；导出输入里带承接的换成剪过的文件，其余原样且一一对应', async () => {
  const p = core.Projects.create({ name: 'li', auto_script: false });
  const a = core.Shots.create(p.id, { chapter: '第1章', idx: 1, visual: 'v', dialogue: '' });
  const b = core.Shots.create(p.id, { chapter: '第1章', idx: 2, visual: 'v', dialogue: '' });
  core.ShotVideos.create(p.id, a.id, { idx: 0, video_path: 'shots/a.mp4' });
  core.ShotVideos.create(p.id, b.id, { idx: 0, video_path: 'shots/b.mp4', lead_in_frames: 22 });
  core.Shots.update(a.id, { video_path: 'shots/a.mp4' }); core.Shots.update(b.id, { video_path: 'shots/b.mp4' });
  assert.equal(core.ShotVideos.leadInOfShot(core.Shots.get(a.id)), 0);
  assert.equal(core.ShotVideos.leadInOfShot(core.Shots.get(b.id)), 22);
  const dir = path.join(tmp, 'vids'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.mp4'), 'x'); fs.writeFileSync(path.join(dir, 'b.mp4'), 'x');
  const trimmed = [];
  const out = await L.assemblyInputsFor([core.Shots.get(a.id), { video_path: 'shots/missing.mp4' }, core.Shots.get(b.id)],
    (rel) => (rel.includes('missing') ? '' : path.join(dir, path.basename(rel))), (s) => core.ShotVideos.leadInOfShot(s),
    { trim: async (abs, { frames }) => { trimmed.push(frames); return abs + '.trim'; } });
  assert.deepEqual(out, [path.join(dir, 'a.mp4'), '', path.join(dir, 'b.mp4') + '.trim']);
  assert.deepEqual(trimmed, [22]);
});

test('分镜开关接口 lead_in：on / off / auto；列表接口带 lead_in 判断', async () => {
  const p = core.Projects.create({ name: 'li2', auto_script: false });
  const sc = core.Assets.create(p.id, { category: 'scene', name: '办公室' });
  const a = core.Shots.create(p.id, { chapter: '第1章', idx: 1, visual: 'v', dialogue: '', scene_ids: [sc.id] });
  const b = core.Shots.create(p.id, { chapter: '第1章', idx: 2, visual: 'v', dialogue: '', scene_ids: [sc.id] });
  core.Shots.setCutIn(b.id, { state: 'head', reason: '同一动作接续' });
  void a;
  const { POST } = await import('../app/api/projects/[id]/shots/[sid]/first-frame/route.js');
  const call = async (body) => { const r = await POST(new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id: p.id, sid: b.id }) }); return { status: r.status, j: await r.json() }; };
  let r = await call({ action: 'lead_in', value: 'off' });
  assert.equal(r.j.first_frame_source, '', '只写衔接状态，不再存 none'); assert.equal(r.j.lead_in.on, false);
  r = await call({ action: 'lead_in', value: 'auto' });
  assert.equal(r.j.first_frame_source, ''); assert.equal(r.j.lead_in.on, false, 'off 已写成无需衔接，auto 只清旧开关、不动衔接状态');
  r = await call({ action: 'lead_in', value: 'on' });
  assert.equal(r.j.first_frame_source, '', '只写衔接状态，不再存 prev_clip22'); assert.equal(r.j.lead_in.on, true); assert.match(r.j.lead_in.reason, /手动承接/);
  assert.equal((await call({ action: 'lead_in', value: 'maybe' })).status, 400);
  const { GET } = await import('../app/api/projects/[id]/shots/route.js');
  const list = await (await GET(new Request('http://x/'), { params: Promise.resolve({ id: p.id }) })).json();
  assert.equal(list.find((s) => s.id === b.id).lead_in.on, true);
  assert.equal(list.find((s) => s.id === b.id).lead_in_frames, 0);
});

test('brief：会承接的镜带 lead_in_frames=22 和说明；本章第一镜不带', async () => {
  const p = core.Projects.create({ name: 'li3', auto_script: false });
  const sc = core.Assets.create(p.id, { category: 'scene', name: '办公室' });
  const a = core.Shots.create(p.id, { chapter: '第1章', idx: 1, visual: 'v', dialogue: '', scene_ids: [sc.id], mode: 'text' });
  const b = core.Shots.create(p.id, { chapter: '第1章', idx: 2, visual: 'v', dialogue: '', scene_ids: [sc.id], mode: 'text' });
  core.Shots.setCutIn(b.id, { state: 'head', reason: '同一动作接续' });
  pwm._resetPromptWriteSession();
  const ctx = { projectId: p.id, jobId: 'jl', chapter: '第1章', project: core.Projects.get(p.id), cfg: {} };
  const bb = JSON.parse(await pwm.runPromptWriteExtraTool(ctx, 'get_shot_prompt_brief', { shot_id: b.id }));
  assert.equal(bb.lead_in_frames, 22); assert.match(bb.lead_in_rule, /0\.92 秒之后/);
  assert.equal(bb.lead_in_content_frames, bb.lead_in_total_frames - 22); assert.equal(bb.lead_in_content_frames % 17, 0); assert.match(bb.lead_in_rule, /正文帧数/);
  const ba = JSON.parse(await pwm.runPromptWriteExtraTool(ctx, 'get_shot_prompt_brief', { shot_id: a.id }));
  assert.equal(ba.lead_in_frames, undefined);
});

test('跨集：本章第一镜的上一镜是上一章最后一个未作废镜；_MV 和普通场景图算同一地点；上一镜换选片 → 承接过期', async () => {
  const LC = await import('../lib/agent/lead-in-ctx.js');
  const p = core.Projects.create({ name: 'li4', auto_script: false });
  core.Chapters.create(p.id, { title: '第2章', script: 's' });
  const sc = core.Assets.create(p.id, { category: 'scene', name: 'S095·奥迪4S店展厅', description: '我方资产ID：S095；审核：final；展厅' });
  const mv = core.Assets.create(p.id, { category: 'scene', name: '奥迪展厅·前区·多视角定义图', description: '我方资产ID：S095_MV；审核：final；' });
  const a1 = core.Shots.create(p.id, { chapter: '第1章', idx: 1, visual: 'v', dialogue: '', scene_ids: [sc.id] });
  const a2 = core.Shots.create(p.id, { chapter: '第1章', idx: 2, visual: 'v', dialogue: '', scene_ids: [mv.id] });
  const a3 = core.Shots.create(p.id, { chapter: '第1章', idx: 3, visual: 'v', dialogue: '', scene_ids: [sc.id] });
  core.Shots.update(a3.id, { status: 'obsolete' });
  const b1 = core.Shots.create(p.id, { chapter: '第2章', idx: 1, visual: 'v', dialogue: '', scene_ids: [sc.id] });
  core.Shots.setCutIn(b1.id, { state: 'head', reason: '跨集：紧接上一集末镜' }); core.Shots.setCutIn(a2.id, { state: 'head', reason: '同一动作接续' });
  const b1ctx = LC.leadInContext(p.id, core.Shots.get(b1.id));
  assert.equal(b1ctx.prev.id, a2.id, '跳过作废镜，取上一章最后一个有效镜');
  assert.equal(b1ctx.cross, true); assert.equal(b1ctx.decision.on, true, '跨集衔接首帧');
  assert.match(b1ctx.decision.reason, /跨集/);
  assert.equal(LC.leadInContext(p.id, core.Shots.get(a2.id)).decision.on, true, '章内衔接首帧');
  // 过期：b1 的候选钉的是 a2 的旧候选
  const old = core.ShotVideos.create(p.id, a2.id, { idx: 0, video_path: 'shots/a2_old.mp4' });
  core.ShotVideos.setSelected(a2.id, old.id);
  core.ShotVideos.create(p.id, b1.id, { idx: 0, video_path: 'shots/b1.mp4', lead_in_frames: 22, lead_in_from: old.id });
  core.Shots.update(b1.id, { video_path: 'shots/b1.mp4' });
  assert.equal(LC.leadInContext(p.id, core.Shots.get(b1.id)).stale, false);
  const nw = core.ShotVideos.create(p.id, a2.id, { idx: 1, video_path: 'shots/a2_new.mp4' });
  core.ShotVideos.setSelected(a2.id, nw.id);
  const st = LC.leadInContext(p.id, core.Shots.get(b1.id));
  assert.equal(st.stale, true); assert.match(st.stale_reason, /第1章第2镜/);
  assert.equal(L.leadInPrevOf({ id: 'x', chapter: '第1章', idx: 1 }, core.Shots.listInNarrativeOrder(p.id)), null, '全书第一镜没有上一镜');
});

test('剧本【衔接】→ 承接开关：写「承接」的下一场第一镜接，写别的方式的不接；跨集看上一章末【衔接→下一章】；手动设过的不动', () => {
  const script = '## 【第1场｜上午｜办公室】\n[画面：a]\n【衔接→第2场】\n- 方式：承接，同一地点时间连续\n\n## 【第2场｜上午｜办公室】\n[画面：b]\n【衔接→第3场】方式：跳时，插入时钟\n\n## 【第3场｜下午｜走廊】\n[画面：c]\n【衔接→下一章】方式：承接';
  const tr = L.parseScriptTransitions(script);
  assert.equal(L.transitionLeadInValue(tr.toScene.get(2)), 'on'); assert.equal(L.transitionLeadInValue(tr.toScene.get(3)), 'off'); assert.equal(L.transitionLeadInValue(tr.toNextChapter), 'on');
  const sh = (idx, scene, extra = {}) => ({ id: 's' + idx, idx, scene_name: '【第' + scene + '场｜上午｜办公室】', ...extra });
  const shots = [sh(1, 1), sh(2, 1), sh(3, 2), sh(4, 2), sh(5, 3, { first_frame_source: 'prev_clip22' })];
  const plan = L.planTransitionLeadIns(shots, script, '## 【第9场】\n【衔接→下一章】方式：闪回');
  assert.deepEqual(plan.map((x) => [x.shot.idx, x.value]), [[1, 'off'], [3, 'on']], '第1镜看上一章末（闪回→不接），第3镜第2场开头接，第5镜手动设过不动');
  assert.deepEqual(L.planTransitionLeadIns(shots, '', '').map((x) => x.shot.idx), [], '没写衔接的不动');
});

test('承接过期提醒（11-28）：上一镜换了选中片，选片接口响应头和导出都报下一镜过期；没换不报', async () => {
  const L = await import('../lib/agent/lead-in-ctx.js');
  const p = core.Projects.create({ name: 'li-stale', auto_script: false });
  const a = core.Shots.create(p.id, { chapter: '第1章', idx: 17, visual: 'v', dialogue: '' });
  const b = core.Shots.create(p.id, { chapter: '第1章', idx: 18, visual: 'v', dialogue: '', first_frame_source: 'prev_clip22' });
  const a1 = core.ShotVideos.create(p.id, a.id, { idx: 0, video_path: 'shots/a1.mp4' });
  const a2 = core.ShotVideos.create(p.id, a.id, { idx: 1, video_path: 'shots/a2.mp4' });
  core.ShotVideos.setSelected(a.id, a1.id); core.Shots.update(a.id, { video_path: 'shots/a1.mp4', status: 'done' });
  const b1 = core.ShotVideos.create(p.id, b.id, { idx: 0, video_path: 'shots/b1.mp4', lead_in_frames: 22, lead_in_from: a1.id });
  core.ShotVideos.setSelected(b.id, b1.id); core.Shots.update(b.id, { video_path: 'shots/b1.mp4', status: 'done' });
  const nar = () => core.Shots.listInNarrativeOrder(p.id);
  assert.deepEqual(L.staleLeadInsOf(p.id, nar()), [], '接的就是当前选中片，不报');
  const { POST } = await import('../app/api/projects/[id]/shots/[sid]/videos/[vid]/select/route.js');
  const r = await POST(new Request('http://x/', { method: 'POST' }), { params: Promise.resolve({ id: p.id, sid: a.id, vid: a2.id }) });
  assert.ok(Array.isArray(await r.json()), '响应体照旧是候选列表');
  assert.match(decodeURIComponent(r.headers.get('X-IC-Lead-In-Stale') || ''), /第1章第18镜 承接的上一镜换了选中片/);
  const st = L.staleLeadInsOf(p.id, nar());
  assert.deepEqual(st.map((x) => x.idx), [18]);
  const r2 = await POST(new Request('http://x/', { method: 'POST' }), { params: Promise.resolve({ id: p.id, sid: a.id, vid: a1.id }) });
  assert.equal(r2.headers.get('X-IC-Lead-In-Stale'), null, '换回去就不过期');
  const route = fs.readFileSync(new URL('../app/api/projects/[id]/export/route.js', import.meta.url), 'utf8');
  assert.match(route, /staleLeadInsOf\(id, done\)/); assert.match(route, /phase: '承接过期'/); assert.match(route, /lead_in_stale:/);
});

test('手动设了承接但换了地点：不承接', async () => {
  const { leadInDecision } = await import('../lib/core/lead-in.js');
  const prev = { chapter: '第3章', idx: 2, scene_ids: ['L02'] };
  const shot = { chapter: '第3章', idx: 3, scene_ids: ['L07'], first_frame_source: 'prev_clip22' };
  const d = leadInDecision(shot, prev);
  assert.equal(d.on, false); assert.match(d.reason, /不是同一地点/);
  assert.equal(leadInDecision({ ...shot, scene_ids: ['L02'] }, prev).on, true);
});

test('作废镜不会被 update 改回别的状态（只能 restore）', async () => {
  const core = await import('../lib/core/index.js');
  const p = core.Projects.create({ name: 'obsolete-guard-' + Date.now() });
  const s = core.Shots.create(p.id, { chapter: '第1章', idx: 1, visual: 'v', dialogue: '' });
  core.Shots.retire(s.id, { reason: 't' });
  core.Shots.update(s.id, { video_path: 'x.mp4', status: 'done', error: '' });
  const g = core.Shots.get(s.id);
  assert.equal(g.status, 'obsolete'); assert.equal(g.video_path, 'x.mp4');
  core.Shots.restore(s.id);
  assert.equal(core.Shots.get(s.id).status, 'done');
});

test('不接上一镜时去掉「开头先带上一镜结尾」那一行，其余不动', async () => {
  const { stripLeadInLine } = await import('../lib/core/lead-in.js');
  const a = 'People: one.\n', b = '[Shot 1] 0-2s: cut. Close-up, a path leading away.\n';
  assert.equal(stripLeadInLine(a + 'Opening frame (0s, the lead-in of about 0.92 s before the timeline below): the couple. Nothing new starts.\n' + b), a + b);
  assert.equal(stripLeadInLine(a + 'Opening state: the lead-in continues the end of the previous shot, the car parked.\n' + b), a + b);
  const keep = a + 'Opening frame (0s): the glass doors leading inside.\n' + b;
  assert.equal(stripLeadInLine(keep), keep);
  const line = 'Lead-in: the end of the last shot, he says <d>[Chinese] 好。</d>\n';
  assert.equal(stripLeadInLine(line + b), line + b);
});

test('衔接状态 head 也校验同地点：换地点不承接 22 帧，同地点与同子区 _MV 照常承接（EP06 #25→#26）', async () => {
  const { leadInDecision } = await import('../lib/core/lead-in.js');
  const { sameLeadInPlace } = await import('../lib/agent/lead-in-ctx.js');
  const head = JSON.stringify({ state: 'head', reason: '承接' });
  const prev = { chapter: '第6章', idx: 25, scene_ids: ['hr'] };
  const shot = { chapter: '第6章', idx: 26, scene_ids: ['work'], cut_in: head };
  // 无 samePlace 注入：scene_ids 不同直接拦截
  const d1 = leadInDecision(shot, prev);
  assert.equal(d1.on, false);
  assert.match(d1.reason, /不在同一地点/);
  // 同 scene_ids 照常承接（含跨集）
  assert.equal(leadInDecision({ ...shot, chapter: '第7章', idx: 1, scene_ids: ['hr'] }, prev).on, true);
  // 注入 sameLeadInPlace：同建筑不同子房间（人事部门 vs 上班满员 / 前院 vs 一楼客厅 / 楼道门口 vs 小屋）拦截
  const assets = [
    { id: 'hr', category: 'scene', name: '江澈公司办公室·人事部门' },
    { id: 'work', category: 'scene', name: '江澈公司办公室·上班满员' },
    { id: 'noon', category: 'scene', name: '江澈公司办公室·午休人少' },
    { id: 'mv_office', category: 'scene', name: 'L01_MV·江澈公司办公室·工位区·多视角定义图' },
    { id: 'yard', category: 'scene', name: '龙津小区1301号别墅·前院·白天' },
    { id: 'living', category: 'scene', name: '龙津小区1301号别墅·一楼客厅·家具覆膜·白天' },
    { id: 'plaza_mv', category: 'scene', name: 'L03_MV·中海大厦门口·门前广场·多视角定义图' },
    { id: 'plaza_c', category: 'scene', name: '中海大厦门口·门前广场·围观一批' },
    { id: 'walk_mv', category: 'scene', name: 'L03_MV·中海大厦门口·沿街人行道·多视角定义图' },
    { id: 'lobby_s', category: 'scene', name: '梅园国际酒店·大堂·傍晚零星住客' },
    { id: 'lobby_mv', category: 'scene', name: '梅园国际酒店·大堂·多视角总图' },
  ];
  const byId = new Map(assets.map((a) => [a.id, a]));
  const mvs = assets.filter((a) => /_MV|多视角/.test(a.name));
  const samePlace = (a, b) => sameLeadInPlace(a, b, byId, mvs);
  assert.equal(leadInDecision(shot, prev, { samePlace }).on, false, '人事部门 → 上班满员不承接');
  assert.equal(leadInDecision({ chapter: '第6章', idx: 2, scene_ids: ['noon'], cut_in: head }, { chapter: '第6章', idx: 1, scene_ids: ['work'] }, { samePlace }).on, true, '上班满员 → 午休人少（同工位区）照常承接');
  assert.equal(leadInDecision({ chapter: '第26章', idx: 25, scene_ids: ['living'], cut_in: head }, { chapter: '第26章', idx: 24, scene_ids: ['yard'] }, { samePlace }).on, false, '前院 → 一楼客厅不承接');
  assert.equal(leadInDecision({ chapter: '第3章', idx: 21, scene_ids: ['plaza_c'], cut_in: head }, { chapter: '第3章', idx: 20, scene_ids: ['plaza_mv'] }, { samePlace }).on, true, '门前广场 _MV → 围观一批 照常承接');
  assert.equal(leadInDecision({ chapter: '第16章', idx: 1, scene_ids: ['lobby_mv'], cut_in: head }, { chapter: '第15章', idx: 36, scene_ids: ['lobby_s'] }, { samePlace }).on, true, '大堂 傍晚零星住客 → 多视角总图 照常承接');
});

test('checkLeadInSeam：正常衔接通过，接缝跳变拦截，高运动不误杀', async () => {
  const { checkLeadInSeam } = await import('../lib/core/lead-in.js');
  const w = 16; const h = 9; const fb = w * h * 3;
  const frame = (v) => Buffer.alloc(fb, v);
  // 1) 正常衔接：f21=100, f22=102, f23=104 -> seam=4, motion=4 -> PASS
  const okRes = await checkLeadInSeam('dummy.mp4', {
    frames: 22, width: w, height: h,
    extractFrames: async () => Buffer.concat([frame(100), frame(102), frame(104)]),
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.skipped, false);
  assert.equal(okRes.seamMse, 4);
  assert.equal(okRes.motionMse, 4);
  // 2) 接缝跳变：f21=20, f22=140, f23=143 -> seam=14400, motion=9 -> FAIL
  const badRes = await checkLeadInSeam('dummy.mp4', {
    frames: 22, width: w, height: h,
    extractFrames: async () => Buffer.concat([frame(20), frame(140), frame(143)]),
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.seamMse, 14400);
  assert.equal(badRes.motionMse, 9);
  assert.match(badRes.reason, /承接接缝跳变/);
  // 3) 整体剧烈运动：f21=100, f22=150, f23=200 -> seam=2500, motion=2500 -> PASS（seam <= motion * 4）
  const fastRes = await checkLeadInSeam('dummy.mp4', {
    frames: 22, width: w, height: h,
    extractFrames: async () => Buffer.concat([frame(100), frame(150), frame(200)]),
  });
  assert.equal(fastRes.ok, true);
  // 4) 帧数不足：跳过不拦
  const skipRes = await checkLeadInSeam('dummy.mp4', {
    frames: 22, width: w, height: h,
    extractFrames: async () => frame(100),
  });
  assert.equal(skipRes.ok, true);
  assert.equal(skipRes.skipped, true);
});

test('零角色交集保护：自动衔接/autoLink/系统装段一律不承接 22 帧；人工显式强制、空镜、同角色照常放行', async () => {
  const { leadInDecision } = await import('../lib/core/lead-in.js');
  const { autoLink, linkContradictions } = await import('../lib/core/cut-type.js');
  const prev = { chapter: '第5章', idx: 21, scene_name: '【第1场】', scene_ids: ['s1'], character_ids: ['tang'], segment_no: 1 };
  const curZero = { chapter: '第5章', idx: 22, scene_name: '【第1场】', scene_ids: ['s1'], character_ids: ['mgr', 'zhao'], segment_no: 1 };
  // 1) autoLink 即使在同一分镜/同一场次，双方均有角色且交集为 0 → none
  const al = autoLink(curZero, prev);
  assert.equal(al.state, 'none');
  assert.match(al.reason, /无共同角色/);
  // 2) auto:true 的 cut_in=head → leadInDecision 返回 on:false
  const autoHead = JSON.stringify({ state: 'head', reason: '自动：同一场戏相邻镜', auto: true });
  const dAuto = leadInDecision({ ...curZero, cut_in: autoHead }, prev);
  assert.equal(dAuto.on, false);
  assert.match(dAuto.reason, /无共同角色/);
  // 3) 系统装段「同一分镜内连续（系统装段）」→ on:false
  const packHead = JSON.stringify({ state: 'head', reason: '同一分镜内连续（系统装段）' });
  assert.equal(leadInDecision({ ...curZero, cut_in: packHead }, prev).on, false);
  // 4) 人工显式强制承接（非 auto 且非系统装段）→ 尊重人工边界放行；linkContradictions 给出提醒
  const manualHead = JSON.stringify({ state: 'head', reason: '手动承接：刻意拉镜过渡' });
  assert.equal(leadInDecision({ ...curZero, cut_in: manualHead }, prev).on, true);
  assert.ok(linkContradictions(curZero, prev, { state: 'head', reason: '手动承接' }).some((x) => /没有共同角色/.test(x)));
  // 5) 任一镜为空镜（无 character_ids）→ 不误伤，照常衔接
  assert.equal(autoLink({ ...curZero, character_ids: [] }, prev).state, 'head');
  assert.equal(leadInDecision({ ...curZero, character_ids: [], cut_in: autoHead }, prev).on, true);
  // 6) 有共同角色（如双方含 tang）→ 不误伤，照常衔接
  assert.equal(autoLink({ ...curZero, character_ids: ['tang', 'mgr'] }, prev).state, 'head');
  assert.equal(leadInDecision({ ...curZero, character_ids: ['tang', 'mgr'], cut_in: autoHead }, prev).on, true);
});

test('Rule 6: 跨门内外切换自动不承接；上镜末段人声活跃发出风险提示（EP08 #34 / EP14 #14）', async () => {
  const { leadInDecision, leadInRiskWarnings } = await import('../lib/core/lead-in.js');
  const { autoLink, linkContradictions, leadInDoorCross, prevTailVoiceActive } = await import('../lib/core/cut-type.js');

  const prevOut = { chapter: '第8章', idx: 33, duration: 6, scene_name: '【第2场｜门外】', scene_ids: ['s1'], character_ids: ['jc'], visual: '江澈站在门外台阶上。' };
  const curIn = { chapter: '第8章', idx: 34, duration: 5, scene_name: '【第2场｜店内大厅】', scene_ids: ['s1'], character_ids: ['jc'], visual: '江澈推门走进大厅。' };
  assert.equal(leadInDoorCross(curIn, prevOut), true);
  assert.equal(autoLink(curIn, prevOut).state, 'none');
  const autoHead = JSON.stringify({ state: 'head', reason: '自动：同一场戏相邻镜', auto: true });
  assert.equal(leadInDecision({ ...curIn, cut_in: autoHead }, prevOut).on, false);
  assert.ok(leadInRiskWarnings(curIn, prevOut).some((x) => /跨门内外/.test(x)));

  const prevSpeaking = {
    chapter: '第14章', idx: 13, duration: 6, scene_name: '【第1场｜办公室】', scene_ids: ['s2'], character_ids: ['jc'],
    dialogue: '江澈：等一下', video_prompt: '0-4s: quiet.\n4-6s: Jiang Che (S1) says <d>[Chinese] 等一下</d>',
  };
  const curSame = { chapter: '第14章', idx: 14, duration: 5, scene_name: '【第1场｜办公室】', scene_ids: ['s2'], character_ids: ['jc'], visual: '江澈抬头看过来。' };
  assert.equal(prevTailVoiceActive(prevSpeaking), true);
  assert.ok(leadInRiskWarnings(curSame, prevSpeaking).some((x) => /活跃人声/.test(x)));
  assert.ok(linkContradictions(curSame, prevSpeaking, { state: 'head', reason: '手动承接' }).some((x) => /活跃人声/.test(x)));

  const prevQuiet = {
    chapter: '第14章', idx: 13, duration: 6, scene_name: '【第1场｜办公室】', scene_ids: ['s2'], character_ids: ['jc'],
    dialogue: '江澈：等一下', video_prompt: '0-4s: Jiang Che (S1) says <d>[Chinese] 等一下</d>\n4-6s: quiet, nobody speaks.',
  };
  assert.equal(prevTailVoiceActive(prevQuiet), false);
  assert.deepEqual(leadInRiskWarnings(curSame, prevQuiet), []);
});

test('Rule 14: 双人过肩/中景或 180° 反打与上镜单人特写构图冲突时警示清掉 prev_shot 与关闭 lead_in', async () => {
  const { leadInRiskWarnings } = await import('../lib/core/lead-in.js');
  const { framingConflictWithPrev, linkContradictions } = await import('../lib/core/cut-type.js');

  const prevClose = { chapter: '第16章', idx: 1, duration: 5, scene_ids: ['s1'], character_ids: ['jc'], camera: '特写', visual: '江澈单人特写看手机。' };
  const curTwo = { chapter: '第16章', idx: 2, duration: 6, scene_ids: ['s1'], character_ids: ['jc', 'hq'], camera: '双人中景', visual: '两人隔桌对谈。', first_frame_source: 'prev_shot' };
  const curRev = { chapter: '第26章', idx: 25, duration: 5, scene_ids: ['s1'], character_ids: ['jc'], camera: '180°反打', visual: '反向看江澈。', first_frame_source: 'prev_shot' };
  const curSame = { chapter: '第16章', idx: 2, duration: 5, scene_ids: ['s1'], character_ids: ['jc'], camera: '中近景', visual: '江澈继续看手机。' };

  assert.ok(framingConflictWithPrev(curTwo, prevClose));
  assert.ok(framingConflictWithPrev(curRev, prevClose));
  assert.equal(framingConflictWithPrev(curSame, prevClose), '');

  assert.ok(leadInRiskWarnings(curTwo, prevClose).some((x) => /first_frame_source=prev_shot/.test(x)));
  assert.ok(linkContradictions(curTwo, prevClose, null).some((x) => /首帧槽位冲突/.test(x)));
  assert.ok(linkContradictions({ ...curRev, first_frame_source: '' }, prevClose, { state: 'head', reason: '手动承接' }).some((x) => /180° 反打/.test(x)));
  assert.ok(!linkContradictions(curSame, prevClose, { state: 'head', reason: '手动承接' }).some((x) => /构图|反打/.test(x)));
});
