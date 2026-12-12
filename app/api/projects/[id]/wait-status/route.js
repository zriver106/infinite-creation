// 等图状态（巡检读）：每章在等图的镜、资产已就绪能续出的镜、出图端卡住的资产（已派单超过 30 分钟没回图 / 出图工作台没开）。
import { NextResponse } from 'next/server';
import { Projects } from '@/lib/core/index.js';
import { ensureWaitResume, waitStatus, AM_STUCK_MIN } from '@/lib/agent/wait-resume.js';

export const dynamic = 'force-dynamic';

export async function GET(_req, { params }) {
  const { id } = await params;
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  try { ensureWaitResume(); } catch { /* 只读 */ }
  return NextResponse.json({ stuck_after_min: AM_STUCK_MIN, ...waitStatus(id) });
}
