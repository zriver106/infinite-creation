// 同名、别名查重（总导 12-05：两个江澈）：外部入口建同名在用资产被拒；作废的同名不算；变体按父资产区分
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-dup-'));
writeTempIcConfig(tmp);
let core;
before(async () => { core = await import('../lib/core/index.js'); });

test('同名、别名被拒；作废的不算；变体不同父不算', () => {
  const p = core.Projects.create({ name: '查重' }).id;
  const jc = core.Assets.create(p, { category: 'character', name: '江澈' });
  assert.throws(() => core.Assets.create(p, { category: 'character', name: ' 江澈 ' }, { allowDuplicate: false }), (e) => e.code === 'DUP_ASSET_NAME' && e.existing_id === jc.id);
  core.Assets.update(jc.id, { params: { aliases: ['阿澈'] } });
  assert.throws(() => core.Assets.create(p, { category: 'character', name: '阿澈' }, { allowDuplicate: false }), /同名（或别名）/);
  const old = core.Assets.create(p, { category: 'character', name: '许曼宁〔作废·同名重复〕' });
  assert.ok(old);
  const xm = core.Assets.create(p, { category: 'character', name: '许曼宁' });
  core.Assets.create(p, { category: 'costume', name: '上班装', parent_id: jc.id }, { allowDuplicate: false });
  assert.doesNotThrow(() => core.Assets.create(p, { category: 'costume', name: '上班装', parent_id: xm.id }, { allowDuplicate: false }));
});
