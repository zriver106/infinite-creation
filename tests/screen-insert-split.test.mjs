// 总导 12-12 5-24：普通镜子段里的屏幕插入拆成单独的屏幕插入镜（ui_insert），前后各成一镜、硬切。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-insplit-'));
const core = await import('../lib/core/index.js');
const SS = await import('../lib/core/shot-split.js');
const { tx } = await import('../lib/core/db.js');

test('splitOutScreenInsert：插入那一刻成 ui_insert 镜（必见字写进 visual、只留母版道具、无人无台词），前后两镜顺延、硬切', () => {
  const p = core.Projects.create({ name: 'insplit' });
  const ch = core.Chapters.list(p.id)[0];
  const mk = (category, name) => core.withWriteContext('t', () => core.Assets.create(p.id, { category, name }));
  const tang = mk('character', '唐知夏'); const ui = mk('prop', '青年的手机·屏幕·相册已删除·正视UI母版'); const bag = mk('prop', '品牌纸袋');
  const s = core.Shots.create(p.id, { chapter: ch.title, idx: 24, duration: 9, visual: '唐知夏盯着青年删视频。插入他的手机相册（手机UI母版）：缩略图消失。必见：刚录的视频 已删除。特写唐知夏松手。',
    sub_shots: '0-3s唐知夏盯着青年删视频；3-5s插入手机相册，缩略图消失（UI母版，字由后期贴图）；5-7s特写唐知夏松开手；7-9s服务员拿走纸袋。',
    character_ids: [tang.id], prop_ids: [ui.id, bag.id], status: 'done', video_path: 'x.mp4', video_prompt: 'old' });
  const after = core.Shots.create(p.id, { chapter: ch.title, idx: 25, visual: 'next', status: 'done' });
  const names = new Map(core.Assets.list(p.id).map((a) => [a.id, a.name]));
  const r = core.withWriteContext('t', () => tx(() => SS.splitOutScreenInsert(p.id, s.id, { nameOf: (id) => names.get(id) || '' })));
  assert.equal(r.insert.mode, 'ui_insert');
  assert.equal(r.insert.idx, 25);
  assert.equal(r.insert.duration, 2);
  assert.match(r.insert.visual, /^插入：刚录的视频 已删除。手机相册，缩略图消失。$/);
  assert.deepEqual(r.insert.prop_ids, [ui.id]);
  assert.deepEqual(r.insert.character_ids, []);
  assert.deepEqual(r.others.map((x) => [x.idx, x.duration]), [[24, 3], [26, 4]]);
  assert.equal(JSON.parse(r.insert.cut_in).state, 'none');
  assert.equal(JSON.parse(r.others[1].cut_in).state, 'none');
  assert.equal(core.Shots.get(after.id).idx, 27, '后面的镜顺延');
  assert.equal(core.Shots.get(s.id).status, 'obsolete', '原镜作废可恢复');
  assert.throws(() => SS.splitOutScreenInsert(p.id, r.insert.id), /已经是屏幕插入镜/);
});
