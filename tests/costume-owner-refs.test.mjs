// 服装挂在同名的另一个角色资产下（重复建档）：参考组装按名字归回本镜的人，送服装图不送底图（12-05 一致性抽检 8-7/8-14）
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-costowner-'));
writeTempIcConfig(tmp);
let refs;
before(async () => {
  refs = await import('../lib/core/refs.js');
  const { projectDir } = await import('../lib/core/config.js');
  for (const f of ['assets/characters/jc.png', 'assets/costumes/d2.png', 'assets/costumes/ui.png']) { const a = path.join(projectDir('p1'), f); fs.mkdirSync(path.dirname(a), { recursive: true }); fs.writeFileSync(a, Buffer.alloc(200, 1)); }
});

const run = async (assets, shot) => (await refs.assembleShotReferences({ cfg: {}, project: { id: 'p1' }, shot, assets, upload: false })).references.filter((r) => r.type === 'image');

test('服装 parent 是另一个同名「江澈」：归给本镜江澈，送服装图，不单独当母版送', async () => {
  const assets = [
    { id: 'c-main', name: '江澈', category: 'character', image_path: 'assets/characters/jc.png' },
    { id: 'c-dup', name: '江澈', category: 'character', image_path: '' },
    { id: 'o-d2', name: '江澈·第二天', category: 'costume', image_path: 'assets/costumes/d2.png', parent_id: 'c-dup', description: '黑T恤、蓝牛仔裤' },
  ];
  const imgs = await run(assets, { id: 's1', character_ids: ['c-main'], costume_ids: ['o-d2'] });
  assert.ok(imgs.some((r) => /江澈（江澈·第二天/.test(r.label)), JSON.stringify(imgs.map((r) => r.label)));
  assert.ok(!imgs.some((r) => r.orphanCostume));
  assert.ok(!imgs.some((r) => /人物形象/.test(r.label) && /江澈/.test(r.label)), '不再送第一天底图');
});

test('光幕母版（挂在「系统」下）不送给视频模型，只有插入镜照旧单独送（Andy 12-13 空面板）', async () => {
  const assets = [
    { id: 'c-main', name: '江澈', category: 'character', image_path: 'assets/characters/jc.png' },
    { id: 'c-sys', name: '系统', category: 'character', image_path: '' },
    { id: 'o-ui', name: '系统·光幕A版', category: 'costume', image_path: 'assets/costumes/ui.png', parent_id: 'c-sys' },
  ];
  const imgs = await run(assets, { id: 's2', character_ids: ['c-main'], costume_ids: ['o-ui'] });
  assert.ok(!imgs.some((r) => /光幕/.test(r.label)), '人物镜不送光幕');
  const ins = await run(assets, { id: 's3', mode: 'ui_insert', character_ids: ['c-main'], costume_ids: ['o-ui'] });
  assert.ok(ins.some((r) => r.orphanCostume && /光幕/.test(r.label)), '插入镜照旧送');
});
