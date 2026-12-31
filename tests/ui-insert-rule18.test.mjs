// Rule 18（EP31/EP35 实测）：
//   18A：ui_insert 静音插入镜源头禁挂 dialogue/narration，导出字幕（script/whisper）均豁免且保持时间轴不漂移。
//   18B：pendingByStage 与 validateStageDependencies（stages:['video']）跳过 ui_insert，不误报「缺视频提示词 / 缺场景 / 缺参考图」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-rule18-'));
process.env.IC_DATA_DIR = TMP;
process.env.IC_STAGE_GUARDS = '1';

const core = await import('../lib/core/index.js');
const { buildSrt, assertDialogueSource } = await import('../lib/core/srt.js');
const UI = await import('../lib/core/ui-insert.js');
const SP = await import('../lib/core/segment-pack.js');
const SW = await import('../lib/core/shot-write.js');
const SS = await import('../lib/core/shot-split.js');
const ST = await import('../lib/agent/stages.js');
const tools = await import('../lib/agent/tools.js');
const SG = await import('../lib/agent/stage-guards.js');

const { tx } = await import('../lib/core/db.js');

const PY = process.platform === 'win32' ? 'python' : 'python3';
function havePy() { try { execFileSync(PY, ['-c', 'import sqlite3'], { stdio: 'ignore' }); return true; } catch { return false; } }

test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

test('Rule 18A：buildSrt 与 assertDialogueSource 跳过 ui_insert 且保持后续时间轴不漂移', () => {
  const shots = [
    { idx: 1, duration: 5, dialogue: '江澈：你好。' },
    { idx: 2, mode: 'ui_insert', duration: 2, dialogue: '金店老板：明晚做好。', narration: '系统提示', video_prompt: '<d>明晚做好。</d>' },
    { idx: 3, mode: 'ui_insert', duration: 2, dialogue: '', narration: '纯旁白' },
    { idx: 4, duration: 4, dialogue: '江澈：知道了。' },
  ];
  assert.doesNotThrow(() => assertDialogueSource(shots));
  const srt = buildSrt(shots);
  assert.ok(srt.includes('你好。'));
  assert.ok(srt.includes('知道了。'));
  assert.ok(!srt.includes('明晚做好'));
  assert.ok(!srt.includes('系统提示'));
  assert.ok(!srt.includes('纯旁白'));
  // 第 4 镜必须从 5 + 2 + 2 = 9s 开始，证明 ui_insert 的时长照常推进时间轴
  assert.ok(srt.includes('00:00:09,000 --> '), srt);
});

test('Rule 18A：script_align.py 跳过 ui_insert 台词/旁白/缺口检查，且保留真实时长对齐时间轴', { skip: !havePy() && '没有 python' }, () => {
  const db = path.join(TMP, 'align-r18.db');
  const script = path.resolve('scripts/subtitle/script_align.py');
  const py = `
import sqlite3, sys, json
sys.path.insert(0, ${JSON.stringify(path.dirname(script))})
db = ${JSON.stringify(db)}
c = sqlite3.connect(db)
c.executescript('''
CREATE TABLE chapters(project_id, title, seq);
CREATE TABLE shots(id, project_id, idx, chapter, dialogue, narration, video_prompt_used, video_prompt, video_path, duration, status, mode);
CREATE TABLE shot_videos(id, project_id, shot_id, video_path, selected, lead_in_frames, trim_head_frames);
INSERT INTO chapters VALUES('p','c1',1);
INSERT INTO shots VALUES('s1','p',1,'c1','江澈：你好。','', '', '', 'shots/1.mp4', 5, 'done', 'reference');
INSERT INTO shots VALUES('s2','p',2,'c1','金店老板：明晚做好。','系统旁白', '', '<d>明晚做好。</d>', 'shots/2.mp4', 2, 'done', 'ui_insert');
INSERT INTO shots VALUES('s3','p',3,'c1','江澈：知道了。','', '', '', 'shots/3.mp4', 4, 'done', 'reference');
''')
c.commit(); c.close()
import script_align as a
a._connect_ro = lambda: sqlite3.connect(db)
a._audio_duration = lambda p, probe: None
a._ffprobe_bin = lambda: None
a._project_file = lambda pid, rel: '/x/' + rel
shots, info = a.load_script(11.0, 'p', 'c1')
cues = a._build_units(shots)
print(json.dumps({'total': info['total'], 's3_start': shots[2]['start'], 'cue_shots': [shots[q['shot']]['idx'] for q in cues], 'cue_texts': [q['text'] for q in cues]}, ensure_ascii=False))
`;
  const out = JSON.parse(execFileSync(PY, ['-I', '-c', py], { encoding: 'utf8' }).trim().split(/\r?\n/).pop());
  assert.equal(out.total, 11);
  assert.equal(out.s3_start, 7);
  assert.deepEqual(out.cue_shots, [1, 3]);
  assert.deepEqual(out.cue_texts, ['你好。', '知道了。']);
});

