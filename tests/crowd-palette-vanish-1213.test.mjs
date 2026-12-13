// 12-13 第22章：群演只给几个人写颜色、其余默认白 T 和香槟裙（FX-009 整群定色没查）；上一镜在台阶下的人这一镜一句没提就没了（FX-024）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const DEF = '__MINIMAX_H3_REF_1__ is Jiang Che, a man: plain white short-sleeved T-shirt, navy shorts.\n__MINIMAX_H3_REF_2__ is Xu Manning, a woman: light champagne satin dress.\n__MINIMAX_H3_REF_3__ is the hotel entrance at night: beige-grey granite platform.\n';
const CROWD = 'Background: about fifteen other young guests in summer casual clothes stand loosely on the steps; among them a young woman in a light blue blouse, a young man in a dark green polo shirt, a woman in a grey knit dress and a man in a brown checked shirt.';

test('整群定色：十五人只写四人、没色系句 → 退；有色系句且避开主角颜色 → 过；色系里有白或香槟 → 退', async () => {
  const { crowdPaletteProblems, namedMainColours } = await import('../lib/agent/prompt-write-mcp.js');
  assert.deepEqual(namedMainColours(DEF).map((x) => x.colour), ['white', 'champagne'], '地点不算人');
  assert.equal(crowdPaletteProblems(DEF + CROWD)[0].kind, 'no_palette');
  const ok = DEF + CROWD + ' All the other guests wear navy, burgundy, olive, mustard and black patterned shirts or dresses.';
  assert.deepEqual(crowdPaletteProblems(ok), []);
  const bad = DEF + CROWD + ' All the other guests wear white, cream, champagne and pale pink.';
  const r = crowdPaletteProblems(bad); assert.equal(r[0].kind, 'clash'); assert.deepEqual(r[0].colours.sort(), ['Jiang Che：white', 'Xu Manning：champagne']);
  const neg = DEF + CROWD + ' All the other guests wear navy, burgundy, olive and mustard; none of them wears white.';
  assert.deepEqual(crowdPaletteProblems(neg), [], '否定半句里的白不算进色系');
  assert.deepEqual(crowdPaletteProblems(DEF + 'Two other guests stand behind: a man in a red jacket and a woman in a yellow dress.'), [], '人都写了');
  assert.deepEqual(crowdPaletteProblems(DEF + 'Exactly 2 people are in this shot.'), []);
});

test('同一地点上一镜画里的人，这一镜一句没提 → 列出来；写了在哪就不算', async () => {
  const { vanishedFromPrev, prevSameScene } = await import('../lib/agent/prompt-write-mcp.js');
  const prev = '__MINIMAX_H3_REF_1__ is Xu Manning, a woman: champagne dress.\n__MINIMAX_H3_REF_2__ is Han Zixiao, a man: black polo.\n__MINIMAX_H3_REF_3__ is the hotel entrance: granite.';
  const now = '__MINIMAX_H3_REF_1__ is He Qihang, a man: orange T-shirt.\n__MINIMAX_H3_REF_2__ is Jiang Che, a man: white T-shirt.';
  assert.deepEqual(vanishedFromPrev(prev, now), ['Xu Manning', 'Han Zixiao']);
  assert.deepEqual(vanishedFromPrev(prev, now + ' Xu Manning and Han Zixiao still stand at the foot of the steps off screen-left.'), []);
  const list = [
    { id: 'a', chapter: '第22章', idx: 9, scene_ids: '["s"]', video_prompt: prev },
    { id: 'i', chapter: '第22章', idx: 10, mode: 'ui_insert', scene_ids: '["s"]', video_prompt: '' },
    { id: 'b', chapter: '第22章', idx: 11, scene_ids: '["s"]', video_prompt: now },
    { id: 'c', chapter: '第22章', idx: 12, scene_ids: '["t"]', video_prompt: now },
  ];
  assert.equal(prevSameScene(list, list[2]).id, 'a', '跳过插入镜');
  assert.equal(prevSameScene(list, list[3]), null, '换了地点不比');
});
