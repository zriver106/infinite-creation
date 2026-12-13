import { NextResponse } from 'next/server';
import { Chapters, withWriteContext } from '@/lib/core/index.js';
import { dropInserts } from '@/lib/core/drop-inserts.js';
import { submitPromptWriteJob, activeJobOfChapter } from '@/lib/agent/index.js';
import { broadcast } from '@/lib/ws.js';

export const dynamic = 'force-dynamic';

// 撤掉本章全屏插入镜（Andy 12-13）：POST { dry_run?, keep?: [shot_id]（最多 3 个，不连着）, rewrite?: 默认 true }
// 插入镜作废（可在分镜页「恢复」），前后人物镜交 IC 按现行规则重写提示词（不带意见）；之后照常「出片」。
export async function POST(req, { params }) {
  const { id, cid } = await params;
  const ch = Chapters.get(cid);
  if (!ch || ch.project_id !== id) return NextResponse.json({ error: '章节不存在' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  if (!body.dry_run && activeJobOfChapter(id, ch.title)) return NextResponse.json({ error: '本章正在运行任务，等任务结束再撤' }, { status: 409 });
  try {
    const r = body.dry_run ? dropInserts(id, ch.title, { keep: body.keep, dryRun: true })
      : await withWriteContext('POST /api/projects/:id/chapters/:cid/drop-inserts', async () => dropInserts(id, ch.title, { keep: body.keep }));
    let job = null;
    if (!body.dry_run && body.rewrite !== false && r.neighbors.length) {
      job = submitPromptWriteJob({ projectId: id, chapter: ch, onProgress: (patch) => broadcast(patch), shotIds: r.neighbors }).job;
    }
    return NextResponse.json({ chapter: ch.title, ...r, job });
  } catch (e) {
    const code = e && e.code;
    return NextResponse.json({ error: e.message, code }, { status: ['KEEP_TOO_MANY', 'KEEP_ADJACENT'].includes(code) ? 400 : code === 'CHAPTER_BUSY' ? 409 : 500 });
  }
}
