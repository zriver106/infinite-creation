import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-unsplit-'));
process.env.IC_DATA_DIR = TMP;
const core = await import('../lib/core/index.js');
const SS = await import('../lib/core/shot-split.js');
const PW = await import('../lib/agent/prompt-write-mcp.js');
const { tx } = await import('../lib/core/db.js');

const SUB = '0-3s：直接切。江澈侧头看何启航一眼。｜近景，朝江澈\n'
  + '3-8s：直接切。何启航扭头说话。｜近景，朝何启航\n'
  + '8-13s：直接切。满厅一静。｜全景，朝大厅各桌';

test('撤销拆镜：连拆两次后还原母镜原镜号，拆出来的镜作废，后面镜号挪回（总导 12-13 1-15）', () => {
  const p = core.Projects.create({ name: 'unsplit' });
  const ch = core.Chapters.list(p.id)[0];
  const s16 = core.Shots.create(p.id, { chapter: ch.title, idx: 16, visual: 'a', video_path: 'shots/16.mp4', status: 'done' });
  const s17 = core.Shots.create(p.id, { chapter: ch.title, idx: 17, duration: 13, visual: 'v', sub_shots: SUB, video_prompt: 'old', video_path: 'shots/17.mp4', status: 'done' });
  const s18 = core.Shots.create(p.id, { chapter: ch.title, idx: 18, visual: 'b', video_path: 'shots/18.mp4', status: 'done' });
  const r1 = core.withWriteContext('t', () => tx(() => SS.splitShotManually(p.id, s17.id, { at: 3 })));
  core.withWriteContext('t', () => tx(() => SS.splitShotManually(p.id, r1.second.id, { at: 5 })));
  assert.equal(core.Shots.get(s18.id).idx, 20);
  assert.throws(() => SS.unsplitShot(p.id, s16.id), /没有被拆/);
  const u = core.withWriteContext('t', () => tx(() => SS.unsplitShot(p.id, s17.id)));
  assert.equal(u.retired.length, 3);
  const live = core.Shots.list(p.id).filter((s) => s.chapter === ch.title).map((s) => [s.idx, s.id]);
  assert.deepEqual(live, [[16, s16.id], [17, s17.id], [18, s18.id]]);
  const back = core.Shots.get(s17.id);
  assert.equal(back.status, 'done'); assert.equal(back.video_prompt, 'old');
});

test('S-029：改写分镜写进原分镜没有的有名人物就退回，原有的人、只写群演泛称不退（总导 12-13 1-17）', () => {
  const chars = [{ id: 'a', name: '江澈' }, { id: 'b', name: '韩志成' }, { id: 'c', name: '男同事' }, { id: 'd', name: '女同事' }];
  const old = '江澈冲韩志成背影喊了一句。';
  assert.deepEqual(PW.newPeopleInVisual(old, '韩志成背对镜头走，男同事和女同事抬头看。', ['a', 'b'], chars), ['男同事', '女同事']);
  assert.deepEqual(PW.newPeopleInVisual(old, '韩志成背对镜头走，工位上几个同事低头敲键盘。', ['a', 'b'], chars), []);
  // 原分镜（母镜）写过或绑过的人不算新加
  assert.deepEqual(PW.newPeopleInVisual(old + '男同事探头。', '男同事抬头看。', ['a', 'b'], chars), []);
  assert.deepEqual(PW.newPeopleInVisual(old, '男同事抬头看。', ['a', 'b', 'c'], chars), []);
});