test('Rule 18A：源头校验（uiInsertProblems / packSegments / validateShotContent / splitOutScreenInsert / tools）禁止 ui_insert 挂台词或旁白', async () => {
  const assets = [{ id: 'm', name: '手机短信·UI 母版', image_path: 'assets/props/sms.png' }];
  // uiInsertProblems 覆盖 narration
  const narProb = UI.uiInsertProblems({ mode: 'ui_insert', prop_ids: ['m'], duration: 1.5, narration: '系统旁白' }, assets);
  assert.equal(narProb.length, 1);
  assert.match(narProb[0], /台词或旁白/);

  // packSegments 拒把带 dialogue 或 narration 的屏幕必见装成 ui_insert
  const badPackDlg = SP.packSegments({
    chapter: '第31章',
    segments: [{ no: 1, scene_name: 's', scene: '金店', moments: [{ seconds: 2, visual: '屏幕亮起', must_see: '委托单', must_see_kind: 'screen', dialogue: ['金店老板：明晚做好。'] }] }],
  });
  assert.equal(badPackDlg.shots.length, 0);
  assert.ok(badPackDlg.errors.some((e) => /ui_insert/.test(e)));
  const badPackNar = SP.packSegments({
    chapter: '第31章',
    segments: [{ no: 2, scene_name: 's', scene: '金店', moments: [{ seconds: 2, visual: '光幕亮起', must_see: '目录', must_see_kind: 'screen', narration: ['系统提示'] }] }],
  });
  assert.equal(badPackNar.shots.length, 0);
  assert.ok(badPackNar.errors.some((e) => /ui_insert/.test(e)));

  // validateShotContent：禁写 dialogue/narration，禁把有台词镜直接转成 ui_insert；允许清空与改其它字段
  assert.ok(SW.validateShotContent({ dialogue: '甲：喂' }, { mode: 'ui_insert' }).some((e) => /dialogue/.test(e)));
  assert.ok(SW.validateShotContent({ narration: '旁白' }, { mode: 'ui_insert' }).some((e) => /narration/.test(e)));
  assert.ok(SW.validateShotContent({ mode: 'ui_insert' }, { dialogue: '甲：喂', narration: '' }).some((e) => /dialogue/.test(e)));
  assert.ok(SW.validateShotContent({ mode: 'ui_insert' }, { dialogue: '', narration: '旁白' }).some((e) => /narration/.test(e)));
  assert.deepEqual(SW.validateShotContent({ dialogue: '', narration: '' }, { mode: 'ui_insert', dialogue: '旧台词', narration: '旧旁白' }), []);
  assert.deepEqual(SW.validateShotContent({ duration: 2 }, { mode: 'ui_insert', dialogue: '历史脏台词' }), []);

  // splitOutScreenInsert 一并清空 narration
  const p = core.Projects.create({ name: 'rule18-source' });
  const ch = core.Chapters.list(p.id)[0];
  core.Chapters.update(ch.id, { script: '【第1场｜白天｜金店】\n金店老板：明晚做好。' });
  const ui = core.withWriteContext('t', () => core.Assets.create(p.id, { category: 'prop', name: '手机·UI母版' }));
  const s = core.Shots.create(p.id, {
    chapter: ch.title, idx: 1, duration: 5,
    visual: '插入手机屏幕（UI母版）：委托单。',
    sub_shots: '0-3s江澈递手机；3-5s插入手机屏幕，委托单（UI母版）',
    dialogue: '金店老板：明晚做好。', narration: '旧旁白', prop_ids: [ui.id],
  });
  const sp = core.withWriteContext('t', () => tx(() => SS.splitOutScreenInsert(p.id, s.id, { nameOf: () => ui.name })));
  assert.equal(sp.insert.dialogue, '');
  assert.equal(sp.insert.narration, '');

  // set_storyboard(shots) 与 update_shot 均拦截 ui_insert 带 dialogue/narration
  const ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jr18', chapter: ch.title, renderDisabled: true });
  SG.noteSkillServed(ctx, 'script-rules');
  await assert.rejects(
    tools.runTool(ctx, 'set_storyboard', {
      chapter: ch.title,
      replace_chapter: false,
      shots: [{ idx: 10, mode: 'ui_insert', duration: 2, visual: '插入：委托单。', dialogue: '金店老板：明晚做好。' }],
    }),
    /ui_insert.*不能挂 dialogue\/narration/,
  );
  await assert.rejects(
    tools.runTool(ctx, 'update_shot', { shot_id: sp.insert.id, dialogue: '金店老板：明晚做好。' }),
    /ui_insert.*不能挂 dialogue\/narration/,
  );
  await assert.rejects(
    tools.runTool(ctx, 'update_shot', { shot_id: sp.insert.id, narration: '旁白' }),
    /ui_insert.*不能挂 dialogue\/narration/,
  );
  await assert.doesNotReject(() => tools.runTool(ctx, 'update_shot', { shot_id: sp.insert.id, dialogue: '', narration: '' }));
});

