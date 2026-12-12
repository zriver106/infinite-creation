import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-split-'));
process.env.IC_DATA_DIR = TMP;
const core = await import('../lib/core/index.js');
const SS = await import('../lib/core/shot-split.js');
const { tx } = await import('../lib/core/db.js');

const SUB = '0-2s：直接切。江澈侧头看何启航一眼。｜近景，朝江澈\n'
  + '2-8s：直接切。何启航扭头看向许曼宁那边，一口气说完。｜近景，朝何启航｜何启航：结果你一离职，许曼宁就嫌你配不上她了！\n'
  + '8-11s：直接切。许曼宁的脸涨得通红，一个字也说不出来。｜近景，朝许曼宁\n'
  + '11-13s：直接切。满厅一静，各桌的人全都望向主桌。｜全景，朝大厅各桌';

function setup() {
  const p = core.Projects.create({ name: 'split-manual' });
  const ch = core.Chapters.list(p.id)[0];
  const mk = (name) => core.withWriteContext('t', () => core.Assets.create(p.id, { category: 'character', name }));
  const jc = mk('江澈'); const hq = mk('何启航'); const xm = mk('许曼宁');
  const scene = core.withWriteContext('t', () => core.Assets.create(p.id, { category: 'scene', name: '宴会厅' }));
  const s16 = core.Shots.create(p.id, { chapter: ch.title, idx: 16, visual: 'a', video_path: 'shots/16.mp4', status: 'done' });
  const s17 = core.Shots.create(p.id, { chapter: ch.title, idx: 17, duration: 13, visual: 'v', dialogue: '何启航：结果你一离职，许曼宁就嫌你配不上她了！',
    sub_shots: SUB, video_prompt: 'old prompt', video_path: 'shots/17.mp4', status: 'done', character_ids: [jc.id, hq.id, xm.id], scene_ids: [scene.id] });
  core.Shots.setPlanFields(s17.id, { segment_no: 2 });
  core.Shots.setCutIn(s17.id, { state: 'head', reason: '同一分镜内连续' });
  const s18 = core.Shots.create(p.id, { chapter: ch.title, idx: 18, visual: 'b', video_path: 'shots/18.mp4', status: 'done' });
  const names = new Map(core.Assets.list(p.id).map((a) => [a.id, a.name]));
  return { p, ch, s16, s17, s18, jc, hq, xm, scene, nameOf: (id) => names.get(id) || '' };
}

test('预览：切点是两刻交界，省略 at 取最接近一半的交界', () => {
  const { s17 } = setup();
  const plan = SS.planManualSplit(core.Shots.get(s17.id));
  assert.deepEqual(plan.points, [2, 8, 11]);
  assert.equal(plan.at, 8);
  assert.equal(plan.A.duration, 8); assert.equal(plan.B.duration, 5);
  assert.match(plan.B.sub_shots, /^0-3s：直接切。许曼宁/);
  assert.match(plan.dl.a.join(''), /结果你一离职/); assert.equal(plan.dl.b.length, 0);
  assert.equal(plan.hardCut, true);
  assert.throws(() => SS.planManualSplit(core.Shots.get(s17.id), 5), /只能在两刻的交界处拆/);
});

test('拆：原镜作废留片，前一半占原镜号，后一半 +1，后面镜号顺延，提示词清空，绑定按人名收窄', () => {
  const { p, ch, s17, s18, jc, hq, xm, scene, nameOf } = setup();
  const r = tx(() => SS.splitShotManually(p.id, s17.id, { at: 8, nameOf }));
  const orig = core.Shots.get(s17.id);
  assert.equal(orig.status, 'obsolete'); assert.equal(orig.video_path, 'shots/17.mp4'); assert.ok(orig.idx >= 10000);
  assert.equal(r.first.idx, 17); assert.equal(r.second.idx, 18);
  assert.equal(core.Shots.get(s18.id).idx, 19);
  assert.equal(r.first.video_prompt, ''); assert.equal(r.second.video_prompt, '');
  assert.equal(r.first.status, 'pending'); assert.equal(r.first.parent_shot_id, s17.id);
  assert.deepEqual([...r.first.character_ids].sort(), [jc.id, hq.id, xm.id].sort(), '前一半台词里提到许曼宁');
  assert.deepEqual(r.second.character_ids, [xm.id]);
  assert.deepEqual(r.second.scene_ids, [scene.id]);
  assert.equal(r.first.segment_no, 2); assert.equal(r.second.segment_no, 2);
  assert.match(r.first.cut_in, /同一分镜内连续/); assert.match(r.second.cut_in, /"none"/);
  const live = core.Shots.list(p.id).filter((s) => s.chapter === ch.title).map((s) => s.idx);
  assert.deepEqual(live, [16, 17, 18, 19]);
});

test('原镜作废后能恢复的前提不变：镜号让出，不和新镜撞号', () => {
  const { p, s17, nameOf } = setup();
  tx(() => SS.splitShotManually(p.id, s17.id, { at: 2, nameOf }));
  const all = core.Shots.list(p.id, { includeObsolete: true });
  const idxs = all.map((s) => s.chapter + '#' + s.idx);
  assert.equal(new Set(idxs).size, idxs.length);
});

test('没有时间轴的镜不能拆', () => {
  const { p, ch } = setup();
  const s = core.Shots.create(p.id, { chapter: ch.title, idx: 30, visual: 'x', sub_shots: '' });
  assert.throws(() => SS.planManualSplit(core.Shots.get(s.id)), /不能按刻拆/);
});
