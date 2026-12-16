// 已归档／作废的资产还绑在镜头上时，参考组装不送（总导 12-16 第2集第27镜：「空场·老板侧」归档没解绑，照送）
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-archref-'));
writeTempIcConfig(tmp);
let refs;
before(async () => {
  refs = await import('../lib/core/refs.js');
  const { projectDir } = await import('../lib/core/config.js');
  for (const f of ['assets/characters/jc.png', 'assets/scenes/old.png', 'assets/scenes/new.png', 'assets/scenes/void.png', 'assets/costumes/c1.png']) { const a = path.join(projectDir('pa'), f); fs.mkdirSync(path.dirname(a), { recursive: true }); fs.writeFileSync(a, Buffer.from([0x89, 0x50, 0x4e, 0x47])); }
});
const run = async (assets, shot, project) => (await refs.assembleShotReferences({ cfg: {}, project, shot, assets, upload: false })).references.filter((r) => r.type === 'image').map((r) => r.label);

test('归档（context.archived_asset_ids）和名字带〔作废〕的场景图、服装都不送；在用的照送', async () => {
  const assets = [
    { id: 'c1', name: '江澈', category: 'character', image_path: 'assets/characters/jc.png' },
    { id: 's-old', name: '五缘金店·店内·空场·老板侧', category: 'scene', image_path: 'assets/scenes/old.png' },
    { id: 's-void', name: '〔作废〕金店空场', category: 'scene', image_path: 'assets/scenes/void.png' },
    { id: 's-new', name: '五缘金店·门口', category: 'scene', image_path: 'assets/scenes/new.png' },
    { id: 'o1', name: '江澈·旧装', category: 'costume', image_path: 'assets/costumes/c1.png', parent_id: 'c1' },
  ];
  const project = { id: 'pa', context: { archived_asset_ids: ['s-old', 'o1'] } };
  const labels = await run(assets, { id: 'x1', character_ids: ['c1'], scene_ids: ['s-old', 's-void', 's-new'], costume_ids: ['o1'] }, project);
  assert.ok(labels.some((l) => /五缘金店·门口/.test(l)), JSON.stringify(labels));
  assert.ok(!labels.some((l) => /老板侧|作废|旧装/.test(l)), JSON.stringify(labels));
  assert.ok(labels.some((l) => /^江澈/.test(l)), '人物照送底图');
});
