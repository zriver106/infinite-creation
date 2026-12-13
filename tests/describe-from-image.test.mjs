// 总导 12-12：已有审过的图、描述是模板句或和图不符的，看图按图写描述（缺图单和资产描述一起）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-desc-'));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('describeFromImage：模板句有图的按图重写；点名的描述对得上不改、对不上才改；没图的不碰', async () => {
  const core = await import('../lib/core/index.js');
  const G = await import('../lib/core/asset-gaps.js');
  const D = await import('../lib/agent/describe-from-image.js');
  const p = core.Projects.create({ name: '按图写描述', auto_script: false });
  const put = (name, desc, img) => {
    const a = core.Assets.create(p.id, { name, category: 'prop', status: 'pending', description: desc });
    if (img) { const rel = 'assets/props/' + a.id + '.png'; const abs = path.join(core.projectDir(p.id), rel); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, PNG); core.Assets.update(a.id, { image_path: rel, status: 'done' }); }
    return a;
  };
  const t = (n) => '道具「' + n + '」：按剧本和原著写外观（款式、颜色、大小），手里拿着时用。';
  const tang = put('唐知夏的手机', t('唐知夏的手机'), true);
  const ok = put('江澈的钱包', '道具「江澈的钱包」：黑色皮质对折钱包。', true);
  const noimg = put('许曼宁的手机', t('许曼宁的手机'), false);
  G.mergeGapList(p.id, { items: [{ kind: 'prop', name: '唐知夏的手机', requirement: t('唐知夏的手机'), asset_id: tang.id }] }, { job_id: 't' });
  assert.deepEqual(D.templateWithImage(p.id).map((a) => a.name), ['唐知夏的手机']);
  const seen = [];
  const M = await import('../lib/agent/asset-image-review-mcp.js');
  // 假 Agent：照真流程走 MCP 工具——看图、交 submit_description
  const runAgent = async ({ projectId, jobId }) => {
    const ctx = { projectId, jobId };
    const cp = M.reviewCtxOf(jobId); seen.push(cp);
    assert.match(M.buildReviewAgentPrompt({ project: { name: 'x' }, cp }), /按图写描述/);
    await assert.rejects(M.runReviewExtraTool(ctx, 'submit_review', { verdict: 'pass', checks: {} }), /submit_description/);
    const isTang = cp.name === '唐知夏的手机';
    await M.runReviewExtraTool(ctx, 'submit_description', isTang
      ? { match: false, description: '道具「唐知夏的手机」：深蓝色直板智能手机，手掌大小，黑屏，白色底边；手里拿着时用。' }
      : { match: true, description: '道具「江澈的钱包」：黑色皮质对折钱包，手掌大小。' });
  };
  const r = await D.describeFromImage(p.id, {}, {}, { runAgent });
  assert.equal(r.length, 1); assert.equal(r[0].changed, true);
  assert.match(core.Assets.get(tang.id).description, /深蓝色/);
  assert.match(G.getGapList(p.id).items.find((x) => x.asset_id === tang.id).requirement, /深蓝色/);
  assert.ok(seen[0].file.endsWith('.png') && seen[0].describe, '派给 Agent 的是定稿图');
  const r2 = await D.describeFromImage(p.id, {}, { asset_ids: [ok.id, noimg.id] }, { runAgent });
  assert.deepEqual(r2.map((x) => [x.name, x.changed]), [['江澈的钱包', false]], '对得上不改；没图的不碰');
});
