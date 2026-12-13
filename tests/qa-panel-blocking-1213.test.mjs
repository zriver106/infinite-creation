// 12-13 第1章光幕验证：光幕由导出时后期叠加，站位验收不因画里没光幕判不过；「画里一人」按露脸人数判
import test from 'node:test';
import assert from 'node:assert/strict';
const { qaPrompt } = await import('../lib/agent/clip-qa.js');

test('站位验收说明：光幕后期叠加不算缺，画里一人只看露脸', () => {
  const t = qaPrompt({ visual: '江澈看身旁光幕', subShots: '0-3s：中近景，工位旁，画里一人和身旁光幕' });
  assert.match(t, /不因缺光幕判站位不过/);
  assert.match(t, /只有这一个人露脸/);
  assert.match(t, /背景无人/);
});
