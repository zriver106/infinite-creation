// 局部改剧本 patch_chapter_script（总导 12-05：带具体要求的返工在原稿上局部改，不整章重写）
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-spatch-'));
writeTempIcConfig(tmp);
let core; let tools; let SP; let prov;
before(async () => {
  core = await import('../lib/core/index.js');
  tools = await import('../lib/agent/tools.js');
  SP = await import('../lib/core/script-patch.js');
  prov = await import('../lib/core/shot-provenance.js');
});

const SCRIPT = '本章节拍表：…\n\n【第1场｜白天｜出租屋】\n[画面：江澈坐在床边。]\n江澈：走吧。\n\n【第2场｜白天｜街口】\n[画面：江澈走出楼道。]\n江澈：到了。\n';

test('applyScriptPatch：逐字唯一才替换；找不到或不唯一整批拒绝', () => {
  const ok = SP.applyScriptPatch(SCRIPT, [{ old: '江澈：走吧。', new: '江澈：走，下楼。' }]);
  assert.equal(ok.ok, true); assert.ok(ok.script.includes('江澈：走，下楼。')); assert.equal(ok.diff.length, 1);
  const miss = SP.applyScriptPatch(SCRIPT, [{ old: '江澈：走吧。', new: 'x' }, { old: '江澈：走 吧', new: 'y' }]);
  assert.equal(miss.ok, false); assert.match(miss.errors[0], /第2处.*找不到/);
  const dup = SP.applyScriptPatch(SCRIPT, [{ old: '[画面：江澈', new: 'x' }]);
  assert.equal(dup.ok, false); assert.match(dup.errors[0], /出现 2 次/);
});

test('applyScriptPatch：按场次整场替换，新文要带场头', () => {
  const r = SP.applyScriptPatch(SCRIPT, [{ scene: 2, new: '【第2场｜傍晚｜街口】\n[画面：江澈站在路灯下。]\n江澈：到了。' }]);
  assert.equal(r.ok, true); assert.ok(r.script.includes('傍晚') && !r.script.includes('走出楼道') && r.script.includes('江澈：走吧。'));
  assert.equal(SP.applyScriptPatch(SCRIPT, [{ scene: 3, new: '【第3场｜x】' }]).ok, false);
  assert.equal(SP.applyScriptPatch(SCRIPT, [{ scene: 2, new: '没有场头' }]).ok, false);
});

test('patch_chapter_script：写入来源 agent:patch_chapter_script，meta 带 requirement 和 diff；拒绝时一字不改；来源检查认它', async () => {
  const p = core.Projects.create({ name: '局部改测试', auto_script: false });
  const ch = core.Chapters.create(p.id, { title: '第24章', script: SCRIPT });
  const ctx = tools.createToolRuntime({ projectId: p.id, chapter: '第24章' });
  await assert.rejects(() => tools.runTool(ctx, 'patch_chapter_script', { chapter: '第24章', requirement: '总导：改台词', edits: [{ old: '不存在的句子', new: 'x' }] }), /整批拒绝/);
  assert.equal(core.Chapters.get(ch.id).script, SCRIPT);
  const out = JSON.parse(await tools.runTool(ctx, 'patch_chapter_script', { chapter: '第24章', requirement: '总导 12-05：第1场台词改成下楼', edits: [{ old: '江澈：走吧。', new: '江澈：走，下楼。' }] }));
  assert.equal(out.patched, 1);
  assert.ok(core.Chapters.get(ch.id).script.includes('走，下楼'));
  const sp = prov.chapterScriptProvenance(p.id, { chapter: '第24章' })[0];
  assert.equal(sp.source, 'agent:patch_chapter_script'); assert.equal(sp.kind, 'agent'); assert.ok(!sp.warn);
  assert.match(sp.requirement, /下楼/);
});

test('来源检查：剧本最后一次是 PATCH 写的报 WARN', () => {
  const logs = [{ ts: 1, source: 'PATCH /api/projects/:id/chapters/:cid', action: 'update', before: JSON.stringify({ script: 'a' }), after: JSON.stringify({ script: 'b' }), meta: null }];
  const r = prov.chapterScriptProvenance('p', { chapters: [{ id: 'c', title: '第24章', script: 'b' }], logsOf: () => logs });
  assert.equal(r[0].kind, 'other'); assert.match(r[0].warn, /patch_chapter_script/);
});
