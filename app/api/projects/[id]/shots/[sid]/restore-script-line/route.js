import { NextResponse } from 'next/server';
import { Chapters, Shots, Assets, withWriteContext, currentBatchId, projectDir, validateShotContent } from '@/lib/core/index.js';
import { appendProjectJsonl } from '@/lib/core/rule-book.js';
import { planRestoreScriptLine, RESTORE_SCRIPT_LINE_SOURCE } from '@/lib/core/restore-script-line.js';

export const dynamic = 'force-dynamic';

// 补回剧本里有、分镜里丢了的一句台词（总导 12-16 第9章第14镜）。
// body: { line: "说话人：台词（照剧本原文）", duration?: 秒, position?: 'start'|'end', dry_run?: true }
// 只改本镜 dialogue（和 duration）；一个批次，change_logs 可回滚；prompt_history.jsonl 记 action=restore_script_line。
// 提示词不在这里写：本镜挂审片意见进返修批次，由返修按现行规则书重写提示词。
export async function POST(req, { params }) {
  const { id, sid } = await params;
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== id) return NextResponse.json({ error: '分镜不存在' }, { status: 404 });
  let body = {};
  try { const t = await req.text(); body = t && t.trim() ? JSON.parse(t) : {}; } catch { return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 }); }
  const ch = Chapters.list(id).find((c) => c.title === shot.chapter);
  if (!ch) return NextResponse.json({ error: '章节不存在：' + shot.chapter }, { status: 404 });
  const chapterShots = Shots.list(id).filter((s) => s.chapter === shot.chapter);
  const plan = planRestoreScriptLine({
    shot, chapterShots, script: ch.script || '', line: body.line, duration: body.duration, position: body.position === 'start' ? 'start' : 'end',
    assetNameOf: (aid) => { const a = Assets.get(aid); return a ? a.name : ''; },
  });
  if (!plan.ok) return NextResponse.json({ error: plan.errors.join('；'), code: 'BAD_RESTORE' }, { status: 400 });
  const contentErrors = validateShotContent(plan.patch, shot);
  if (contentErrors.length) return NextResponse.json({ error: contentErrors.join('；'), code: 'BAD_RESTORE' }, { status: 400 });
  const preview = { shot_id: sid, idx: shot.idx, chapter: shot.chapter, before: { dialogue: shot.dialogue || '', duration: shot.duration }, after: { dialogue: plan.patch.dialogue, duration: plan.patch.duration ?? shot.duration } };
  if (body.dry_run) return NextResponse.json({ dry_run: true, ...preview });
  let batchId = '';
  const saved = await withWriteContext(RESTORE_SCRIPT_LINE_SOURCE, async () => { batchId = currentBatchId(); return Shots.update(sid, plan.patch); });
  appendProjectJsonl(projectDir(id), 'prompt_history.jsonl', { ts: Date.now(), job_id: '', batch_id: batchId, shot_id: sid, chapter: shot.chapter, idx: shot.idx, action: 'restore_script_line', line: plan.line, dialogue: preview.before.dialogue, new_dialogue: plan.patch.dialogue, duration: preview.before.duration, new_duration: preview.after.duration });
  return NextResponse.json({ ok: true, batch_id: batchId, ...preview, shot: { id: saved && saved.id, dialogue: saved && saved.dialogue, duration: saved && saved.duration } });
}
