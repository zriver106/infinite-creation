import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stalePromptFields } from '../lib/core/shot-provenance.js';
import { panelLinesOf, readPanelLines, panelSpecsOfChapter } from '../lib/core/panel-overlay.js';
import { clipExtraBlock } from '../lib/agent/clip-qa.js';
import { exportResultText } from '../lib/agent/review-fix.js';

const log = (ts, after, before = {}) => ({ ts, source: 'x', action: 'update', before: JSON.stringify(before), after: JSON.stringify(after), meta: '{}' });

test('a 提示词比分镜旧：台词、画面改在提示词写入之后就报；提示词后写的不报', () => {
  const shot = { id: 's', video_prompt: 'P1', visual: 'V2', dialogue: 'D2', sub_shots: 'T2', duration: 8 };
  const logs = [log(1, { visual: 'V1', dialogue: 'D1', sub_shots: 'T1', duration: 3, video_prompt: 'P0' }), log(2, { video_prompt: 'P1' }, { video_prompt: 'P0' }), log(3, { visual: 'V2', dialogue: 'D2', sub_shots: 'T2', duration: 8 }, { visual: 'V1', dialogue: 'D1', sub_shots: 'T1', duration: 3 })];
  assert.deepEqual(stalePromptFields(shot, { logsOf: () => logs }).map((x) => x.field), ['visual', 'dialogue', 'sub_shots', 'duration']);
  const fresh = [...logs, log(4, { video_prompt: 'P1' }, { video_prompt: 'P0' })];
  assert.deepEqual(stalePromptFields(shot, { logsOf: () => fresh }), []);
  assert.deepEqual(stalePromptFields({ ...shot, video_prompt: '' }, { logsOf: () => logs }), [], '没提示词不报');
  // 回滚：画面回到写提示词那一刻的样子，不算改过（12-14 5-3～5-6 空跑误报）
  const rb = [log(1, { visual: 'V1', video_prompt: 'P1' }), log(2, { visual: 'V2' }, { visual: 'V1' }), { ...log(3, { visual: 'V1' }, { visual: 'V2' }), action: 'rollback' }];
  assert.deepEqual(stalePromptFields({ id: 's', video_prompt: 'P1', visual: 'V1' }, { logsOf: () => rb }), []);
  assert.deepEqual(stalePromptFields({ id: 's', video_prompt: 'P1', visual: 'V2' }, { logsOf: () => rb.slice(0, 2) }).map((x) => x.field), ['visual']);
});

test('a 出片前挡提示词过期；review-fix 改完画面的镜都接着写提示词', () => {
  const tools = fs.readFileSync(new URL('../lib/agent/tools.js', import.meta.url), 'utf8');
  assert.match(tools, /code: 'PROMPT_STALE'/);
  const rf = fs.readFileSync(new URL('../lib/agent/review-fix.js', import.meta.url), 'utf8');
  assert.match(rf, /if \(!needsVisual\(s0\)\) return true;[\s\S]{0,300}return !!now && !needsVisual\(now\);/);
  assert.doesNotMatch(rf, /return isConvertPending\(s0\) && !!now && !needsVisual\(now\);/);
});

test('b 单镜多念：多出 2 句就拦；一个短语气词不拦；多出占片长 25% 也拦', () => {
  assert.match(clipExtraBlock({ extra: [{ start: 2.7, end: 3.8, text: '累计交易200次' }, { start: 3.8, end: 5, text: '便可解锁新的物品' }], extraSec: 2.3 }, 7.3), /分镜外多念 2 句/);
  assert.equal(clipExtraBlock({ extra: [{ start: 1, end: 1.4, text: '嗯好的' }], extraSec: 0.4 }, 8), '');
  assert.match(clipExtraBlock({ extra: [{ start: 1, end: 3.2, text: '这一句完全多出来了' }], extraSec: 2.2 }, 8), /多念 1 句/);
  assert.equal(clipExtraBlock({ extra: [{ start: 1, end: 2, text: '这一句多出来了' }], extraSec: 1 }, 15), '', '1 句 1 秒、15 秒片不拦');
});

