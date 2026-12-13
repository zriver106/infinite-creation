// 12-13 总导：_MV 的 B/C 连退三轮都是 A 的机位（A 当了图生图输入、B 机位没定义、审图要单格交 2×2）；韩子骁右脸 r3 还是腮红色块
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { mvNoteGaps } = await import('../lib/core/mv-note.js');
const { buildDispatchText, faceStateLine } = await import('../lib/core/asset-image-work.js');
const { cellCameraUnknown } = await import('../lib/agent/asset-image.js');
const { buildReviewAgentPrompt } = await import('../lib/agent/asset-image-review-mcp.js');
test('说明只写了 A 的机位：报缺 B、C 格机位', () => {
  const g = mvNoteGaps('布局表……出入口……站位……前院：机位在 G1 门内，朝东北拍。');
  assert.ok(g.includes('B 格机位') && g.includes('C 格机位'), g.join(','));
  assert.deepEqual(mvNoteGaps('布局表 出入口 站位 机位：A 在南侧主过道朝北；B 在北窗前、小过道北端朝南；C 在西墙边、第 1、2 排之间朝东。'), []);
});
test('本格机位推不出就认得出', () => {
  assert.equal(cellCameraUnknown({ camera: 'unknown：说明只定义了 A 格主视角' }), true);
  assert.equal(cellCameraUnknown({ camera: 'C 侧面机位：西墙挂衣墙前，坐标 (1.0, 9.0)，面朝东' }), false);
});
test('B/C 派单写明重新构图、单幅；脸部状态只画形状', () => {
  const t = buildDispatchText({ name: '学生街·品牌服装店_MV', kind: 'scene' }, { step: 'C', round: 1 });
  assert.match(t, /重新构图，不是在 A 上改/); assert.match(t, /一张单幅图/);
  assert.match(faceStateLine({ name: '韩子骁·同学聚会装（右脸微肿）' }, true), /同一种自然肤色/);   // 12-13 改正面写法（总规则：只写看得见的）
  assert.equal(faceStateLine({ name: '韩子骁·同学聚会装' }, true), '');
});
test('审图：单格不要求 2×2；脸部状态不要求泛红', () => {
  const p = buildReviewAgentPrompt({ project: { name: 'x' }, cp: { name: 'n', step: 'B' } });
  assert.match(p, /不因为不是 2×2 或缺别的格退回/); assert.match(p, /不要在退回意见里要求「淡红」/);
});
test('画不了的行不派：占位描述、没写屏幕字的 UI 母版；本机合成的不拦（12-13）', async () => {
  const { drawBlocker, exposedBodyLine } = await import('../lib/core/asset-image-work.js');
  assert.match(drawBlocker({ name: '许曼宁的手机', kind: 'prop' }, '按剧本和原著写外观（款式、颜色、大小）'), /占位句/);
  assert.match(drawBlocker({ name: '顾闻山的手机·屏幕·第11镜内容·正视UI母版' }, '手机正视，聊天页'), /屏幕字/);
  assert.equal(drawBlocker({ name: '顾闻山的手机·屏幕·到账·正视UI母版' }, '屏幕字：到账 1,000,000.00元'), '');
  assert.equal(drawBlocker({ name: '江澈的手机·屏幕·星期六·正视UI母版' }, '屏幕字插入镜的 UI 母版（系统本机合成，手机通知版式）'), '');
  assert.match(exposedBodyLine({ name: '江澈·赤膊围白浴巾·冲洗干净' }, true), /看不出腹肌分块/);
});
test('审图：带人场景图人数差三成以内不退；A 格单幅不要求 2×2', async () => {
  const p = buildReviewAgentPrompt({ project: { name: 'x' }, cp: { name: 'n', step: 'A' } });
  assert.match(p, /差三成以内不退/); assert.match(p, /3c0\. 单格审交回的就是这一格（A 格）/);
});
test('多处地点的说明：用分区说明；推算提示写明只取这一处', async () => {
  const { areaNoteKey, cellSpecPrompt } = await import('../lib/agent/asset-cell-spec.js');
  assert.equal(areaNoteKey(['L18', 'L18·一楼客厅'], 'L18', { name: '龙津小区1301号别墅·一楼客厅·家具覆膜·白天_MV' }), 'L18·一楼客厅');
  assert.equal(areaNoteKey(['L18', 'L18·一楼客厅'], 'L18', { name: '龙津小区1301号别墅·一楼厨房餐厅·上午_MV' }), 'L18');
  assert.match(cellSpecPrompt({ name: '龙津小区1301号别墅·一楼厨房餐厅·上午_MV', requirement: '' }, 'A', 'x', null), /本张是「一楼厨房餐厅·上午」/);
});
