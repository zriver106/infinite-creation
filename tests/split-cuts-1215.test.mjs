// 按切点拆镜（总导 12-15）：一条片一种景别，镜里写了切的拆成几镜；短于 2 秒的并回；同一镜头推近后的景别不算切；
// 台词按时刻分、意见按交付版时间分、原镜号能映射到新镜
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-splitcuts-'));
process.env.IC_DATA_DIR = TMP;
const core = await import('../lib/core/index.js');
const SS = await import('../lib/core/shot-split.js');
const { tx } = await import('../lib/core/db.js');
const ET = await import('../lib/core/export-timeline.js');
const RF = await import('../lib/agent/review-fix.js');
const RN = await import('../lib/core/review-notes.js');

const SUB = '0-3s：开场状态：韩子骁站在人行道上，手机贴耳。｜近景，韩子骁正前方，平视，画里一人，固定｜韩子骁：喂？\n'
  + '3-6s：同一机位接着。韩子骁对着电话开口。｜近景，韩子骁正前方，平视，画里一人，固定｜韩子骁：你等着。\n'
  + '6-12s：直接切。许曼宁站在他身旁，看了他一眼，又低下头。｜中近景，侧前方双人，平视，画里两人，固定｜许曼宁（心声）：又来了。\n'
  + '12-13s：直接切。地上的玫瑰。｜特写，地面，俯拍，固定\n'
  + '13-16s：直接切。江澈转身走开。｜中景，江澈正前方，平视，画里一人，固定｜江澈：走了。';

function setup() {
  const p = core.Projects.create({ name: 'split-cuts' });
  const ch = core.Chapters.list(p.id)[0];
  const mk = (name) => core.withWriteContext('t', () => core.Assets.create(p.id, { category: 'character', name }));
  const hz = mk('韩子骁'); const xm = mk('许曼宁'); const jc = mk('江澈');
  const s1 = core.Shots.create(p.id, { chapter: ch.title, idx: 1, visual: 'a', video_path: 'shots/1.mp4', status: 'done', duration: 5 });
  const s2 = core.Shots.create(p.id, { chapter: ch.title, idx: 2, duration: 16, visual: 'v', sub_shots: SUB, video_path: 'shots/2.mp4', status: 'done',
    dialogue: '韩子骁：喂？\n韩子骁：你等着。\n许曼宁（心声）：又来了。\n江澈：走了。', character_ids: [hz.id, xm.id, jc.id] });
  const s3 = core.Shots.create(p.id, { chapter: ch.title, idx: 3, visual: 'b', video_path: 'shots/3.mp4', status: 'done', duration: 4 });
  const names = new Map(core.Assets.list(p.id).map((a) => [a.id, a.name]));
  return { p, ch, s1, s2, s3, hz, xm, jc, nameOf: (id) => names.get(id) || '' };
}

test('规划：同一机位接着不算切；1 秒的特写并回前一段；切成 6+6+4', () => {
  const { s2 } = setup();
  const plan = SS.planCutSplit(core.Shots.get(s2.id));
  assert.deepEqual(plan.cuts, [2, 4]);
  assert.deepEqual(plan.pieces.map((x) => x.seconds), [6, 7, 3]);
  assert.deepEqual(plan.merged, [3]);
});

test('空跑误判：「同一镜头」「同一景别」推近后写了新景别，不算切', () => {
  const s = { sub_shots: '0-3s：开场状态：走廊里只有江澈一人。｜中景，走廊，平视，画里一人，固定\n3-5s：同一镜头。江澈接通电话。｜中近景，平视，画里一人，缓推，第2秒停稳\n5-8s：同一景别。江澈笑着。｜近景，平视，画里一人，固定' };
  assert.equal(SS.planCutSplit(s), null);
  const s2 = { sub_shots: '0-4s：同一镜头缓推。他放下手。｜中景缓推到中近景，走廊东侧朝西，平视，画里一人\n4-7s：同一镜头。他点头。｜中近景，走廊东侧朝西，平视，画里一人，固定' };
  assert.equal(SS.planCutSplit(s2), null);
});

