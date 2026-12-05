// J-015：三十岁以下人物描述缺可见年轻特征 → 只提示（站位 12-05）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { youngLack } from '../lib/agent/asset-analyze.js';

test('二十多岁没写年轻特征的列出来；写了的、三十岁以上的不列', () => {
  const A = (name, description) => ({ category: 'character', name, description });
  assert.deepEqual(youngLack([A('甲', '二十六七岁男，中等个子结实；圆脸；短寸头'), A('乙', '二十六七岁男，结实但腰腹平坦、不发福，皮肤紧致'), A('丙', '五十岁'), A('丁', '三十二岁'), A('戊', '25岁女')]), ['甲', '戊']);
});
