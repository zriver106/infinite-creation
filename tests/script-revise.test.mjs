import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-script-revise-'));
const cfg = writeTempIcConfig(tmp); const config = JSON.parse(fs.readFileSync(cfg)); config.agent = { runtime: 'claude' }; fs.writeFileSync(cfg, JSON.stringify(config));
let core, revise, writer, tools, rules;
before(async () => {
  core = await import('../lib/core/index.js'); revise = await import('../lib/agent/script-revise.js');
  writer = await import('../lib/agent/script-write.js'); tools = await import('../lib/agent/tools.js'); rules = await import('../lib/core/rule-book.js');
});
const script = '# 第1章\n\n- 站位：甲在原座。\n[画面：甲转身。]\n甲（小声）：你好。\n旁白：片刻后。\n[画面：保留镜，甲持纸。]\n【衔接→下一场】原地接续\n';
const replacement = { old: '甲转身', new: '甲保持原座，头肩自然转向门口', reason: '按采用的固定机位与动作阶段同步' };
function fixture({ preserve = ['[画面：保留镜，甲持纸。]'] } = {}) {
  const p = core.Projects.create({ name: 'revision', auto_script: false, enable_chibi: false, enable_vfx: false, enable_slang: false, enable_jokes: false });
  const ch = core.Chapters.list(p.id)[0]; core.Chapters.update(ch.id, { novel: '甲说：“你好。”', script });
  const s = core.Shots.create(p.id, { chapter: ch.title, idx: 1, camera: 'FIXED', visual: '甲在原座转头', dialogue: '甲（小声）：你好。', duration: 5, video_path: 'retained.mp4' });
  const dir = core.projectDir(p.id); fs.mkdirSync(path.join(dir, 'blocking'), { recursive: true }); fs.mkdirSync(path.join(dir, 'scene_master'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'blocking', ch.title + '.json'), JSON.stringify({ chapter: ch.title, scenes: [{ no: 1, scene_id: 'room', shots: [1, 1], people: [] }] }));
  fs.writeFileSync(path.join(dir, 'scene_master', 'room.json'), JSON.stringify({ scene_id: 'room', room: { x0: 0, x1: 10, y0: 0, y1: 10 }, items: [] }));
  const snapshot = revise.createRevisionSnapshot(p.id, ch.id, preserve);
  const job = core.Jobs.create({ projectId: p.id, type: 'script-write', checkpoint: { chapter: ch.title, scriptMode: 'revise', revision: { chapter_id: ch.id, hash: snapshot.hash } } });
  revise.storeRevisionSnapshot(p.id, job.id, snapshot);
  const ctx = tools.createToolRuntime({ projectId: p.id, chapter: ch.title, jobId: job.id, renderDisabled: true });
  return { p, ch: core.Chapters.get(ch.id), s, snapshot, job, ctx, dir };
}
async function readRules(ctx) {
  for (const name of ['adapt-rules', 'sd-storyboard-engine']) await tools.runTool(ctx, 'skill', { name });
  for (const ref of ['剧本样稿.md', '叙述转换方法.md']) await tools.runTool(ctx, 'skill_reference', { name: 'adapt-rules', ref });
  const h2 = rules.loadRuleIndex('adapt-rules').sections.find(s => s.id === 'H2');
  await tools.runTool(ctx, 'skill_lines', { name: 'adapt-rules', from: h2.start, to: h2.end });
}
async function ready(f) {
  await readRules(f.ctx);
  for (const section of ['chapter', 'shots', 'blocking']) revise.getScriptRevisionContext(f.ctx, { section });
  revise.getScriptRevisionContext(f.ctx, { section: 'master', scene_id: 'room' });
}
const args = (f) => ({ snapshot_hash: f.snapshot.hash, replacements: [replacement] });