test('落库：拆成三镜，后面镜号顺延，台词和心声跟着时段走，原镜作废可映射', () => {
  const { p, ch, s2, s3, xm, jc, nameOf } = setup();
  const r = tx(() => SS.splitShotAtCuts(p.id, s2.id, { nameOf }));
  assert.equal(r.pieces.length, 3);
  assert.deepEqual(r.pieces.map((x) => x.idx), [2, 3, 4]);
  assert.equal(core.Shots.get(s3.id).idx, 5);
  assert.equal(core.Shots.get(s2.id).status, 'obsolete');
  assert.match(r.pieces[0].dialogue, /喂？[\s\S]*你等着/);
  assert.equal(r.pieces[1].dialogue, '许曼宁（心声）：又来了');
  assert.equal(r.pieces[2].dialogue, '江澈：走了');
  assert.match(r.pieces[1].sub_shots, /^0-6s：直接切。许曼宁[\s\S]*6-7s：直接切。地上的玫瑰/);
  assert.deepEqual(r.pieces[1].character_ids, [xm.id]);
  assert.deepEqual(r.pieces[2].character_ids, [jc.id]);
  const ds = SS.liveDescendants(p.id, s2.id);
  assert.deepEqual(ds.map((d) => [d.shot.idx, d.start, d.end]), [[2, 0, 6], [3, 6, 13], [4, 13, 16]]);
  const live = core.Shots.list(p.id).filter((s) => s.chapter === ch.title).map((s) => s.idx).sort((a, b) => a - b);
  assert.deepEqual(live, [1, 2, 3, 4, 5]);
});

test('按交付版时间挂的意见：落到拆出来的对应那一镜；邻镜意见每段都挂', () => {
  const { p, ch, s1, s2, s3, nameOf } = setup();
  const tl = { shots: [{ idx: 1, shot_id: s1.id, start: 0, end: 5 }, { idx: 2, shot_id: s2.id, start: 5, end: 21 }, { idx: 3, shot_id: s3.id, start: 21, end: 25 }] };
  tx(() => SS.splitShotAtCuts(p.id, s2.id, { nameOf }));
  const descendantsOf = (sid) => (core.Shots.get(sid).status === 'obsolete' ? SS.liveDescendants(p.id, sid) : []);
  const ex = ET.expandTimedNotes(p.id, [{ chapter: ch.title, time: '0:12–0:14', text: '许曼宁不见了' }], { timelineOf: () => tl, descendantsOf });
  const main = ex.items.filter((x) => !x.neighbor_of);
  assert.deepEqual(main.map((x) => x.idx), [3], '成片 12–14 秒＝原第2镜 7–9 秒＝拆出来的第3镜');
  const nb = ex.items.filter((x) => x.neighbor_of);
  assert.deepEqual(nb.map((x) => x.shot_id).sort(), [s1.id, s3.id].sort(), '前后邻镜没拆，照旧挂（按 shot_id）');
});

test('拆镜前的意见按时间分到各段，每段加一条「按切点拆镜」要求，并回的短切写推拉', () => {
  const { p, ch, s1, s2, s3, nameOf } = setup();
  const tl = { shots: [{ idx: 1, shot_id: s1.id, start: 0, end: 5 }, { idx: 2, shot_id: s2.id, start: 5, end: 21 }, { idx: 3, shot_id: s3.id, start: 21, end: 25 }] };
  const live = core.Shots.list(p.id);
  const add = RN.addReviewNotes(p.id, [
    { chapter: ch.title, shot_id: s2.id, text: '（交付版 0:12–0:14）许曼宁不见了' },
    { chapter: ch.title, shot_id: s2.id, text: '整镜光线偏暗' },
  ], live);
  assert.equal(add.added.length, 2);
  const orig = core.Shots.get(s2.id);
  const r = tx(() => SS.splitShotAtCuts(p.id, s2.id, { nameOf }));
  const per = RF.distributeSplitNotes(p.id, orig, r.pieces, r.plan, add.added, { timelineOf: () => tl });
  const texts = (i) => (per.get(r.pieces[i].id) || []).map((n) => n.text).join('\n');
  assert.doesNotMatch(texts(0), /许曼宁不见了/);
  assert.match(texts(1), /许曼宁不见了/);
  for (let i = 0; i < 3; i++) { assert.match(texts(i), /整镜光线偏暗/); assert.match(texts(i), /按切点拆镜：本镜是原第2镜/); }
  assert.match(texts(1), /本镜第 6 秒原来写的切短于 2 秒，并进本镜：写成推近/);
  assert.doesNotMatch(texts(0), /短于 2 秒/);
});

