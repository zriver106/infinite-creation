import { test } from 'node:test';
import assert from 'node:assert/strict';
const PO = await import('../lib/core/panel-overlay.js');

const OPEN = 'He looks up; the upper part of the frame at screen-right stays open background.';
const sh = (o) => ({ status: 'done', chapter: '第1章', dialogue: '', video_prompt: OPEN, ...o });
test('光幕后期合成：光幕那几刻叠带字的光幕；字取【…】、承接本章上一块光幕（含已撤插入镜）、再取系统台词；没字不叠（Andy 12-13 空面板）', () => {
  const list = [
    sh({ id: 'a', idx: 10, duration: 6, sub_shots: '0-3s：江澈坐着。｜近景\n3-6s：身旁光幕亮起。｜近景', dialogue: '系统：主人我在，系统面板已打开！' }),
    sh({ id: 'b', idx: 12, mode: 'ui_insert', status: 'obsolete', visual: '插入：【交易系统】【当前可交易物品：黄金】。光幕正面' }),
    sh({ id: 'c', idx: 13, duration: 4, sub_shots: '0-2s：江澈凑近光幕看。｜近景\n2-4s：他抬头。｜近景' }),
    sh({ id: 'd', idx: 14, duration: 4, sub_shots: '0-2s：江澈打字。｜近景\n2-4s：他喝水。｜近景' }),
    sh({ id: 'e', idx: 20, duration: 3, visual: '身旁光幕一闪', video_prompt: 'the upper part of the frame at screen-left stays open background.' }),
  ];
  const m = PO.panelSpecsOfChapter(list);
  assert.deepEqual(m.get('a'), { windows: [{ start: 3, end: 6 }], lines: ['主人我在', '系统面板已打开'], side: 'right' });
  assert.deepEqual(m.get('c').lines, ['交易系统', '当前可交易物品：黄金']);
  assert.deepEqual(m.get('c').windows, [{ start: 0, end: 2 }]);
  assert.ok(!m.has('d'), '没写光幕的镜不叠');
  assert.equal(m.get('e').side, 'left');
  assert.deepEqual(m.get('e').windows, [{ start: 0, end: 3 }]);
  assert.equal(PO.panelSpecOf(sh({ id: 'x', duration: 3, visual: '身旁光幕一闪' })), null, '一个字都没有就不叠，不出空面板');
  assert.equal(PO.panelSpecOf(sh({ id: 'old', duration: 3, visual: '身旁光幕一闪【交易系统】', video_prompt: 'a holographic panel beside him' })), null, '旧规则写的片（模型自己画了光幕）不叠，免得两块');
  assert.deepEqual(PO.panelBlocks(['交易系统', '当前可交易物品：黄金', '交易所需物品：方圆十米暂未检测到可交易物品']), [['交易系统', '当前可交易物品：黄金'], ['交易系统', '交易所需物品：', '方圆十米暂未检测到可交易物品']], '长句拆块依次浮现，不缩字号');
  const f2 = PO.panelFilter({ windows: [{ start: 0, end: 4 }], side: 'right' }, 1280, 736, 2);
  assert.match(f2, /between\(t,0\.00,2\.00\)/); assert.match(f2, /between\(t,2\.00,4\.00\)/);
  const f = PO.panelFilter(m.get('a'), 1280, 736);
  assert.match(f, /fade=in:st=3\.00/); assert.match(f, /between\(t,3\.00,6\.00\)/);
});
