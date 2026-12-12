// 审片意见进 IC（12-12）：存档、整表导入、出片顺序带承接镜、验收硬项、验收提示带审片现象。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-review-'));
let RN; let RF; let QA;
before(async () => {
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
  process.env.IC_DATA_DIR = path.join(tmp, 'data');
  process.env.IC_CONFIG = cfgPath;
  RN = await import('../lib/core/review-notes.js');
  RF = await import('../lib/agent/review-fix.js');
  QA = await import('../lib/agent/clip-qa.js');
});

const shots = [
  { id: 's1', chapter: '第13章', idx: 1, status: 'done' },
  { id: 's2', chapter: '第13章', idx: 2, status: 'done', cut_in: JSON.stringify({ state: 'head', reason: '同一场连续' }), visual: '同一镜头继续。' },
  { id: 's3', chapter: '第13章', idx: 3, status: 'done', cut_in: JSON.stringify({ state: 'none', reason: '换场' }) },
  { id: 's4', chapter: '第13章', idx: 4, status: 'done', cut_in: JSON.stringify({ state: 'head', reason: '同一分镜内连续（系统装段）' }), visual: '直接切。某人说话。' },
  { id: 'old', chapter: '第13章', idx: 9, status: 'obsolete' },
];

test('镜号列拆分：区间、顿号、尾/头', () => {
  assert.deepEqual(RN.shotIdxList('23–24'), [23, 24]);
  assert.deepEqual(RN.shotIdxList('16、17、21'), [16, 17, 21]);
  assert.deepEqual(RN.shotIdxList('6 尾–7 头'), [6, 7]);
  assert.deepEqual(RN.shotIdxList('20/21 交界'), [20, 21]);
});

test('审片明细表导入：只取 A/B，时间码带进现象，依据列不进；同镜同现象不重复；找不到的镜报错', () => {
  const md = ['| # | 时间码 | 镜号 | 类别 | 级别 | 现象 | 依据 |', '|---|---|---|---|---|---|---|',
    '| 1 | 0:07–0:09 | 1 | 屏幕与字 | A | 群聊特写印上了舞台提示 | 联系表 01 |',
    '| 2 | 0:10 | 2 | 衔接 | C | 杯子换手 | 抽帧 |',
    '| 3 | 0:20 | 9 | 人物 | B | 作废镜上的问题 | x |'].join('\n');
  const items = RN.parseReviewTable(md, '第13章', { source: '12-11 审片' });
  assert.equal(items.length, 2);
  assert.equal(items[0].text, '（0:07–0:09）群聊特写印上了舞台提示');
  const r = RN.addReviewNotes('p1', items, shots);
  assert.equal(r.added.length, 1); assert.equal(r.errors.length, 1);
  assert.equal(RN.addReviewNotes('p1', items, shots).skipped.length, 1);
  const n = RN.listReviewNotes('p1', { chapter: 13 });
  assert.equal(n.length, 1); assert.equal(n[0].shot_id, 's1'); assert.equal(n[0].status, 'open');
  assert.deepEqual(RN.openReviewTextsOfShot('p1', 's1'), ['（0:07–0:09）群聊特写印上了舞台提示']);
  RN.updateReviewNote('p1', n[0].id, { status: 'selected' }, 'selected');
  assert.deepEqual(RN.openReviewTextsOfShot('p1', 's1'), []);
});

test('出片顺序：要改的镜＋同章衔接首帧承接它的后续镜；「直接切」开头的不算承接', () => {
  const o = RF.renderOrder(['s1', 's3'], shots);
  assert.deepEqual(o.map((x) => [x.shot.id, x.rewrite, x.after || '']), [['s1', true, ''], ['s2', false, 's1'], ['s3', true, '']]);
});

test('选用口径：全过选；只有站位/地标没过也选（记提醒）；审片现象、重复人、服装、人数没过不选', () => {
  assert.equal(RF.acceptQa({ verdict: 'pass', items: [] }).ok, true);
  const soft = RF.acceptQa({ verdict: 'fail', items: [{ key: 'blocking', ok: false }, { key: 'review', ok: true }], failed: ['站位：朝向'] });
  assert.equal(soft.ok, true); assert.deepEqual(soft.warn, ['站位：朝向']);
  assert.equal(RF.acceptQa({ verdict: 'fail', items: [{ key: 'review', ok: false }], failed: ['审片意见：还在'] }).ok, false);
  assert.equal(RF.acceptQa({ verdict: 'fail', items: [{ key: 'duplicates', ok: false }], failed: ['重复'] }).ok, false);
  assert.equal(RF.acceptQa(null).ok, false);
});

test('写稿要求只放现象原文，不写修法', () => {
  const r = RF.reviewRequirement(['两个江澈']);
  assert.match(r, /- 两个江澈/); assert.match(r, /自己定改法/); assert.match(r, /台词逐字不动/);
});

test('成片验收：本镜有没解决的审片现象就多核一项 review', () => {
  assert.ok(QA.qaKeysFor({ review: ['两个江澈'] }).includes('review'));
  assert.ok(!QA.qaKeysFor({}).includes('review'));
  const p = QA.qaPrompt({ visual: 'x', review: ['两个江澈', '白卡'] });
  assert.match(p, /审片意见（review）/); assert.match(p, /1）两个江澈；2）白卡/);
  const n = QA.normalizeQa({ items: [{ key: 'review', ok: false, note: '还有两个' }] }, ['review']);
  assert.equal(n.verdict, 'fail'); assert.match(n.failed[0], /^审片意见：/);
});
