import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withRigBackground } from '../lib/core/rig-background.js';

const master = (...tables) => ({ seats: tables.flatMap((table, t) => Array.from({ length: 10 }, (_, i) => ({ id: `${table}-S${i + 1}`, table, at: [i, t * 10], yaw: 180 }))) });
const rig = (people = []) => ({ first: { pos: [0, 0] }, last: { pos: [0, 0] }, people, blocking: { scene: 'kept' } });
const bg = (r, which = 'first', table) => r.people.filter((p) => p.role === 'bg' && p.only === which && (!table || p.table === table));

test('no blocking preserves legacy rig identity and fill contract', () => {
  const r = rig();
  assert.equal(withRigBackground(master('T1'), r, null), r);
  assert.equal(r.bg_from_master, undefined);
});

test('17-14: zero T1 background, empty S3/S4, standing actor keeps S1 until seated', () => {
  const M = master('T1', 'T7');
  const people = [2, 5, 6, 7, 8, 9, 10].map((n) => ({ role: `named${n}`, seat: `T1-S${n}`, pose: 'sit' }));
  people.push({ role: '周明远', at: [0, 0], pose: 'stand', to: { seat: 'T1-S1', pose: 'sit' } });
  const r = withRigBackground(M, rig([{ role: '周明远', x: 0, y: 0, pose: 'stand', only: 'first' }, { role: '周明远', x: 0, y: 0, pose: 'sit', only: 'last' }]), { people, empty: ['T1-S3', { seat: 'T1-S4' }], crowd: { per_table: 10, tables: { T1: 0, T7: 8 } } });
  assert.equal(r.bg_from_master, false);
  assert.equal(bg(r, 'first', 'T1').length, 0);
  assert.equal(bg(r, 'last', 'T1').length, 0);
  assert.equal(bg(r, 'first', 'T7').length, 8);
  assert.equal(r.background_resolution.frames.first.T1.named_seated, 7);
  assert.equal(r.background_resolution.frames.last.T1.named_seated, 8);
  assert.deepEqual(r.blocking, { scene: 'kept' });
});

test('17-22: zero T7 background and eight explicit empty seats stay empty', () => {
  const people = [3, 4].map((n) => ({ role: `named${n}`, seat: `T7-S${n}`, pose: 'sit' }));
  const r = withRigBackground(master('T7'), rig(), { people, empty: [1, 2, 5, 6, 7, 8, 9, 10].map((n) => `T7-S${n}`), crowd: { per_table: 10, tables: { T7: 0 } } });
  assert.equal(r.people.length, 0);
  assert.equal(r.background_resolution.frames.first.T7.capacity, 0);
});

test('background counts do not subtract named twice; seated totals subtract each endpoint including offscreen named', () => {
  const M = master('T1');
  const people = [{ role: 'A', seat: 'T1-S1', pose: 'sit', to: { seat: 'T1-S1', pose: 'stand' } }, { role: 'offscreen', seat: 'T1-S2', pose: 'sit' }];
  const r = withRigBackground(M, rig(), { people, crowd: { seated_per_table: { T1: 4 } } });
  assert.equal(bg(r).length, 2);
  assert.equal(bg(r, 'last').length, 3);
  assert.ok(r.people.every((p) => !['T1-S1', 'T1-S2'].includes(p.seat)));
  const backgroundOnly = withRigBackground(M, rig(), { people, crowd: { per_table: 4 } });
  assert.equal(bg(backgroundOnly).length, 4);
});

test('both departure and destination chairs remain reserved; shortage reports requested/capacity/placed', () => {
  const M = master('T1');
  const people = [{ role: 'A', seat: 'T1-S1', pose: 'sit', to: { seat: 'T1-S2', pose: 'sit' } }];
  const r = withRigBackground(M, rig(), { people, empty: ['T1-S3'], crowd: { per_table: 10 } });
  for (const which of ['first', 'last']) {
    assert.equal(bg(r, which).length, 7);
    assert.ok(bg(r, which).every((p) => !['T1-S1', 'T1-S2', 'T1-S3'].includes(p.seat)));
    assert.deepEqual(r.background_resolution.frames[which].T1, { source: 'per_table', declared: 10, named_seated: 1, requested: 10, capacity: 7, placed: 7 });
  }
  assert.equal(r.background_resolution.issues.filter((x) => x.code === 'capacity_shortfall').length, 2);
});

