// 提示词 <d> 说话人名机械修复（总导 12-11）。
//   GET  ?chapter=第N章        → 只看计划（每镜要去掉哪些前缀）
//   POST { chapters?, shot_ids?, dry_run? } → dry_run 默认 true；false 才写库（原稿存 prompt_history）
import { NextResponse } from 'next/server';
import { fixDSpeaker } from '@/lib/core/d-speaker-fix.js';

export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const ch = new URL(req.url).searchParams.get('chapter') || '';
  return NextResponse.json(fixDSpeaker(id, { chapters: ch ? [ch] : [], dryRun: true }));
}

export async function POST(req, { params }) {
  const { id } = await params;
  const b = await req.json().catch(() => ({}));
  return NextResponse.json(fixDSpeaker(id, { chapters: b.chapters || [], shotIds: b.shot_ids || [], dryRun: b.dry_run !== false }));
}
