import test from 'node:test';
import assert from 'node:assert/strict';
import { planRestoreScriptLine, scriptLinePairs } from '../lib/core/restore-script-line.js';

const script = [
  '[画面：罗倩把两人请到另一张洽谈桌，递上一张早准备好的报价单。]',
  '罗倩：赵先生，A4舒适版，总价二十八万八。门店地址您视频里记得带上，拍摄位置我给您留好了。',
  '赵景程（提高声音）：买，当然买。',
].join('\n');
const names = { a1: '罗倩', a2: '赵景程' };
const shot = { id: 's14', idx: 14, status: 'done', dialogue: '', duration: 6, character_ids: ['a1', 'a2'] };
const LINE = '罗倩：赵先生，A4舒适版，总价二十八万八。门店地址您视频里记得带上，拍摄位置我给您留好了。';

test('剧本里有、分镜里没有的台词补进本镜并放长', () => {
  const r = planRestoreScriptLine({ shot, chapterShots: [shot], script, line: LINE, duration: 10, assetNameOf: (id) => names[id] });
  assert.equal(r.ok, true, r.errors.join());
  assert.equal(r.patch.dialogue, LINE);
  assert.equal(r.patch.duration, 10);
});

test('剧本里没有的句子拒绝（不许借这个口子编台词）', () => {
  const r = planRestoreScriptLine({ shot, chapterShots: [shot], script, line: '罗倩：片里挂店址。', assetNameOf: (id) => names[id] });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(), /剧本里找不到/);
});

test('说话人不对、已在别镜、说话人没绑、时长越界都拒绝', () => {
  assert.equal(planRestoreScriptLine({ shot, chapterShots: [shot], script, line: LINE.replace('罗倩', '夏宁'), assetNameOf: (id) => names[id] }).ok, false);
  const other = { id: 's15', idx: 15, status: 'done', dialogue: LINE };
  assert.match(planRestoreScriptLine({ shot, chapterShots: [shot, other], script, line: LINE, assetNameOf: (id) => names[id] }).errors.join(), /第15镜/);
  assert.match(planRestoreScriptLine({ shot: { ...shot, character_ids: ['a2'] }, chapterShots: [shot], script, line: LINE, assetNameOf: (id) => names[id] }).errors.join(), /没绑/);
  assert.match(planRestoreScriptLine({ shot, chapterShots: [shot], script, line: LINE, duration: 20, assetNameOf: (id) => names[id] }).errors.join(), /1–15/);
  assert.equal(planRestoreScriptLine({ shot: { ...shot, status: 'generating' }, chapterShots: [shot], script, line: LINE, assetNameOf: (id) => names[id] }).ok, false);
});

test('剧本说话人带括号说明也认得；已有台词时补在末尾', () => {
  assert.ok(scriptLinePairs(script).some((p) => p.speaker === '赵景程' && p.text === '买，当然买。'));
  const r = planRestoreScriptLine({ shot: { ...shot, dialogue: '赵景程：嗯。' }, chapterShots: [], script, line: '赵景程：买，当然买。', assetNameOf: (id) => names[id] });
  assert.equal(r.ok, true, r.errors.join());
  assert.equal(r.patch.dialogue, '赵景程：嗯。\n赵景程：买，当然买。');
});

test('心声、电话标记照剧本带回，没标记的不加（12-16 第1章第23镜）', () => {
  const shot = { id: 's1', idx: 23, status: 'done', dialogue: '', duration: 3, character_ids: ['a'] };
  const script = '江澈（心声）：系统，系统，打开面板！\n江澈（挠头，干笑）：没事了！';
  const run = (line) => planRestoreScriptLine({ shot, chapterShots: [shot], script, line, duration: 4, assetNameOf: () => '江澈' });
  for (const line of ['江澈（心声）：系统，系统，打开面板！', '江澈：系统，系统，打开面板！']) {
    const r = run(line); assert.equal(r.ok, true); assert.equal(r.patch.dialogue, '江澈（心声）：系统，系统，打开面板！'); assert.equal(r.patch.duration, 4);
  }
  assert.equal(run('江澈：没事了！').patch.dialogue, '江澈：没事了！');
});
