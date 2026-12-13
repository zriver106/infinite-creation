// 总导 12-13：24-12、15、16 江澈带泥膜换了脸，验收拿状态图上的泥脸认人、判了同一人。
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { faceAlteringCostume, qaPrompt } = await import('../lib/agent/clip-qa.js');
test('泥膜、浓妆、面具类状态图认作改脸；普通衣服、灰褐色衣服不算', () => {
  assert.equal(faceAlteringCostume({ name: '江澈·洗筋排灰褐污垢', description: '状态设定板…' }), true);
  assert.equal(faceAlteringCostume({ name: '某人·舞台浓妆', description: '' }), true);
  assert.equal(faceAlteringCostume({ name: '韩子骁·灰褐夹克', description: '服装设定板' }), false);
  assert.equal(faceAlteringCostume({ name: '工人·水泥工装', description: '' }), false);
});
test('认人提示：服装图的脸不作依据；改脸状态比骨相、不因遮挡放过', () => {
  const p = qaPrompt({ frameTimes: [0.3, 2.3, 4.3], faceImages: 1, faceNames: ['江澈'], faceAltered: ['江澈·洗筋排灰褐污垢'], costumes: ['x'], costumeImages: 1 });
  assert.match(p, /不拿它上面的脸认人/);
  assert.match(p, /比骨相/);
});
test('同一套制服（服装名后半相同）不算撞衫：认出组并写进重复检查', async () => {
  const { uniformGroups } = await import('../lib/agent/clip-qa.js');
  const A = { a: { name: '罗倩·销售工装', parent_id: 'p1' }, b: { name: '夏宁·销售工装', parent_id: 'p2' }, c: { name: '江澈·第二天', parent_id: 'p3' }, p1: { name: '罗倩' }, p2: { name: '夏宁' }, p3: { name: '江澈' } };
  const g = uniformGroups({ costume_ids: ['a', 'b', 'c'] }, (id) => A[id]);
  assert.deepEqual(g, [{ label: '销售工装', names: ['罗倩', '夏宁'] }]);
  const p = qaPrompt({ frameTimes: [0.3, 2.3, 4.3], cast: ['罗倩', '夏宁'], uniforms: g });
  assert.match(p, /同一套「销售工装」/);
});
test('同一天的便装（同学聚会装）不算制服', async () => {
  const { uniformGroups } = await import('../lib/agent/clip-qa.js');
  const A = { a: { name: '何启航·同学聚会装', parent_id: 'p1' }, b: { name: '许曼宁·同学聚会装', parent_id: 'p2' }, p1: { name: '何启航' }, p2: { name: '许曼宁' } };
  assert.deepEqual(uniformGroups({ costume_ids: ['a', 'b'] }, (id) => A[id]), []);
});
test('审片意见写的是改法：验收按「做到没有」看，不当旧问题（12-13 7-19）', async () => {
  const { reviewNoteIsFix } = await import('../lib/agent/clip-qa.js');
  assert.equal(reviewNoteIsFix('开头直接切到江澈中景，不承接上一镜邵廷岳的近景'), true);
  assert.equal(reviewNoteIsFix('（0:06–0:08）江澈桌上键盘左右各放一部黑色手机'), false);
  const p = qaPrompt({ frameTimes: [0.3, 2.3], review: ['开头直接切到江澈中景，不承接上一镜邵廷岳的近景'] });
  assert.match(p, /【改法】开头直接切到/);
  assert.match(p, /做到了就是解决了/);
});
test('验收看分时段机位：「画里一人」那段别人不在画里不算缺人（12-13 2-23）', () => {
  const p = qaPrompt({ frameTimes: [0.3, 2.3], visual: '开场状态：江澈坐在客人椅上端纸杯', subShots: '0-3s 柜台客人一侧朝老板，画里一人' });
  assert.match(p, /分时段机位（谁在画里以这里为准）：0-3s 柜台客人一侧朝老板，画里一人/);
  assert.doesNotMatch(qaPrompt({ frameTimes: [0.3, 2.3] }), /分时段机位/);
});
