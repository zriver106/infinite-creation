// 描述和主图一致性核对（视觉模型，后台跑）：POST /api/projects/:id/asset-table/check  body: { asset_ids?: string[], all?: boolean }
// 不传 asset_ids：核对还没核过、或描述/主图改过的人物、服装、年龄变体；all=true 全部重核。结果存进资产 params.desc_check。
import { NextResponse } from 'next/server';
import { Projects } from '@/lib/core/index.js';
import { startDescCheck } from '@/lib/agent/asset-table-check.js';

export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const r = startDescCheck(id, { assetIds: Array.isArray(body.asset_ids) ? body.asset_ids.map(String) : null, all: body.all === true });
  return NextResponse.json(r, { status: r.started ? 202 : 409 });
}
