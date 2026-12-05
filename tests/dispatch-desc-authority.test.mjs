// 派图以资产现行描述为准（站位 12-05：改了描述再退回，第 4 轮照旧，因为派图只读缺图单行）
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-dispdesc-'));
writeTempIcConfig(tmp);
let core; let W;
before(async () => { core = await import('../lib/core/index.js'); W = await import('../lib/core/asset-image-work.js'); });

test('资产描述和缺图单行不同：以描述为主、缺图单行作补充；相同时不重复', () => {
  const p = core.Projects.create({ name: '派图' }).id;
  const a = core.Assets.create(p, { category: 'costume', name: '江澈·洗筋排灰', parent_id: core.Assets.create(p, { category: 'character', name: '江澈' }).id, description: '全身覆一层灰褐色油腻污垢，T 恤被汗浸透发黄' });
  const t = W.expandRequirement({ asset_id: a.id, requirement: '白T恤，身上几块粉红色印子' });
  assert.match(t, /^【以资产现行描述为准】全身覆一层灰褐色/);
  assert.match(t, /缺图单原要求.*白T恤/s);
  const same = W.expandRequirement({ asset_id: a.id, requirement: '全身覆一层灰褐色油腻污垢，T 恤被汗浸透发黄；正面全身' });
  assert.ok(!/以资产现行描述为准/.test(same));
});
