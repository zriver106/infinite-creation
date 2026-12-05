// 冻结项目（总导 12-05：一部剧一个资产主库，旧库冻结只读）：context.frozen_to 设了就拒资产/章节内容写入，易变字段放行
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-frozen-'));
writeTempIcConfig(tmp);
let core;
before(async () => { core = await import('../lib/core/index.js'); });

test('冻结后：建资产、改描述、删资产、改章节剧本都被拒；改 status 放行；没冻结的项目照常', () => {
  const p = core.Projects.create({ name: '旧库' }).id; const q = core.Projects.create({ name: '主库' }).id;
  const a = core.Assets.create(p, { category: 'character', name: '甲' }).id;
  const ch = core.Chapters.create(p, { title: '第99章', script: 'x' }).id;
  core.Projects.setContextKey(p, 'frozen_to', q);
  assert.throws(() => core.Assets.create(p, { category: 'character', name: '乙' }), /主库已迁到/);
  assert.throws(() => core.Assets.update(a, { description: '新' }), /冻结只读/);
  assert.throws(() => core.Assets.remove(a), /冻结只读/);
  assert.throws(() => core.Chapters.update(ch, { script: 'y' }), /冻结只读/);
  assert.doesNotThrow(() => core.Assets.update(a, { status: 'done' }));
  assert.doesNotThrow(() => core.Assets.create(q, { category: 'character', name: '乙' }));
});