test('revise locks all non-action lines and preserve spans; unique disjoint action edits only', () => {
  const f = fixture();
  const out = revise.assembleScriptRevision(f.snapshot, [replacement]);
  assert.equal(out.script, script.replace(replacement.old, replacement.new));
  for (const edits of [[], [{ ...replacement, old: '' }], [{ ...replacement, new: replacement.old }], [replacement, replacement],
    [{ ...replacement, old: '甲（小声）：你好。', new: '乙：你好。' }], [{ ...replacement, old: '保留镜', new: '重做镜' }],
    [{ ...replacement, new: '甲停步。]\n旁白：新增话语。\n[画面：甲' }], [{ ...replacement, old: '# 第1章', new: '# 新章' }]]) {
    assert.throws(() => revise.assembleScriptRevision(f.snapshot, edits));
  }
  const duplicate = revise.revisionSnapshot({ chapter: { script: '[画面：重复。]\n[画面：重复。]' } });
  assert.throws(() => revise.assembleScriptRevision(duplicate, [{ old: '重复', new: '新动作', reason: 'x' }]), /唯一/);
  const quoted = revise.revisionSnapshot({ chapter: { script: '[画面：按“转身”动作提示（不新增对白）。]\n甲：原话。' } });
  assert.match(revise.assembleScriptRevision(quoted, [{ old: '“转身”动作提示', new: '“转头”动作提示', reason: '动作括注' }]).script, /甲：原话。/);
});

test('native revision requires rules and full contexts, archives before saving, records receipt and preserves novel/shots', async () => {
  const f = fixture(); const beforeShot = JSON.stringify(core.Shots.get(f.s.id));
  assert.throws(() => revise.getScriptRevisionContext(f.ctx), /先读完/);
  await readRules(f.ctx);
  assert.throws(() => revise.saveScriptRevision(f.ctx, args(f)), /先通过get_script_revision_context/);
  const chapter = JSON.parse(await tools.runTool(f.ctx, 'get_chapter', { chapter: f.ch.title }));
  assert.equal(chapter.data.script, script);
  await ready(f);
  await assert.rejects(tools.runTool(f.ctx, 'set_chapter_script', { chapter: f.ch.title, script: '自由覆盖', overwrite: true }), /禁止自由全文/);
  assert.throws(() => revise.saveScriptRevision(f.ctx, { ...args(f), script: '自由覆盖' }), /不接受任意全文/);
  const result = JSON.parse(revise.saveScriptRevision(f.ctx, args(f)));
  assert.equal(result.saved, true); assert.equal(result.replacements, 1);
  assert.equal(core.Chapters.get(f.ch.id).script, script.replace(replacement.old, replacement.new));
  assert.equal(core.Chapters.get(f.ch.id).novel, f.ch.novel);
  assert.equal(JSON.stringify(core.Shots.get(f.s.id)), beforeShot);
  const archive = JSON.parse(fs.readFileSync(path.join(f.dir, result.archive)));
  assert.equal(archive.snapshot.inputs.chapter.script, script); assert.equal(archive.status, 'prepared_not_committed');
  assert.equal(core.Jobs.get(f.job.id).checkpoint.revision.receipt.script_sha256, result.script_sha256);
  assert.throws(() => revise.saveScriptRevision(f.ctx, args(f)), /已经保存/);
});

test('source hash conflicts for script/novel/shots/blocking/master never overwrite chapter', async () => {
  for (const kind of ['script', 'novel', 'shot', 'blocking', 'master']) {
    const f = fixture(); await ready(f);
    if (kind === 'script' || kind === 'novel') core.Chapters.update(f.ch.id, { [kind]: f.ch[kind] + '新版本' });
    if (kind === 'shot') core.Shots.update(f.s.id, { visual: '新版动作' });
    if (kind === 'blocking') fs.writeFileSync(path.join(f.dir, 'blocking', f.ch.title + '.json'), JSON.stringify({ chapter: f.ch.title, scenes: [] }));
    if (kind === 'master') fs.writeFileSync(path.join(f.dir, 'scene_master', 'room.json'), JSON.stringify({ scene_id: 'room', changed: true }));
    const before = core.Chapters.get(f.ch.id).script;
    assert.throws(() => revise.saveScriptRevision(f.ctx, args(f)), /已变化/, kind);
    assert.equal(core.Chapters.get(f.ch.id).script, before);
    assert.equal(fs.existsSync(path.join(f.dir, 'script_revisions', f.job.id, 'before-save.json')), false);
  }
});

