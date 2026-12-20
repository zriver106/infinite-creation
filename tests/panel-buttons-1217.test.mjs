import { test } from 'node:test';
import assert from 'node:assert/strict';
const PO = await import('../lib/core/panel-overlay.js');

const OPEN = 'the upper part of the frame at screen-left stays open background.';
const sh = (o) => ({ status: 'done', chapter: '第2章', dialogue: '', video_prompt: OPEN, ...o });
const SCRIPT = [
  '【必见：【交易系统】【当前可交易物品：黄金】【交易所需物品：盖浇饭】【累计交易100次，便可解锁新的物品！】【取消交易】【立刻交易】】',
  '【必见：【交易系统】【当前可交易物品：黄金】【交易所需物品：方圆十米暂未检测到可交易物品】】',
].join('\n');

test('光幕按钮（Andy 12-17「改，做成两个按钮」）：剧本同一块光幕的按钮补齐，跟正文同出同没，点的那个亮一下', () => {
  const m = PO.panelSpecsOfChapter([
    sh({ id: 'read', idx: 14, duration: 3, visual: '身前浮着光幕', dialogue: '甲（念）：交易所需物品：盖浇饭' }),
    sh({ id: 'tap', idx: 15, duration: 8, sub_shots: '0-2s：光幕在画面左侧【交易所需物品：盖浇饭】【立刻交易】。他食指直接戳向光幕上的“立刻交易”按钮。｜中景\n2-5s：特效：光幕一闪消失，外卖袋没了。｜中景\n5-8s：他捧住金砖。｜中景' }),
    sh({ id: 'none', idx: 16, duration: 3, visual: '光幕【交易所需物品：方圆十米暂未检测到可交易物品】' }),
    sh({ id: 'vague', idx: 17, duration: 3, visual: '光幕【当前可交易物品：黄金】' }),
  ], undefined, { script: SCRIPT });
  assert.deepEqual(m.get('read').buttons, ['取消交易', '立刻交易'], '分镜没写按钮：照剧本同一块光幕补');
  assert.equal(m.get('read').press, undefined, '没点就不亮');
  const t = m.get('tap');
  assert.deepEqual(t.lines, ['交易所需物品：盖浇饭'], '按钮不当正文，不单独跳一块');
  assert.deepEqual(t.buttons, ['取消交易', '立刻交易'], '只写了一个按钮：补齐另一个，按剧本顺序');
  assert.deepEqual(t.windows, [{ start: 0, end: 2.4 }], '「光幕一闪消失」算消失');
  assert.deepEqual(t.press, { label: '立刻交易', start: 1.5, end: 2.4 });
  assert.equal(m.get('none').buttons, undefined, '没有按钮的那块光幕不补');
  assert.equal(m.get('vague').buttons, undefined, '两块光幕都对得上、分不清：不猜');
});

test('光幕按钮：按下时同一块换亮图、接缝不淡；只有短选项才算按钮；正文 3 行上限不吃掉按钮', () => {
  const spec = { windows: [{ start: 0, end: 2.4 }], lines: ['a'], side: 'left', buttons: ['取消交易', '立刻交易'], press: { label: '立刻交易', start: 1.5, end: 2.4 } };
  assert.deepEqual(PO.panelSlots(spec, 1), [{ b: 0, start: 0, end: 1.5, cutOut: true }, { b: 1, of: 0, start: 1.5, end: 2.4, cutIn: true }]);
  const f = PO.panelFilter(spec, 864, 480, 1);
  assert.match(f, /\[2\]scale=/); assert.equal((f.match(/fade=in/g) || []).length, 1); assert.equal((f.match(/fade=out/g) || []).length, 1);
  for (const t of ['取消交易', '立即领取', '确定', '同意']) assert.ok(PO.isPanelOption(t), t);
  for (const t of ['交易系统', '确认收款成功', '当前累计交易次数：1', '领取完成', '检测到可交易物品']) assert.ok(!PO.isPanelOption(t), t);
  assert.deepEqual(PO.ownPanelLines('光幕【交易系统】【可交易：黄金】【所需：米饭】【次数：1】【取消】【确定】'), ['交易系统', '可交易：黄金', '所需：米饭', '次数：1']);
  assert.deepEqual(PO.ownPanelButtons('光幕【交易系统】【可交易：黄金】【所需：米饭】【次数：1】【取消】【确定】'), ['取消', '确定']);
});
test('光幕按钮：「没点」「不按」不算点', () => {
  const s = PO.panelSpecOf(sh({ id: 'x', duration: 3, visual: '他看着光幕【取消交易】【立刻交易】，没点【立刻交易】' }), 3);
  assert.deepEqual(s.buttons, ['取消交易', '立刻交易']); assert.equal(s.press, undefined);
});
