// 屏幕字没绑 UI 母版（总导 12-04：测试项目第2章镜23 短信乱码）：存分镜报缺口并进缺图单；出片前预检报出、退回站位。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-uimaster-'));
writeTempIcConfig(tmp);

let SG; let BP;
before(async () => { SG = await import('../lib/agent/stage-guards.js'); BP = await import('../lib/agent/blocking-precheck.js'); });

const assets = [{ id: 'ph', name: '江澈的手机' }, { id: 'ui1', name: '系统·光幕A版' }, { id: 'pay', name: '手机付款成功页·UI 母版' }];
const s23 = { id: 'x23', idx: 23, visual: '插入手机短信（手机界面母版）：【您尾号8999的银行卡收到转账，转账金额：779000】【必见：到账 七十七万九千】。插入银行App余额页（母版）：779180。江澈盯着屏幕。', prop_ids: ['ph'] };

test('写了母版却只绑手机本体：两张母版都报缺；绑了 UI 母版的不报；已有同名母版只提示改绑', () => {
  const g = SG.uiMasterGaps([s23], assets);
  assert.equal(g.length, 1);
  assert.deepEqual(g[0].wants.map((w) => w.name), ['手机短信', '银行App余额页']);
  assert.match(g[0].wants[0].text, /779000/);
  assert.deepEqual(SG.uiMasterGaps([{ ...s23, costume_ids: ['ui1'] }], assets), []);
  const g2 = SG.uiMasterGaps([{ id: 'x3', idx: 3, visual: '插入手机付款成功页：398.00，屏幕数字按UI母版。', prop_ids: ['ph'] }], assets);
  assert.equal(g2[0].wants[0].existing, '手机付款成功页·UI 母版');
  assert.match(SG.uiMasterNotes(g2)[0], /已有「手机付款成功页·UI 母版」，绑上/);
  // 不涉及屏幕、不写母版的镜不报
  assert.deepEqual(SG.uiMasterGaps([{ id: 'x1', idx: 1, visual: '江澈推门进店。【必见：五缘金店】' }], assets), []);
});

test('出片前预检：屏幕字没绑母版报进 open（退回站位）', () => {
  const r = BP.precheckShot('p-none', { ...s23, chapter: '第2章' }, 'x', [], { listAssets: () => assets });
  assert.ok(r.open.some((o) => /屏幕字没绑 UI 母版.*手机·屏幕·短信·779000\/8999·正视UI母版.*退回站位/.test(o)));
});

test('母版名字更长也认得出（站位 12-04 入库名「江澈的手机·屏幕·银行到账短信·正视UI母版」）', () => {
  const long = [{ id: 'ph', name: '江澈的手机' }, { id: 'b7', name: '江澈的手机·屏幕·银行到账短信·正视UI母版' }, { id: '40', name: '江澈的手机·屏幕·银行App余额·正视UI母版' }];
  const g = SG.uiMasterGaps([s23], long);
  assert.deepEqual(g[0].wants.map((w) => w.existing), ['江澈的手机·屏幕·银行到账短信·正视UI母版', '江澈的手机·屏幕·银行App余额·正视UI母版']);
});

test('三张手机母版互相不会认错：只共用「手机」等少数字的不算同一张（总导 12-04）', () => {
  const three = [{ id: 'b7', name: '江澈的手机·屏幕·银行到账短信·正视UI母版' }, { id: '40', name: '江澈的手机·屏幕·银行App余额·正视UI母版' }, { id: '3d', name: '江澈的手机·屏幕·付款成功·正视UI母版' }];
  const pick = (visual) => SG.uiMasterGaps([{ id: 'z', idx: 1, visual }], three)[0].wants.map((w) => w.existing || '');
  assert.deepEqual(pick('插入手机短信（手机界面母版）：【到账】'), ['江澈的手机·屏幕·银行到账短信·正视UI母版']);
  assert.deepEqual(pick('插入银行App余额页（母版）：779180'), ['江澈的手机·屏幕·银行App余额·正视UI母版']);
  assert.deepEqual(pick('插入手机付款成功页：398.00，屏幕数字按UI母版。'), ['江澈的手机·屏幕·付款成功·正视UI母版']);
  // 每张只对得上它自己：拿另外两张单独比，都认不上
  for (const [v, own] of [['插入手机短信（手机界面母版）：x', 'b7'], ['插入银行App余额页（母版）：x', '40'], ['插入手机付款成功页：398.00，按UI母版。', '3d']]) {
    const others = three.filter((a) => a.id !== own);
    assert.deepEqual(SG.uiMasterGaps([{ id: 'z', idx: 1, visual: v }], others)[0].wants.map((w) => w.existing || ''), [''], v);
  }
  // 只提示，不自动绑：返回的是提示文字，镜头绑定不变
  const shot = { id: 'z', idx: 1, visual: '插入手机短信（手机界面母版）：x', prop_ids: [] };
  SG.uiMasterNotes(SG.uiMasterGaps([shot], three));
  assert.deepEqual(shot.prop_ids, []);
});
