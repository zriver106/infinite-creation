// Andy 12-13「不用 am，用本地的 minimax image」：缺省不用 am；停在 am 线程上的单退回时回本机 H3 线程整单重出，带最新意见。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-noam-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({}));
process.env.IC_CONFIG = cfgPath;

test('am 线程上的单（carry 还在）退回：回 H3 线程，整单派单带最新意见、不带旧意见', async () => {
  const core = await import('../lib/core/index.js');
  const W = await import('../lib/core/asset-image-work.js');
  const G = await import('../lib/core/asset-gaps.js');
  const A = await import('../lib/agent/asset-image.js');
  const p = core.Projects.create({ name: '不用 am', auto_script: false });
  const a = core.Assets.create(p.id, { category: 'prop', name: '某人的手机', description: '白色外壳直板手机' });
  core.withWriteContext('test', () => G.mergeGapList(p.id, { items: [{ name: '某人的手机', kind: 'prop', asset_id: a.id, requirement: '白色外壳直板手机' }] }, { job_id: 't' }));
  const lane = W.laneOf({ kind: 'prop', name: '某人的手机' });
  core.Projects.setContextKey(p.id, W.THREADS_KEY, [{ name: '道具1', session: 's1', lane }]);
  const w = W.loadWork(p.id);
  w.items[a.id] = { name: '某人的手机', lane, steps: ['main'], stepIdx: 0, step: 'main', round: 5, thread: '道具1', prefer_am: true, status: 'unconfirmed', approved: {}, returns: [{ step: 'main', round: 4, note: '黑色直板手机' }], history: [], carry: { note: '黑色直板手机', prev: '' } };
  W.saveWork(p.id, w);
  const sent = [];
  const deps = { send: async (session, text) => { sent.push({ session, text }); return { confirmed: true }; }, put: async () => ({ ok: true }), cellSpec: null };
  await A.manualReturn(p.id, a.id, { note: '白色外壳直板手机' }, deps);
  assert.equal(sent.length, 1);
  assert.notEqual(sent[0].session, 's1', '不发 am 线程');
  assert.match(sent[0].text, /白色外壳直板手机/);
  assert.doesNotMatch(sent[0].text, /黑色/);
  const it = W.loadWork(p.id).items[a.id];
  assert.match(it.thread, /^H3/);
  assert.equal(it.prefer_am, false);
});
