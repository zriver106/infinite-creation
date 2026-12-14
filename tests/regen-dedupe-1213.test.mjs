import { test } from 'node:test';
import assert from 'node:assert/strict';
import { supersededReason, dropPendingRegenerates, clearSuperseded } from '../lib/agent/regen-dedupe.js';

const rf = { id: 'rf000001', type: 'review-fix', status: 'running', projectId: 'P', checkpoint: { chapter: '第14章', shot_ids: ['s27'] } };
const loose = { id: 'rg000001', type: 'regenerate', status: 'running', projectId: 'P', checkpoint: { subject: 's27', resubmit: { kind: 'regenerate', shotId: 's27' } } };
const child = { id: 'rg000002', type: 'regenerate', status: 'running', projectId: 'P', checkpoint: { subject: 's27', parent: 'rf000001' } };
const other = { id: 'rg000003', type: 'regenerate', status: 'queued', projectId: 'P', checkpoint: { subject: 's28' } };

test('续出去重：同一镜有按意见重写在跑，没有父任务的续出作废；按意见重写自己派的子任务不动（总导 12-13 14-27、15-19）', () => {
  const list = [rf, loose, child, other];
  assert.match(supersededReason(loose, { list }), /按意见重写 rf000001/);
  assert.equal(supersededReason(child, { list }), '');
  assert.equal(supersededReason(other, { list }), '');
  assert.equal(supersededReason(loose, { list: [{ ...rf, status: 'done' }, loose] }), '');
});

test('续出去重：关单／回滚标作废，只标没有父任务的续出', () => {
  const list = [rf, loose, child, other];
  const d = dropPendingRegenerates('P', ['s27', 's28'], '资产「小孟的合同」已关单', { list });
  assert.deepEqual(d.sort(), ['rg000001', 'rg000003']);
  assert.match(supersededReason(other, { list: [other] }), /已关单/);
  clearSuperseded('rg000001'); clearSuperseded('rg000003');
  assert.equal(supersededReason(other, { list: [other] }), '');
});

test('排队先后放在 globalThis：两份模块实例也认同一个先后（总导 12-13 14-27、15-19 互等 40 分钟）', async () => {
  const a = await import('../lib/agent/job-runner.js');
  const b = await import('../lib/agent/job-runner.js?copy=2');
  a.markChapterWait('w-first', true); b.markChapterWait('w-second', true);
  assert.ok(globalThis.__icChapterWaitSince.get('w-first') < globalThis.__icChapterWaitSince.get('w-second'));
  a.markChapterWait('w-first', false); b.markChapterWait('w-second', false);
  assert.equal(globalThis.__icChapterWaitSince.has('w-first'), false);
});
