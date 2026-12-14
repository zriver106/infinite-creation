import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
globalThis.__icExportWaitWatcher = globalThis.__icExportWaitWatcher || 1;   // 测试里不起后台节拍
import { exportBlockers, conversionTimes, otherBusy, readyToExport, addExportWait, checkWaits, readWaits, MAX_HOPS } from '../lib/agent/export-ready.js';

const sh = (id, idx, extra = {}) => ({ id, idx, chapter: '第3章', status: 'done', visual: '江澈看着屏幕', mode: '', ...extra });
const hist = (rows) => rows.map((r) => JSON.stringify({ action: 'rewrite_visual', ...r })).join('\n');
function fakeJobs(rows = []) {
  const m = new Map(rows.map((r) => [r.id, r]));
  return { get: (id) => m.get(id) || null, list: () => [...m.values()], update: (id, f) => Object.assign(m.get(id), f), m };
}
const base = (o = {}) => ({ shots: [sh('a', 1), sh('b', 2), sh('c', 3)], selectedOf: () => ({ created_at: 500 }), conversions: new Map(), staleLeadIns: () => [], ...o });

test('B1 四个挡项逐条单独不满足：各自写出是哪条、哪几镜', () => {
  // ① 全屏插入
  let r = exportBlockers('p', '第3章', base({ shots: [sh('a', 1), sh('b', 2, { visual: '插入：系统面板显示余额' })] }));
  assert.equal(r.length, 1); assert.equal(r[0].kind, 'insert'); assert.deepEqual(r[0].idxs, [2]);
  // ② 转过的镜选旧片
  r = exportBlockers('p', '第3章', base({ conversions: new Map([['b', 900]]) }));
  assert.equal(r[0].kind, 'old_clip'); assert.match(r[0].text, /镜 2/);
  // ③ 承接过期（跨章的不算）
  r = exportBlockers('p', '第3章', base({ isCont: (x) => x.idx !== 2, staleLeadIns: () => [{ shot: { idx: 3 } }, { shot: { idx: 2 } }, { shot: { idx: 1 }, cross: true }] }));
  assert.equal(r.length, 1); assert.equal(r[0].kind, 'stale_lead_in'); assert.deepEqual(r[0].idxs, [3], '硬切镜 2 不挡，跨章不算');
  assert.equal(exportBlockers('p', '第3章', base({ isCont: () => false, staleLeadIns: () => [{ shot: { idx: 3 } }] })).length, 0, '全是硬切：不挡');
  // 都满足
  assert.deepEqual(exportBlockers('p', '第3章', base()), []);
});

test('B1 ④ 本章有别的任务在跑：自己和自家子任务不算，别章的不算，队列任务不算', () => {
  const J = fakeJobs([
    { id: 'self', type: 'review-fix', status: 'running', checkpoint: { chapter: '第3章' } },
    { id: 'kid', type: 'regenerate', status: 'running', checkpoint: { subject: 'a', parent: 'self' } },
    { id: 'q', type: 'review-batch', status: 'running', checkpoint: { subject: 'review-batch' } },
    { id: 'other', type: 'regenerate', status: 'running', checkpoint: { subject: 'zz' } },
  ]);
  assert.equal(otherBusy('p', '第3章', 'self', { Jobs: J, shots: base().shots }), null);
  J.m.set('x', { id: 'x', type: 'regenerate', status: 'queued', checkpoint: { subject: 'b' } });
  assert.equal(otherBusy('p', '第3章', 'self', { Jobs: J, shots: base().shots }).id, 'x');
});

test('转过的镜认定：最早一条改写存档原稿是「插入」，取最后一次改写时间', () => {
  const m = conversionTimes('p', { historyText: hist([{ shot_id: 'b', ts: 100, visual: '插入：面板' }, { shot_id: 'b', ts: 300, visual: '江澈看面板' }, { shot_id: 'a', ts: 200, visual: '江澈走进来' }]) });
  assert.equal(m.get('b'), 300); assert.equal(m.has('a'), false);
});

