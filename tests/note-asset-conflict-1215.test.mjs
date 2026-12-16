import test from 'node:test';
import assert from 'node:assert/strict';
import { noteAssetConflicts, colorGarmentPairs } from '../lib/core/note-asset-conflict.js';

const guard = { id: 'g1', name: '大厦保安甲', category: 'character', description: '人物设定板：四十岁左右男；物业保安夏季制服：灰色短袖制服衬衫（肩章、两个带盖胸袋）、深灰色长裤、黑色皮鞋，左臂红底黄字「保安」臂章，戴灰色鸭舌帽（不是大檐帽）。不能像民警：不穿浅蓝或藏青、黑色制服，不戴大檐帽。' };
const jc = { id: 'c1', name: '江澈·第一天9块9T恤装', category: 'costume', description: '灰蓝色短袖圆领纯色T恤；深灰色直筒休闲长裤；旧的米白色系带低帮鞋。' };
const fem = { id: 'f1', name: '女同事', category: 'character', description: '浅薄荷绿长袖衬衫、黑色齐下巴短发。' };
const NAMES = ['大厦保安甲', '江澈', '女同事', '男同事'];

test('意见要求的颜色正是资产写了不穿的、或和资产这件的颜色对不上：冲突（12-15 第 3 章第 29 镜）', () => {
  const c = noteAssetConflicts('①三名保安照「大厦保安甲/乙/丙」参考图：黑色短袖保安衬衫、黑长裤，只有保安甲戴帽。', [guard], NAMES);
  assert.equal(c.length, 2);
  assert.match(c[0].why, /不穿/);
  assert.match(c[1].why, /灰/);
});

test('照资产写的、否定句、描述成片现象的句子都不算冲突', () => {
  assert.deepEqual(noteAssetConflicts('三名保安照「大厦保安甲」人物图：灰色短袖制服衬衫、深灰色长裤，不穿黑色或浅蓝制服。', [guard], NAMES), []);
  assert.deepEqual(noteAssetConflicts('现象：远景里的江澈穿成了黑短裤。', [jc], NAMES), []);
  assert.deepEqual(noteAssetConflicts('Q版小江澈穿白T恤；Q版的衣服颜色要和真人一致（灰T恤）。', [jc], NAMES), []);
});

test('颜色归给紧跟的人名，归到没绑的人不比', () => {
  // 「绿衬衫女同事」归女同事，不归前面的江澈；「灰格子衬衫眼镜男同事」归男同事（本镜没绑）
  assert.deepEqual(noteAssetConflicts('改法：江澈居中，画面左是紧挨他的绿衬衫女同事，画面右是隔小过道的灰格子衬衫眼镜男同事。', [jc, fem], NAMES), []);
  assert.equal(noteAssetConflicts('改法：画面左是紧挨他的红衬衫女同事。', [jc, fem], NAMES).length, 1);
});

test('颜色衣物对：否定和现象标记', () => {
  const p = colorGarmentPairs('不穿黑色制服，却穿成了白衬衫，要灰色长裤');
  assert.deepEqual(p.map((x) => [x.fam, x.neg, x.defect]), [['上衣', true, false], ['上衣', false, true], ['裤', false, false]]);
});
