// 承接帧里说的话挪到上一镜结尾（总导 12-16 第3集第18、20镜）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { carryLeadInVoice } from '../lib/core/lead-in.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'carry-'));
const f = (n) => { const p = path.join(dir, n); fs.writeFileSync(p, 'x'); return p; };
const raw = { a: f('a.mp4'), b: f('b.mp4'), c: f('c.mp4') };
const shots = [{ idx: 17, video_path: 'a' }, { idx: 18, video_path: 'b' }, { idx: 19, video_path: 'c' }];
const deps = (db, lead) => ({
  resolve: (rel) => raw[rel], leadFramesOf: (s) => lead[s.idx] || 0, probe: async () => ({ duration: 6, hasAudio: true }),
  measure: async (abs, start) => db[path.basename(abs) + '@' + (start > 0 ? 'tail' : 'head')] ?? -60,
  mix: async (prev) => prev + '#jcut',
});

test('承接帧里有人声、上一镜结尾安静：挪过去', async () => {
  const r = await carryLeadInVoice(shots, [raw.a, raw.b, raw.c], deps({ 'b.mp4@head': -14, 'a.mp4@tail': -45 }, { 18: 22 }));
  assert.deepEqual(r.inputs, [raw.a + '#jcut', raw.b, raw.c]);
  assert.equal(r.moved[0].idx, 18);
});

test('上一镜结尾有人说话、承接帧没人声、不承接：都不动', async () => {
  assert.equal((await carryLeadInVoice(shots, [raw.a, raw.b, raw.c], deps({ 'b.mp4@head': -14, 'a.mp4@tail': -18 }, { 18: 22 }))).moved.length, 0);
  assert.equal((await carryLeadInVoice(shots, [raw.a, raw.b, raw.c], deps({ 'b.mp4@head': -40, 'a.mp4@tail': -45 }, { 18: 22 }))).moved.length, 0);
  assert.equal((await carryLeadInVoice(shots, [raw.a, raw.b, raw.c], deps({ 'b.mp4@head': -14, 'a.mp4@tail': -45 }, {}))).moved.length, 0);
});

test('输入和镜头对不上（有缺片）：原样返回', async () => {
  const r = await carryLeadInVoice(shots, [raw.a, raw.b], deps({ 'b.mp4@head': -14 }, { 18: 22 }));
  assert.deepEqual(r.inputs, [raw.a, raw.b]); assert.equal(r.moved.length, 0);
});
