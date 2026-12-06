// 待出片积压（总导 12-05）：GET ?chapters=第1章,第2章 → 每镜为什么没在出、按原因分组；
// POST { shot_id, reason, by } → 排片器跳过一镜时记原因（IC 和看门狗能读到，不只是打日志）
import { NextResponse } from 'next/server';
import { Projects } from '@/lib/core/index.js';
import { renderBacklog, recordRenderSkip } from '@/lib/core/render-backlog.js';

export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const ch = new URL(req.url).searchParams.get('chapters');
  return NextResponse.json(renderBacklog(id, { chapters: ch ? ch.split(',').map((x) => x.trim()).filter(Boolean) : null }));
}

export async function POST(req, { params }) {
  const { id } = await params;
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const b = await req.json().catch(() => ({}));
  try { return NextResponse.json(recordRenderSkip(id, b)); } catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
}