test('failed archive and foreign/cancelled tasks cannot save', async () => {
  const f = fixture(); await ready(f);
  assert.throws(() => revise.saveScriptRevision({ ...f.ctx, chapter: '第999章' }, args(f)), /本章 revise/);
  assert.throws(() => revise.saveScriptRevision({ ...f.ctx, projectId: 'other' }, args(f)), /本章 revise/);
  assert.throws(() => revise.saveScriptRevision(f.ctx, { ...args(f), snapshot_hash: 'stale' }), /snapshot_hash/);
  assert.throws(() => revise.saveScriptRevision(f.ctx, { ...args(f), chapter: 'other' }), /当前任务/);
  fs.mkdirSync(path.join(f.dir, 'script_revisions', f.job.id, 'before-save.json'));
  assert.throws(() => revise.saveScriptRevision(f.ctx, args(f)));
  assert.equal(core.Chapters.get(f.ch.id).script, script); assert.equal(core.Jobs.get(f.job.id).checkpoint.revision.receipt, undefined);
  core.Jobs.update(f.job.id, { status: 'cancelled' });
  assert.throws(() => revise.saveScriptRevision(f.ctx, args(f)), /活动/);
});

test('snapshot integrity also locks preserve and editable policy, not only source inputs', async () => {
  for (const field of ['preserve', 'editable']) {
    const f = fixture(); await ready(f);
    const file = path.join(f.dir, 'script_revisions', f.job.id, 'snapshot.json');
    const corrupted = JSON.parse(fs.readFileSync(file));
    if (field === 'preserve') corrupted.preserve = [];
    else corrupted.editable = [{ start: 0, end: script.length }];
    fs.writeFileSync(file, JSON.stringify(corrupted));
    assert.throws(() => revise.getScriptRevisionContext(f.ctx), /快照不完整或版本不符/);
    assert.throws(() => revise.saveScriptRevision(f.ctx, args(f)), /快照不完整或版本不符/);
    assert.equal(core.Chapters.get(f.ch.id).script, script);
  }
});

test('save rechecks source after archival and DB failure leaves script and receipt unchanged', async () => {
  const f = fixture(); await ready(f);
  const write = fs.writeFileSync;
  fs.writeFileSync = (file, ...rest) => {
    const result = write(file, ...rest);
    if (String(file).endsWith('before-save.json')) core.Shots.update(f.s.id, { visual: 'archival期间新版本' });
    return result;
  };
  try { assert.throws(() => revise.saveScriptRevision(f.ctx, args(f)), /已变化/); }
  finally { fs.writeFileSync = write; }
  assert.equal(core.Chapters.get(f.ch.id).script, script);
  assert.equal(core.Jobs.get(f.job.id).checkpoint.revision.receipt, undefined);
  const g = fixture(); await ready(g); const update = core.Jobs.update;
  core.Jobs.update = (id, fields) => { if (id === g.job.id && fields.checkpoint?.revision?.receipt) throw new Error('receipt write failed'); return update.call(core.Jobs, id, fields); };
  try { assert.throws(() => revise.saveScriptRevision(g.ctx, args(g)), /receipt write failed/); }
  finally { core.Jobs.update = update; }
  assert.equal(core.Chapters.get(g.ch.id).script, script, 'script update rolls back with the receipt failure');
  assert.equal(core.Jobs.get(g.job.id).checkpoint.revision.receipt, undefined);
});

