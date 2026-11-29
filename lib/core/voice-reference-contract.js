import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { projectDir } from './config.js';

// This records the existing reference assembler's output, not another reference selector.
const sha = (v) => createHash('sha256').update(v).digest('hex');
const fail = (why) => { throw Object.assign(new Error('音色引用校验失败：' + why + '。请按当前参考素材重新撰写本镜提示词后再生成'), { code: 'VOICE_REFERENCE_MISMATCH' }); };
const norm = (s) => String(s || '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
export function referenceLayout(references = []) {
  return references.map((r, i) => ({ slot: i + 1, type: r.type, label: r.label || '', ...(r.voiceSource ? { voice: r.voiceSource } : {}) }));
}
export function assertReferenceLayout(expected, references) {
  if (JSON.stringify(expected) !== JSON.stringify(referenceLayout(references))) fail('写稿时与当前生产的参考顺序、说话者或音色文件 SHA 已变化');
}

// Accept explicit ownership declarations only. Narrative mentions are not evidence of a binding.
// The Chinese form is the native fallbackVideoPrompt format; English is h3-prompt-writing.
export function voiceDeclarations(prompt) {
  const text = String(prompt || '').replace(/<d>[\s\S]*?<\/d>/g, '');
  const out = [];
  for (const m of text.matchAll(/__MINIMAX_H3_REF_(\d+)__\s*(?:is\s+([^\n.;:]+?)['’]s\s+(?:voice|timbre)\b|(?:[=:：]\s*)?([^\n，,。;；]+?)的(?:声音|音色))/gi)) {
    const tail = text.slice(m.index + m[0].length).match(/^\s*\((S\d+)\)/i);
    out.push({ slot: Number(m[1]), speaker: (m[2] || m[3]).trim(), speakerId: tail?.[1]?.toUpperCase() || '' });
  }
  return out;
}
export function createVoiceReferenceContract(prompt, references, { aliases = {}, origin = 'prompt-write' } = {}) {
  const voices = references.filter((r) => r.voiceSource?.speaker);
  const declarations = voiceDeclarations(prompt);
  if (!voices.length && !declarations.length) return null;
  const ids = new Map();
  for (const d of declarations) {
    const ref = references[d.slot - 1];
    if (!ref || ref.type !== 'audio' || !ref.voiceSource?.speaker) fail('REF_' + d.slot + ' 声明为 ' + d.speaker + ' 的音色，实际不是该角色音频');
    const source = ref.voiceSource;
    const allowed = [source.speaker, source.speaker_en, aliases[source.speaker]].filter(Boolean).map(norm);
    if (!allowed.includes(norm(d.speaker))) fail('REF_' + d.slot + ' 声明说话者 ' + d.speaker + '，实际音色属于 ' + source.speaker);
    if (d.speakerId) {
      const prev = ids.get(d.speakerId);
      if (prev && prev !== source.asset_id) fail(d.speakerId + ' 同时绑定多个角色');
      ids.set(d.speakerId, source.asset_id);
    }
  }
  for (const [i, ref] of references.entries()) {
    if (!ref.voiceSource?.speaker) continue;
    const v = ref.voiceSource;
    if (!v.asset_id || !v.file || !v.size || !/^[a-f0-9]{64}$/.test(v.sha256 || '')) fail('REF_' + (i + 1) + ' 缺音色资产指纹');
    if (!declarations.some((d) => d.slot === i + 1)) fail('REF_' + (i + 1) + '（' + v.speaker + '）缺明确音色归属声明');
    for (const alias of [v.speaker, v.speaker_en, aliases[v.speaker]].filter(Boolean)) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const body = String(prompt).replace(/<d>[\s\S]*?<\/d>/g, '');
      for (const use of body.matchAll(new RegExp('(?:^|[^\\p{L}])' + escaped + '\\s*\\((S\\d+)\\)', 'giu'))) {
        if (!ids.has(use[1].toUpperCase()) || ids.get(use[1].toUpperCase()) !== v.asset_id) fail(alias + ' 的 ' + use[1] + ' 与音色声明不一致');
      }
    }
  }
  return { version: 1, origin, prompt_sha256: sha(String(prompt)), references: referenceLayout(references), aliases, declarations };
}
const contractFile = (pid, sid, prompt) => path.join(projectDir(pid), 'reference_contracts', sha(String(sid)), sha(String(prompt)) + '.json');
export function readVoiceReferenceContract(pid, sid, prompt) {
  const file = contractFile(pid, sid, prompt);
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { fail('已保存的音色引用契约不可读'); }
}
export function saveVoiceReferenceContract(pid, sid, prompt, references, options) {
  const contract = createVoiceReferenceContract(prompt, references, options);
  if (!contract) return null;
  const file = contractFile(pid, sid, prompt);
  // Render paths cannot silently bless a changed source. An explicit prompt-write
  // may adopt the newly checked source, preserving the previous receipt.
  const old = readVoiceReferenceContract(pid, sid, prompt);
  const replace = old && contract.origin === 'prompt-write' && JSON.stringify(old.references) !== JSON.stringify(contract.references);
  if (old && !replace) assertVoiceReferenceContract(old, prompt, references);
  if (!old || replace) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (replace) fs.writeFileSync(file + '.' + sha(JSON.stringify(old)) + '.previous.json', JSON.stringify(old, null, 2));
    const temp = file + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(contract, null, 2));
    fs.renameSync(temp, file);
  }
  return replace ? contract : (old || contract);
}
export function assertVoiceReferenceContract(contract, prompt, references, { transformed = false } = {}) {
  if (!contract) return;
  if (!transformed && contract.prompt_sha256 !== sha(String(prompt))) fail('提示词与保存的音色引用契约不符');
  assertReferenceLayout(contract.references, references);
  createVoiceReferenceContract(prompt, references, { aliases: contract.aliases });
}

// Verify the built native H3 request, including the actual LoadAudio links, before GPU access.
export function assertWorkflowVoiceReferences(wf, spec, params) {
  const contract = params.voice_reference_contract;
  if (!contract) return;
  assertVoiceReferenceContract(contract, params.positive_prompt, params.references);
  const media = spec.media;
  if (!media?.targetNode || media.slots) fail('当前工作流没有可核验的 H3 全能参考槽');
  const inputs = wf[media.targetNode]?.inputs || {};
  const counts = {};
  for (const [i, ref] of params.references.entries()) {
    const ordinal = counts[ref.type] || 0;
    counts[ref.type] = ordinal + 1;
    if (!ref.voiceSource?.speaker) continue;
    if (contract.payload_audio && !contract.payload_audio.some((x) => x.slot === i + 1 && x.filename === ref.filename && x.sha256 === ref.voiceSource.sha256)) fail('实际上传的音色文件与准备阶段不符');
    const prefix = media.fieldsByType?.[ref.type];
    const keys = media.fieldsByType ? (Array.isArray(prefix) ? prefix : [prefix]).filter(Boolean).map((p) => p + ordinal) : [(media.mediaField || 'media_') + (i + 1)];
    if (!keys.length) fail('工作流丢弃了音频 REF_' + (i + 1));
    const field = media.loaders?.audio?.field || 'audio';
    for (const key of keys) {
      const link = inputs[key];
      if (!Array.isArray(link) || wf[link[0]]?.inputs?.[field] !== ref.filename) fail('实际工作流 ' + key + ' 未连接到已核验的音色文件');
    }
    if (!media.fieldsByType && media.typeField !== '' && inputs[(media.typeField ?? 'media_type_') + (i + 1)] !== 'audio') fail('实际工作流音频槽类型错误');
  }
  const role = spec.roles?.positive_prompt;
  if (!role || wf[role.node]?.inputs?.[role.field] !== params.positive_prompt) fail('实际工作流没有使用已校验的提示词');
}