test('unknown/ranged counts and total ranges never invent background people', () => {
  for (const crowd of [null, { total: '6-10' }, { per_table: '6-10' }, { per_table: -1 }, { per_table: 1.5 }]) {
    const r = withRigBackground(master('T1'), rig(), { people: [], crowd });
    assert.equal(r.people.length, 0);
    assert.equal(r.background_resolution.frames.first.T1.requested, null);
    assert.ok(r.background_resolution.issues.some((x) => x.code === 'count_unresolved'));
    if (crowd?.total) assert.ok(r.background_resolution.issues.some((x) => x.code === 'total_unresolved'));
  }
});

test('idempotent resolution preserves named conflicts and metadata without accumulating old background', () => {
  const M = master('T1');
  const named = [{ role: 'A', x: 0, y: 0, seat: 'T1-S1' }, { role: 'B', x: 0, y: 0, seat: 'T1-S1' }];
  const input = rig([...named, { role: 'bg', x: 99, y: 99 }]);
  const before = structuredClone(input);
  const blocking = { people: named, empty: ['T1-S1'], crowd: { per_table: 2 } };
  const once = withRigBackground(M, input, blocking);
  assert.deepEqual(withRigBackground(M, once, blocking), once);
  assert.deepEqual(input, before);
  assert.deepEqual(once.people.filter((p) => p.role !== 'bg'), named);
  assert.ok(once.background_resolution.issues.some((x) => x.code === 'empty_named_conflict'));
});

test('only existing camera frames receive background proxies; no fake seats for missing table', () => {
  const r = withRigBackground(master('T1'), { first: {}, people: [] }, { people: [], crowd: { tables: { T1: 1, T2: 3 } } });
  assert.equal(bg(r).length, 1);
  assert.equal(bg(r, 'last').length, 0);
  assert.equal(r.last, undefined);
  assert.deepEqual(r.background_resolution.frames.first.T2, { source: 'tables', declared: 3, named_seated: 0, requested: 3, capacity: 0, placed: 0 });
});

test('named exceeding a seated total are retained with a diagnostic, not removed', () => {
  const people = [1, 2].map((n) => ({ role: `named${n}`, seat: `T1-S${n}`, x: n - 1, y: 0, pose: 'sit' }));
  const r = withRigBackground(master('T1'), rig(people), { people, crowd: { seated_per_table: { T1: 1 } } });
  assert.deepEqual(r.people, people);
  assert.ok(r.background_resolution.issues.some((x) => x.code === 'named_exceeds_total'));
});

test('partial yaw-only endpoint retains seat, coordinates and seated posture', () => {
  const r = withRigBackground(master('T1'), rig(), { people: [{ role: 'A', seat: 'T1-S1', x: 0, y: 0, pose: 'sit', to: { yaw: 90 } }], crowd: { seated_per_table: { T1: 2 } } });
  assert.equal(r.background_resolution.frames.last.T1.named_seated, 1);
  assert.equal(bg(r, 'last').length, 1);
  assert.ok(bg(r, 'last').every((p) => p.seat !== 'T1-S1'));
});

test('destination seat replaces inherited source coordinates and table; target master table wins', () => {
  const r = withRigBackground(master('T1', 'T2'), rig(), { people: [{ role: 'A', seat: 'T1-S1', table: 'T1', x: 0, y: 0, pose: 'sit', to: { seat: 'T2-S1', table: 'T1' } }], crowd: { seated_per_table: { T1: 2, T2: 2 } } });
  assert.equal(r.background_resolution.frames.first.T1.named_seated, 1);
  assert.equal(r.background_resolution.frames.last.T1.named_seated, 0);
  assert.equal(r.background_resolution.frames.last.T2.named_seated, 1);
  assert.equal(bg(r, 'last', 'T1').length, 2);
  assert.equal(bg(r, 'last', 'T2').length, 1);
  assert.ok(r.people.every((p) => !['T1-S1', 'T2-S1'].includes(p.seat)));
});

