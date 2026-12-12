// 提示词 <d> 里的说话人名机械修复（总导 12-11：第 2、13–15 章 <d> 开头写成「江澈：……」，H3 把名字念了出来）。
// 只去掉每个 <d> 开头的「本镜说话人名＋冒号」，提示词别的字一个不动；改前原稿存进 prompt_history.jsonl（action=fix_d_speaker），
// 写库走 withWriteContext（change_logs 记来源 fix:d_speaker）。不出片，出片另走重出。
import { Shots, withWriteContext, projectDir } from './index.js';
import { appendProjectJsonl } from './rule-book.js';
import { SLANG_SPOKEN } from './subtitle-text.js';
import { stripSpeakerInD, checkDialogueInD, withNarration, shotVoiceText } from './dialogue-d-gate.js';

const BUSY = new Set(['generating', 'queued']);
const slangDialogue = (d) => { let t = String(d || ''); for (const [a, z] of SLANG_SPOKEN) t = t.split(a).join(z); return t; };

/** <d> 里的谐音缩写换成实念字（总导 12-11：16-13 把「我cy」念成字母）。只动 <d> 内，按 SLANG_SPOKEN 对照。 */
export function slangInD(prompt) {
  const removed = [];
  const text = String(prompt || '').replace(/(<d>)([\s\S]*?)(<\/d>)/gi, (all, h, body, t) => {
    let b = body;
    for (const [a, z] of SLANG_SPOKEN) if (b.includes(a)) { removed.push(a + '→' + z); b = b.split(a).join(z); }
    return h + b + t;
  });
  return { text, removed };
}

/** 一镜的修复计划：{ shot_id, chapter, idx, removed, before, after, ok, why } ；没有要修的返回 null。 */
export function planDSpeakerFix(shot, { slang = false } = {}) {
  const before = String((shot && shot.video_prompt) || '');
  if (!before.trim()) return null;
  const dlg = withNarration(shot.dialogue || '', shot.narration);
  let { text: after, removed } = stripSpeakerInD(dlg, before);
  let swapped = [];
  if (slang) { const r = slangInD(after); after = r.text; swapped = r.removed; }
  if (!removed.length && !swapped.length) return null;
  // 核对：改后 = 改前去掉这些前缀，长度差正好等于前缀总长；改后台词门不再报说话人名
  // 换缩写时按「改后 = 改前去前缀再换缩写」逐字比
  const expect = (() => { let t = stripSpeakerInD(dlg, before).text; if (slang) t = slangInD(t).text; return t; })();
  const lenOk = after === expect && (swapped.length ? true : (before.length - after.length === removed.reduce((a, p) => a + p.length, 0) || before.replace(/\s+/g, '').length - after.replace(/\s+/g, '').length === removed.reduce((a, p) => a + p.replace(/\s+/g, '').length, 0)));
  const g = checkDialogueInD(slang ? slangDialogue(dlg) : dlg, after, shotVoiceText(shot));
  const still = g.errors.some((e) => e.code === 'DIALOGUE_SPEAKER_IN_D');
  const ok = lenOk && !still;
  return { shot_id: shot.id, chapter: shot.chapter, idx: shot.idx, removed, swapped, before, after, ok, why: ok ? '' : (!lenOk ? '改前改后差的不只是前缀' : '改后仍有说话人名'), other_gate_errors: g.errors.filter((e) => e.code !== 'DIALOGUE_SPEAKER_IN_D').map((e) => e.code) };
}

/** 对项目（可限定章、镜）跑修复。dryRun 只给计划不写。 */
export function fixDSpeaker(projectId, { chapters = [], shotIds = [], dryRun = true, slang = false } = {}) {
  if (slang && !(shotIds || []).length) throw new Error('换谐音缩写只按指定镜做（shot_ids），不整章扫');
  const chs = new Set((chapters || []).map(String).filter(Boolean));
  const ids = new Set((shotIds || []).map(String).filter(Boolean));
  const shots = Shots.list(projectId).filter((s) => s.status !== 'obsolete' && (!chs.size || chs.has(s.chapter)) && (!ids.size || ids.has(s.id)));
  const fixed = [], skipped = [];
  for (const s of shots) {
    const p = planDSpeakerFix(s, { slang });
    if (!p) continue;
    if (!p.ok) { skipped.push({ ...p, before: undefined, after: undefined }); continue; }
    if (BUSY.has(s.status)) { skipped.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, why: '正在出片，跳过' }); continue; }
    if (!dryRun) {
      const arc = appendProjectJsonl(projectDir(projectId), 'prompt_history.jsonl', { ts: Date.now(), job_id: '', shot_id: s.id, chapter: s.chapter, idx: s.idx, action: 'fix_d_speaker', status: s.status || '', video_path: s.video_path || '', video_prompt: p.before, removed: p.removed, ...(p.swapped.length ? { swapped: p.swapped } : {}) });
      if (arc === false) { skipped.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, why: '原稿存档失败，没改' }); continue; }
      withWriteContext('fix:d_speaker', () => Shots.update(s.id, { video_prompt: p.after }), { job_id: '' });
    }
    fixed.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, removed: p.removed, swapped: p.swapped, other_gate_errors: p.other_gate_errors });
  }
  return { dryRun: !!dryRun, count: fixed.length, fixed, skipped };
}
