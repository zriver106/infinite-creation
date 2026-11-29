// 同场连续镜承接（总导 11-28 ④）：同一场、不硬切、机位相近才接；跨场、硬切、机位差远、上一镜没选片都不接。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-cont-'));
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');

const rig = (x, y, yaw) => JSON.stringify({ scene_id: 'X', first: { pos: [x, y], yaw, lens_mm: 28 }, last: null });
const S = (o) => ({ chapter: '第17章', idx: 2, scene_name: '第3场·牡丹厅', camera: 'FIXED', visual: '', sub_shots: '', first_frame_source: '', camera_rig: rig(5, 5, 0), ...o });

test('同一场、连续、机位相近 → 接', async () => {
  const { chainDecision } = await import('../lib/agent/continuity.js');
  const d = chainDecision(S({}), S({ idx: 1, camera_rig: rig(5.5, 5.5, 20) }));
  assert.equal(d.on, true, d.why);
});

test('不接：跨场、硬切、机位差远、上一镜没选片、已手动设首帧来源', async () => {
  const { chainDecision } = await import('../lib/agent/continuity.js');
  const prev = S({ idx: 1 });
  assert.equal(chainDecision(S({ scene_name: '第4场·牡丹厅' }), prev).on, false);
  assert.equal(chainDecision(S({ camera: 'FIXED｜硬切到全景' }), prev).on, false);
  assert.equal(chainDecision(S({ camera_rig: rig(12, 5, 0) }), prev).on, false);
  assert.equal(chainDecision(S({ camera_rig: rig(5, 5, 120) }), prev).on, false);
  assert.equal(chainDecision(S({}), prev, { selected: false }).on, false);
  assert.equal(chainDecision(S({ first_frame_source: 'prev_clip22' }), prev).on, false);
  assert.equal(chainDecision(S({}), null).on, false);
});