test('destination point clears source seat and table while inheriting posture', () => {
  for (const to of [{ at: [0, 10] }, { x: 0, y: 10 }]) {
    const r = withRigBackground(master('T1', 'T2'), rig(), { people: [{ role: 'A', seat: 'T1-S1', table: 'T1', x: 0, y: 0, pose: 'sit', to }], crowd: { seated_per_table: { T1: 2, T2: 2 } } });
    assert.equal(r.background_resolution.frames.last.T1.named_seated, 0);
    assert.equal(r.background_resolution.frames.last.T2.named_seated, 1);
    assert.ok(r.people.every((p) => !['T1-S1', 'T2-S1'].includes(p.seat)));
  }
});

test('extra rig named seats affect capacity and endpoint totals without double-counting blocking actors', () => {
  const M = master('T1');
  const people = [{ role: 'A', seat: 'T1-S1', x: 0, y: 0, pose: 'sit' }, { role: 'extra', seat: 'T1-S2', x: 1, y: 0, pose: 'sit', only: 'last' }];
  const r = withRigBackground(M, rig(people), { people: [people[0]], crowd: { seated_per_table: { T1: 3 } } });
  assert.equal(r.background_resolution.frames.first.T1.named_seated, 1);
  assert.equal(r.background_resolution.frames.last.T1.named_seated, 2);
  assert.equal(r.background_resolution.frames.first.T1.capacity, 8);
  assert.equal(bg(r).length, 2);
  assert.equal(bg(r, 'last').length, 1);
  assert.ok(r.people.filter((p) => p.role === 'bg').every((p) => !['T1-S1', 'T1-S2'].includes(p.seat)));
  assert.deepEqual(r.people.filter((p) => p.role !== 'bg'), people);
  assert.deepEqual(withRigBackground(M, r, { people: [people[0]], crowd: { seated_per_table: { T1: 3 } } }), r);
});

test('JS resolved empty seats and endpoint background counts survive the actual Python contract', () => {
  const M = master('T1');
  const people = [{ role: 'A', seat: 'T1-S1', x: 0, y: 0, pose: 'sit', only: 'first' }, { role: 'A', seat: 'T1-S1', x: 0, y: 0, pose: 'stand', only: 'last' }];
  const resolved = withRigBackground(M, rig(people), { people: [{ role: 'A', seat: 'T1-S1', pose: 'sit', to: { seat: 'T1-S1', pose: 'stand' } }], empty: ['T1-S2'], crowd: { seated_per_table: { T1: 3 } } });
  const rendererDir = fileURLToPath(new URL('../tools/scene_render/', import.meta.url));
  const code = "import json,sys; sys.path.insert(0,sys.argv[1]); from rig_render import people_for_frame; d=json.load(sys.stdin); print(json.dumps({k:people_for_frame(d['M'],d['R'],k) for k in ['first','last']}))";
  const result = spawnSync(process.env.PYTHON || 'python', ['-B', '-c', code, rendererDir], { encoding: 'utf8', input: JSON.stringify({ M, R: resolved }) });
  assert.equal(result.status, 0, result.stderr);
  const frames = JSON.parse(result.stdout);
  assert.equal(frames.first.filter((p) => p.role === 'bg').length, 2);
  assert.equal(frames.last.filter((p) => p.role === 'bg').length, 3);
  assert.ok([...frames.first, ...frames.last].every((p) => p.seat !== 'T1-S2'));
  assert.equal(frames.first.at(-1).pose, 'sit');
  assert.equal(frames.last.at(-1).pose, 'stand');
});

test('Python renderer endpoint filtering, overlap resolution and legacy behavior', () => {
  const result = spawnSync(process.env.PYTHON || 'python', ['-B', fileURLToPath(new URL('./rig-background-renderer.py', import.meta.url))], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
