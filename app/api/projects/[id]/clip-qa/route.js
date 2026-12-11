// 成片验收补验（12-11）：Claude 调不到时出片后的验收记「未验收」，重新登录后在这里一键补。
//   GET  ?chapter=第N章   → { pending: [{ chapter, idx, shot_id, cand }], running }
//   POST { chapter? }     → 后台逐镜补验选用片里没有验收文件的镜；Claude 又调不到就停
import { NextResponse } from 'next/server';
import { loadConfig } from '@/lib/core/config.js';
import { pendingClipQa, recheckClipQa } from '@/lib/agent/clip-qa.js';

export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const chapter = new URL(req.url).searchParams.get('chapter') || '';
  const pending = pendingClipQa(id, chapter);
  return NextResponse.json({ count: pending.length, pending, running: (globalThis.__icClipQaRecheck && globalThis.__icClipQaRecheck.get(id)) || null });
}

export async function POST(req, { params }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const r = await recheckClipQa({ projectId: id, cfg: loadConfig(), report: () => {} }, String(body.chapter || ''));
  return NextResponse.json(r, { status: r.error ? 409 : 200 });
}
