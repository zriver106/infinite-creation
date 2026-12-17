// 复制项目做测试副本（总导 12-04）：POST { name?, chapters?: string[], with_scripts?: boolean, shots?: { '第N章': [镜号…] }（只带这些镜的分镜，不带视频） } → { project_id, ... }。原项目只读。
import { NextResponse } from 'next/server';
import { withWriteContext } from '@/lib/core/index.js';
import { copyProjectForTest } from '@/lib/core/project-copy.js';

export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  let body = {};
  try { body = await req.json(); } catch { body = {}; }
  try {
    const r = withWriteContext('POST /api/projects/:id/copy', () => copyProjectForTest(id, { name: body.name, chapters: Array.isArray(body.chapters) ? body.chapters : null, withScripts: body.with_scripts !== false, shots: body.shots && typeof body.shots === 'object' ? body.shots : null }));
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: e.code === 'NOT_FOUND' ? 404 : e.code === 'BAD_CHAPTERS' ? 400 : 500 });
  }
}
