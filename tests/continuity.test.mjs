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
const withBlocking = (shot, blocking = { chapter: shot.chapter, scene: 3, shots: [1, 4] }, extra = {}) => ({
  ...shot, camera_rig: JSON.stringify({ ...JSON.parse(shot.camera_rig), blocking, ...extra }),
});

test('同一场、连续、机位相近 → 接', async () => {
  const { chainDecision } = await import('../lib/agent/continuity.js');
  const d = chainDecision(S({}), S({ idx: 1, camera_rig: rig(5.5, 5.5, 20) }));
  assert.equal(d.on, true, d.why);
});

test('站位表场次优先：名称没有第N场或仍是旧场次名，同一场仍可承接', async () => {
  const { chainDecision } = await import('../lib/agent/continuity.js');
  const prev = withBlocking(S({ idx: 1, scene_name: '牡丹厅（门边桌）' }));
  const shot = withBlocking(S({ scene_name: '牡丹厅（主桌）' }), { chapter: '第17章', scene: '第3场', shots: [1, 4] });
  assert.equal(chainDecision(shot, prev).on, true);
  assert.equal(chainDecision({ ...shot, scene_name: '第9场·旧名称' }, prev).on, true);
  assert.equal(chainDecision({ ...shot, camera: '硬切到全景' }, prev).on, false);
  assert.equal(chainDecision(shot, prev, { selected: false }).on, false);
});

test('站位表场次不同，或记录跨章、镜号过期时，旧名称相同也不能承接', async () => {
  const { chainDecision } = await import('../lib/agent/continuity.js');
  const prev = withBlocking(S({ idx: 1 }));
  for (const blocking of [
    { chapter: '第17章', scene: 4, shots: [2, 4] },
    { chapter: '第16章', scene: 3, shots: [1, 4] },
    { chapter: '第17章', scene: 3, shots: [3, 4] },
    { chapter: '第17章', scene: 3, shots: [1] },
    { chapter: '第17章', shots: [1, 4] },
  ]) assert.equal(chainDecision(withBlocking(S({}), blocking), prev).on, false, JSON.stringify(blocking));
  assert.equal(chainDecision(withBlocking(S({ chapter: '第18章' })), prev).on, false);
});

test('仅一侧有站位表记录时，旧场次须相互印证；缺场次名称不能猜同场', async () => {
  const { chainDecision } = await import('../lib/agent/continuity.js');
  const old = S({ idx: 1 }); const planned = withBlocking(S({}));
  assert.equal(chainDecision(planned, old).on, true);
  assert.equal(chainDecision(S({}), withBlocking(old)).on, true);
  assert.equal(chainDecision(withBlocking(S({}), { chapter: '第17章', scene: 4, shots: [1, 4] }), old).on, false);
  assert.equal(chainDecision({ ...planned, scene_name: '牡丹厅' }, old).on, false);
  assert.equal(chainDecision(planned, { ...old, scene_name: '牡丹厅' }).on, false);
});

test('新旧场次依据都不能跨母本承接，缺母本身份时也不自动接', async () => {
  const { chainDecision } = await import('../lib/agent/continuity.js');
  for (const planned of [false, true]) {
    const shot = planned ? withBlocking(S({})) : S({});
    const prev = planned ? withBlocking(S({ idx: 1 })) : S({ idx: 1 });
    for (const scene_id of ['Y', '']) {
      const changed = { ...shot, camera_rig: JSON.stringify({ ...JSON.parse(shot.camera_rig), scene_id }) };
      assert.equal(chainDecision(changed, prev).on, false);
    }
  }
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
