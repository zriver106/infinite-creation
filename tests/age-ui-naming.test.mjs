// 变年轻的变体主图只当长相参考；UI 母版按「谁的手机·屏幕·内容·正视UI母版」起名（站位 12-05）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { youngerVariant, promptRequest } from '../lib/core/h3-thread.js';
import { uiMasterName, uiMasterGaps } from '../lib/agent/stage-guards.js';

test('youngerVariant：年轻时、比现在年轻才算；大学装、普通服装不算', () => {
  assert.equal(youngerVariant({ kind: 'costume', name: '江澈父亲·年轻时（回忆）' }), true);
  assert.equal(youngerVariant({ kind: 'costume', name: '父亲·回忆', requirement: '四十岁左右、比现在年轻约十五年' }), true);
  assert.equal(youngerVariant({ kind: 'costume', name: '许曼宁·大学装' }), false);
  assert.equal(youngerVariant({ kind: 'scene', name: '童年老家' }), false);
  assert.match(promptRequest('x', { kind: 'character', images: 2, refOnly: true }), /空白画布.*只取脸型和五官/);
  assert.doesNotMatch(promptRequest('x', { kind: 'character', images: 1 }), /空白画布/);
});

test('UI 母版名：谁的手机·屏幕·内容', () => {
  assert.equal(uiMasterName({ owner: '韩子骁', name: '第29镜屏幕', must: ['还没定'], idx: 29, text: '手机' }), '韩子骁的手机·屏幕·还没定·正视UI母版');
  assert.equal(uiMasterName({ owner: '江澈', name: '手机短信', idx: 3, text: '插入手机短信' }), '江澈的手机·屏幕·短信·正视UI母版');
  assert.equal(uiMasterName({ name: '第5镜屏幕', idx: 5 }), '手机·屏幕·第5镜内容·正视UI母版');
  const g = uiMasterGaps([{ id: 's', idx: 29, visual: '韩子骁低头看手机【必见：爸：到哪了】', character_ids: ['c1'] }], [{ id: 'c1', category: 'character', name: '韩子骁' }]);
  assert.equal(g[0].wants[0].full, '韩子骁的手机·屏幕·爸到哪了·正视UI母版');
});

test('J-004 一地多套：机位场景图、多视角总图、作废的不算', async () => {
  const { notLocationSet } = await import('../lib/agent/binding-check.js');
  assert.equal(notLocationSet({ name: 'L01·第2章第3镜机位场景图', source: 'scene_mv' }), true);
  assert.equal(notLocationSet({ name: '奥迪4S店展厅＋门外前场·多视角总图' }), true);
  assert.equal(notLocationSet({ name: '〔作废〕江澈公司办公室·旧' }), true);
  assert.equal(notLocationSet({ name: '江澈公司办公室·上班满员', source: 'h3' }), false);
});
