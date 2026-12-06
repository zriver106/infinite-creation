// 待出片积压（总导 12-05：GPU 空两小时，没人知道卡在哪）：逐镜原因、按原因分组；排片器跳过原因能记能读
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-backlog-'));
writeTempIcConfig(tmp);
let core, B;
before(async () => { core = await import('../lib/core/index.js'); B = await import('../lib/core/render-backlog.js'); });

test('积压：缺图、等上一镜、排片器跳过、没人提交各归一类', () => {
  const p = core.Projects.create({ name: '积压', auto_script: false });
  const ok = core.Assets.create(p.id, { category: 'scene', name: '店' }); core.Assets.update(ok.id, { image_path: 'a.png', status: 'done' });
  const no = core.Assets.create(p.id, { category: 'prop', name: '金砖', status: 'pending' });
  const mk = (idx, extra = {}) => core.Shots.create(p.id, { chapter: '第1章', idx, visual: 'v', dialogue: '', video_prompt: 'p', scene_ids: [ok.id], ...extra });
  const s1 = mk(1); const s2 = mk(2); const s3 = mk(3, { prop_ids: [no.id] }); const s4 = mk(4);
  core.Shots.setCutIn(s2.id, { state: 'head', reason: '同场' });
  B.recordRenderSkip(p.id, { shot_id: s4.id, reason: '本镜机位图未验收', by: '跟进2' });
  const r = B.renderBacklog(p.id);
  const of = (s) => r.items.find((x) => x.shot_id === s.id).reason;
  assert.equal(of(s1), '可以出，但没人提交');
  assert.equal(of(s2), '在等上一镜出片（衔接首帧）');
  assert.equal(of(s3), '绑定的资产还没图');
  assert.match(of(s4), /排片器跳过：本镜机位图未验收/);
  assert.equal(r.total, 4);
  assert.throws(() => B.recordRenderSkip(p.id, { shot_id: s1.id }), /reason/);
});
