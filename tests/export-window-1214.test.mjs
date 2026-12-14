import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resubmitJob, postExportLater } from '../lib/agent/window-resubmit.js';

test('窗口里排上的导出：重启后按原参数再导，带 window_resubmit 不再排队', async () => {
  const calls = [];
  await new Promise((done) => {
    postExportLater('p1', { chapter: '第3章', ack_script_change: true }, { tries: 2, gapMs: 1, post: async (p, b) => { calls.push([p, b]); setTimeout(done, 5); return { status: 200 }; } });
  });
  assert.equal(calls[0][0], '/api/projects/p1/export');
  assert.deepEqual(calls[0][1], { chapter: '第3章', ack_script_change: true, window_resubmit: true });
  const r = resubmitJob({ projectId: 'p1', checkpoint: { resubmit: { kind: 'export', chapter: '第3章', body: { chapter: '第3章' } } } });
  assert.match(r.job.id, /^export:第3章/);
});

test('后端起来前调不通：隔一会儿再试', async () => {
  let n = 0;
  await new Promise((done) => {
    postExportLater('p1', { chapter: '第1章' }, { tries: 3, gapMs: 1, post: async () => { n++; if (n < 3) throw new Error('ECONNREFUSED'); setTimeout(done, 5); return { status: 200 }; } });
  });
  assert.equal(n, 3);
});

test('导出接口：窗口开着先排队（202），review-fix 摘要不说已导出', () => {
  const src = fs.readFileSync(new URL('../app/api/projects/[id]/export/route.js', import.meta.url), 'utf8');
  assert.match(src, /if \(deployWindow\(\) && !\(body && body\.window_resubmit === true\)\)/);
  assert.match(src, /resubmit: \{ kind: 'export', chapter, body:/);
  assert.match(fs.readFileSync(new URL('../lib/agent/review-fix.js', import.meta.url), 'utf8'), /if \(er && er\.window\) return '上线窗口中，导出已排队/);
});
