// 全局资产表 一期（只读）：GET /api/projects/:id/asset-table
// 每个资产：主图、描述、状态、出场的集和镜（由分镜绑定推出）、版本、被引用清单、待更新、描述和图一致性、问题列表。
import { NextResponse } from 'next/server';
import { Projects } from '@/lib/core/index.js';
import { buildAssetTable } from '@/lib/core/asset-table.js';
import { checkRunning } from '@/lib/agent/asset-table-check.js';

export const dynamic = 'force-dynamic';

export async function GET(_req, { params }) {
  const { id } = await params;
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  return NextResponse.json({ ...buildAssetTable(id), check_running: checkRunning(id) });
}
