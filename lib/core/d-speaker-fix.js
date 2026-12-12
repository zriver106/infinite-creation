// 提示词 <d> 里的说话人名机械修复（总导 12-11：第 2、13–15 章 <d> 开头写成「江澈：……」，H3 把名字念了出来）。
// 只去掉每个 <d> 开头的「本镜说话人名＋冒号」，提示词别的字一个不动；改前原稿存进 prompt_history.jsonl（action=fix_d_speaker），
// 写库走 withWriteContext（change_logs 记来源 fix:d_speaker）。不出片，出片另走重出。
import { Shots, withWriteContext, projectDir } from './index.js';
import { appendProjectJsonl } from './rule-book.js';
import { stripSpeakerInD, checkDialogueInD, withNarration, shotVoiceText } from './dialogue-d-gate.js';

const BUSY = new Set(['generating', 'queued']);

/** 一镜的修复计划：{ shot_id, chapter, idx, removed, before, after, ok, why } ；没有要修的返回 null。 */
export function planDSpeakerFix(shot) {
  const before = String((shot && shot.video_prompt) || '');
  if (!before.trim()) return null;
  const dlg = withNarration(shot.dialogue || '', shot.narration);
  const { text: after, removed } = stripSpeakerInD(dlg, before);
  if (!removed.length) return null;
  // 核对：改后 = 改前去掉这些前缀，长度差正好等于前缀总长；改后台词门不再报说话人名
  const lenOk = before.length - after.length === removed.reduce((a, p) => a + p.length, 0) || before.replace(/\s+/g, '').length - after.replace(/\s+/g, '').length === removed.reduce((a, p) => a + p.replace(/\s+/g, '').length, 0);
  const g = checkDialogueInD(dlg, after, shotVoiceText(shot));
  const still = g.errors.some((e) => e.code === 'DIALOGUE_SPEAKER_IN_D');
  const ok = lenOk && !still;
  return { shot_id: shot.id, chapter: shot.chapter, idx: shot.idx, removed, before, after, ok, why: ok ? '' : (!lenOk ? '改前改后差的不只是前缀' : '改后仍有说话人名'), other_gate_errors: g.errors.filter((e) => e.code !== 'DIALOGUE_SPEAKER_IN_D').map((e) => e.code) };
}

/** 对项目（可限定章、镜）跑修复。dryRun 只给计划不写。 */
export function fixDSpeaker(projectId, { chapters = [], shotIds = [], dryRun = true } = {}) {
  const chs = new Set((chapters || []).map(String).filter(Boolean));
  const ids = new Set((shotIds || []).map(String).filter(Boolean));
  const shots = Shots.list(projectId).filter((s) => s.status !== 'obsolete' && (!chs.size || chs.has(s.chapter)) && (!ids.size || ids.has(s.id)));
  const fixed = [], skipped = [];
  for (const s of shots) {
    const p = planDSpeakerFix(s);
    if (!p) continue;
    if (!p.ok) { skipped.push({ ...p, before: undefined, after: undefined }); continue; }
    if (BUSY.has(s.status)) { skipped.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, why: '正在出片，跳过' }); continue; }
    if (!dryRun) {
      const arc = appendProjectJsonl(projectDir(projectId), 'prompt_history.jsonl', { ts: Date.now(), job_id: '', shot_id: s.id, chapter: s.chapter, idx: s.idx, action: 'fix_d_speaker', status: s.status || '', video_path: s.video_path || '', video_prompt: p.before, removed: p.removed });
      if (arc === false) { skipped.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, why: '原稿存档失败，没改' }); continue; }
      withWriteContext('fix:d_speaker', () => Shots.update(s.id, { video_prompt: p.after }), { job_id: '' });
    }
    fixed.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, removed: p.removed, other_gate_errors: p.other_gate_errors });
  }
  return { dryRun: !!dryRun, count: fixed.length, fixed, skipped };
}
