// 12-12 总导：承接段毛病往前追责最多一步；上一镜已是终版就断开承接、本镜硬切重出，不给上一镜记意见。
// 12-12 5-1：整章出片先查依赖资产前，先把误换绑的服装状态换回原服装。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const rf = fs.readFileSync(new URL('../lib/agent/review-fix.js', import.meta.url), 'utf8');
const tools = fs.readFileSync(new URL('../lib/agent/tools.js', import.meta.url), 'utf8');

test('承接段毛病：上一镜不重做且已选用 → 断开承接（无需衔接）、本镜再出；否则照旧交给上一镜', () => {
  assert.match(rf, /if \(prev && !prevWillRedo\(ctx\.projectId, prev\) && deps\.selectedOf\(prev\.id\)\) \{\s*deps\.breakLink\(ctx\.projectId, shot, prev\);/);
  assert.match(rf, /if \(attempt < MAX_ATTEMPTS\) continue;\s*return \{ status: 'qa_fail', cand: cand\.id, why: acc\.why, broke_link: prev\.idx \};/);
  assert.match(rf, /Shots\.setCutIn\(shot\.id, \{ state: 'none'/);
  assert.match(rf, /return \{ status: 'qa_fail', cand: cand\.id, why: acc\.why, inherited: inh \};/);
});

test('整章出片：查依赖资产前先跑 undoStaleWearStates', () => {
  const i = tools.indexOf('undoStaleWearStates(ctx.projectId, shot)');
  const j = tools.indexOf('const readiness = fresh.filter');
  assert.ok(i > 0 && j > i);
});
