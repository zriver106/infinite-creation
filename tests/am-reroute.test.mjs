// 总导 12-12：一单改派 am（全局不动）；H3 同一格连退 AM_AFTER 轮自动改派 am，不再人工放行。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-amrr-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');

test('rerouteAmThread：点名改派或 H3 连退够轮数才换 am；已在 am 上 / 没 am 线程不换', async () => {
  const core = await import('../lib/core/index.js');
  const W = await import('../lib/core/asset-image-work.js');
  const A = await import('../lib/agent/asset-image.js');
  const p = core.Projects.create({ name: 'am 改派', auto_script: false });
  const h3 = { name: 'H3·人物', lane: 'person', kind: 'h3' };
  core.Projects.setContextKey(p.id, W.THREADS_KEY, [{ name: '人物1', session: 's1', lane: 'person' }, { name: '人物2', session: 's2', lane: 'person' }]);
  const w = { threads: { 人物1: { current: 'x' } } };
  const one = { step: 'main', lane: 'person', returns: [] };
  assert.equal(A.rerouteAmThread(p.id, w, one, h3), null, '第一次退回不换');
  assert.equal(A.rerouteAmThread(p.id, w, { ...one, prefer_am: true }, h3).name, '人物2', '点名改派，挑空闲的 am');
  const many = { ...one, returns: Array.from({ length: A.AM_AFTER - 1 }, () => ({ step: 'main' })) };
  assert.equal(A.rerouteAmThread(p.id, w, many, h3).name, '人物2', '连退够轮数自动换');
  assert.equal(A.rerouteAmThread(p.id, w, many, { name: '人物1', lane: 'person' }), null, '已在 am 上不再换');
  assert.equal(A.rerouteAmThread(p.id, w, { ...many, lane: 'scene' }, h3), null, '没有同车道 am 线程不换');
});
