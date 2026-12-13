// 总导 12-12：EP30 导出 12 分钟停在「准备」、detail 空——行内任务的进度只推给页面，没写回任务行。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-inline-'));
const core = await import('../lib/core/index.js');
const JR = await import('../lib/agent/job-runner.js');

test('runInlineJob：emit 的 phase / detail 写回任务行', async () => {
  const p = core.Projects.create({ name: 'inline' });
  let seen = null;
  await JR.runInlineJob({ projectId: p.id, type: 'export', checkpoint: { subject: '第1章' } }, async (emit) => {
    emit({ phase: '字幕', detail: '对时 3/20' });
    const j = core.Jobs.list(p.id).find((x) => x.type === 'export');
    seen = { phase: j.phase, detail: j.detail };
    return 'ok';
  });
  assert.deepEqual(seen, { phase: '字幕', detail: '对时 3/20' });
});
