// 审片意见进 IC（12-12）：存档、整表导入、出片顺序带承接镜、验收硬项、验收提示带审片现象。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-review-'));
let RN; let RF; let QA;
before(async () => {
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
  process.env.IC_DATA_DIR = path.join(tmp, 'data');
  process.env.IC_CONFIG = cfgPath;
  RN = await import('../lib/core/review-notes.js');
  RF = await import('../lib/agent/review-fix.js');
  QA = await import('../lib/agent/clip-qa.js');
});

const shots = [
  { id: 's1', chapter: '第13章', idx: 1, status: 'done' },
  { id: 's2', chapter: '第13章', idx: 2, status: 'done', cut_in: JSON.stringify({ state: 'head', reason: '同一场连续' }), visual: '同一镜头继续。' },
  { id: 's3', chapter: '第13章', idx: 3, status: 'done', cut_in: JSON.stringify({ state: 'none', reason: '换场' }) },
  { id: 's4', chapter: '第13章', idx: 4, status: 'done', cut_in: JSON.stringify({ state: 'head', reason: '同一分镜内连续（系统装段）' }), visual: '直接切。某人说话。' },
  { id: 'old', chapter: '第13章', idx: 9, status: 'obsolete' },
];

const WRITTEN = new Set();

test('镜号列拆分：区间、顿号、尾/头', () => {
  assert.deepEqual(RN.shotIdxList('23–24'), [23, 24]);
  assert.deepEqual(RN.shotIdxList('16、17、21'), [16, 17, 21]);
  assert.deepEqual(RN.shotIdxList('6 尾–7 头'), [6, 7]);
  assert.deepEqual(RN.shotIdxList('20/21 交界'), [20, 21]);
});

test('审片明细表导入：只取 A/B，时间码带进现象，依据列不进；同镜同现象不重复；找不到的镜报错', () => {
  const md = ['| # | 时间码 | 镜号 | 类别 | 级别 | 现象 | 依据 |', '|---|---|---|---|---|---|---|',
    '| 1 | 0:07–0:09 | 1 | 屏幕与字 | A | 群聊特写印上了舞台提示 | 联系表 01 |',
    '| 2 | 0:10 | 2 | 衔接 | C | 杯子换手 | 抽帧 |',
    '| 3 | 0:20 | 9 | 人物 | B | 作废镜上的问题 | x |'].join('\n');
  const items = RN.parseReviewTable(md, '第13章', { source: '12-11 审片' });
  assert.equal(items.length, 2);
  assert.equal(items[0].text, '（0:07–0:09）群聊特写印上了舞台提示');
  const r = RN.addReviewNotes('p1', items, shots);
  assert.equal(r.added.length, 1); assert.equal(r.errors.length, 1);
  assert.equal(RN.addReviewNotes('p1', items, shots).skipped.length, 1);
  const n = RN.listReviewNotes('p1', { chapter: 13 });
  assert.equal(n.length, 1); assert.equal(n[0].shot_id, 's1'); assert.equal(n[0].status, 'open');
  assert.deepEqual(RN.openReviewTextsOfShot('p1', 's1'), ['（0:07–0:09）群聊特写印上了舞台提示']);
  RN.updateReviewNote('p1', n[0].id, { status: 'selected' }, 'selected');
  assert.deepEqual(RN.openReviewTextsOfShot('p1', 's1'), []);
});

test('出片顺序：要改的镜＋同章衔接首帧承接它的后续镜；「直接切」开头的不算承接', () => {
  const o = RF.renderOrder(['s1', 's3'], shots);
  assert.deepEqual(o.map((x) => [x.shot.id, x.rewrite, x.after || '']), [['s1', true, ''], ['s2', false, 's1'], ['s3', true, '']]);
});

test('选用口径：全过选；只有站位/地标没过也选（记提醒）；审片现象、重复人、服装、人数没过不选', () => {
  assert.equal(RF.acceptQa({ verdict: 'pass', items: [] }).ok, true);
  const soft = RF.acceptQa({ verdict: 'fail', items: [{ key: 'blocking', ok: false }, { key: 'review', ok: true }], failed: ['站位：朝向'] });
  assert.equal(soft.ok, true); assert.deepEqual(soft.warn, ['站位：朝向']);
  assert.equal(RF.acceptQa({ verdict: 'fail', items: [{ key: 'review', ok: false }], failed: ['审片意见：还在'] }).ok, false);
  assert.equal(RF.acceptQa({ verdict: 'fail', items: [{ key: 'duplicates', ok: false }], failed: ['重复'] }).ok, false);
  assert.equal(RF.acceptQa(null).ok, false);
});

