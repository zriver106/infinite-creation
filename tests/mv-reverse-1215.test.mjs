// _MV 的 B 格没写机位时默认 A 的反打，写实镜头身后看得到的东西、列出画外不出现的主体（总导 12-15 门前广场 B 格 3 轮朝北）
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('B 格推算提示默认反打、要写画外主体；资产描述进提示', async () => {
  const { cellSpecPrompt, renderCellSpec } = await import('../lib/agent/asset-cell-spec.js');
  const row = { name: 'L03_MV·中海大厦门口·门前广场·多视角定义图', requirement: '空场' };
  const pB = cellSpecPrompt(row, 'B', '布局表…', null, '【机位】B 站在台阶上朝南拍');
  assert.match(pB, /反打/); assert.match(pB, /not_in_frame/); assert.match(pB, /B 站在台阶上朝南拍/);
  const pA = cellSpecPrompt(row, 'A', '布局表…', null, '');
  assert.doesNotMatch(pA, /B 格是 A 格的反打/);
  const t = renderCellSpec('B', { camera: '台阶上朝南', left_side: '公交候车亭', right_side: '行道树', far_end: '马路和对面街景', not_in_frame: '大厦正立面、旋转门、台阶' });
  assert.match(t, /画面里不出现（在镜头身后、画外）：大厦正立面/);
  assert.doesNotMatch(renderCellSpec('B', { camera: 'x', not_in_frame: 'unknown' }), /画面里不出现/);
});
