// 退回重出也重算本格可见清单（12-15 广场 B 格：资产描述补了机位，退回四轮用的还是首派时「机位 unknown」的旧清单）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-cs-back-'));
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' }, agent: { runtime: 'claude' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_MEDIA_DIR = path.join(tmp, 'data', 'projects');
process.env.IC_DB_SQLITE_PATH = path.join(tmp, 'data', 'ic.db');
process.env.IC_CONFIG = cfgPath;
const core = await import('../lib/core/index.js');
const W = await import('../lib/core/asset-image-work.js');
const AI = await import('../lib/agent/asset-image.js');
const G = await import('../lib/core/asset-gaps.js');

test('人工退回 _MV 的 B 格：重算可见清单，新清单写进派单', async () => {
  const p = core.Projects.create({ name: 'cs-back', auto_script: false });
  const a = core.Assets.create(p.id, { category: 'scene', name: 'L03_MV·门前广场·多视角定义图', description: '【机位】B 在台阶上朝南' });
  G.mergeGapList(p.id, { items: [{ kind: 'scene', name: a.name, requirement: '门前广场多视角' }] });
  const doc = G.getGapList(p.id); doc.items[0].asset_id = a.id; fs.writeFileSync(path.join(core.projectDir(p.id), 'asset_gaps', 'gaps.json'), JSON.stringify(doc));
  const w = W.loadWork(p.id);
  w.items[a.id] = { name: a.name, lane: 'scene', steps: ['A', 'B', 'C', 'D'], stepIdx: 1, step: 'B', round: 4, approved: { A: 'x.png' }, returns: [], history: [], status: 'needs_human', cell_spec: '机位：unknown' };
  W.saveWork(p.id, w);
  const sent = []; const calls = [];
  const deps = { send: async (s, text, extra) => { sent.push(text); return { ok: true, confirmed: true }; }, put: async () => ({ ok: true }),
    cellSpec: async (_pid, row, step) => { calls.push(step); return { text: '机位：台阶上朝南（反打）' }; } };
  try { await AI.manualReturn(p.id, a.id, { note: '按本格可见清单重出', step: 'B' }, deps); } catch (e) { throw e; }
  assert.deepEqual(calls, ['B']);
  assert.equal(W.loadWork(p.id).items[a.id].cell_spec, '机位：台阶上朝南（反打）');
  if (sent.length) assert.match(sent[0], /台阶上朝南（反打）/);
});
