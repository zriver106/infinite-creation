import { NextResponse } from 'next/server';
import { Chapters, Shots, withWriteContext } from '@/lib/core/index.js';
import { tx } from '@/lib/core/db.js';
import { planConvertInserts, applyConvertInserts } from '@/lib/core/insert-convert.js';
import { activeJobOfChapter } from '@/lib/agent/index.js';
import { startReviewFix } from '@/lib/agent/review-fix.js';

export const dynamic = 'force-dynamic';

// 全屏插入镜转人物镜（总导 12-13）：POST { shot_ids?, keep_ids?, dry_run? }
// shot_ids 不传＝本章全部插入镜；keep_ids：例外保留全屏的镜（改 1.5 秒，本机母版合成重出）——现行口径一个都不留（总导 12-13），默认不传。
// 转的镜：标普通镜、清旧提示词、改硬切 → 交 review-fix（不带意见）：按改编规则书 S-030 改画面 → 按 H3 规则书写提示词 → 480p 出片 → 验收选用，
// 两轮没过走兜底；承接的下一镜跟着重出。
export async function POST(req, { params }) {
  const { id, cid } = await params;
  const ch = Chapters.get(cid);
  if (!ch || ch.project_id !== id) return NextResponse.json({ error: '章节不存在' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const plan = planConvertInserts(Shots.list(id).filter((s) => s.chapter === ch.title), { shotIds: Array.isArray(body.shot_ids) ? body.shot_ids : null, keepIds: Array.isArray(body.keep_ids) ? body.keep_ids : [] });
  const preview = { convert: plan.convert.map(({ shot, kind }) => ({ id: shot.id, idx: shot.idx, kind, visual: String(shot.visual || '').slice(0, 40) })), keep: plan.keep.map((s) => ({ id: s.id, idx: s.idx })) };
  if (body.dry_run) return NextResponse.json({ chapter: ch.title, dry_run: true, ...preview });
  if (!plan.convert.length && !plan.keep.length) return NextResponse.json({ error: '本章没有全屏插入镜', code: 'NOTHING' }, { status: 409 });
  if (activeJobOfChapter(id, ch.title)) return NextResponse.json({ error: '本章正在运行任务，等任务结束再转' }, { status: 409 });
  try {
    const applied = await withWriteContext('POST /api/projects/:id/chapters/:cid/convert-inserts', async () => tx(() => applyConvertInserts(id, ch.title, plan)));
    const ids = [...applied.converted.map((x) => x.id), ...applied.kept.map((x) => x.id)];
    if (!ids.length) return NextResponse.json({ chapter: ch.title, ...applied, job: null });
    const r = startReviewFix({ projectId: id, chapter: ch.title, ruleOnly: true, shotIds: ids });
    return NextResponse.json({ chapter: ch.title, ...applied, job: r.job || r });
  } catch (e) {
    const code = e && e.code;
    return NextResponse.json({ error: e.message, code }, { status: code === 'BUSY' ? 409 : 500 });
  }
}
