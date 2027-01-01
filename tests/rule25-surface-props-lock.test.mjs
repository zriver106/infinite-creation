import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  extractSurfacePropsParagraph,
  surfacePropsFamiliesOf,
  surfacePropsContinuityRisks,
} from '../lib/core/prompt-lints.js';
import {
  surfacePropsAnchorOf,
  compactPromptBrief,
  PROMPT_BRIEF_MAX_BYTES,
} from '../lib/agent/prompt-write-mcp.js';
import { qaPrompt } from '../lib/agent/clip-qa.js';

// Verbatim tabletop excerpts from V4 EP05 #1 / #4 / #5 (read-only snapshot)
const EP05_SHOT1_PROMPT = `subject_definitions:
__MINIMAX_H3_REF_1__ is Jiang Che, a man.
detailed_description:
Space: the dining area has four rows of four black marble four-person tables with wide gaps.
Table: in the middle of the black marble table a small induction hob is set flush into the top; on it sits one small stainless-steel soup pot with a single handle, about as wide as two adult palms side by side and about one hand deep, light enough for one hand to lift; in its clear broth float two cooked little lobsters with glossy vermilion shells, a thin wisp of steam rising; it never grows or shrinks and stays on the hob the whole shot. A stack of about six empty plates sits by Jiang Che's left hand, a small dish of peeled shrimp shells by his right hand; one small dipping-sauce dish sits in front of Tang Zhixia.
[Shot 2] 3-15s: Hard cut. Medium two-shot from the waist up.`;

const EP05_SHOT4_PROMPT = `detailed_description:
Space: the dining area has four rows of four separate marble four-seat tables with wide gaps. The black marble table top with light veining runs across the lower frame; a small induction plate is built into its centre with one small stainless-steel pot on it. The pot is about as wide as two adult palms side by side and about a hand's height deep, brushed stainless steel with one black handle, two bright red crayfish lying in light soup. A small plate of empty shrimp shells sits in front of Jiang.
overall_soundscape: soft clink of dishes and dipping sauce noise.`;

const EP05_SHOT5_PROMPT = `detailed_description:
Space: four rows of four separate black marble four-seat tables with wide gaps. Medium two-shot from the waist up.
Table: the small stainless-steel pot with one handle, about as wide as two adult palms, on the induction cooker in the table centre, faint steam, two bright red small lobsters in the broth; a stack of empty white plates by Jiang Che's hand; Tang Zhixia's own phone lies face down on the marble in front of her.
overall_soundscape: clink of tongs and plates, soft bubbling of the pot.`;

const EP05_SHOT5_COMPLIANT = `detailed_description:
Space: four rows of four separate black marble four-seat tables with wide gaps. Medium two-shot from the waist up.
Table: in the middle of the black marble table a small induction hob is set flush into the top; on it sits one small stainless-steel soup pot with a single handle, two cooked little lobsters in clear broth; a stack of about six empty plates sits by Jiang Che's left hand, a small dish of peeled shrimp shells by his right hand; one small dipping-sauce dish sits in front of Tang Zhixia; two milk tea cups are newly set beside her phone.`;

test('Rule 25: extractSurfacePropsParagraph parses Table/Desk/Counter/Props/On the table', () => {
  assert.match(extractSurfacePropsParagraph(EP05_SHOT1_PROMPT), /^Table: in the middle of the black marble table/);
  assert.equal(extractSurfacePropsParagraph(EP05_SHOT4_PROMPT), '');
  assert.match(extractSurfacePropsParagraph('Desk: one laptop and two folders.'), /^Desk: one laptop/);
  assert.match(extractSurfacePropsParagraph('Counter: three ceramic bowls and a tray.'), /^Counter: three ceramic bowls/);
  assert.match(extractSurfacePropsParagraph('On the table: one contract and a cup.'), /^On the table: one contract/);
  assert.match(extractSurfacePropsParagraph('Props: one pot and two plates on the table.'), /^Props: one pot/);
});

test('Rule 25: induction plate maps to hob, not dining plate; overall_soundscape excluded', () => {
  const fams = surfacePropsFamiliesOf('A small induction plate sits on the table. overall_soundscape: clink of plates and bowls.');
  assert.deepEqual(fams, ['hob']);
});

test('Rule 25: surfacePropsContinuityRisks catches EP05 #04 & #05 drift and allows compliant/CU/removed', () => {
  const anchor = extractSurfacePropsParagraph(EP05_SHOT1_PROMPT);
  assert.ok(anchor);
  assert.deepEqual(surfacePropsFamiliesOf(anchor), ['hob', 'pot', 'plate', 'dish', 'sauce']);

  // EP05 #04 drops Table: paragraph + drops dish & sauce (soundscape must not hide it)
  const r4 = surfacePropsContinuityRisks(EP05_SHOT4_PROMPT, anchor);
  assert.equal(r4.length, 1);
  assert.match(r4[0], /缺失独立 Table:\/Desk:\/Counter:\/Props: 台面段/);
  assert.match(r4[0], /dish/);
  assert.match(r4[0], /sauce/);

  // EP05 #05 keeps Table: but drops dish & sauce
  const r5 = surfacePropsContinuityRisks(EP05_SHOT5_PROMPT, anchor);
  assert.equal(r5.length, 1);
  assert.match(r5[0], /台面段漏项/);
  assert.match(r5[0], /dish/);
  assert.match(r5[0], /sauce/);

  // Compliant continuation passes
  assert.deepEqual(surfacePropsContinuityRisks(EP05_SHOT5_COMPLIANT, anchor), []);

  // Tight close-up / hand-only CU exempt
  assert.deepEqual(surfacePropsContinuityRisks('Close-up on his face beside the table, no other framing.', anchor), []);
  assert.deepEqual(surfacePropsContinuityRisks('Close-up: only his right hand touches the marble table edge.', anchor), []);

  // Scripted clearing/removal exempt
  assert.deepEqual(surfacePropsContinuityRisks('Medium shot of the black marble table after the waiter cleared the table.', anchor), []);

  // Single-item handheld Props anchor (<2 surface families) ignored
  assert.deepEqual(surfacePropsContinuityRisks('Medium shot at the desk with a cup.', 'Props: his phone is palm-length and black.'), []);
});