test('Rule 18B：pendingByStage 与 validateStageDependencies（stages:[video]）豁免 ui_insert', () => {
  const p = core.Projects.create({ name: 'rule18-stages' });
  core.Projects.setContextKey(p.id, 'asset_mode', 'gap-list');
  const ch = core.Chapters.list(p.id)[0];
  const sc = core.withWriteContext('t', () => {
    const a = core.Assets.create(p.id, { category: 'scene', name: '金店' });
    return core.Assets.update(a.id, { image_path: 'assets/scenes/shop.png', status: 'done' });
  });
  core.Shots.create(p.id, { chapter: ch.title, idx: 1, mode: 'reference', duration: 4, scene_ids: [sc.id], video_prompt: 'ok' });
  // 模拟 EP31/EP35：ui_insert 无 video_prompt、无 scene_ids、无任何有图资产引用，也不应挡住 video 阶段
  core.Shots.create(p.id, { chapter: ch.title, idx: 2, mode: 'ui_insert', duration: 2, visual: '插入：委托单。', scene_ids: [], video_prompt: '' });
  core.Shots.create(p.id, { chapter: ch.title, idx: 3, mode: 'ui_insert', duration: 2, visual: '插入：目录。', dialogue: '系统：旧脏数据。', character_ids: [], scene_ids: [], video_prompt: '' });

  const pend = ST.pendingByStage(p.id, ch.title);
  assert.equal(pend.llm.shotTodo, 0);
  assert.equal(pend.llm.promptTodo, 0);
  assert.equal(pend.llm.todo, 0);
  assert.doesNotThrow(() => ST.validateStageDependencies(p.id, ['video'], ch.title));

  // 普通镜缺提示词仍正常拦截
  core.Shots.create(p.id, { chapter: ch.title, idx: 4, mode: 'reference', duration: 4, scene_ids: [sc.id], video_prompt: '' });
  const pend2 = ST.pendingByStage(p.id, ch.title);
  assert.equal(pend2.llm.shotTodo, 1);
  assert.equal(pend2.llm.promptTodo, 1);
  assert.throws(() => ST.validateStageDependencies(p.id, ['video'], ch.title), /第4镜缺视频提示词/);
});
