// 总导 12-12：一单改派 am（全局不动）；H3 同一格连退 AM_AFTER 轮自动改派 am，不再人工放行。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-amrr-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
// 这几条测 am 备用那套：显式打开 useAm（缺省不用 am，Andy 12-13）
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ assetImage: { useAm: true } }));
process.env.IC_CONFIG = cfgPath;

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

test('改派 am 那一单没送到（carry 还在）再人工退回：整单重派，带最新一条意见、不带上一条（12-13）', async () => {
  const core = await import('../lib/core/index.js');
  const W = await import('../lib/core/asset-image-work.js');
  const G = await import('../lib/core/asset-gaps.js');
  const A = await import('../lib/agent/asset-image.js');
  const p = core.Projects.create({ name: 'am 重派', auto_script: false });
  const a = core.Assets.create(p.id, { category: 'prop', name: '某人的手机', description: '白色外壳直板手机' });
  core.withWriteContext('test', () => G.mergeGapList(p.id, { items: [{ name: '某人的手机', kind: 'prop', asset_id: a.id, requirement: '白色外壳直板手机' }] }, { job_id: 't' }));
  core.Projects.setContextKey(p.id, W.THREADS_KEY, [{ name: '道具1', session: 's1', lane: W.laneOf({ kind: 'prop', name: '某人的手机' }) }]);
  const w = W.loadWork(p.id);
  w.items[a.id] = { name: '某人的手机', lane: W.laneOf({ kind: 'prop', name: '某人的手机' }), steps: ['main'], stepIdx: 0, step: 'main', round: 5, thread: '道具1', prefer_am: true, status: 'unconfirmed', approved: {}, returns: [], history: [], carry: { note: '【人工退回】黑色直板手机', prev: '' } };
  W.saveWork(p.id, w);
  const sent = [];
  const deps = { send: async (s, text) => { sent.push(text); return { confirmed: true }; }, put: async () => ({ ok: true }), cellSpec: null };
  await A.manualReturn(p.id, a.id, { note: '白色外壳直板手机' }, deps);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /【上一轮没过，照这里改】【人工退回】白色外壳直板手机/);
  assert.doesNotMatch(sent[0], /黑色/);
  assert.equal(W.loadWork(p.id).items[a.id].carry, undefined, '送到后 carry 清掉');
});

test('am 登录过期时退回：不卡未确认，转成可重试、整单重派带这一条意见（12-13）', async () => {
  const core = await import('../lib/core/index.js');
  const W = await import('../lib/core/asset-image-work.js');
  const G = await import('../lib/core/asset-gaps.js');
  const A = await import('../lib/agent/asset-image.js');
  const p = core.Projects.create({ name: 'am 401', auto_script: false });
  const a = core.Assets.create(p.id, { category: 'prop', name: '某人的包', description: '棕色皮包' });
  core.withWriteContext('test', () => G.mergeGapList(p.id, { items: [{ name: '某人的包', kind: 'prop', asset_id: a.id, requirement: '棕色皮包' }] }, { job_id: 't' }));
  const lane = W.laneOf({ kind: 'prop', name: '某人的包' });
  core.Projects.setContextKey(p.id, W.THREADS_KEY, [{ name: '道具1', session: 's1', lane }]);
  const w = W.loadWork(p.id);
  w.items[a.id] = { name: '某人的包', lane, steps: ['main'], stepIdx: 0, step: 'main', round: 2, thread: '道具1', prefer_am: true, status: 'passed', approved: {}, returns: [], history: [] };
  W.saveWork(p.id, w);
  let n = 0;
  const deps = { send: async () => { n += 1; return { confirmed: false, auth: true, error: 'muse-cli 登录过期' }; }, put: async () => ({ ok: true }), cellSpec: null };
  await A.manualReturn(p.id, a.id, { note: '包改成黑色' }, deps);
  const it = W.loadWork(p.id).items[a.id];
  assert.equal(it.status, 'put_failed');
  assert.match(it.carry.note, /包改成黑色/);
  assert.equal(it.round, 3);
});

test('缺省不用 am（Andy 12-13）：不改派 am；am 上的单退回回本机 H3 线程，带这一条意见', async () => {
  const H = await import('../lib/core/h3-thread.js');
  assert.equal(H.noAm({ assetImage: {} }), true);
  assert.equal(H.noAm({ assetImage: { useAm: true } }), false);
  assert.equal(H.amAlso({ assetImage: { amAlso: true } }), false, '不用 am 时 amAlso 也不派');
  assert.equal(H.noAm({ assetImage: { h3: false } }), false, '没有 H3 线程只能用 am');
});
