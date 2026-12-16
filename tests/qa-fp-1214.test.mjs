// 12-14 验收误判收紧、撞衫恢复硬项、三轮续出、混尺寸统一 480（总导 12-14）
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-qafp-'));
let QA; let RF; let RB; let FF;
before(async () => {
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
  process.env.IC_DATA_DIR = path.join(tmp, 'data');
  process.env.IC_CONFIG = cfgPath;
  QA = await import('../lib/agent/clip-qa.js');
  RF = await import('../lib/agent/review-fix.js');
  RB = await import('../lib/agent/review-batch.js');
  FF = await import('../lib/core/ffmpeg.js');
});

test('note 自己写了没问题却判不过：按过；写了哪里错的照不过', () => {
  assert.equal(QA.noteSaysFine('各帧窗户位置一致，本项无问题'), true);
  assert.equal(QA.noteSaysFine('无问题，但第2帧多出一人'), false);
  assert.equal(QA.noteSaysFine('第3帧多出一个灰T男'), false);
  const r = QA.normalizeQa({ items: [{ key: 'text', ok: false, note: '牌匾字可读，本项无问题' }, { key: 'crowd', ok: false, note: '第2帧缺许曼宁' }] }, ['text', 'crowd']);
  assert.equal(r.items.find((x) => x.key === 'text').ok, true);
  assert.equal(r.items.find((x) => x.key === 'crowd').ok, false);
});

test('验收提示带总原则和同款同色定义', () => {
  const t = QA.qaPrompt({ visual: '江澈坐着', cast: ['江澈（灰蓝T恤）'], frameTimes: [0.3, 2, 4] });
  assert.match(t, /一眼就会出戏/);
  assert.match(t, /灰和灰蓝算同色/);
});

test('撞衫（群演穿主角同款同色）恢复成硬项', () => {
  const a = RF.acceptQa({ verdict: 'fail', items: [{ key: 'duplicates', ok: false, kind: 'clothes', note: '背景穿灰T' }], failed: ['重复：背景穿灰T'] });
  assert.equal(a.ok, false);
});

test('混着 720 和 480 的章按 480 出', () => {
  assert.deepEqual(FF.sourceCanvasSize(new Map([['1280x736', 21], ['864x480', 7]])), [864, 480]);
  assert.deepEqual(FF.sourceCanvasSize(new Map([['864x480', 20], ['1920x1080', 2]])), [864, 480]);
  assert.deepEqual(FF.sourceCanvasSize(new Map([['640x360', 3]])), [640, 360]);
});

test('不兜底条目跑完：没过的镜排下一轮；第 3 轮还不过记三轮清单', () => {
  const shots = [{ id: 'a', idx: 3 }, { id: 'b', idx: 7 }];
  const deps = { Shots: { get: (id) => shots.find((s) => s.id === id) }, pendingLines: () => [{ job: 'j1', shot_id: 'a' }, { job: 'jx', shot_id: 'b' }] };
  const cp = { items: [{ id: 'i1', chapter: '第1章', state: 'done', no_fallback: true, round: 1, jobs: ['j1'], rule_only: true, export: true }, { id: 'i2', chapter: '第2章', state: 'pending', jobs: [] }] };
  const r = RB.nextRound('p', cp, cp.items[0], 1, deps);
  assert.deepEqual(r.requeued, ['a']);
  assert.equal(cp.items[1].round, 2); assert.equal(cp.items[1].chapter, '第1章'); assert.deepEqual(cp.items[1].idxs, [3]);
  assert.equal(cp.items[2].id, 'i2', '插在排队最前');
  const cp3 = { items: [{ id: 'k', chapter: '第1章', state: 'done', no_fallback: true, round: 3, jobs: ['j1'] }] };
  const r3 = RB.nextRound('p3', cp3, cp3.items[0], 1, deps);
  assert.deepEqual(r3.escalated, ['a']);
  assert.equal(cp3.items.length, 1);
  assert.match(cp3.items[0].note, /连续 3 轮没过/);
  assert.equal(RB.nextRound('p', { items: [] }, { state: 'done', jobs: ['j1'] }, 1, deps), null, '没开不兜底的不续');
});

test('同一章后面还有排着的条目：这一条不导出，最后一条才导', () => {
  const J = new Map(); let k = 0;
  const Jobs = { create: (o) => { const j = { id: 'j' + (++k), status: 'running', ...o }; J.set(j.id, j); return j; }, get: (id) => J.get(id), update: (id, f) => { const j = { ...J.get(id), ...f }; J.set(id, j); return j; }, list: () => [...J.values()] };
  const shots = [{ id: 's1', chapter: '第1章', idx: 1, status: 'done' }, { id: 's2', chapter: '第1章', idx: 2, status: 'done' }, { id: 's3', chapter: '第2章', idx: 1, status: 'done' }];
  const started = [];
  const deps = { Jobs, shots, Shots: { get: (id) => shots.find((s) => s.id === id) }, concurrency: 3, window: () => false, now: () => 1,
    start: (a) => { started.push(a); return { job: Jobs.create({ projectId: 'p', type: 'review-fix', checkpoint: { chapter: a.chapter } }) }; } };
  globalThis.__icReviewBatchDriver = globalThis.__icReviewBatchDriver || 1;
  RB.addToBatch('p', [{ chapter: '第1章', idxs: [1], no_fallback: true }], { deps });
  RB.addToBatch('p', [{ chapter: '第1章', idxs: [2] }], { deps });
  const r = RB.addToBatch('p', [{ chapter: '第2章', idxs: [1] }], { deps });
  RB.tickBatch(r.job, deps);
  const s1 = started.find((x) => x.chapter === '第1章'); const s2 = started.find((x) => x.chapter === '第2章');
  assert.equal(s1.exportAfter, false, '第1章后面还有一条');
  assert.equal(s2.exportAfter, true);
});

