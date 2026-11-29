// Incremental, action-only revision inside the existing script-write task.
// No model-authored full-script overwrite, media mutation or new generation.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Chapters, Shots, Jobs, projectDir, txImmediate, withWriteContext } from '../core/index.js';
import { expressionSwitchValues } from '../shared/index.js';
import { loadBlocking } from '../core/blocking.js';
import { getSceneMaster, sceneMasterForAsset } from '../core/scene-master.js';
import { scriptReadMissing } from './stage-guards.js';
import { loadRuleIndex, RULE_TEXT_LIMIT } from '../core/rule-book.js';

export const revisionHash = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const fail = (message, code = 'SCRIPT_REVISION_CONFLICT') => Object.assign(new Error(message), { code });
const arr = (x) => { if (Array.isArray(x)) return x; try { return JSON.parse(x || '[]'); } catch { return []; } };
const rigOf = (s) => { try { return typeof s.camera_rig === 'string' ? JSON.parse(s.camera_rig) : s.camera_rig; } catch { return null; } };
const editableLine = (s) => /^\s*(?:\[(?:画面|音效|场面状态|衔接|道具说明)[：:]|【(?:表演说明[：:]|衔接→|转换说明)|-\s*(?:站位|状态|跨章接续|道具|场景阶段)[：:]|场头锁定[：:])/.test(s);
const skeleton = (s) => String(s).split('\n').filter((line) => !editableLine(line));
function editableRanges(script) {
  let offset = 0; const ranges = [];
  for (const line of script.split('\n')) {
    if (editableLine(line)) {
      const prev = ranges.at(-1);
      if (prev && prev.end + 1 === offset) prev.end = offset + line.length;
      else ranges.push({ start: offset, end: offset + line.length });
    }
    offset += line.length + 1;
  }
  return ranges;
}
const fields = ['id', 'idx', 'chapter', 'scene_name', 'duration', 'camera', 'visual', 'sub_shots', 'dialogue', 'character_ids', 'costume_ids', 'scene_ids', 'prop_ids', 'camera_rig', 'video_path', 'first_frame', 'last_frame'];
export function revisionInputs(projectId, chapterId) {
  const ch = Chapters.get(chapterId);
  if (!ch || ch.project_id !== projectId) throw fail('修订章节不属于本项目', 'BAD_REVISION');
  const shots = Shots.list(projectId).filter((s) => s.chapter === ch.title).sort((a, b) => a.idx - b.idx || a.id.localeCompare(b.id))
    .map((s) => Object.fromEntries(fields.map((k) => [k, s[k] ?? null])));
  const blocking = loadBlocking(projectId, ch.title);
  const ids = new Set((blocking?.scenes || []).map((s) => s.scene_id).filter(Boolean));
  for (const s of shots) {
    if (rigOf(s)?.scene_id) ids.add(rigOf(s).scene_id);
    for (const id of arr(s.scene_ids)) { const m = sceneMasterForAsset(projectId, id); if (m?.scene_id) ids.add(m.scene_id); }
  }
  const masters = Object.fromEntries([...ids].sort().map((id) => [id, getSceneMaster(projectId, id)?.master || null]));
  return { chapter: { id: ch.id, title: ch.title, novel: ch.novel || '', script: ch.script || '' }, shots, blocking, masters };
}
export function createRevisionSnapshot(projectId, chapterId, preserve = []) {
  const inputs = revisionInputs(projectId, chapterId);
  return revisionSnapshot(inputs, preserve);
}
export function revisionSnapshot(inputs, preserve = []) {
  if (!inputs.chapter.script.trim()) throw fail('增量修订需要已有剧本', 'BAD_REVISION');
  if (!Array.isArray(preserve) || preserve.length > 100 || preserve.some((s) => typeof s !== 'string' || !s.trim())) throw fail('preserve 必须是非空原文片段数组（最多100项）', 'BAD_REVISION');
  const spans = preserve.map((text) => {
    const start = inputs.chapter.script.indexOf(text);
    if (start < 0 || inputs.chapter.script.indexOf(text, start + 1) >= 0) throw fail('preserve 原文片段必须在当前剧本唯一命中', 'BAD_REVISION');
    return { text, start, end: start + text.length, hash: revisionHash(text) };
  });
  const contract = { inputs, preserve: spans, editable: editableRanges(inputs.chapter.script) };
  return { ...contract, source_hash: revisionHash(inputs), hash: revisionHash(contract) };
}
const revisionDir = (pid, jid) => path.join(projectDir(pid), 'script_revisions', jid);
export function storeRevisionSnapshot(projectId, jobId, snapshot) {
  const dir = revisionDir(projectId, jobId); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' });
}
function revisionTask(ctx, { writing = false } = {}) {
  const job = ctx?.jobId && Jobs.get(ctx.jobId); const cp = job?.checkpoint;
  if (!job || job.projectId !== ctx.projectId || job.type !== 'script-write' || cp?.scriptMode !== 'revise'
      || !cp.revision?.chapter_id || ![cp.chapter, cp.revision.chapter_id].includes(ctx.chapter)
      || job.status !== 'running' || ctx.isAborted?.()) throw fail('不属于当前活动的本章 revise 任务', 'BAD_REVISION_TASK');
  if (writing && cp.revision.receipt) throw fail('本修订任务已经保存，不可重复写入', 'REVISION_ALREADY_SAVED');
  const snapshot = JSON.parse(fs.readFileSync(path.join(revisionDir(ctx.projectId, job.id), 'snapshot.json'), 'utf8'));
  if (snapshot.hash !== cp.revision.hash || revisionHash({ inputs: snapshot.inputs, preserve: snapshot.preserve, editable: snapshot.editable }) !== snapshot.hash
      || revisionHash(snapshot.inputs) !== snapshot.source_hash || snapshot.inputs.chapter.id !== cp.revision.chapter_id) throw fail('修订快照不完整或版本不符');
  return { job, cp, snapshot };
}
function requireRules(ctx) {
  const missing = scriptReadMissing(ctx, expressionSwitchValues(ctx.project), loadRuleIndex('adapt-rules'), { sampleRef: '剧本样稿.md', onceRefs: ['叙述转换方法.md'] });
  if (missing.length) throw fail('先读完本章剧本规则：' + missing.join('、'), 'REVISION_RULES_UNREAD');
}
function output(value) {
  const text = JSON.stringify(value);
  if (text.length > RULE_TEXT_LIMIT) throw fail('本次修订上下文超过40000字，请减小limit或使用from/to分段读取', 'REVISION_CONTEXT_TOO_LARGE');
  return text;
}
export function getScriptRevisionContext(ctx, args = {}) {
  const { snapshot } = revisionTask(ctx); requireRules(ctx);
  const { inputs } = snapshot; const section = args.section || 'chapter';
  let result; let readKeys;
  if (section === 'chapter') {
    result = { chapter_id: inputs.chapter.id, title: inputs.chapter.title, script: inputs.chapter.script, novel: inputs.chapter.novel, preserve: snapshot.preserve, editable_ranges: snapshot.editable,
      shot_count: inputs.shots.length, scene_ids: Object.keys(inputs.masters), rule: '仅改动作/场头/衔接段；所有其他行（含对白、旁白及归属）逐字锁定。以snapshot_hash提交唯一old/new；不交全文，不改原著、分镜、站位或媒体。' };
    readKeys = ['chapter'];
  } else if (section === 'shots') {
    const offset = Math.max(0, Math.floor(Number(args.offset) || 0)); const limit = Math.max(1, Math.min(5, Math.floor(Number(args.limit) || 1)));
    result = { total: inputs.shots.length, offset, shots: inputs.shots.slice(offset, offset + limit) };
    readKeys = result.shots.map((s) => 'shot:' + s.id);
  } else if (section === 'blocking') { result = inputs.blocking; readKeys = ['blocking']; }
  else if (section === 'master') {
    if (!Object.hasOwn(inputs.masters, args.scene_id)) throw fail('本章快照中没有该母本', 'BAD_REVISION');
    result = inputs.masters[args.scene_id];
    readKeys = ['master:' + args.scene_id];
  } else throw fail('section 只能是chapter/shots/blocking/master', 'BAD_REVISION');
  // Large single sections remain readable without silent truncation.
  const noteRead = () => {
    if (!ctx.scriptRevisionRead || ctx.scriptRevisionRead.hash !== snapshot.hash) ctx.scriptRevisionRead = { hash: snapshot.hash, keys: new Set(), chunks: new Map() };
    for (const key of readKeys) ctx.scriptRevisionRead.keys.add(key);
  };
  if (args.from != null || args.to != null) {
    const lines = JSON.stringify(result, null, 2).split('\n');
    const from = Number(args.from), to = Number(args.to);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > lines.length) throw fail('from/to须为有效闭区间行号', 'BAD_REVISION');
    const rendered = output({ snapshot_hash: snapshot.hash, section, total_lines: lines.length, from, to, text: lines.slice(from - 1, to).join('\n') });
    if (!ctx.scriptRevisionRead || ctx.scriptRevisionRead.hash !== snapshot.hash) ctx.scriptRevisionRead = { hash: snapshot.hash, keys: new Set(), chunks: new Map() };
    const key = readKeys.join('|'); const seen = ctx.scriptRevisionRead.chunks.get(key) || new Set();
    for (let i = from; i <= to; i++) seen.add(i);
    ctx.scriptRevisionRead.chunks.set(key, seen);
    if (seen.size === lines.length) noteRead();
    return rendered;
  }
  const rendered = JSON.stringify({ snapshot_hash: snapshot.hash, section, data: result });
  if (rendered.length > RULE_TEXT_LIMIT) return output({ snapshot_hash: snapshot.hash, section, total_lines: JSON.stringify(result, null, 2).split('\n').length, chars: rendered.length, read_with: 'from/to按行分段读取本section，shots可减小limit；没有截断或交付正文。' });
  noteRead(); return rendered;
}
export function assembleScriptRevision(snapshot, replacements) {
  if (!Array.isArray(replacements) || !replacements.length || replacements.length > 100) throw fail('需要1–100条非空动作替换', 'BAD_REVISION');
  const original = snapshot.inputs.chapter.script;
  const edits = replacements.map((r) => {
    if (!r || typeof r.old !== 'string' || !r.old.trim() || typeof r.new !== 'string' || r.old === r.new || typeof r.reason !== 'string' || !r.reason.trim()) throw fail('每条替换须有非空old、不同的new及reason', 'BAD_REVISION');
    const start = original.indexOf(r.old), end = start + r.old.length;
    if (start < 0 || original.indexOf(r.old, start + 1) >= 0) throw fail('old必须在快照原文唯一命中', 'BAD_REVISION');
    if (!snapshot.editable.some((s) => start >= s.start && end <= s.end)) throw fail('只能替换动作/场头/衔接段，不得改对白、旁白或其他锁定文本', 'REVISION_PROTECTED');
    if (snapshot.preserve.some((s) => start < s.end && end > s.start)) throw fail('替换触及preserve保留片段', 'REVISION_PROTECTED');
    return { ...r, start, end };
  }).sort((a, b) => a.start - b.start);
  for (let i = 1; i < edits.length; i++) if (edits[i].start < edits[i - 1].end) throw fail('替换范围重叠或重复', 'BAD_REVISION');
  let script = original;
  for (const e of [...edits].reverse()) script = script.slice(0, e.start) + e.new + script.slice(e.end);
  if (!script.trim() || script === original) throw fail('没有有效修订', 'BAD_REVISION');
  if (JSON.stringify(skeleton(script)) !== JSON.stringify(skeleton(original))) throw fail('对白/旁白、归属或其他锁定行发生变化；只准动作段修订', 'REVISION_PROTECTED');
  for (const p of snapshot.preserve) if (!script.includes(p.text) || script.indexOf(p.text) !== script.lastIndexOf(p.text)) throw fail('保留段被改动或复制', 'REVISION_PROTECTED');
  return { script, edits };
}
export function saveScriptRevision(ctx, args = {}) {
  const { job, cp, snapshot } = revisionTask(ctx, { writing: true }); requireRules(ctx);
  if (Object.hasOwn(args, 'script')) throw fail('revise不接受任意全文，只接受replacements', 'BAD_REVISION');
  if (Object.keys(args).some((k) => !['snapshot_hash', 'replacements'].includes(k))) throw fail('修订目标只能来自当前任务，不接受chapter/job_id等额外写入参数', 'BAD_REVISION');
  if (args.snapshot_hash !== snapshot.hash) throw fail('snapshot_hash不匹配，请重新读取修订上下文');
  const need = ['chapter', 'blocking', ...snapshot.inputs.shots.map((s) => 'shot:' + s.id), ...Object.keys(snapshot.inputs.masters).map((id) => 'master:' + id)];
  if (ctx.scriptRevisionRead?.hash !== snapshot.hash || need.some((k) => !ctx.scriptRevisionRead.keys.has(k))) throw fail('先通过get_script_revision_context读完旧剧本/原著、本章分镜、站位和母本；未读上下文不能保存', 'REVISION_CONTEXT_UNREAD');
  const { script, edits } = assembleScriptRevision(snapshot, args.replacements);
  const verify = () => { if (revisionHash(revisionInputs(ctx.projectId, cp.revision.chapter_id)) !== snapshot.source_hash) throw fail('剧本、原著、分镜、站位或母本已变化；未保存，请重新发起修订'); };
  verify();
  const archive = path.join(revisionDir(ctx.projectId, job.id), 'before-save.json');
  const receipt = { job_id: job.id, chapter_id: cp.revision.chapter_id, before_hash: snapshot.hash, script_sha256: revisionHash(script), replacements: edits.length, chars: script.length, at: Date.now(), input_consistency: '保存前两次复核输入版本；blocking/母本文件不属于数据库事务，不保证跨文件并发修改原子隔离。' };
  // A successfully written prepared record must exist before any DB update.
  // File-backed blocking/masters are checked twice, not locked by this DB tx.
  // The committed receipt is stored atomically with the script in the job row.
  fs.writeFileSync(archive, JSON.stringify({ status: 'prepared_not_committed', snapshot, edits, proposed_script: script, receipt }, null, 2) + '\n');
  withWriteContext('agent:revise_chapter_script', () => txImmediate(() => {
    const fresh = revisionTask(ctx, { writing: true }); verify();
    Chapters.update(cp.revision.chapter_id, { script });
    Jobs.update(job.id, { checkpoint: { ...fresh.cp, revision: { ...fresh.cp.revision, receipt } } });
  }), { job_id: job.id, revision_hash: snapshot.hash });
  return JSON.stringify({ saved: true, ...receipt, archive: 'script_revisions/' + job.id + '/before-save.json', media_changed: false });
}

export const SCRIPT_REVISE_TOOLS = new Set(['get_script_revision_context', 'revise_chapter_script']);
export const SCRIPT_REVISE_DEFS = [
  { type: 'function', function: { name: 'get_script_revision_context', description: 'revise任务：先读规则，再分项读取旧剧本/原著、完整分镜、权威站位及母本快照；支持分页/按行读取，返回snapshot_hash。', parameters: { type: 'object', properties: { section: { type: 'string', enum: ['chapter', 'shots', 'blocking', 'master'] }, offset: { type: 'integer' }, limit: { type: 'integer' }, scene_id: { type: 'string' }, from: { type: 'integer' }, to: { type: 'integer' } } } } },
  { type: 'function', function: { name: 'revise_chapter_script', description: '只保存当前revise任务的唯一old/new动作替换；对白、旁白、归属、保留段及输入版本须不变。禁止提交全文。', parameters: { type: 'object', additionalProperties: false, properties: { snapshot_hash: { type: 'string' }, replacements: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { old: { type: 'string' }, new: { type: 'string' }, reason: { type: 'string' } }, required: ['old', 'new', 'reason'] } } }, required: ['snapshot_hash', 'replacements'] } } },
];
