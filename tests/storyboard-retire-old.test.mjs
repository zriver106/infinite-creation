// 整章重拆：旧分镜作废归档、不删（12-12 第22章）
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-retire-old-'));
process.env.IC_DATA_DIR = TMP;
const core = await import('../lib/core/index.js');
const { retireChapterShots } = await import('../lib/agent/auto-chain.js');
const { Projects, Chapters, Shots, withWriteContext } = core;
test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

test('旧镜挪到 10000+ 再作废，候选片留着；新镜从 1 起号不撞', () => {
  const p = withWriteContext('test', () => Projects.create({ name: 'retire-old' }));
  withWriteContext('test', () => Chapters.create(p.id, { title: '第22章', script: 'x' }));
  const old = [1, 2].map((i) => withWriteContext('test', () => Shots.create(p.id, { idx: i, chapter: '第22章', visual: 'v', video_path: 'shots/' + i + '.mp4', status: 'done' })));
  const prev = withWriteContext('test', () => Shots.create(p.id, { idx: 10001, chapter: '第22章', visual: 'old' }));
  withWriteContext('test', () => Shots.retire(prev.id, { reason: 'earlier' }));
  const n = withWriteContext('test', () => retireChapterShots(p.id, '第22章', Shots.list(p.id).filter((s) => s.chapter === '第22章')));
  assert.equal(n, 2);
  assert.equal(Shots.list(p.id).filter((s) => s.chapter === '第22章').length, 0);
  const all = Shots.list(p.id, { includeObsolete: true }).filter((s) => s.chapter === '第22章');
  assert.deepEqual(all.map((s) => s.idx).sort((a, b) => a - b), [10001, 10002, 11001]);
  assert.ok(Shots.get(old[0].id) && Shots.get(old[0].id).video_path === 'shots/1.mp4');
  const fresh = withWriteContext('test', () => Shots.create(p.id, { idx: 1, chapter: '第22章', visual: 'new' }));
  assert.equal(fresh.idx, 1);
});
