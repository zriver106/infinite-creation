import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compareAsr, expectedLines, normLine, toSimplified } from '../lib/core/audio-qa.js';
import { panelLinesOf, panelSpecsOfChapter } from '../lib/core/panel-overlay.js';

test('EP8 8-4：听写出繁体（6樓／頂樓／沒電梯）按简体比，不算缺句、不算分镜外人声', () => {
  assert.equal(toSimplified('頂樓沒電梯'), '顶楼没电梯');
  assert.equal(normLine('6樓 頂樓 沒電梯'), normLine('六楼……顶楼……没电梯……'));
  const r = compareAsr([{ start: 30, end: 38.5, text: '6樓' }, { start: 38.5, end: 40, text: '頂樓' }, { start: 40, end: 41.7, text: '沒電梯' }], expectedLines([{ id: 'a', idx: 4, dialogue: '江澈：六楼……顶楼……没电梯……' }]));
  assert.deepEqual(r.missing, []); assert.deepEqual(r.extra || [], []);
});

test('光幕字：本镜有系统播报就用它，不沿用前面的（8-16）；没有才沿用', () => {
  assert.deepEqual(panelLinesOf('他看向光幕', '系统：当前累计交易次数，四次。', ['叮——检测到可交易物品', '请问是否立刻交易']), ['当前累计交易次数', '四次']);
  assert.deepEqual(panelLinesOf('他看向光幕', '江澈：一次最多三样？', ['叮——检测到可交易物品']), ['叮——检测到可交易物品']);
  assert.deepEqual(panelLinesOf('他看向光幕【可交易：蛋炒饭】', '系统：当前累计交易次数，四次。', []), ['可交易：蛋炒饭'], '写明的【】最先');
  const P = 'upper part of the frame at screen-right stays open background';
  const sh = [
    { id: 'a', idx: 11, visual: '光幕亮起', dialogue: '系统：叮——检测到可交易物品，请问是否立刻交易！', video_prompt: P, duration: 6 },
    { id: 'b', idx: 13, visual: '他盯着光幕', dialogue: '江澈：肥肠盖浇饭没了……', video_prompt: P, duration: 6 },
    { id: 'c', idx: 16, visual: '光幕换了一页', dialogue: '系统：当前累计交易次数，四次。', video_prompt: P, duration: 6 },
    { id: 'd', idx: 17, visual: '他望向光幕', dialogue: '江澈：一天三次……', video_prompt: P, duration: 6 },
  ];
  const m = panelSpecsOfChapter(sh);
  assert.deepEqual(m.get('c').lines, ['当前累计交易次数', '四次']);
  assert.deepEqual(m.get('d').lines, ['当前累计交易次数', '四次'], '后面沿用新的这页');
});

test('规则书：留空叠字的光幕把字写进【】（adapt-rules S-13、S3）', () => {
  const rb = fs.readFileSync(new URL('../skills/adapt-rules/规则全文.md', import.meta.url), 'utf8');
  assert.match(rb, /后期叠字的光幕，字写进【】（见 S3）/);
  assert.match(rb, /要叠的字写进画面的【…】（一行一个，最多 3 个），换页、数字变了的镜重写【】/);
});
