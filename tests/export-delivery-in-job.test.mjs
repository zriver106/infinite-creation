// 12-11 第 24 章：导出任务先记「完成」、交付（音轨核对 + 复制）还在跑，换版看不见在制任务就重启，交付被打断且没人续。
// 交付必须在导出任务里面做完，任务才记完成。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('按章导出：交付在 runInlineJob 的任务体内，任务结束前交付已做完', () => {
  const src = fs.readFileSync(new URL('../app/api/projects/[id]/export/route.js', import.meta.url), 'utf8');
  const start = src.indexOf('await runInlineJob(');
  assert.ok(start > 0);
  const close = src.indexOf('\n    );', start);
  const deliverAt = src.indexOf('deliverChapterExport({', start);
  assert.ok(deliverAt > start && deliverAt < close, '交付调用在任务体内');
  assert.equal(src.indexOf('deliverChapterExport({', close), -1, '任务结束后不再另行交付');
});
