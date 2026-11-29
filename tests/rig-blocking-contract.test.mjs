import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rigBlockingErrors, withBlockingValidation } from '../lib/core/rig-blocking-contract.js';

const state = (role, x, y, yaw = 0, pose = 'stand', extra = {}) => ({ role, x, y, yaw, pose, ...extra });
const bk = (people) => ({ scene_id: 'hall', people });
const rig = (people) => ({ scene_id: 'hall', first: { pos: [6, 4], yaw: 180 }, last: null, people });

test('two visible actors cannot exchange authoritative world positions', () => {
  const a = state('A', 6.6, .7), b = state('B', 7.3, .7);
  const errors = rigBlockingErrors(bk([a, b]), rig([{ ...a, x: b.x }, { ...b, x: a.x }]));
  assert.equal(errors.length, 4);
  assert(errors.every((e) => /坐标.*权威站位表/.test(e)));
  assert.deepEqual(rigBlockingErrors(bk([a, b]), rig([a, b])), []);
});

test('premature seating, wrong-table actor and offscreen stale target are rejected', () => {
  const a = state('A', 6.6, .7), b = state('B', 7, 2.6, 270);
  const errors = rigBlockingErrors(bk([a, b]), rig([
    state('A', 4.78, 2.58, 288, 'sit', { seat: 'T7-S4' }),
    state('B', 9.03, 13.93, 210, 'sit', { offscreen: true, edge: true }),
  ]));
  assert.equal(errors.length, 4);
  assert(errors.some((e) => /A的坐标、朝向、站坐姿态、座位/.test(e)));
  assert(errors.some((e) => /B的坐标、朝向、站坐姿态/.test(e)));
});

test('first/last state is honored even under a fixed camera; no silent end-state repair', () => {
  const first = state('A', 5, 5, 180);
  const last = state('A', 5, 5, 90, 'sit', { seat: 'T1-S1' });
  const source = bk([{ ...first, to: last }]);
  const fixed = rig([{ ...first, only: 'first' }, { ...last, only: 'last' }]);
  assert.deepEqual(rigBlockingErrors(source, fixed), []);
  assert.equal(rigBlockingErrors(source, rig([first])).length, 1);
  assert.match(rigBlockingErrors(source, rig([first]))[0], /末态.*朝向、站坐姿态/);
  const snapshot = structuredClone(fixed);
  rigBlockingErrors(source, fixed);
  assert.deepEqual(fixed, snapshot);
});

test('rounding and equivalent yaw pass; unknown actors are not guessed from names', () => {
  const a = state('Actor', 5, 5, 0);
  assert.deepEqual(rigBlockingErrors(bk([a]), rig([{ ...a, x: 5.01, y: 4.99, yaw: 360 }])), []);
  assert.deepEqual(rigBlockingErrors(bk([a]), rig([state('Actor 2', 9, 9, 80, 'sit')])), []);
  assert.deepEqual(rigBlockingErrors(null, rig([a])), []);
  assert(rigBlockingErrors(bk([a]), rig([{ ...a, yaw: NaN }])).length);
  assert(rigBlockingErrors(bk([a]), rig([{ ...a, x: null }])).length);
});

test('duplicate/ambiguous endpoint actors and stale scene are explicit failures', () => {
  const a = state('A', 5, 5);
  assert.match(rigBlockingErrors(bk([a, a]), rig([a]))[0], /多个状态条目/);
  assert(rigBlockingErrors(bk([a]), rig([a, { ...a, only: 'last' }])).some((e) => /末态.*重复占位/.test(e)));
  assert(rigBlockingErrors(bk([a]), rig([{ ...a, only: 'middle' }])).some((e) => /only/.test(e)));
  assert(rigBlockingErrors(bk([a]), { ...rig([a]), scene_id: 'old' }).some((e) => /场景/));
});

test('combined validation preserves independent optics failures and warning evidence', () => {
  const a = state('A', 5, 5);
  const v = { ok: true, errors: [], warnings: ['geometry only'], frame: { first: [] } };
  const result = withBlockingValidation(v, bk([a]), rig([{ ...a, x: 9 }]));
  assert.equal(result.ok, false); assert.equal(result.errors.length, 2);
  assert.deepEqual(result.warnings, v.warnings); assert.deepEqual(result.frame, v.frame);
  assert.equal(v.ok, true); assert.deepEqual(v.errors, []);
  assert.equal(withBlockingValidation({ ok: false, errors: ['optics'] }, bk([a]), rig([a])).ok, false);
});
