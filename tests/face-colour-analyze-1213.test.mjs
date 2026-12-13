// 总导 12-13：根子在资产描述写了「微微泛红」，资产分析要按 J-015 第 5 条把这类描述改写掉
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-facecol-'));
const core = await import('../lib/core/index.js');
const G = await import('../lib/core/asset-gaps.js');
const M = await import('../lib/agent/asset-analyze-mcp.js');

test('伤肿写了颜色词的缺图单行和资产描述，列进资产分析的改写清单', () => {
  const p = core.Projects.create({ name: 'fc', auto_script: false });
  G.mergeGapList(p.id, { items: [
    { kind: 'costume', name: '甲·聚会装（右脸微肿）', requirement: '右脸颊略鼓、微微泛红，不青紫。', need_image: true },
    { kind: 'costume', name: '乙·聚会装', requirement: '红色连衣裙。', need_image: true },
  ] });
  core.Assets.create(p.id, { category: 'character', name: '丙', description: '左脸红肿，嘴角破皮' });
  const got = M.faceColourItems(p.id).map((x) => x.name);
  assert.deepEqual(got.sort(), ['丙', '甲·聚会装（右脸微肿）'].sort());
  const prompt = M.buildAssetAnalyzeAgentPrompt({ project: core.Projects.get(p.id), range: null, requirement: '' });
  assert.match(prompt, /按现行规则改写.*甲·聚会装（右脸微肿）/);
  assert.ok(!/乙·聚会装/.test(prompt.split('【按现行规则改写】')[1].split('\n')[0]));
});
