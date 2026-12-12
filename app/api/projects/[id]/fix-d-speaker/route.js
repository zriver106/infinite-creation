// 提示词 <d> 说话人名机械修复（总导 12-11）。
//   GET  ?chapter=第N章        → 只看计划（每镜要去掉哪些前缀）
//   POST { chapters?, shot_ids?, dry_run?, slang? }（slang=true 时 <d> 里谐音缩写换实念字，只按 shot_ids） → dry_run 默认 true；false 才写库（原稿存 prompt_history）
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
  try { return NextResponse.json(fixDSpeaker(id, { chapters: b.chapters || [], shotIds: b.shot_ids || [], dryRun: b.dry_run !== false, slang: b.slang === true })); }
  catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
}
