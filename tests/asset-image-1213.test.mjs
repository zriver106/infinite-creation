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
  assert.match(faceStateLine({ name: '韩子骁·同学聚会装（右脸微肿）' }, true), /不加红色/);
  assert.equal(faceStateLine({ name: '韩子骁·同学聚会装' }, true), '');
});
test('审图：单格不要求 2×2；脸部状态不要求泛红', () => {
  const p = buildReviewAgentPrompt({ project: { name: 'x' }, cp: { name: 'n', step: 'B' } });
  assert.match(p, /不因为不是 2×2 退回/); assert.match(p, /不要在退回意见里要求「淡红」/);
});