test('待定后又过了的镜不排下一轮', () => {
  const deps = { Shots: { get: (id) => ({ id, idx: id === 'a' ? 3 : 7 }) }, pendingLines: () => [{ job: 'j1', shot_id: 'a' }, { job: 'j1', shot_id: 'b' }], stillPending: () => new Set(['b']) };
  const cp = { items: [{ id: 'i1', chapter: '第3章', state: 'done', no_fallback: true, round: 1, jobs: ['j1'] }] };
  const r = RB.nextRound('p', cp, cp.items[0], 1, deps);
  assert.deepEqual(r.requeued, ['b']);
});

test('剧本里本来就有两句同样内容（报价＋照小票念）不算重复；真念两遍照拦', async () => {
  const { compareAsr, normLine } = await import('../lib/core/audio-qa.js');
  const L = [['2', '鞋子三千二，衣服一万三千八，一共一万七。'], ['3', '鞋子 3200元　衣服 13800元　合计 17000元']].map(([idx, t]) => ({ idx, text: t, n: normLine(t), alts: [] }));
  const a = { start: 24.5, end: 27, text: '鞋子三千二，衣服一万三千八，一共一万七。' };
  assert.equal(compareAsr([a, { start: 28.3, end: 31, text: '鞋子三千二百元，衣服一万三千八百元，合计一万七千元。' }], L).dup.length, 0);
  assert.equal(compareAsr([a, { start: 29, end: 31, text: a.text }], [L[0]]).dup.length, 1);
});

test('真数据第28章：报价句和照小票念的句（数字写法、多「元」）两向取高也算同一内容', async () => {
  const { compareAsr, normLine } = await import('../lib/core/audio-qa.js');
  const L = [['2', '鞋子三千二，衣服一万三千八，一共一万七。'], ['3', '鞋子 3200元　衣服 13800元　合计 17000元']].map(([idx, t]) => ({ idx, text: t, n: normLine(t), alts: [] }));
  const segs = [{ start: 24.5, end: 28.3, text: '鞋子三千二,一付一万三千八,一共一万七。' }, { start: 28.3, end: 29.5, text: '鞋子三千二百元' }, { start: 29.5, end: 30.5, text: '衣服一万三千八百元' }, { start: 30.5, end: 31.6, text: '合计一万七千元' }];
  assert.equal(compareAsr(segs, L).dup.length, 0);
});

test('镜内切景别被退回、分镜里带切：下一轮自动按切点拆；同一批只拆一次（总导 12-16）', () => {
  const why = '审片意见：改法要求「一条片只用一种景别，本镜里不切」，但 2.3s 中景到 4.3s 近景之间有明显切景别';
  const deps = { Shots: { get: (id) => ({ id, idx: 25 }) }, pendingLines: () => [{ job: 'j1', shot_id: 'a', why }], planCutSplit: () => ({ cuts: [1] }) };
  const cp = { items: [{ id: 'i1', chapter: '第1章', state: 'done', no_fallback: true, round: 1, jobs: ['j1'] }] };
  RB.nextRound('p', cp, cp.items[0], 1, deps);
  assert.equal(cp.items[1].split_cuts, true); assert.equal(cp.items[1].auto_split_done, true); assert.match(cp.items[0].note, /按切点拆/);
  // 拆过的下一轮还不过：不再拆
  const cp2 = { items: [{ ...cp.items[1], state: 'done', jobs: ['j1'] }] };
  RB.nextRound('p', cp2, cp2.items[0], 1, deps);
  assert.equal(cp2.items[1].split_cuts, undefined); assert.equal(cp2.items[1].auto_split_done, true);
  // 退回原因不是切景别，或分镜里没切：不拆
  const cp3 = { items: [{ id: 'i3', chapter: '第1章', state: 'done', no_fallback: true, round: 1, jobs: ['j1'] }] };
  RB.nextRound('p', cp3, cp3.items[0], 1, { ...deps, planCutSplit: () => null });
  assert.equal(cp3.items[1].split_cuts, undefined);
  const cp4 = { items: [{ id: 'i4', chapter: '第1章', state: 'done', no_fallback: true, round: 1, jobs: ['j1'] }] };
  RB.nextRound('p', cp4, cp4.items[0], 1, { ...deps, pendingLines: () => [{ job: 'j1', shot_id: 'a', why: '审片意见：女同事消失' }] });
  assert.equal(cp4.items[1].split_cuts, undefined);
});
