import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTimeline, parseTimeRange, shotsForTime, expandTimedNotes } from '../lib/core/export-timeline.js';
import { neighborReviewTextsOfShot } from '../lib/core/review-notes.js';

const shots = [1, 2, 3, 4, 5].map((i) => ({ id: 's' + i, idx: i }));
const tl = { shots: buildTimeline(shots, [10, 8, 12.5, 6, 9]) };

test('成片时间按交付版时间线对镜号，连同前后各 1 镜（总导 12-15）', () => {
  assert.deepEqual(parseTimeRange('0:19–0:21'), [19, 21]);
  assert.deepEqual(parseTimeRange('3:13.5'), [193.5, 193.5]);
  const r = shotsForTime(tl, 19, 21);   // 镜2 = 10–18，镜3 = 18–30.5
  assert.deepEqual(r.main.map((x) => x.idx), [3]);
  assert.deepEqual(r.neighbors.map((x) => x.idx), [2, 4]);
  const r2 = shotsForTime(tl, 17, 19);  // 跨切点
  assert.deepEqual(r2.main.map((x) => x.idx), [2, 3]);
  assert.deepEqual(r2.neighbors.map((x) => x.idx), [1, 4]);
  const e = expandTimedNotes('p', [{ chapter: '第1章', time: '0:19', text: '纸杯又完好了', level: 'A' }, { chapter: '第1章', idx: 9, text: '按镜号的照旧' }], { timelineOf: () => tl });
  assert.equal(e.items.length, 4);
  assert.equal(e.items[0].shot_id, 's3'); assert.match(e.items[0].text, /交付版 0:19/);
  assert.ok(e.items[1].neighbor_of && /邻镜意见/.test(e.items[1].text));
  assert.equal(e.items[3].idx, 9);
  const bad = expandTimedNotes('p', [{ chapter: '第2章', time: '1:00', text: 'x' }], { timelineOf: () => null });
  assert.equal(bad.items.length, 0); assert.match(bad.errors[0].error, /没有时间线/);
});

test('验收核本镜时带上相邻同场镜没解决的意见；不同场、已解决、邻镜副本不带', () => {
  const ch = [
    { id: 'a', idx: 4, chapter: '第1章', scene_ids: ['L1'] },
    { id: 'b', idx: 5, chapter: '第1章', scene_ids: ['L1'] },
    { id: 'c', idx: 6, chapter: '第1章', scene_ids: ['L2'] },
  ];
  const notes = [
    { shot_id: 'a', text: '女同事坐到了左边', status: 'open' },
    { shot_id: 'a', text: '已解决的', status: 'selected' },
    { shot_id: 'a', text: '副本', status: 'open', neighbor_of: '3' },
    { shot_id: 'c', text: '别的场景', status: 'open' },
  ];
  const t = neighborReviewTextsOfShot('p', ch[1], ch, { notes });
  assert.equal(t.length, 1); assert.match(t[0], /第4镜.*女同事坐到了左边/);
});

test('时间段两头只压进不到 1 秒的镜算邻镜（12-15 第1章 02:34.5 压到第14镜 0.08 秒）', async () => {
  const { shotsForTime } = await import('../lib/core/export-timeline.js');
  const tl = { shots: [{ idx: 14, start: 139.7, end: 154.575 }, { idx: 15, start: 154.575, end: 157.408 }, { idx: 16, start: 157.408, end: 162.575 }, { idx: 17, start: 162.575, end: 168.45 }] };
  const r = shotsForTime(tl, 154.5, 160);
  assert.deepEqual(r.main.map((x) => x.idx), [15, 16]);
  assert.deepEqual(r.neighbors.map((x) => x.idx), [14, 17]);
  assert.deepEqual(shotsForTime(tl, 154.5, 154.5).main.map((x) => x.idx), [14], '单点时间照旧');
});