test('review-fix：勾了 split_cuts 的有意见镜按切点拆成三镜，三镜都重写重出；没勾不拆', async () => {
  for (const on of [true, false]) {
    const { p, ch, s2, nameOf } = setup();
    core.Chapters.list(p.id);
    RN.addReviewNotes(p.id, [{ chapter: ch.title, shot_id: s2.id, text: '整镜光线偏暗', level: 'A' }], core.Shots.list(p.id));
    const WRITTEN = new Set(); const writes = []; const rendered = [];
    const qaDir = fs.mkdtempSync(path.join(TMP, 'qa'));
    const deps = {
      splitCuts: async (pid, s) => tx(() => SS.splitShotAtCuts(pid, s.id, { nameOf })),
      afterSplit: async () => {}, splitDense: async () => null,
      rewrittenIds: async () => [...WRITTEN],
      submitPromptWrite: async (o) => { for (const id of o.shotIds) { core.Shots.update(id, { video_prompt: '新稿 ' + id }); WRITTEN.add(id); } writes.push([...o.shotIds].length); return { job: { id: 'w' } }; },
      startRegenerate: async ({ shotId }) => { rendered.push(core.Shots.get(shotId).idx); const v = core.ShotVideos.create(p.id, shotId, { idx: 1, video_path: 'shots/n.mp4' }); fs.writeFileSync(path.join(qaDir, v.id + '.json'), JSON.stringify({ verdict: 'pass', items: [] })); return { id: 'r' }; },
      getJob: () => ({ status: 'done' }), wait: async () => {}, qaFile: (_p, cand) => path.join(qaDir, cand + '.json'), unavailable: async () => '', qa: async () => null, exportChapter: async () => ({}),
      timelineOf: () => null, prevDependency: () => ({ wait: false }),
    };
    const { job } = RF.startReviewFix({ projectId: p.id, chapter: ch.title, splitCuts: on, deps });
    for (let i = 0; i < 400 && !['done', 'failed', 'cancelled'].includes(core.Jobs.get(job.id).status); i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(core.Jobs.get(job.id).status, 'done', core.Jobs.get(job.id).error || '');
    if (on) {
      assert.deepEqual(writes, [3]); assert.deepEqual(rendered.sort(), [2, 3, 4]);
      assert.equal(core.Shots.get(s2.id).status, 'obsolete');
      assert.equal(core.Jobs.get(job.id).checkpoint.split_cuts, true);
    } else {
      assert.deepEqual(writes, [1]); assert.deepEqual(rendered, [2]);
    }
  }
});

test('台词对不上任何一刻就不自动拆；行尾标点不影响对齐', () => {
  const sub = '0-4s：江澈开口。｜近景，江澈正前方，平视，画里一人，固定｜江澈：保安，先把人疏开\n4-8s：直接切。民警甲点头。｜中景，民警甲正前方，平视，画里一人，固定';
  assert.ok(SS.planCutSplit({ sub_shots: sub, dialogue: '江澈：保安，先把人疏开。' }), '行尾「。」照样对上');
  assert.equal(SS.planCutSplit({ sub_shots: sub, dialogue: '江澈：保安，先把人疏开。\n民警甲：好的我知道了。' }), null);
});
