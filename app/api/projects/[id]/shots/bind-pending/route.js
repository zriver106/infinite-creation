// 按名字回填资产（需求定稿第四节 11）：资产线建好资产后，把拆镜时记下的待建名字绑回各子镜头。
// POST /api/projects/:id/shots/bind-pending  body { chapter?: "第2章" } → { bound:[{shot,names}], left:[{shot,names}] }
import { NextResponse } from 'next/server';
import { Projects, withWriteContext } from '@/lib/core/index.js';
import { bindPendingNames } from '@/lib/core/pending-names.js';

export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const r = withWriteContext('POST /api/projects/:id/shots/bind-pending', () => bindPendingNames(id, { chapter: String(body.chapter || '') }));
  return NextResponse.json(r);
}
