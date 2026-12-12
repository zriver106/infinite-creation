// 自动绑场景（12-12 审片类 5）：没绑场景的镜按场头地点绑场景母本；缺母本进缺图单、建资产槽，由资产线出图审图。
//   GET  ?chapter=第N章        → 只算不写：{ bound:[{shot, how, ids}], slots:[{place, shots}] }
//   POST { chapter? }          → 写入（写提示词任务开头也会按章自动跑一次）
import { NextResponse } from 'next/server';
import { autoBindScenes } from '@/lib/core/scene-autobind.js';

export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const chapter = new URL(req.url).searchParams.get('chapter') || '';
  return NextResponse.json(autoBindScenes(id, { chapter, dryRun: true }));
}

export async function POST(req, { params }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  return NextResponse.json(autoBindScenes(id, { chapter: String(body.chapter || '') }));
}