test('script-write revise task uses its accepted save receipt, not arbitrary changed text', async () => {
  const f = fixture(); core.Jobs.update(f.job.id, { status: 'done' });
  const wait = async id => { for (let i = 0; i < 100; i++) { const j = core.Jobs.get(id); if (['done', 'failed'].includes(j.status)) return j; await new Promise(r => setTimeout(r, 20)); } assert.fail('job did not settle'); };
  const request = writer.submitScriptWriteJob({ projectId: f.p.id, chapter: f.ch, mode: 'revise', preserve: ['[画面：保留镜，甲持纸。]'], runAgentFn: async ({ jobId }) => {
    const snap = revise.createRevisionSnapshot(f.p.id, f.ch.id, ['[画面：保留镜，甲持纸。]']);
    const ctx = tools.createToolRuntime({ projectId: f.p.id, chapter: f.ch.title, jobId, renderDisabled: true });
    await ready({ ...f, ctx }); revise.saveScriptRevision(ctx, { snapshot_hash: snap.hash, replacements: [replacement] });
  } });
  assert.equal((await wait(request.job.id)).status, 'done');
  const invalid = writer.submitScriptWriteJob({ projectId: f.p.id, chapter: core.Chapters.get(f.ch.id), mode: 'revise', runAgentFn: async () => {} });
  assert.equal((await wait(invalid.job.id)).status, 'failed');
  assert.match(writer.buildScriptWriteAgentPrompt({ chapter: f.ch.title, mode: 'revise' }), /不交任意全文/);
  assert.match(writer.buildScriptWriteAgentPrompt({ chapter: f.ch.title }), /不给本章旧剧本/);
});

test('real MCP advertises restricted revise tools and saves only the validated patch', async () => {
  const f = fixture(); let seq = 0; const pending = new Map();
  const child = spawn(process.execPath, ['lib/agent/external/mcp-server.mjs'], { cwd: process.cwd(), env: { ...process.env, IC_MCP_PROJECT_ID: f.p.id, IC_MCP_JOB_ID: f.job.id, IC_MCP_CHAPTER: f.ch.title, IC_MCP_TOOLSET: 'script-write', IC_MCP_RENDER_DISABLED: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.resume();
  const lines = readline.createInterface({ input: child.stdout });
  lines.on('line', line => { let msg; try { msg = JSON.parse(line); } catch { return; } const p = pending.get(msg.id); if (p) { pending.delete(msg.id); clearTimeout(p.timer); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); } });
  const rpc = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; const timer = setTimeout(() => reject(new Error('MCP timeout')), 10000); pending.set(id, { resolve, reject, timer }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const call = (name, args = {}) => rpc('tools/call', { name, arguments: args });
  try {
    await rpc('initialize'); const listed = await rpc('tools/list'); const names = listed.tools.map(t => t.name);
    assert(names.includes('get_script_revision_context')); assert(names.includes('revise_chapter_script')); assert(!names.includes('set_chapter_script')); assert(!names.includes('update_shot'));
    assert.equal((await call('set_chapter_script', { chapter: f.ch.title, script: 'bad' })).isError, true);
    assert.equal((await call('get_script_revision_context')).isError, true);
    for (const name of ['adapt-rules', 'sd-storyboard-engine']) assert(!(await call('skill', { name })).isError);
    for (const ref of ['剧本样稿.md', '叙述转换方法.md']) assert(!(await call('skill_reference', { name: 'adapt-rules', ref })).isError);
    const h2 = rules.loadRuleIndex('adapt-rules').sections.find(s => s.id === 'H2'); assert(!(await call('skill_lines', { name: 'adapt-rules', from: h2.start, to: h2.end })).isError);
    for (const section of ['chapter', 'shots', 'blocking']) assert(!(await call('get_script_revision_context', { section })).isError);
    assert(!(await call('get_script_revision_context', { section: 'master', scene_id: 'room' })).isError);
    const response = await call('revise_chapter_script', args(f)); assert(!response.isError, JSON.stringify(response));
    assert.equal(core.Chapters.get(f.ch.id).script, script.replace(replacement.old, replacement.new));
  } finally { child.stdin.end(); child.kill(); lines.close(); for (const p of pending.values()) clearTimeout(p.timer); }
});
