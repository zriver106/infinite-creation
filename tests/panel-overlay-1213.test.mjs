import { test } from 'node:test';
import assert from 'node:assert/strict';
const PO = await import('../lib/core/panel-overlay.js');

const sh = (o) => ({ status: 'done', chapter: '第1章', dialogue: '', video_prompt: '', ...o });
test('光幕后期合成：光幕那几刻叠带字的光幕；字取【…】、承接本章上一块光幕（含已撤插入镜）、再取系统台词；没字不叠（Andy 12-13 空面板）', () => {
  const list = [
    sh({ id: 'a', idx: 10, duration: 6, sub_shots: '0-3s：江澈坐着。｜近景\n3-6s：身旁光幕亮起。｜近景', dialogue: '系统：主人我在，系统面板已打开！' }),
    sh({ id: 'b', idx: 12, mode: 'ui_insert', status: 'obsolete', visual: '插入：【交易系统】【当前可交易物品：黄金】。光幕正面' }),
    sh({ id: 'c', idx: 13, duration: 4, sub_shots: '0-2s：江澈凑近光幕看。｜近景\n2-4s：他抬头。｜近景' }),
    sh({ id: 'd', idx: 14, duration: 4, sub_shots: '0-2s：江澈打字。｜近景\n2-4s：他喝水。｜近景' }),
    sh({ id: 'e', idx: 20, duration: 3, visual: '身旁光幕一闪', video_prompt: 'the upper part of the frame at screen-left stays open background' }),
  ];
  const m = PO.panelSpecsOfChapter(list);
  assert.deepEqual(m.get('a'), { windows: [{ start: 3, end: 6 }], lines: ['主人我在', '系统面板已打开'], side: 'right' });
  assert.deepEqual(m.get('c').lines, ['交易系统', '当前可交易物品：黄金']);
  assert.deepEqual(m.get('c').windows, [{ start: 0, end: 2 }]);
  assert.ok(!m.has('d'), '没写光幕的镜不叠');
  assert.equal(m.get('e').side, 'left');
  assert.deepEqual(m.get('e').windows, [{ start: 0, end: 3 }]);
  assert.equal(PO.panelSpecOf(sh({ id: 'x', duration: 3, visual: '身旁光幕一闪' })), null, '一个字都没有就不叠，不出空面板');
  const f = PO.panelFilter(m.get('a'), 1280, 736);
  assert.match(f, /fade=in:st=3\.00/); assert.match(f, /between\(t,3\.00,6\.00\)/);
});
