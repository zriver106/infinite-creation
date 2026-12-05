// 两处误报（12-05）：预检把【表现】「触发：系统首次出现」当成系统在画里；描述核对把 UI 母版当人物服装核
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-fp-'));
writeTempIcConfig(tmp);
const BP = await import('../lib/agent/blocking-precheck.js');
const AC = await import('../lib/agent/asset-table-check.js');

const assets = [{ id: 'c1', category: 'character', name: '系统' }, { id: 'c2', category: 'character', name: '江澈' }];
const deps = { listAssets: () => assets, provenance: () => ({ chapters: [] }), stalePrompt: () => [], scriptProvenance: () => [] };
const run = (visual) => BP.genericChecks('p', { id: 's1', chapter: '第1章', idx: 1, visual, character_ids: ['c2'] }, 'prompt', deps).open.filter((m) => /分镜画面写到/.test(m));

test('【表现】触发：系统首次出现 不算系统在画里；正文写系统在画里照报', () => {
  assert.equal(run('江澈盯着显示器。【表现】P1｜特效｜5.0–6.5s｜触发：系统首次出现｜原景别').length, 0);
  assert.equal(run('江澈身前，系统浮在半空看着他').length, 1);
});

test('描述核对跳过 UI 母版', () => {
  const list = [{ id: 'a', category: 'costume', image_path: 'x.png', description: '系统角色 UI 母版，外观照 A 版' },
    { id: 'b', category: 'costume', image_path: 'y.png', description: '深蓝保安制服' }];
  assert.deepEqual(AC.pickForCheck(list, new Set(), { all: true }).map((a) => a.id), ['b']);
});
