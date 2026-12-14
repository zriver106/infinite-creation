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

test('光幕字只取本镜：【】→念→系统台词，都没有不叠（不沿用前面镜）', () => {
  assert.deepEqual(panelLinesOf('他看向光幕', '系统：当前累计交易次数，四次。', ['叮——检测到可交易物品', '请问是否立刻交易']), ['当前累计交易次数', '四次']);
  assert.deepEqual(panelLinesOf('他看向光幕', '江澈：一次最多三样？', ['叮——检测到可交易物品']), []);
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
  assert.equal(m.has('b'), false, '8-13 没自己的字不叠'); assert.equal(m.has('d'), false, '8-17 也不沿用');
});

test('规则书：留空叠字的光幕把字写进【】（adapt-rules S-13、S3）', () => {
  const rb = fs.readFileSync(new URL('../skills/adapt-rules/规则全文.md', import.meta.url), 'utf8');
  assert.match(rb, /后期叠字的光幕，字写进【】（见 S3）/);
  assert.match(rb, /每个光幕镜写自己的【】（换页、数字变了照新的写），不沿用前面镜的字/);
});

test('画面预检：有光幕要叠字却没有【】/念/系统台词就判不过；只写光幕消失的不算', async () => {
  const { panelTextMissing } = await import('../lib/core/panel-overlay.js');
  assert.equal(panelTextMissing({ visual: '他侧头看向身边，那一侧留空给后期合成的交易系统光幕（可交易物品、四样外卖）', dialogue: '' }), true);
  assert.equal(panelTextMissing({ visual: '他侧头看光幕【可交易：蛋炒饭、青椒拌饭】', dialogue: '' }), false);
  assert.equal(panelTextMissing({ visual: '他看向光幕', dialogue: '系统：当前累计交易次数，四次。' }), false);
  assert.equal(panelTextMissing({ visual: '他看向光幕', dialogue: '江澈（念）：当前可交易物品：黄金' }), false);
  for (const v of ['光幕消失，他站起身', '直接切。光幕已经收起。他把金砖捡起来', '光幕随之收起，他把手机揣回裤兜', '他抬头看着刚才光幕所在的半空，那儿空荡荡的', '光幕已经不在。他叹口气']) assert.equal(panelTextMissing({ visual: v, dialogue: '' }), false, v);
  assert.equal(panelTextMissing({ visual: '插入：光幕', dialogue: '' }), false, '插入镜另有流程');
  const src = fs.readFileSync(new URL('../lib/agent/prompt-write-mcp.js', import.meta.url), 'utf8');
  assert.match(src, /if \(panelTextMissing\(shot\)\) out\.push\('S-013/);
});

test('S-013 取字和叠光幕同一口径：别的时刻里的【必见】不算光幕字（8-15）', async () => {
  const { panelTextMissing } = await import('../lib/core/panel-overlay.js');
  const shot = { visual: '金砖砸出小坑。他身侧半空的光幕一闪，换了一页，他抬头看过去。', dialogue: '江澈：……行，这坑我修得起。', duration: 10,
    sub_shots: '0-2s：金砖砸在地砖上。｜特写｜【必见：金砖砸出的瓷砖小坑】特写\n2-8s：他蹲下看坑。｜近景\n8-10s：他身侧半空的光幕一闪，换了一页，他抬头看过去。｜中景' };
  assert.equal(panelTextMissing(shot), true);
  const ok = { ...shot, sub_shots: shot.sub_shots.replace('换了一页，他抬头看过去。｜中景', '换了一页【当前累计交易次数：四次】，他抬头看过去。｜中景') };
  assert.equal(panelTextMissing(ok), false);
});