test('B2/B4 readyToExport：都满足就导；别的任务 30 分钟内跑完就导；超时就交「等某任务」', async () => {
  const J = fakeJobs([{ id: 'self', type: 'review-fix', status: 'running', checkpoint: { chapter: '第3章' } }]);
  let t = 0; const d = { ...base(), Jobs: J, now: () => t, sleep: async (ms) => { t += ms; }, pollMs: 60000 };
  assert.equal((await readyToExport('p', '第3章', 'self', { deps: d })).action, 'export');
  J.m.set('x', { id: 'x', type: 'regenerate', status: 'running', checkpoint: { subject: 'a' } });
  d.sleep = async (ms) => { t += ms; if (t >= 120000) J.m.get('x').status = 'done'; };
  assert.equal((await readyToExport('p', '第3章', 'self', { deps: d })).action, 'export', '等了两分钟跑完了');
  J.m.get('x').status = 'running'; t = 0; d.sleep = async (ms) => { t += ms; };
  const r = await readyToExport('p', '第3章', 'self', { deps: d });
  assert.equal(r.action, 'wait'); assert.equal(r.job.id, 'x');
  assert.equal((await readyToExport('p', '第3章', 'self', { deps: { ...d, conversions: new Map([['b', 900]]) } })).action, 'blocked');
});

test('B4 等待单落盘：被等的任务收尾后再核一次，满足就导；续接链、接着等别的、挡项都对', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ew-')), 'w.json');
  const J = fakeJobs([{ id: 'rf', type: 'review-fix', status: 'done', detail: 'x', checkpoint: { chapter: '第3章' } }, { id: 'x', type: 'regenerate', status: 'running', checkpoint: { subject: 'a' } }]);
  const calls = [];
  const d = { ...base(), Jobs: J, file, exportChapter: async (pid, ch) => { calls.push(ch); return {}; } };
  addExportWait({ projectId: 'p', chapter: '第3章', waitJob: 'x', from: 'rf' }, d);
  assert.equal(readWaits(file).length, 1, '落盘');
  assert.deepEqual(await checkWaits(d), []); assert.equal(calls.length, 0, '还在跑不导');
  // 被重启打断，续接任务接手 → 接着等续接任务
  J.m.get('x').status = 'interrupted'; J.m.set('x2', { id: 'x2', type: 'review-fix', status: 'running', checkpoint: { chapter: '第3章', resume: { from: 'x' } } });
  await checkWaits(d); assert.equal(readWaits(file)[0].waitJob, 'x2');
  J.m.get('x2').status = 'done';
  const done = await checkWaits(d);
  assert.deepEqual(calls, ['第3章']); assert.equal(done[0].result, '已导出'); assert.equal(readWaits(file).length, 0);
  assert.match(J.get('rf').detail, /收尾后再核：已导出/);
  // 挡项：不导，写原因
  addExportWait({ projectId: 'p', chapter: '第3章', waitJob: 'x2', from: 'rf' }, d);
  const d2 = { ...d, conversions: new Map([['b', 900]]) };
  assert.match((await checkWaits(d2))[0].result, /^不导出：转过的镜/);
  // 接连有任务：最多接着等 MAX_HOPS 个
  addExportWait({ projectId: 'p', chapter: '第3章', waitJob: 'x2', from: 'rf' }, d);
  // 每次被等的那个跑完，本章又冒出一个新任务
  J.m.set('y0', { id: 'y0', type: 'regenerate', status: 'running', checkpoint: { subject: 'c' } });
  let last = [];
  for (let i = 0; i < MAX_HOPS + 2 && !last.length; i++) { last = await checkWaits(d); J.m.get('y' + i).status = 'done'; J.m.set('y' + (i + 1), { id: 'y' + (i + 1), type: 'regenerate', status: 'running', checkpoint: { subject: 'c' } }); }
  assert.match(last[0].result, /不再等/);
});

test('接线：review-fix 导出前走 readyToExport，等不到就 addExportWait；开机看等待单', () => {
  const rf = fs.readFileSync(new URL('../lib/agent/review-fix.js', import.meta.url), 'utf8');
  assert.match(rf, /deps\.readyToExport\(projectId, chapter, job\.id/);
  assert.match(rf, /deps\.addExportWait\(\{ projectId, chapter, waitJob: rd\.job\.id, from: job\.id \}\)/);
  assert.match(fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8'), /m\.readWaits\(\)\.length\) m\.ensureWaitWatcher\(\)/);
});
