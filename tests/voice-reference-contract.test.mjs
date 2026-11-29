import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
installGpuGuard();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-voice-contract-'));
writeTempIcConfig(temp);
process.env.IC_SKILLS_OVERRIDE_DIR = path.join(temp, 'skills');
fs.mkdirSync(path.join(temp, 'skills/h3-prompt-writing'), { recursive: true });
fs.writeFileSync(path.join(temp, 'skills/h3-prompt-writing/SKILL.md'), '# Test rules');
let core, agent, vc, runner;
const uploads = [];
let llmReply = null;
globalThis.fetch = async (url, opts) => {
  if (String(url).startsWith('http://127.0.0.1:9/') && String(url).includes('/chat/completions') && llmReply) {
    const content = llmReply(JSON.parse(opts.body));
    return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (String(url).startsWith('http://127.0.0.1:9/') && String(url).includes('/upload/')) {
    const file = opts.body.get('image');
    uploads.push({ name: file.name, bytes: Buffer.from(await file.arrayBuffer()) });
    return new Response(JSON.stringify({ name: file.name, subfolder: '', type: 'input' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  throw new Error('test forbids generation/network: ' + url);
};
before(async () => {
  core = await import('../lib/core/index.js');
  agent = await import('../lib/agent/tools.js');
  vc = await import('../lib/core/voice-reference-contract.js');
  runner = await import('../lib/core/workflow-runner.js');
});
const ph = (n) => '__MINIMAX_H3_REF_' + n + '__';
const audio = (name, en, id) => ({ type: 'audio', label: name + '的声音', filename: id + '.wav', voiceSource: { asset_id: id, speaker: name, speaker_en: en, file: id + '.wav', size: 3, sha256: createHash('sha256').update(id).digest('hex') } });
const images = (n) => Array.from({ length: n }, (_, i) => ({ type: 'image', label: 'image' + i, filename: 'i' + i + '.png' }));
const voicePrompt = (n) => `${ph(n)} is He Qihang's voice (S1).\n${ph(n + 1)} is Jiang Che's voice (S2).\nHe Qihang (S1) says <d>[Chinese] 喂。</d> Jiang Che (S2) says <d>[Chinese] 好。</d>`;

test('真实 16-5/6 错槽：额外道具图导致 voice REF 指到图片，拒绝；正确双人槽通过', () => {
  for (const n of [4, 5]) {
    const refs = [...images(n), audio('何启航', 'He Qihang', 'he'), audio('江澈', 'Jiang Che', 'jiang')];
    assert.throws(() => vc.createVoiceReferenceContract(voicePrompt(n), refs), /实际不是该角色音频/);
    assert.ok(vc.createVoiceReferenceContract(voicePrompt(n + 1), refs));
  }
});
test('音频对调/S1S2 串槽被拒；同人心声沿用同一音色', () => {
  const refs = [...images(1), audio('何启航', 'He Qihang', 'he'), audio('江澈', 'Jiang Che', 'jiang')];
  assert.throws(() => vc.createVoiceReferenceContract(voicePrompt(2), [refs[0], refs[2], refs[1]]), /实际音色属于/);
  assert.throws(() => vc.createVoiceReferenceContract(voicePrompt(2).replace('Jiang Che (S2) says', 'Jiang Che (S1) says'), refs), /S1.*不一致/);
  const osPrompt = `${ph(2)} is Jiang Che's voice (S1). Jiang Che (S1), inner voice, says <d>稳住。</d>`;
  assert.ok(vc.createVoiceReferenceContract(osPrompt, [refs[0], refs[2]]));
});
test('保存契约拒绝场景额外图、同名音色 SHA 漂移和资产ID替换，不猜测重编号', () => {
  const refs = [...images(1), audio('何启航', 'He Qihang', 'he'), audio('江澈', 'Jiang Che', 'jiang')];
  const p = voicePrompt(2), contract = vc.createVoiceReferenceContract(p, refs);
  for (const changed of [[refs[0], ...images(1), ...refs.slice(1)], refs.map((r, i) => i !== 2 ? r : { ...r, voiceSource: { ...r.voiceSource, sha256: 'a'.repeat(64) } }), refs.map((r, i) => i !== 2 ? r : { ...r, voiceSource: { ...r.voiceSource, asset_id: 'legacy-jiang' } })]) {
    assert.throws(() => vc.assertVoiceReferenceContract(contract, p, changed), /参考顺序、说话者或音色文件 SHA 已变化/);
  }
});
function fixture() {
  const p = core.Projects.create({ name: 'voice reference test', auto_script: false });
  core.Chapters.create(p.id, { title: '第16章', script: 'test' });
  const put = (file, bytes) => { const abs = path.join(core.projectDir(p.id), file); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, bytes); return file; };
  const jc = core.Assets.create(p.id, { category: 'character', name: '江澈' });
  core.Assets.update(jc.id, { image_path: put('assets/characters/j.png', 'IMAGE'), voice_ref: put('assets/voice/j.wav', 'VOICE-J'), status: 'done' });
  const sh = core.Shots.create(p.id, { chapter: '第16章', duration: 5, visual: '人物站立', dialogue: '江澈：好。', mode: 'reference' });
  const prompt = `${ph(1)}是江澈，${ph(2)}江澈的声音。江澈说 <d>[Chinese] 好。</d>\nnon_diegetic_music: N/A`;
  core.Shots.update(sh.id, { character_ids: [jc.id], video_prompt: prompt });
  const ctx = agent.createToolRuntime({ projectId: p.id, chapter: '第16章' });
  ctx.cfg.generation.videoRefCrop = false;
  return { p, sh, jc, put, ctx, prompt };
}
test('原生 prepare 链：正确旧稿核验后保存 SHA 契约，实际上传内容寻址音频；源同名覆写被拒', async () => {
  const f = fixture();
  const prepared = await agent.prepareShotForRender(f.ctx, f.sh.id);
  assert.equal(prepared.voiceContract.origin, 'legacy-current-binding');
  const voice = prepared.references.find((r) => r.type === 'audio');
  assert.equal(voice.voiceSource.asset_id, f.jc.id);
  assert.equal(voice.voiceSource.sha256, createHash('sha256').update('VOICE-J').digest('hex'));
  assert.ok(voice.filename.includes(voice.voiceSource.sha256));
  assert.equal(uploads.find((x) => x.name === voice.filename).bytes.toString(), 'VOICE-J');
  assert.equal(vc.readVoiceReferenceContract(f.p.id, f.sh.id, f.prompt).references[1].voice.sha256, voice.voiceSource.sha256);
  f.put('assets/voice/j.wav', 'VOICE-X');
  await assert.rejects(agent.prepareShotForRender(f.ctx, f.sh.id), { code: 'VOICE_REFERENCE_MISMATCH' });
  assert.equal(fs.readFileSync(path.join(core.projectDir(f.p.id), 'assets/_voice_refs', voice.voiceSource.sha256 + '.wav'), 'utf8'), 'VOICE-J');
});
test('原生 prepare 链：写稿后新增场景图，音频整体移槽，在 GPU 前阻断', async () => {
  const f = fixture();
  await agent.prepareShotForRender(f.ctx, f.sh.id);
  const scene = core.Assets.create(f.p.id, { category: 'scene', name: '厅' });
  core.Assets.update(scene.id, { image_path: f.put('assets/scenes/hall.png', 'SCENE'), status: 'done' });
  core.Shots.update(f.sh.id, { scene_ids: [scene.id] });
  await assert.rejects(agent.prepareShotForRender(f.ctx, f.sh.id), { code: 'VOICE_REFERENCE_MISMATCH' });
});
test('真实 buildWorkflow：音频槽/loader/positive 核验；伪造 payload 在 runWorkflow 获取 GPU 前拒绝', async () => {
  const f = fixture(), prepared = await agent.prepareShotForRender(f.ctx, f.sh.id);
  const params = { positive_prompt: prepared.prompt, references: prepared.references, voice_reference_contract: prepared.voiceContract, mode: 'reference', seconds: 5 };
  const wf = runner.buildWorkflow(prepared.spec, params);
  vc.assertWorkflowVoiceReferences(wf, prepared.spec, params);
  const media = prepared.spec.media, input = wf[media.targetNode].inputs;
  const key = media.fieldsByType ? (Array.isArray(media.fieldsByType.audio) ? media.fieldsByType.audio[0] : media.fieldsByType.audio) + '0' : (media.mediaField || 'media_') + '2';
  wf[input[key][0]].inputs.audio = 'wrong.wav';
  assert.throws(() => vc.assertWorkflowVoiceReferences(wf, prepared.spec, params), /未连接到已核验的音色文件/);
  const bad = { ...params, references: prepared.references.map((r) => r.type === 'audio' ? { ...r, filename: 'wrong.wav' } : r) };
  assert.throws(() => runner.runWorkflow(f.ctx.cfg, prepared.spec, bad), { code: 'VOICE_REFERENCE_MISMATCH' });
});
test('无音色参考的纯图/纯文保持兼容；未知英译不猜人物归属', () => {
  assert.equal(vc.createVoiceReferenceContract('quiet room', images(1)), null);
  assert.equal(vc.createVoiceReferenceContract('quiet room', []), null);
  assert.throws(() => vc.createVoiceReferenceContract(`${ph(2)} is Stranger's voice (S1).`, [...images(1), audio('江澈', 'Jiang Che', 'jiang')]), /实际音色属于/);
});
test('原生 MCP brief/save：记录语音来源，写稿期间参考变动拒存，重新读 brief 后按新槽保存契约', async () => {
  const f = fixture(), pw = await import('../lib/agent/prompt-write-mcp.js');
  core.Shots.update(f.sh.id, { video_prompt: '' });
  pw._resetPromptWriteSession();
  pw.notePromptWriteToolCall('skill', { name: 'h3-prompt-writing' });
  const brief = JSON.parse(await pw.runPromptWriteExtraTool(f.ctx, 'get_shot_prompt_brief', { shot_id: f.sh.id }));
  assert.equal(brief.references[1].voice_source.asset_id, f.jc.id);
  const scene = core.Assets.create(f.p.id, { category: 'scene', name: '厅' });
  core.Assets.update(scene.id, { image_path: f.put('assets/scenes/hall.png', 'SCENE'), status: 'done' });
  core.Shots.update(f.sh.id, { scene_ids: [scene.id] });
  await assert.rejects(pw.runPromptWriteExtraTool(f.ctx, 'save_shot_video_prompt', { shot_id: f.sh.id, video_prompt: f.prompt }), /参考顺序/);
  assert.equal(core.Shots.get(f.sh.id).video_prompt, '');
  await pw.runPromptWriteExtraTool(f.ctx, 'get_shot_prompt_brief', { shot_id: f.sh.id });
  const newPrompt = `${ph(1)} Jiang. ${ph(2)} hall. ${ph(3)} is 江澈's voice (S1).\n<d>[Chinese] 好。</d>`;
  const saved = JSON.parse(await pw.runPromptWriteExtraTool(f.ctx, 'save_shot_video_prompt', { shot_id: f.sh.id, video_prompt: newPrompt }));
  assert.equal(saved.saved, true);
  assert.equal(vc.readVoiceReferenceContract(f.p.id, f.sh.id, core.Shots.get(f.sh.id).video_prompt).references[2].voice.asset_id, f.jc.id);
});
test('原生 write_shot_video_prompt：LLM收到明确音色归属规则，契约随稿保存；写稿期间源变动拒存', async () => {
  const f = fixture();
  core.Shots.update(f.sh.id, { video_prompt: '' });
  llmReply = (request) => {
    assert.match(request.messages.at(-1).content, /音色归属必须逐项明确声明/);
    assert.match(request.messages.at(-1).content, /REF_2__ is 江澈's voice/);
    return f.prompt;
  };
  const result = JSON.parse(await agent.runTool(f.ctx, 'write_shot_video_prompt', { shot_id: f.sh.id }));
  assert.equal(result.shot_id, f.sh.id);
  assert.equal(vc.readVoiceReferenceContract(f.p.id, f.sh.id, f.prompt).origin, 'prompt-write');
  const g = fixture();
  core.Shots.update(g.sh.id, { video_prompt: '' });
  llmReply = () => { g.put('assets/voice/j.wav', 'CHANGED'); return g.prompt; };
  await assert.rejects(agent.runTool(g.ctx, 'write_shot_video_prompt', { shot_id: g.sh.id }), /参考顺序/);
  assert.equal(core.Shots.get(g.sh.id).video_prompt, '');
  llmReply = null;
});
test('显式原生重新写稿可采用新的 SHA，旧契约留档；生产不能自己采用变更', () => {
  const f = fixture(), refs = [...images(1), audio('江澈', 'Jiang Che', 'jiang')];
  const p = `${ph(2)} is Jiang Che's voice (S1).`;
  vc.saveVoiceReferenceContract(f.p.id, f.sh.id, p, refs);
  const changed = structuredClone(refs); changed[1].voiceSource.sha256 = 'f'.repeat(64);
  assert.throws(() => vc.saveVoiceReferenceContract(f.p.id, f.sh.id, p, changed, { origin: 'validated-render' }), /参考顺序/);
  vc.saveVoiceReferenceContract(f.p.id, f.sh.id, p, changed);
  assert.equal(vc.readVoiceReferenceContract(f.p.id, f.sh.id, p).references[1].voice.sha256, 'f'.repeat(64));
  const dir = path.join(core.projectDir(f.p.id), 'reference_contracts', createHash('sha256').update(f.sh.id).digest('hex'));
  assert.ok(fs.readdirSync(dir).some((name) => name.endsWith('.previous.json')));
});