test('Rule 25: surfacePropsAnchorOf resolves same-scene parent_id, skips ui_insert/flashback/obsolete', () => {
  const assets = new Map([
    ['sc_root', { id: 'sc_root', parent_id: null, name: '用餐区' }],
    ['sc_child', { id: 'sc_child', parent_id: 'sc_root', name: '用餐区·午后满客' }],
    ['sc_flash', { id: 'sc_flash', parent_id: null, name: '回忆·大学时分泡面' }],
  ]);
  const getAsset = (id) => assets.get(id) || null;
  const narrative = [
    { id: 's1', idx: 1, chapter: '第5章', scene_ids: ['sc_child'], scene_name: '用餐区·午后满客', mode: 'auto', video_prompt: EP05_SHOT1_PROMPT },
    { id: 's2', idx: 2, chapter: '第5章', scene_ids: ['sc_flash'], scene_name: '回忆·大学时分泡面', mode: 'auto', video_prompt: 'Table: one cup and one bowl of instant noodles.' },
    { id: 's3', idx: 3, chapter: '第5章', scene_ids: ['sc_child'], scene_name: '用餐区·午后满客', mode: 'ui_insert', video_prompt: 'Table: ignored bowl and plate.' },
    { id: 's4', idx: 4, chapter: '第5章', scene_ids: ['sc_child'], scene_name: '用餐区·午后满客', mode: 'auto', status: 'obsolete', video_prompt: 'Table: ignored cup and tray.' },
    { id: 's5', idx: 5, chapter: '第5章', scene_ids: ['sc_root'], scene_name: '用餐区·傍晚', mode: 'auto', video_prompt: '' },
  ];
  const anc = surfacePropsAnchorOf(narrative[4], narrative, getAsset);
  assert.ok(anc);
  assert.equal(anc.from_idx, 1);
  assert.match(anc.paragraph, /^Table: in the middle of the black marble table/);

  // Cross-chapter does not leak
  const otherCh = { id: 's6', idx: 1, chapter: '第6章', scene_ids: ['sc_root'], scene_name: '用餐区·傍晚', mode: 'auto' };
  assert.equal(surfacePropsAnchorOf(otherCh, narrative, getAsset), null);
});

test('Rule 25: compactPromptBrief never drops surface_props_paragraph under >60KB input', () => {
  const anchor = extractSurfacePropsParagraph(EP05_SHOT1_PROMPT);
  const big = {
    chapter: '第5章',
    shot_id: 's5',
    idx: 5,
    revision_requirement: '补齐台面陈设',
    previous_prompt: 'P'.repeat(9000),
    surface_props_paragraph: anchor,
    surface_props_from_idx: 1,
    surface_props_rule: '同场台面陈设锁（Rule 25 / FX-004）',
    chapter_novel: '原著'.repeat(12000),
    chapter_script: '剧本'.repeat(10000),
    prev_shot: { idx: 4, prompt_end: 'E'.repeat(4000), visual: 'V'.repeat(1000) },
  };
  const out = compactPromptBrief(big, { maxBytes: PROMPT_BRIEF_MAX_BYTES });
  const bytes = Buffer.byteLength(JSON.stringify(out), 'utf8');
  assert.ok(bytes <= PROMPT_BRIEF_MAX_BYTES, `expected <= ${PROMPT_BRIEF_MAX_BYTES}, got ${bytes}`);
  assert.equal(out.surface_props_paragraph, anchor);
  assert.equal(out.surface_props_from_idx, 1);
  assert.match(out.surface_props_rule, /Rule 25/);
});

test('Rule 25: rulebook FX-004 and clip-qa cutback include tabletop continuity lock', () => {
  const full = fs.readFileSync(path.join(process.cwd(), 'skills', 'h3-prompt-writing', '规则全文.md'), 'utf8');
  const fx4 = full.slice(full.indexOf('〔FX-004〕'), full.indexOf('〔FX-005〕'));
  assert.match(fx4, /surface_props_paragraph/);
  assert.match(fx4, /Table:.*Desk:.*Counter:.*Props:/);

  const p = qaPrompt({ keys: ['cutback'], cutback: '第 1 镜', characterCount: 2 });
  assert.match(p, /Rule 25/);
  assert.match(p, /盘子、碗筷、杯具/);
});
