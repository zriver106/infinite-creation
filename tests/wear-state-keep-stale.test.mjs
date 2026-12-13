// 12-12 12-28：出片口按提示词换绑「口罩已摘下」后标了提示词过期，下一次出片又被「重写提示词后才能出片」拒。服装状态换绑不标过期。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-wearstale-'));
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
process.env.IC_DATA_DIR = tmp;
const { installGpuGuard, writeTempIcConfig } = await import('./helpers/gpu-guard.mjs');
installGpuGuard(); writeTempIcConfig(tmp);
const { Projects, Assets, Shots, withWriteContext } = await import('../lib/core/index.js');
const W = await import('../lib/core/wear-state.js');

test('applyWearStates 换绑服装状态：costume 换了，plan_stale 不变', () => {
  const p = Projects.create({ name: 'wear-stale' });
  const ch = withWriteContext('test', () => Assets.create(p.id, { category: 'character', name: '甲' }));
  const masked = withWriteContext('test', () => Assets.create(p.id, { category: 'costume', name: '甲·戴口罩装', parent_id: ch.id, description: '浅蓝色一次性医用口罩（遮口鼻）' }));
  const bare = withWriteContext('test', () => Assets.create(p.id, { category: 'costume', name: '甲·戴口罩装·口罩已摘下', parent_id: ch.id, description: '同那一身，口罩已摘下' }));
  withWriteContext('test', () => { Assets.update(masked.id, { image_path: 'a.png', status: 'done' }); Assets.update(bare.id, { image_path: 'b.png', status: 'done' }); });
  const s = withWriteContext('test', () => Shots.create(p.id, { chapter: '第1章', idx: 1, visual: 'x', character_ids: [ch.id], costume_ids: [masked.id] }));
  withWriteContext('test', () => Shots.update(s.id, { video_prompt: '0s: Jia, mask off and tucked in his shorts pocket, sits back.' }));
  Shots.setPlanFields(s.id, { plan_stale: '' });
  const r = W.applyWearStates(p.id, Shots.get(s.id));
  const now = Shots.get(s.id);
  assert.equal(r.rebound.length, 1, JSON.stringify(r));
  assert.deepEqual(JSON.parse(JSON.stringify(now.costume_ids)).includes ? now.costume_ids : JSON.parse(now.costume_ids), [bare.id]);
  assert.equal(String(now.plan_stale || ''), '');
});
