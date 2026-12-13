// 总导 12-12 第22章：_MV 行没带戏份说明 key（底图那一行有），派单和审图读不到说明；说明不全 IC 自己补写再派。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-mvnote-'));

test('noteKeyOf / fillMvNoteKeys：_MV 行从底图那一行继承 note_key 和 location_id', async () => {
  const core = await import('../lib/core/index.js');
  const G = await import('../lib/core/asset-gaps.js');
  const M = await import('../lib/core/mv-note.js');
  const p = core.Projects.create({ name: 'mv说明', auto_script: false });
  G.mergeGapList(p.id, { items: [
    { kind: 'scene', name: '酒店·正门门前·夜', requirement: 'x', note_key: 'L09·正门门前', location_id: 'L09', asset_id: 'base1' },
    { kind: 'scene', name: '酒店·正门门前·夜_MV', requirement: 'y', base_ref: { project_id: p.id, asset_id: 'base1', name: '酒店·正门门前·夜' } },
  ] }, { job_id: 't' });
  const items = G.getGapList(p.id).items;
  assert.equal(M.noteKeyOf(items.find((x) => x.name.endsWith('_MV')), items), 'L09·正门门前');
  assert.deepEqual(M.fillMvNoteKeys(p.id), ['酒店·正门门前·夜_MV']);
  const mv = G.getGapList(p.id).items.find((x) => x.name.endsWith('_MV'));
  assert.equal(mv.note_key, 'L09·正门门前'); assert.equal(mv.location_id, 'L09');
  assert.deepEqual(M.fillMvNoteKeys(p.id), [], '补过不再补');
});

test('mvNoteGaps：四样（布局表、出入口、机位、站位或动线）', async () => {
  const M = await import('../lib/core/mv-note.js');
  assert.deepEqual(M.mvNoteGaps(''), ['布局表', '出入口', '机位和朝向', 'B 格机位', 'C 格机位', '站位或动线']);
  assert.deepEqual(M.mvNoteGaps('## 布局表\n## 出入口拓扑与动线\n## 机位与坐向\nB 在北窗前朝南；C 在西墙边朝东'), []);
  assert.deepEqual(M.mvNoteGaps('## 布局表\n## 机位'), ['出入口', 'B 格机位', 'C 格机位', '站位或动线']);
});

test('mvNoteReady：说明齐照派；不齐先起补写、补写在跑不派；补过一次还不齐照派；资产分析在忙就等', async () => {
  const A = await import('../lib/agent/asset-image.js');
  const row = { kind: 'scene', name: 'x_MV', asset_id: 'a1' };
  const w = {};
  assert.equal(await A.mvNoteReady('p', w, row, { mvNoteStatus: () => ({ key: 'L1', missing: [] }) }), true);
  let started = 0; let status = 'running';
  const deps = { mvNoteStatus: () => ({ key: 'L1', missing: ['布局表'] }), startNoteFill: async () => { started++; return { id: 'j1' }; }, getJob: () => ({ status }) };
  assert.equal(await A.mvNoteReady('p', w, row, deps), false); assert.equal(started, 1);
  assert.equal(await A.mvNoteReady('p', w, row, deps), false, '补写在跑');
  status = 'done';
  assert.equal(await A.mvNoteReady('p', w, row, deps), true, '补过一次还不齐照派');
  assert.ok(w.note_fill.a1.gave_up); assert.equal(started, 1);
  const w2 = {};
  const busy = { ...deps, startNoteFill: async () => { throw Object.assign(new Error('busy'), { code: 'PROJECT_BUSY' }); } };
  assert.equal(await A.mvNoteReady('p', w2, row, busy), false, '资产分析在忙就等');
});

test('建 _MV 行时带上底图那一行的 note_key；审图和本格清单按 noteKeyOf 读说明', () => {
  const chk = fs.readFileSync(new URL('../lib/agent/asset-check.js', import.meta.url), 'utf8');
  assert.match(chk, /note_key: baseRow\.note_key \|\| '', location_id: baseRow\.location_id/);
  for (const f of ['../lib/agent/asset-image-review-mcp.js', '../lib/agent/asset-cell-spec.js']) assert.match(fs.readFileSync(new URL(f, import.meta.url), 'utf8'), /noteKeyOf\(row, getGapList/);
});