test('c 光幕字：照着念的镜用念的那几句，不拿本章前一镜的系统播报', () => {
  assert.deepEqual(readPanelLines('江澈（念）：当前可交易物品：黄金、祛病丸\n江澈（念）：交易冷却时间：23小时59分\n江澈：好吧'), ['当前可交易物品：黄金、祛病丸', '交易冷却时间：23小时59分']);
  const carry = ['叮——首次完成一百次交易', '触发隐藏奖励'];
  assert.deepEqual(panelLinesOf('他看着光幕', '江澈（念）：当前可交易物品：黄金、祛病丸', carry), ['当前可交易物品：黄金、祛病丸']);
  assert.deepEqual(panelLinesOf('他看着光幕', '江澈（念）：交易所需物品：面粉', ['交易系统', '交易所需物品：面粉']), ['交易所需物品：面粉'], '不沿用前面整块，只叠念的（12-14 总导）');
  assert.deepEqual(panelLinesOf('他看着光幕', '江澈：好吧', carry), [], '没念、没【】、没系统台词：不叠（12-14 总导取消沿用）');
  assert.deepEqual(panelLinesOf('【交易系统】', '江澈（念）：别的', carry), ['交易系统'], '本镜写明的最先');
  const P = 'The upper part of the frame at screen-left stays open background';
  const sh = [
    { id: 'a', idx: 30, chapter: 'c', status: 'done', visual: '光幕弹出', dialogue: '系统：叮——首次完成一百次交易，触发隐藏奖励', video_prompt: P, duration: 4 },
    { id: 'b', idx: 33, chapter: 'c', status: 'done', visual: '他看着光幕念', dialogue: '江澈（念）：当前可交易物品：黄金、祛病丸', video_prompt: P, duration: 4 },
  ];
  assert.deepEqual(panelSpecsOfChapter(sh).get('b').lines, ['当前可交易物品：黄金、祛病丸']);
});

test('PROMPT_STALE 走自动重写：出片口拒了先重写提示词再出', async () => {
  const S = await import('../lib/agent/stale-rewrite.js');
  assert.ok(S.isPlanStaleError({ code: 'PROMPT_STALE' }));
  assert.ok(S.isPlanStale({ id: 'x' }, { staleFields: () => [{ field: 'dialogue' }] }));
  assert.equal(S.isPlanStale({ id: 'x' }, { staleFields: () => [] }), false);
});

test('EP14：交付被拦不许写「已导出」', () => {
  assert.match(exportResultText({ delivery: { status: 'failed', ep: 14, error: '音轨核对没过' } }), /^导出被拦：交付没成（EP14）：音轨核对没过/);
  assert.equal(exportResultText({ delivery: { status: 'ok', ep: 14 } }), '已导出并交付');
  assert.match(exportResultText({ window: true }), /排队/);
  assert.match(exportResultText({ interp: 'queued' }), /插完再交付/);
});

test('10-17：承接帧里说的台词导出会剪掉，单镜听写按剪完的样子核', async () => {
  const { audioItem } = await import('../lib/agent/clip-qa.js');
  const shot = { id: 'x', idx: 17, dialogue: '夏宁：我得问他。\n罗倩：你刚开一单，后面还要不要跟大家配合了？', video_prompt: '' };
  const segs = [{ start: 0, end: 0.8, text: '我得问他' }, { start: 0.8, end: 4.6, text: '你刚开一单' }, { start: 4.6, end: 7, text: '后面还要不要跟大家配合了' }];
  const ok = await audioItem('x.mp4', shot, [], { asr: async () => segs, duration: 10 });
  assert.equal(ok.ok, true, '没承接：过');
  const cut = await audioItem('x.mp4', shot, [], { asr: async () => segs, duration: 10, leadSec: 22 / 24 });
  assert.equal(cut.ok, false); assert.match(cut.note, /听不到的台词 1 句.*承接帧，导出会剪掉/);
});

test('承接镜存稿检查：1 秒内起的段里有 <d> 才算（段头可带括注；0-1s 写 nobody speaks、1s 起台词不算）', async () => {
  const { dialogueBefore } = await import('../lib/core/cut-type.js');
  assert.deepEqual(dialogueBefore('0-5s: the line starts at 1s: Qin says <d>[Chinese] 走备用核验得经理签。</d>\n5-9s: <d>x</d>', 0.92), [{ start: 0, end: 5 }], '25-29 型：首段从 0 起带台词');
  assert.deepEqual(dialogueBefore('0-1s (no dialogue: nobody says a word): x\n1-3s (line): <d>我得问他。</d>', 0.92), []);
  assert.deepEqual(dialogueBefore('0-1s: continuing, she says nothing yet; voice of the hob\n1-4s: <d>a</d>', 0.92), [], '没有 <d> 不算');
  const src = fs.readFileSync(new URL('../lib/agent/prompt-write-mcp.js', import.meta.url), 'utf8');
  assert.match(src, /dialogueBefore\(args\.video_prompt, LEAD_IN_CUT_SEC\)[\s\S]{0,600}code: 'LEAD_IN_DIALOGUE'/);
  const rb = fs.readFileSync(new URL('../skills/h3-prompt-writing/规则全文.md', import.meta.url), 'utf8');
  assert.match(rb, /衔接首帧的镜 `0-1s` 段不放 `<d>`/);
});
