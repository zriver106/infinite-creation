import test from 'node:test';
import assert from 'node:assert/strict';
import { kindOf, uiMasterFit } from '../lib/core/ui-master-fit.js';
import { mustSeeNarrationOf } from '../lib/core/ui-master-compose.js';

test('版式：纸面落 paper、价目牌落 sign；「屏幕字插入镜」这个标签不算屏幕；带「多」的转场字是字卡', () => {
  assert.equal(kindOf({ visual: '插入：乙方签字：江澈。合同签字页上的签名。' }, [], '乙方签字：江澈'), 'paper');
  assert.equal(kindOf({ visual: '插入：399元/位。屏幕字插入镜：餐厅门口价目牌一闪。' }, [], '399元/位'), 'sign');   // 12-12 总导：价目牌改走招牌版式
  assert.equal(kindOf({ visual: '插入：转账成功。手机屏幕插入：合同款转账结果页。' }, [], '转账成功'), 'app');
  assert.equal(kindOf({ visual: '插入：40多分钟后。直接切。' }, [], '40多分钟后'), 'title');
});

test('必见是资产名 → 当叙述报出', () => {
  assert.ok(mustSeeNarrationOf('江澈的手机·屏幕·取书备忘·新加一行'));
  assert.equal(mustSeeNarrationOf('余额 4,736,218.50元'), '');
});

test('插入镜不复用出图模型画的母版；系统合成的照常', () => {
  const shot = { visual: '插入：16:00。' };
  const drawn = { name: '手机·屏幕·16:00·正视UI母版', image_path: 'assets/props/x.png', description: '屏幕字：16:00', params: {} };
  assert.ok(uiMasterFit(shot, drawn, { mustText: '16:00', insert: true }).why.some((w) => /出图模型画的母版/.test(w)));
  const auto = { ...drawn, params: { ui_master: { auto: true, display: { lines: ['16:00'] } } } };
  assert.ok(!uiMasterFit(shot, auto, { mustText: '16:00', insert: true }).why.some((w) => /出图模型画的母版/.test(w)));
});

test('必见只由几条「」组成：一条一行、引号不上屏；「」外有字照原样', async () => {
  const { linesOf } = await import('../lib/core/ui-master-fit.js');
  const { autoMasterName } = await import('../lib/core/ui-master-compose.js');
  assert.deepEqual(linesOf('「扣款成功」「-550,000.00」'), ['扣款成功', '-550,000.00']);
  assert.deepEqual(linesOf('程晓棠 邀请你加入了群聊「同学聚会」'), ['程晓棠', '邀请你加入了群聊「同学聚会」']);
  assert.equal(autoMasterName({ kind: 'app', text: '「扣款成功」「-550,000.00」', owner: '江澈的手机' }), '江澈的手机·屏幕·扣款成功-550,000.00·正视UI母版');
});

test('合成代码版本：旧版本合成又被退回的，新版本照同版式重合成；同版本退回的仍挡', async () => {
  const { rejectedFor, COMPOSE_VER } = await import('../lib/core/ui-master-compose.js');
  const mk = (v) => ({ id: 'a' + v, status: 'archived', params: { ui_master: { auto: true, v, kind: 'app', text: '「扣款成功」', rejected: { reason: 'x', at: v } } } });
  const r = rejectedFor([mk(2), mk(COMPOSE_VER)], '「扣款成功」');
  assert.deepEqual(r.map((x) => x.ver).sort(), [2, COMPOSE_VER].sort());
  assert.ok(COMPOSE_VER >= 3);
});
