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

test('屏幕朝向：身后略高机位、来电亮屏不算错（12-13 1-19、1-27 误判；禁双人过肩）', () => {
  const t = qaPrompt({ visual: '江澈下单', subShots: '5-7s：从江澈身后略高处拍，屏幕朝他', screenHidden: true });
  assert.match(t, /屏幕朝向（screen）/); assert.match(t, /身后略高处/); assert.match(t, /来电/);
});

test('硬伤：前排椅背挡住不算空座、左舵按机位判镜像（12-13 对账补落点）', () => {
  const t = qaPrompt({ visual: '车里，江澈开车', space: 'x' });
  assert.match(t, /前排两座之间朝后拍/); assert.match(t, /FX-014 第 8 条/); assert.match(t, /后座朝前拍在画左/);
});
