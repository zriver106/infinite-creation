// 全局资产表 一期（总导 12-05）：出场集镜由分镜绑定推出；待更新；描述和图不一致；状态
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-atable-'));
writeTempIcConfig(tmp);
let core; let T; let C;
before(async () => { core = await import('../lib/core/index.js'); T = await import('../lib/core/asset-table.js'); C = await import('../lib/agent/asset-table-check.js'); });

test('出场集镜、状态、待更新、描述和图不一致都能列出', async () => {
  const p = core.Projects.create({ name: '资产表' }).id;
  const a = core.Assets.create(p, { category: 'character', name: '青年', description: '中分黑短发' });
  core.Assets.update(a.id, { image_path: 'assets/characters/q.png', status: 'done' });
  const s5 = core.Shots.create(p, { chapter: '第5章', idx: 23, visual: 'x' }); const s9 = core.Shots.create(p, { chapter: '第9章', idx: 11, visual: 'y' });
  core.Shots.update(s5.id, { character_ids: [a.id], video_prompt: 'P' }); core.Shots.update(s9.id, { character_ids: [a.id] });
  await new Promise((r) => setTimeout(r, 5));
  core.Assets.update(a.id, { description: '棕色卷发、圆框眼镜' });
  const fake = { ok: false, diffs: [{ key: '眼镜', desc: '没写', image: '圆框眼镜' }], at: 1, image: 'assets/characters/q.png', desc_hash: T.descHash(core.Assets.get(a.id)) };
  core.Assets.update(a.id, { params: { desc_check: fake } });
  const row = T.buildAssetTable(p).rows.find((r) => r.id === a.id);
  assert.equal(row.state, '定稿');
  assert.deepEqual(row.chapters, [5, 9]);
  assert.equal(row.shots.length, 2);
  assert.equal(row.stale, 1, '第5章那镜提示词写在描述改动之前');
  assert.ok(row.issues.some((x) => /待更新/.test(x)) && row.issues.some((x) => /描述和图不一致：眼镜/.test(x)));
});

test('一致性核对：挑没核过的人物，结果写进 params.desc_check', async () => {
  const p = core.Projects.create({ name: '核对' }).id;
  const a = core.Assets.create(p, { category: 'character', name: '甲', description: 'd' }); core.Assets.update(a.id, { image_path: 'x.png', status: 'done' });
  const r = C.startDescCheck(p, {}, { check: async (_c, x) => ({ ok: true, diffs: [], at: 1, image: x.image_path, desc_hash: T.descHash(x) }) });
  assert.equal(r.total, 1);
  for (let i = 0; i < 50 && C.checkRunning(p); i++) await new Promise((res) => setTimeout(res, 10));
  assert.equal(core.Assets.get(a.id).params.desc_check.ok, true);
});

test('影响报告：按集列出镜，分已写提示词、已出片，已交付集单列', async () => {
  const p = core.Projects.create({ name: '影响' }).id;
  const a = core.Assets.create(p, { category: 'character', name: '青年' });
  const s1 = core.Shots.create(p, { chapter: '第5章', idx: 23, visual: 'x' }); const s2 = core.Shots.create(p, { chapter: '第9章', idx: 11, visual: 'y' });
  core.Shots.update(s1.id, { character_ids: [a.id], video_prompt: 'P', status: 'done', video_path: 'shots/a.mp4' }); core.Shots.update(s2.id, { character_ids: [a.id] });
  const r = T.impactReport(p, a.id, { deliveredEps: new Set([5]) });
  assert.deepEqual(r.totals, { chapters: 2, shots: 2, with_prompt: 1, with_video: 1, delivered_eps: [5] });
});
