import { test } from 'node:test';
import assert from 'node:assert/strict';
const PO = await import('../lib/core/panel-overlay.js');

const OPEN = 'He looks up; the upper part of the frame at screen-right stays open background.';
const sh = (o) => ({ status: 'done', chapter: '第1章', dialogue: '', video_prompt: OPEN, ...o });
test('光幕后期合成：光幕那几刻叠带字的光幕；字只取本镜【…】、念的、非口播系统条（12-19 禁把系统纯口播画进框）；没字不叠（Andy 12-13 空面板）', () => {
  const list = [
    sh({ id: 'a', idx: 10, duration: 6, sub_shots: '0-3s：江澈坐着。｜近景\n3-6s：身旁光幕亮起。｜近景', dialogue: '系统：主人我在，系统面板已打开！' }),
    sh({ id: 'a2', idx: 11, duration: 6, sub_shots: '0-3s：江澈坐着。｜近景\n3-6s：身旁光幕亮起。｜近景', dialogue: '系统：叮——检测到可交易物品，请问是否立刻交易！' }),
    sh({ id: 'b', idx: 12, mode: 'ui_insert', status: 'obsolete', visual: '插入：【交易系统】【当前可交易物品：黄金】。光幕正面' }),
    sh({ id: 'c', idx: 13, duration: 4, sub_shots: '0-2s：江澈凑近光幕看。｜近景\n2-4s：他抬头。｜近景' }),
    sh({ id: 'd', idx: 14, duration: 4, sub_shots: '0-2s：江澈打字。｜近景\n2-4s：他喝水。｜近景' }),
    sh({ id: 'e', idx: 20, duration: 3, visual: '身旁光幕一闪【交易系统】', video_prompt: 'the upper part of the frame at screen-left stays open background.' }),
  ];
  const m = PO.panelSpecsOfChapter(list);
  assert.ok(!m.has('a'), '系统纯口播应答（主人我在，系统面板已打开）不抓成 UI 面板框');
  assert.deepEqual(m.get('a2'), { windows: [{ start: 3, end: 6 }], lines: ['检测到可交易物品'], side: 'right' });
  assert.ok(!m.has('c'), '本镜没自己的字：不沿用插入镜的，不叠');
  assert.ok(!m.has('d'), '没写光幕的镜不叠');
  assert.equal(m.get('e').side, 'left');
  assert.deepEqual(m.get('e').windows, [{ start: 0, end: 3 }]);
  assert.equal(PO.panelSpecOf(sh({ id: 'x', duration: 3, visual: '身旁光幕一闪' })), null, '一个字都没有就不叠，不出空面板');
  assert.equal(PO.panelSpecOf(sh({ id: 'old', duration: 3, visual: '身旁光幕一闪【交易系统】', video_prompt: 'a holographic panel beside him' })), null, '旧规则写的片（模型自己画了光幕）不叠，免得两块');
  assert.deepEqual(PO.panelBlocks(['交易系统', '当前可交易物品：黄金', '交易所需物品：方圆十米暂未检测到可交易物品']), [['交易系统', '当前可交易物品：黄金'], ['交易所需物品：', '方圆十米暂未检测到', '可交易物品']], '长句拆块依次浮现，不缩字号；每行不超过 10 字，切在虚字后');
  assert.deepEqual(PO.panelBlocks(['累计交易100次，便可解锁新的物品！']), [['累计交易100次，', '便可解锁新的物品！']], '切在标点后');
  for (const r of PO.splitRow('累计交易一百次便可解锁新的物品，奖励十倍')) assert.ok(r.length <= 10);
  const f2 = PO.panelFilter({ windows: [{ start: 0, end: 4 }], side: 'right' }, 1280, 736, 2);
  assert.match(f2, /between\(t,0\.00,2\.00\)/); assert.match(f2, /between\(t,2\.00,4\.00\)/);
  const f = PO.panelFilter(m.get('a2'), 1280, 736);
  assert.match(f, /fade=in:st=3\.00/); assert.match(f, /between\(t,3\.00,6\.00\)/);
});

test('preferStructuredPanelLines：逐行对齐防跨场景剧透与极性翻转（fix-1221-panel-spoiler）', () => {
  // 1. 复现 V4 EP2 idx 13：1 行「检测到可交易物品」绝不能命中片尾 L194 整张 5 行冷却卡片
  const ep2Groups = [
    {
      lines: ['交易系统', '当前可交易物品：黄金', '交易所需物品：肥肠盖浇饭', '累计交易100次，便可解锁新的物品！'],
      buttons: ['取消交易', '立刻交易'],
    },
    {
      lines: ['交易系统', '当前可交易物品：黄金', '交易所需物品：方圆十米暂未检测到可交易物品', '累计交易100次，便可解锁新的物品！', '交易冷却时间：23小时25分钟。'],
      buttons: [],
    },
  ];
  const ep2Idx13 = PO.preferStructuredPanelLines(['检测到可交易物品'], ep2Groups);
  assert.deepEqual(ep2Idx13, ['检测到可交易物品']);
  assert.ok(!ep2Idx13.join('').includes('暂未'));
  assert.ok(!ep2Idx13.join('').includes('23小时25分钟'));

  // 2. 正例：中文大写数字逐行升级为阿拉伯数字原文，且不拽入同组其它无关行
  const ep4Groups = [
    {
      lines: ['交易系统', '交易冷却时间：22小时18分钟。', '累计交易100次，便可解锁新的物品！'],
      buttons: [],
    },
  ];
  assert.deepEqual(
    PO.preferStructuredPanelLines(['交易冷却时间：二十二小时十八分钟'], ep4Groups),
    ['交易冷却时间：22小时18分钟'],
  );

  // 3. 极性反例：肯定句绝不替换为含否定词的条目（即使含数字/高长度比）
  assert.deepEqual(
    PO.preferStructuredPanelLines(['可交易物品'], [{ lines: ['暂未检测到可交易物品'], buttons: [] }]),
    ['可交易物品'],
  );
  assert.deepEqual(
    PO.preferStructuredPanelLines(['检测到二十件可交易物品'], [{ lines: ['暂未检测到20件可交易物品'], buttons: [] }]),
    ['检测到二十件可交易物品'],
  );
});

test('panelSpecOf：ownPanelLines 写中文大写数字时也自动升级为剧本【必见】阿拉伯数字原文（fix-1221-panel-own-digits）', () => {
  const shot = sh({
    id: 'ep3-idx1',
    idx: 1,
    duration: 4,
    visual: '身旁半空光幕一闪【交易冷却时间：二十三小时二十四分钟。】',
    sub_shots: '0-4s：身旁半空光幕一闪【交易冷却时间：二十三小时二十四分钟。】｜近景',
  });
  const groups = [{ lines: ['交易系统', '交易冷却时间：23小时24分钟。'], buttons: [] }];
  const spec = PO.panelSpecOf(shot, 4, { groups });
  assert.ok(spec);
  assert.deepEqual(spec.lines, ['交易冷却时间：23小时24分钟']);
});