test('写稿要求只放现象原文，不写修法', () => {
  const r = RF.reviewRequirement(['两个江澈']);
  assert.match(r, /- 两个江澈/); assert.match(r, /自己定改法/); assert.match(r, /台词逐字不动/);
});

test('成片验收：本镜有没解决的审片现象就多核一项 review', () => {
  assert.ok(QA.qaKeysFor({ review: ['两个江澈'] }).includes('review'));
  assert.ok(!QA.qaKeysFor({}).includes('review'));
  const p = QA.qaPrompt({ visual: 'x', review: ['两个江澈', '白卡'] });
  assert.match(p, /审片意见（review）/); assert.match(p, /1）两个江澈；2）白卡/);
  const n = QA.normalizeQa({ items: [{ key: 'review', ok: false, note: '还有两个' }] }, ['review']);
  assert.equal(n.verdict, 'fail'); assert.match(n.failed[0], /^审片意见：/);
});

test('按审片意见重出：普通镜重写提示词、出片验收选用；插入镜重写画面，母版待审就停在等母版审过，不算失败', async () => {
  const core = await import('../lib/core/index.js');
  const p = core.Projects.create({ name: '审片重出', auto_script: false });
  core.Chapters.create(p.id, { title: '第13章', script: 'x' });
  const a = core.Shots.create(p.id, { chapter: '第13章', idx: 2, visual: '近景。', video_prompt: 'x' });
  const ins = core.Shots.create(p.id, { chapter: '第13章', idx: 3, visual: '插入：「冒个泡」「收到」。', mode: 'ui_insert' });
  RN.addReviewNotes(p.id, [{ chapter: '第13章', idx: 2, text: '两个同样的人', level: 'A' }, { chapter: '第13章', idx: 3, text: '舞台提示上了屏', level: 'A' }], core.Shots.list(p.id));
  const writes = []; const qaDir = path.join(tmp, 'qa'); fs.mkdirSync(qaDir, { recursive: true });
  const deps = {
    rewrittenIds: async () => [...WRITTEN],
    submitPromptWrite: async (o) => { for (const id of o.shotIds || []) { core.Shots.update(id, o.target === 'visual' ? { visual: '新画面 ' + id } : { video_prompt: '新稿 ' + id }); WRITTEN.add(id); } writes.push({ ids: o.shotIds, target: o.target || 'video_prompt' }); return { job: { id: 'w' + writes.length } }; },
    startRegenerate: async ({ shotId }) => {
      if (shotId === ins.id) core.Shots.update(ins.id, { status: 'pending', error: '待审图：UI 母版「x」是系统合成的，还没审过' });
      else { const v = core.ShotVideos.create(p.id, shotId, { idx: 5, video_path: 'shots/new.mp4' }); fs.writeFileSync(path.join(qaDir, v.id + '.json'), JSON.stringify({ verdict: 'pass', items: [] })); }
      return { id: 'r' + shotId };
    },
    getJob: () => ({ status: 'done' }), wait: async () => {}, qaFile: (_p, cand) => path.join(qaDir, cand + '.json'),
    unavailable: async () => '', qa: async () => null, exportChapter: async () => ({}),
  };
  const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第13章', deps });
  for (let i = 0; i < 300 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(core.Jobs.get(job.id).status, 'done', core.Jobs.get(job.id).error || '');
  // 12-13：先改画面再写提示词（全屏插入镜转人物镜两步都要）
  assert.deepEqual(writes, [{ ids: [ins.id], target: 'visual' }, { ids: [a.id], target: 'video_prompt' }]);
  const notes = RN.loadReviewNotes(p.id);
  assert.equal(notes.find((n) => n.shot_id === a.id).status, 'selected');
  assert.equal(notes.find((n) => n.shot_id === ins.id).status, 'waiting_master');
  assert.equal(core.Shots.get(a.id).video_path, 'shots/new.mp4');
});

test('改画面的镜：只有已有的插入镜；全屏插入镜开关默认关，「屏幕特写插入」不再改成插入镜（12-13）', () => {
  assert.equal(RF.needsVisual({ visual: '手机屏幕特写插入：付款成功提示，扣款金额五十五万' }), false);
  assert.equal(RF.needsVisual({ mode: 'ui_insert', visual: '插入：16:00。' }), true);
  assert.equal(RF.needsVisual({ visual: '近景，他低头看手机屏幕，插入一句心声' }), false);
});

test('审片重出自己起的写稿不被自己挡住：activeJobOfChapter 可忽略指定任务', async () => {
  const core = await import('../lib/core/index.js');
  const JR = await import('../lib/agent/job-runner.js');
  const p = core.Projects.create({ name: '忙判定', auto_script: false });
  const j = core.Jobs.create({ projectId: p.id, type: 'review-fix', checkpoint: { subject: '第5章', chapter: '第5章' } });
  core.Jobs.update(j.id, { status: 'running' });
  assert.ok(JR.activeJobOfChapter(p.id, '第5章'));
  assert.equal(JR.activeJobOfChapter(p.id, '第5章', { ignore: j.id }), undefined);
});

test('按审片意见重出：跟着重出的承接镜也按现行规则书重写提示词，不带意见（绑定可能变了）', async () => {
  const core = await import('../lib/core/index.js');
  const p = core.Projects.create({ name: '审片重出承接', auto_script: false });
  core.Chapters.create(p.id, { title: '第13章', script: 'x' });
  const a = core.Shots.create(p.id, { chapter: '第13章', idx: 38, visual: '近景。', video_prompt: 'x' });
  const f = core.Shots.create(p.id, { chapter: '第13章', idx: 39, visual: '同一镜头继续。', video_prompt: 'old' });
  core.Shots.setCutIn(f.id, { state: 'head', reason: '同一场连续' });
  RN.addReviewNotes(p.id, [{ chapter: '第13章', idx: 38, text: '窗外多出人影', level: 'B' }], core.Shots.list(p.id));
  const writes = []; const qaDir = path.join(tmp, 'qa2'); fs.mkdirSync(qaDir, { recursive: true });
  const deps = {
    rewrittenIds: async () => [...WRITTEN],
    submitPromptWrite: async (o) => { for (const id of o.shotIds || []) { core.Shots.update(id, o.target === 'visual' ? { visual: '新画面 ' + id } : { video_prompt: '新稿 ' + id }); WRITTEN.add(id); } writes.push({ ids: o.shotIds, req: Object.keys(o.requirements || {}) }); return { job: { id: 'w' + writes.length } }; },
    startRegenerate: async ({ shotId }) => { const v = core.ShotVideos.create(p.id, shotId, { idx: 5, video_path: 'shots/n.mp4' }); fs.writeFileSync(path.join(qaDir, v.id + '.json'), JSON.stringify({ verdict: 'pass', items: [] })); return { id: 'r' + shotId }; },
    getJob: () => ({ status: 'done' }), wait: async () => {}, qaFile: (_p, cand) => path.join(qaDir, cand + '.json'),
    unavailable: async () => '', qa: async () => null, exportChapter: async () => ({}),
  };
  const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第13章', deps });
  for (let i = 0; i < 300 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(core.Jobs.get(job.id).status, 'done', core.Jobs.get(job.id).error || '');
  assert.deepEqual(writes, [{ ids: [a.id, f.id], req: [a.id] }]);
});

test('出片顺序：屏幕插入镜不带承接镜（承接的是插入镜前一镜）', () => {
  const list = [
    { id: 'p2', chapter: '第10章', idx: 2, status: 'done' },
    { id: 'p3', chapter: '第10章', idx: 3, status: 'done', mode: 'ui_insert', visual: '插入：「扣款成功」' },
    { id: 'p4', chapter: '第10章', idx: 4, status: 'done', cut_in: JSON.stringify({ state: 'head', reason: '同一场连续' }), visual: '同一镜头继续。' },
  ];
  assert.deepEqual(RF.renderOrder(['p3'], list).map((x) => x.shot.id), ['p3']);
  assert.deepEqual(RF.renderOrder(['p2'], list).map((x) => x.shot.id), ['p2']);
});

test('按审片意见重出：一镜没过不卡后面——没意见的承接镜不用重出，有意见的照常出（接旧片尾帧）', async () => {
  const core = await import('../lib/core/index.js');
  const p = core.Projects.create({ name: '审片重出连锁', auto_script: false });
  core.Chapters.create(p.id, { title: '第10章', script: 'x' });
  const a = core.Shots.create(p.id, { chapter: '第10章', idx: 4, visual: '近景。', video_prompt: 'x' });
  const b = core.Shots.create(p.id, { chapter: '第10章', idx: 5, visual: '同一镜头继续。', video_prompt: 'x' });
  const c = core.Shots.create(p.id, { chapter: '第10章', idx: 6, visual: '同一镜头继续。', video_prompt: 'x' });
  core.Shots.setCutIn(b.id, { state: 'head', reason: '同一场连续' });
  core.Shots.setCutIn(c.id, { state: 'head', reason: '同一场连续' });
  RN.addReviewNotes(p.id, [{ chapter: '第10章', idx: 4, text: '多一个人', level: 'B' }, { chapter: '第10章', idx: 6, text: '脸红', level: 'B' }], core.Shots.list(p.id));
  const rendered = []; const qaDir = path.join(tmp, 'qa3'); fs.mkdirSync(qaDir, { recursive: true });
  const deps = {
    rewrittenIds: async () => [...WRITTEN],
    submitPromptWrite: async (o) => { for (const id of o.shotIds || []) { core.Shots.update(id, o.target === 'visual' ? { visual: '新画面 ' + id } : { video_prompt: '新稿 ' + id }); WRITTEN.add(id); } return { job: { id: 'w' } }; },
    startRegenerate: async ({ shotId }) => { rendered.push(shotId); const v = core.ShotVideos.create(p.id, shotId, { idx: 5, video_path: 'shots/n.mp4' }); fs.writeFileSync(path.join(qaDir, v.id + '.json'), JSON.stringify(shotId === a.id ? { verdict: 'fail', items: [{ key: 'duplicates', ok: false, note: '两个人' }] } : { verdict: 'pass', items: [] })); return { id: 'r' + shotId }; },
    getJob: () => ({ status: 'done' }), wait: async () => {}, qaFile: (_p, cand) => path.join(qaDir, cand + '.json'),
    unavailable: async () => '', qa: async () => null, exportChapter: async () => ({}),
  };
  const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第10章', deps });
  for (let i = 0; i < 300 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(core.Jobs.get(job.id).status, 'done', core.Jobs.get(job.id).error || '');
  assert.ok(!rendered.includes(b.id), '没意见的承接镜不该重出');
  assert.ok(rendered.includes(c.id), '有意见的承接镜照常出');
  assert.equal(RN.loadReviewNotes(p.id).find((n) => n.shot_id === c.id).status, 'selected');
});

test('按审片意见重出：上一镜还要重做（本轮没过、意见还开着）时，有意见的承接镜不出，挂「等上一镜」（12-12 5-24）', async () => {
  const core = await import('../lib/core/index.js');
  const p = core.Projects.create({ name: '审片重出等上一镜', auto_script: false });
  core.Chapters.create(p.id, { title: '第5章', script: 'x' });
  const a = core.Shots.create(p.id, { chapter: '第5章', idx: 23, visual: '近景。', video_prompt: 'x' });
  const b = core.Shots.create(p.id, { chapter: '第5章', idx: 24, visual: '同一镜头继续。', video_prompt: 'x' });
  core.Shots.setCutIn(b.id, { state: 'head', reason: '同一场连续' });
  RN.addReviewNotes(p.id, [{ chapter: '第5章', idx: 23, text: '红脸', level: 'A' }, { chapter: '第5章', idx: 24, text: '握拳没松开', level: 'B' }], core.Shots.list(p.id));
  const rendered = []; const qaDir = path.join(tmp, 'qa5'); fs.mkdirSync(qaDir, { recursive: true });
  const deps = {
    rewrittenIds: async () => [...WRITTEN],
    submitPromptWrite: async (o) => { for (const id of o.shotIds || []) { core.Shots.update(id, { video_prompt: '新稿 ' + id }); WRITTEN.add(id); } return { job: { id: 'w' } }; },
    startRegenerate: async ({ shotId }) => { rendered.push(shotId); const v = core.ShotVideos.create(p.id, shotId, { idx: 5, video_path: 'shots/n.mp4' }); fs.writeFileSync(path.join(qaDir, v.id + '.json'), JSON.stringify(shotId === a.id ? { verdict: 'fail', items: [{ key: 'duplicates', ok: false, note: '两个人' }] } : { verdict: 'pass', items: [] })); return { id: 'r' + shotId }; },
    getJob: () => ({ status: 'done' }), wait: async () => {}, qaFile: (_p, cand) => path.join(qaDir, cand + '.json'),
    unavailable: async () => '', qa: async () => null, exportChapter: async () => ({}),
  };
  const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第5章', deps });
  for (let i = 0; i < 300 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(core.Jobs.get(job.id).status, 'done', core.Jobs.get(job.id).error || '');
  assert.ok(rendered.includes(a.id));
  assert.ok(!rendered.includes(b.id), '上一镜还要重做，承接镜不出：' + core.Jobs.get(job.id).detail + ' notes=' + JSON.stringify(RN.loadReviewNotes(p.id).map((n) => [n.idx, n.status])));
  const nb = RN.loadReviewNotes(p.id).find((n) => n.shot_id === b.id);
  assert.equal(nb.status, 'waiting_prev');
  assert.equal(nb.result.prev_id, a.id);
});

test('承接段里就有的毛病：验收时间点落在承接上一镜的那几帧以内才算（12-29 接 12-28 尾帧两部手机）', async () => {
  const { inheritedFromLeadIn } = await import('../lib/agent/review-fix.js');
  const cand = { lead_in_frames: 22, lead_in_from: 'prevcand' };
  assert.ok(inheritedFromLeadIn(cand, '重复：0.3s、2.3s 左右耳各贴一部手机'));
  assert.equal(inheritedFromLeadIn(cand, '重复：2.3s 起两部手机'), null);
  assert.equal(inheritedFromLeadIn({ lead_in_frames: 0 }, '0.3s 两部手机'), null);
  assert.equal(inheritedFromLeadIn(cand, '人数不对'), null);
});

test('按审片意见重出：写稿任务跳过了有意见的镜（规则超预算），不拿旧稿重出，意见标 blocked（12-12 14-10）', async () => {
  const core = await import('../lib/core/index.js');
  const p = core.Projects.create({ name: '审片重出跳过', auto_script: false });
  core.Chapters.create(p.id, { title: '第14章', script: 'x' });
  const a = core.Shots.create(p.id, { chapter: '第14章', idx: 10, visual: '近景。', video_prompt: '旧稿' });
  RN.addReviewNotes(p.id, [{ chapter: '第14章', idx: 10, text: '两个江澈', level: 'A' }], core.Shots.list(p.id));
  const rendered = [];
  const deps = {
    submitPromptWrite: async () => ({ job: { id: 'w' } }), splitDense: async () => null, rewrittenIds: async () => [],
    startRegenerate: async ({ shotId }) => { rendered.push(shotId); return { id: 'r' }; },
    getJob: () => ({ status: 'done' }), wait: async () => {}, qaFile: () => '', unavailable: async () => '', qa: async () => null, exportChapter: async () => ({}),
  };
  const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第14章', deps });
  for (let i = 0; i < 300 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(rendered, [], '旧稿不重出');
  assert.equal(RN.loadReviewNotes(p.id).find((n) => n.shot_id === a.id).status, 'blocked');
  assert.match(core.Jobs.get(job.id).result || core.Jobs.get(job.id).detail || '', /没重写成/);
});

test('按审片意见重出：出过片、规则超预算的有意见镜先拆成两镜，意见挂前一半，两半都重写重出', async () => {
  const core = await import('../lib/core/index.js');
  const p = core.Projects.create({ name: '审片重出拆镜', auto_script: false });
  core.Chapters.create(p.id, { title: '第14章', script: 'x' });
  const a = core.Shots.create(p.id, { chapter: '第14章', idx: 10, visual: '近景。', video_prompt: '旧稿', video_path: 'shots/old.mp4', status: 'done' });
  RN.addReviewNotes(p.id, [{ chapter: '第14章', idx: 10, text: '两个江澈', level: 'A' }], core.Shots.list(p.id));
  const writes = []; const rendered = []; const qaDir = path.join(tmp, 'qa9'); fs.mkdirSync(qaDir, { recursive: true });
  const deps = {
    splitDense: async (pid, s) => {
      core.Shots.update(s.id, { idx: 10010 }); core.Shots.retire(s.id, { reason: 't' });
      const first = core.Shots.create(pid, { chapter: '第14章', idx: 10, visual: '前半。' });
      const second = core.Shots.create(pid, { chapter: '第14章', idx: 11, visual: '后半。' });
      core.Shots.setCutIn(second.id, { state: 'head', reason: '同一分镜连续' });
      return { first, second };
    },
    afterSplit: async () => {},
    rewrittenIds: async () => [...WRITTEN],
    submitPromptWrite: async (o) => { for (const id of o.shotIds) { core.Shots.update(id, { video_prompt: '新稿 ' + id }); WRITTEN.add(id); } writes.push([...o.shotIds].length); return { job: { id: 'w' } }; },
    startRegenerate: async ({ shotId }) => { rendered.push(core.Shots.get(shotId).idx); const v = core.ShotVideos.create(p.id, shotId, { idx: 1, video_path: 'shots/n.mp4' }); fs.writeFileSync(path.join(qaDir, v.id + '.json'), JSON.stringify({ verdict: 'pass', items: [] })); return { id: 'r' }; },
    getJob: () => ({ status: 'done' }), wait: async () => {}, qaFile: (_p, cand) => path.join(qaDir, cand + '.json'), unavailable: async () => '', qa: async () => null, exportChapter: async () => ({}),
  };
  const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第14章', deps });
  for (let i = 0; i < 300 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(core.Jobs.get(job.id).status, 'done', core.Jobs.get(job.id).error || '');
  assert.deepEqual(writes, [2]);
  assert.deepEqual(rendered, [10, 11]);
  const n = RN.loadReviewNotes(p.id)[0];
  assert.notEqual(n.shot_id, a.id); assert.equal(core.Shots.get(n.shot_id).idx, 10);
});

test('按审片意见重出：已选用、没意见的镜带着旧的「绑定改过」标记不带；没选用片的、续出点名的才带（12-12 第12章 20 镜旧标记）', async () => {
  const core = await import('../lib/core/index.js');
  const p = core.Projects.create({ name: '旧标记不带', auto_script: false });
  core.Chapters.create(p.id, { title: '第12章', script: 'x' });
  const a = core.Shots.create(p.id, { chapter: '第12章', idx: 28, visual: '近景。', video_prompt: 'x' });
  const old = core.Shots.create(p.id, { chapter: '第12章', idx: 40, visual: '直接切，中景。', video_prompt: 'x' });
  const fresh = core.Shots.create(p.id, { chapter: '第12章', idx: 45, visual: '直接切，中景。', video_prompt: 'x' });
  const named = core.Shots.create(p.id, { chapter: '第12章', idx: 47, visual: '直接切，中景。', video_prompt: 'x' });
  for (const s of [old, named]) { const v = core.ShotVideos.create(p.id, s.id, { idx: 1, video_path: 'shots/o.mp4' }); core.ShotVideos.setSelected(s.id, v.id); }
  for (const s of [old, fresh, named]) core.Shots.setPlanFields(s.id, { plan_stale: JSON.stringify({ at: 1, what: ['绑定'] }) });
  RN.addReviewNotes(p.id, [{ chapter: '第12章', idx: 28, text: '多一部手机', level: 'B' }], core.Shots.list(p.id));
  const rendered = []; const qaDir = path.join(tmp, 'qa-stale'); fs.mkdirSync(qaDir, { recursive: true });
  const deps = {
    rewrittenIds: async () => [...WRITTEN],
    submitPromptWrite: async (o) => { for (const id of o.shotIds || []) { core.Shots.update(id, { video_prompt: '新稿 ' + id }); WRITTEN.add(id); } return { job: { id: 'w' } }; },
    startRegenerate: async ({ shotId }) => { rendered.push(shotId); const v = core.ShotVideos.create(p.id, shotId, { idx: 5, video_path: 'shots/n.mp4' }); fs.writeFileSync(path.join(qaDir, v.id + '.json'), JSON.stringify({ verdict: 'pass', items: [] })); return { id: 'r' }; },
    getJob: () => ({ status: 'done' }), wait: async () => {}, qaFile: (_p, cand) => path.join(qaDir, cand + '.json'),
    unavailable: async () => '', qa: async () => null, exportChapter: async () => ({}),
  };
  const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第12章', staleShotIds: [named.id], deps });
  for (let i = 0; i < 300 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(core.Jobs.get(job.id).status, 'done', core.Jobs.get(job.id).error || '');
  assert.ok(rendered.includes(a.id), '有意见的出');
  assert.ok(!rendered.includes(old.id), '已选用、没意见、旧标记的不出');
  assert.ok(rendered.includes(fresh.id), '没选用片的照带');
  assert.ok(rendered.includes(named.id), '续出点名的照带');
});

test('按现行规则重写并出片（rule_only）：写稿不带意见；点名的没意见镜也重写重出；意见留给验收核对（Andy 12-13）', async () => {
  const core = await import('../lib/core/index.js');
  const p = core.Projects.create({ name: '无意见重写', auto_script: false });
  core.Chapters.create(p.id, { title: '第20章', script: 'x' });
  const a = core.Shots.create(p.id, { chapter: '第20章', idx: 1, visual: '直接切。大厅。', video_prompt: 'old a', video_path: 'shots/a.mp4' });
  const b = core.Shots.create(p.id, { chapter: '第20章', idx: 23, visual: '直接切。近景。', video_prompt: 'old b', video_path: 'shots/b.mp4' });
  core.Shots.create(p.id, { chapter: '第20章', idx: 24, visual: '直接切。别的。', video_prompt: 'old c', video_path: 'shots/c.mp4' });
  RN.addReviewNotes(p.id, [{ chapter: '第20章', idx: 23, text: '换了脸', level: 'A' }], core.Shots.list(p.id));
  const writes = []; const rendered = []; const qaDir = path.join(tmp, 'qa-rule'); fs.mkdirSync(qaDir, { recursive: true });
  const deps = {
    rewrittenIds: async () => [...WRITTEN],
    submitPromptWrite: async (o) => { for (const id of o.shotIds || []) { core.Shots.update(id, { video_prompt: '新稿 ' + id }); WRITTEN.add(id); } writes.push({ ids: [...o.shotIds].sort(), req: Object.keys(o.requirements || {}) }); return { job: { id: 'w' + writes.length } }; },
    startRegenerate: async ({ shotId }) => { rendered.push(shotId); const v = core.ShotVideos.create(p.id, shotId, { idx: 5, video_path: 'shots/n.mp4' }); fs.writeFileSync(path.join(qaDir, v.id + '.json'), JSON.stringify({ verdict: 'pass', items: [] })); return { id: 'r' + shotId }; },
    getJob: () => ({ status: 'done' }), wait: async () => {}, qaFile: (_p, cand) => path.join(qaDir, cand + '.json'),
    unavailable: async () => '', qa: async () => null, exportChapter: async () => ({}), staleLeadIns: () => [],
  };
  const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第20章', ruleOnly: true, shotIds: [a.id, b.id], deps });
  for (let i = 0; i < 300 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(core.Jobs.get(job.id).status, 'done', core.Jobs.get(job.id).error || '');
  assert.deepEqual(writes, [{ ids: [a.id, b.id].sort(), req: [] }], '写稿不带意见');
  assert.deepEqual(rendered.sort(), [a.id, b.id].sort(), '只出点名的两镜');
  const n = RN.loadReviewNotes(p.id).find((x) => x.shot_id === b.id);
  assert.equal(n.result && n.result.rule_only, true, '意见结果标了按规则重写');
});

test('两轮都没过：IC 按验收结果选问题最轻的一条，硬伤排除（总导 12-13）', () => {
  const c = (id, idx, items) => ({ id, idx, qa: { items, failed: items.filter((x) => !x.ok).map((x) => x.key) } });
  const r = RF.rankCandidates([
    c('a', 1, [{ key: 'hazard', ok: false }, { key: 'still', ok: true }]),
    c('b', 2, [{ key: 'duplicates', ok: false }, { key: 'still', ok: false }]),
    c('c', 3, [{ key: 'review', ok: true }, { key: 'still', ok: false }, { key: 'skin', ok: false }]),
    c('d', 4, [{ key: 'review', ok: true }, { key: 'still', ok: false }]),
    { id: 'e', idx: 5, qa: null },
  ]);
  assert.deepEqual(r.map((x) => x.c.id), ['d', 'c', 'b'], '硬伤的 a、没验收的 e 不选；硬项少的在前，再按总条数');
});

test('第二轮又没过：选验收问题最轻的一条、意见标 fallback、照常导出；第一轮没过仍是 qa_fail（总导 12-13）', async () => {
  const core = await import('../lib/core/index.js');
  const p = core.Projects.create({ name: '两轮兜底', auto_script: false });
  core.Chapters.create(p.id, { title: '第11章', script: 'x' });
  const a = core.Shots.create(p.id, { chapter: '第11章', idx: 10, visual: '近景。', video_prompt: 'x', video_path: 'shots/old.mp4' });
  RN.addReviewNotes(p.id, [{ chapter: '第11章', idx: 10, text: '人数跳变', level: 'B' }], core.Shots.list(p.id));
  const qaDir = path.join(tmp, 'qa-fb'); fs.mkdirSync(qaDir, { recursive: true });
  let n = 0; let exported = 0;
  const deps = {
    rewrittenIds: async () => [...WRITTEN],
    submitPromptWrite: async (o) => { for (const id of o.shotIds || []) { core.Shots.update(id, { video_prompt: '新稿 ' + id }); WRITTEN.add(id); } return { job: { id: 'w' } }; },
    startRegenerate: async ({ shotId }) => { n += 1; const v = core.ShotVideos.create(p.id, shotId, { idx: n, video_path: 'shots/n' + n + '.mp4' });
      const items = n % 2 ? [{ key: 'crowd', ok: false }, { key: 'still', ok: false }] : [{ key: 'crowd', ok: false }];
      fs.writeFileSync(path.join(qaDir, v.id + '.json'), JSON.stringify({ verdict: 'fail', items, failed: items.map((x) => x.key) })); return { id: 'r' + n }; },
    getJob: () => ({ status: 'done' }), wait: async () => {}, qaFile: (_p, cand) => path.join(qaDir, cand + '.json'),
    unavailable: async () => '', qa: async () => null, exportChapter: async () => { exported += 1; return {}; }, staleLeadIns: () => [],
  };
  const run = async () => { const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第11章', exportAfter: true, deps }); for (let i = 0; i < 300 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10)); return core.Jobs.get(job.id); };
  assert.equal((await run()).status, 'done');
  assert.equal(RN.loadReviewNotes(p.id)[0].status, 'qa_fail', '第一轮没过：不兜底');
  assert.equal(exported, 0);
  assert.equal((await run()).status, 'done');
  const note = RN.loadReviewNotes(p.id)[0];
  assert.equal(note.status, 'fallback');
  const sel = core.ShotVideos.listByShot(a.id).find((v) => v.selected);
  assert.ok(sel && /n(2|4)\.mp4/.test(sel.video_path), '选了只差一项的那条');
  assert.equal(exported, 1, '兜底后照常导出');
});

test('两轮兜底选不出（候选全是硬伤）：进根因清单，不选不导出（总导 12-13）', async () => {
  const core = await import('../lib/core/index.js');
  const p = core.Projects.create({ name: '两轮硬伤', auto_script: false });
  core.Chapters.create(p.id, { title: '第12章', script: 'x' });
  core.Shots.create(p.id, { chapter: '第12章', idx: 29, visual: '近景。', video_prompt: 'x', video_path: 'shots/old.mp4' });
  RN.addReviewNotes(p.id, [{ chapter: '第12章', idx: 29, text: '两部手机', level: 'A' }], core.Shots.list(p.id));
  const qaDir = path.join(tmp, 'qa-hz'); fs.mkdirSync(qaDir, { recursive: true });
  let n = 0; let exported = 0;
  const deps = {
    rewrittenIds: async () => [...WRITTEN],
    submitPromptWrite: async (o) => { for (const id of o.shotIds || []) { core.Shots.update(id, { video_prompt: '新稿 ' + id }); WRITTEN.add(id); } return { job: { id: 'w' } }; },
    startRegenerate: async ({ shotId }) => { n += 1; const v = core.ShotVideos.create(p.id, shotId, { idx: n, video_path: 'shots/h' + n + '.mp4' }); fs.writeFileSync(path.join(qaDir, v.id + '.json'), JSON.stringify({ verdict: 'fail', items: [{ key: 'hazard', ok: false }], failed: ['hazard'] })); return { id: 'r' + n }; },
    getJob: () => ({ status: 'done' }), wait: async () => {}, qaFile: (_p, cand) => path.join(qaDir, cand + '.json'),
    unavailable: async () => '', qa: async () => null, exportChapter: async () => { exported += 1; return {}; }, staleLeadIns: () => [],
  };
  const run = async () => { const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第12章', exportAfter: true, deps }); for (let i = 0; i < 300 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10)); };
  await run(); await run();
  assert.equal(RN.loadReviewNotes(p.id)[0].status, 'qa_fail');
  assert.equal(exported, 0);
  const q = fs.readFileSync(path.join(core.projectDir(p.id), 'root_cause_queue.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(q.length, 1); assert.equal(q[0].idx, 29);
});

test('开关默认关：全屏插入镜不新增、认人不算硬项（12-13）', async () => {
  const SW = await import('../lib/core/screen-insert-switch.js');
  assert.equal(SW.screenInsertOn({}), false);
  assert.equal(SW.screenInsertOn({ screenInsert: { split: true } }), true);
  assert.equal(SW.identityHardOn({}), false);
  assert.ok(!RF.hardKeys().includes('identity'));
  assert.equal(RF.acceptQa({ verdict: 'fail', items: [{ key: 'identity', ok: false }], failed: ['identity'] }).ok, true, '开关关着：认人没过只提醒');
  assert.equal(RF.acceptQa({ verdict: 'fail', items: [{ key: 'hazard', ok: false }], failed: ['hazard'] }).ok, false);
});

test('无意见重写：现有画面过不了画面存稿检查的先重写画面，再写提示词；过了的只写提示词（总导 12-13）', async () => {
  const core = await import('../lib/core/index.js');
  const p = core.Projects.create({ name: '画面预检', auto_script: false });
  core.Chapters.create(p.id, { title: '第14章', script: 'x' });
  const bad = core.Shots.create(p.id, { chapter: '第14章', idx: 27, visual: '小孟在一旁手里捏着合同。', video_prompt: 'x' });
  const ok = core.Shots.create(p.id, { chapter: '第14章', idx: 28, visual: '近景。', video_prompt: 'x' });
  const calls = []; const written = new Set();
  const deps = {
    visualPrecheck: async (_p, shots) => new Map(shots.map((s) => [s.id, s.id === bad.id ? ['S-029 多了原镜和本场都没有的手持道具：小孟的合同'] : []])),
    rewrittenIds: async () => [...written],
    submitPromptWrite: async (o) => { calls.push([o.target || 'video_prompt', [...o.shotIds]]); for (const id of o.shotIds) { core.Shots.update(id, o.target === 'visual' ? { visual: '新画面' } : { video_prompt: '新稿' }); written.add(id); } return { job: { id: 'w' } }; },
    startRegenerate: async () => ({ job: { id: 'r' } }), getJob: () => ({ status: 'done' }), wait: async () => {},
    qaFile: () => path.join(tmp, 'none.json'), unavailable: async () => '', qa: async () => null, exportChapter: async () => ({}),
  };
  const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第14章', ruleOnly: true, shotIds: [bad.id, ok.id], deps });
  for (let i = 0; i < 300 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(calls[0], ['visual', [bad.id]]);
  assert.equal(calls[1][0], 'video_prompt'); assert.deepEqual(calls[1][1].sort(), [bad.id, ok.id].sort());
});
