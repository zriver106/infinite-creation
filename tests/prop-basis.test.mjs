// 12-12 跟进2：自动建的道具槽描述要有原著依据；没有依据就写明，审图不再要不存在的依据。
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('propBasis：只取写到这件东西外观、且关物主的句子；propRequirement 有依据照抄、没依据写明', async () => {
  const P = await import('../lib/core/prop-autoslot.js');
  const novel = '唐知夏掏出她那部粉色壳的旧手机。江澈的手机响了。她把手机放进包里。';
  const b = P.propBasis('手机', '唐知夏', [novel]);
  assert.deepEqual(b, ['唐知夏掏出她那部粉色壳的旧手机']);
  assert.deepEqual(P.propBasis('手机', '顾闻山', [novel]), []);
  assert.match(P.propRequirement({ name: '唐知夏的手机', owner: '唐知夏', noun: '手机' }, b), /外观照原著.*粉色壳/);
  const none = P.propRequirement({ name: '顾闻山的手机', owner: '顾闻山', noun: '手机' }, [], '五十岁的老板');
  assert.match(none, /原著和剧本没写，按顾闻山（五十岁的老板）的身份默认）：黑色直板智能手机/);
  assert.equal(P.isTemplateReq(none), false, '生成的描述不再是模板句');
  assert.equal(P.isTemplateReq('道具「x」：按剧本和原著写外观（款式、颜色、大小）'), true);
});

test('propBasis 不误抓：涨红、发白、小青龙、白色奥迪、道具清单行都不算手机外观', async () => {
  const P = await import('../lib/core/prop-autoslot.js');
  const t = ['道具：小青龙、唐知夏的手机', '赵景程的脸一下涨红，看看邻桌那部手机', '江澈攥手机的指节发白', '道具：顾闻山的手机、白色奥迪A6', '唐知夏的手机壳是蓝色的'];
  assert.deepEqual(P.propBasis('手机', '唐知夏', t), ['唐知夏的手机壳是蓝色的']);
  assert.deepEqual(P.propBasis('手机', '江澈', t), []);
});

test('fillPropTemplates：模板句、没定稿图的道具行补成实际外观（缺图单和资产描述一起）；已有定稿图的不动', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-propfill-'));
  const core = await import('../lib/core/index.js');
  const G = await import('../lib/core/asset-gaps.js');
  const P = await import('../lib/core/prop-autoslot.js');
  const p = core.Projects.create({ name: '补道具描述', auto_script: false });
  core.Chapters.create(p.id, { title: '第9章', script: 'x', novel: '顾闻山掏出手机。' });
  core.Assets.create(p.id, { name: '顾闻山', category: 'character', status: 'done', description: '五十岁的老板，秃顶。' });
  const t = '道具「顾闻山的手机」：按剧本和原著写外观（款式、颜色、大小），顾闻山手里拿着时用。';
  const a = core.Assets.create(p.id, { name: '顾闻山的手机', category: 'prop', status: 'pending', description: t });
  const b = core.Assets.create(p.id, { name: '唐知夏的手机', category: 'prop', status: 'done', description: t.replace(/顾闻山/g, '唐知夏') });
  core.Assets.update(b.id, { image_path: 'x.png', status: 'done' });
  G.mergeGapList(p.id, { items: [{ kind: 'prop', name: '顾闻山的手机', requirement: t, asset_id: a.id }, { kind: 'prop', name: '唐知夏的手机', requirement: t.replace(/顾闻山/g, '唐知夏'), asset_id: b.id }] }, { job_id: 't' });
  assert.deepEqual(P.fillPropTemplates(p.id), ['顾闻山的手机']);
  const row = G.getGapList(p.id).items.find((x) => x.name === '顾闻山的手机');
  assert.match(row.requirement, /五十岁的老板.*黑色直板智能手机/); assert.equal(row.asset_id, a.id);
  assert.match(core.Assets.get(a.id).description, /黑色直板智能手机/);
  assert.equal(core.Assets.get(b.id).description, t.replace(/顾闻山/g, '唐知夏'), '已有定稿图的不动');
});
