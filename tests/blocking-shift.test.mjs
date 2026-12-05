// 插镜后站位表顺延（站位 12-04：测试项目第2、3章插了屏幕插入镜，后面镜号全挪了，站位表按镜号区间挂人全错位）
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-bkshift-'));
writeTempIcConfig(tmp);
let B; let core;
before(async () => { core = await import('../lib/core/index.js'); B = await import('../lib/core/blocking.js'); });

const doc0 = () => ({ chapter: '第2章', scenes: [
  { no: 1, scene_id: 'L02-金店', shots: [17, 27], people: [{ role: '江澈', shots: [17, 22] }, { role: '江澈', shots: [23, 27] }, { role: '老板', shots: [17, 27] }], empty: [{ seat: 'S1', shots: [25, 27] }] },
  { no: 2, scene_id: 'L02-门外', shots: [28, 29], people: [{ role: '江澈', shots: [28, 29] }] },
] });

test('在第23镜前插一镜：23 起整体 +1；跨着插入点的区间尾 +1（新镜继承所在区间）；插入点之前的不动', () => {
  const { doc, changed } = B.shiftBlockingDoc(doc0(), 23, 1);
  assert.ok(changed > 0);
  assert.deepEqual(doc.scenes[0].shots, [17, 28]);
  assert.deepEqual(doc.scenes[0].people[0].shots, [17, 22]);
  assert.deepEqual(doc.scenes[0].people[1].shots, [24, 28]);
  assert.deepEqual(doc.scenes[0].people[2].shots, [17, 28]);
  assert.deepEqual(doc.scenes[0].empty[0].shots, [26, 28]);
  assert.deepEqual(doc.scenes[1].shots, [29, 30]);
  // 插在最后一镜之后：什么都不动
  assert.equal(B.shiftBlockingDoc(doc0(), 40, 1).changed, 0);
});

test('落盘：顺延、挂 review_needed、写日志、旧表进 history', () => {
  const p = core.Projects.create({ name: 'bkshift' });
  B.saveBlocking(p.id, doc0());
  const r = B.shiftBlockingForInsert(p.id, '第2章', 23, { why: '插入第23镜' });
  assert.equal(r.shifted, true);
  const d = B.loadBlocking(p.id, '第2章');
  assert.deepEqual(d.scenes[1].shots, [29, 30]);
  assert.equal(d.review_needed.length, 1); assert.equal(d.review_needed[0].at, 23);
  const dir = B.blockingDir(p.id);
  assert.ok(fs.readFileSync(path.join(dir, 'shift_log.jsonl'), 'utf8').includes('插入第23镜'));
  assert.ok(fs.readdirSync(path.join(dir, 'history')).length >= 1);
  assert.equal(B.shiftBlockingForInsert(p.id, '第9章', 3).shifted, false);   // 没有站位表不动
});
