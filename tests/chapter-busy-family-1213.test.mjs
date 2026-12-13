// 12-13 第22章第4镜：按意见重出（父）出第4镜（子）时第4镜要先重写提示词，被父任务当成「本章有任务」拒了，出片失败
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-busyfam-'));
process.env.IC_DATA_DIR = TMP;
const { Jobs, Projects } = await import('../lib/core/db.js');
const { activeJobOfChapter } = await import('../lib/agent/job-runner.js');

test('同一家（自己、父任务、兄弟任务）不算占章；外人照样占', () => {
  const p = Projects.create({ name: 'busy-fam', auto_script: false });
  const parent = Jobs.create({ projectId: p.id, type: 'review-fix', checkpoint: { subject: '第22章', chapter: '第22章' } });
  Jobs.update(parent.id, { status: 'running' });
  const child = Jobs.create({ projectId: p.id, type: 'regenerate', checkpoint: { subject: 'x', chapter: '第22章', parent: parent.id } });
  Jobs.update(child.id, { status: 'running' });
  const sib = Jobs.create({ projectId: p.id, type: 'regenerate', checkpoint: { subject: 'y', chapter: '第22章', parent: parent.id } });
  Jobs.update(sib.id, { status: 'queued' });
  assert.equal(activeJobOfChapter(p.id, '第22章', { ignore: child.id }), undefined);
  const other = Jobs.create({ projectId: p.id, type: 'export', checkpoint: { subject: '第22章', chapter: '第22章' } });
  Jobs.update(other.id, { status: 'running' });
  assert.equal((activeJobOfChapter(p.id, '第22章', { ignore: child.id }) || {}).id, other.id);
  assert.ok(activeJobOfChapter(p.id, '第22章'), '不带 ignore 时父任务照样占章');
});

test('rewriteStaleShots：本章被别的任务占着就等，让出来再写，不直接失败', async () => {
  const S = await import('../lib/agent/stale-rewrite.js');
  const shots = { a: { id: 'a', idx: 4, plan_stale: JSON.stringify({ at: 1, what: ['衔接断开'] }) } };
  let tries = 0; const said = [];
  const r = await S.rewriteStaleShots('p', '第22章', ['a'], { report: (d) => said.push(d), deps: {
    submit: async () => { if (++tries < 3) throw Object.assign(new Error('busy'), { code: 'CHAPTER_BUSY' }); return { job: { id: 'j' } }; },
    getJob: () => (shots.a.plan_stale = '', { status: 'done' }),
    getShot: (id) => shots[id], sleep: async () => {},
  } });
  assert.equal(tries, 3); assert.deepEqual(r.rewritten, ['a']);
  assert.ok(said.some((d) => /等它结束/.test(d)));
});
