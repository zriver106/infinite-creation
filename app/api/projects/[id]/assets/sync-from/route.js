// 资产增量同步（站位 12-04）：POST { source, asset_ids?, since?, dry_run? } → 先 dry_run:true 看清单，再执行。目标是 URL 里的项目。
import { NextResponse } from 'next/server';
import { withWriteContext } from '@/lib/core/index.js';
import { syncAssetsFrom } from '@/lib/core/asset-sync.js';

export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  let body = {};
  try { body = await req.json(); } catch { body = {}; }
  if (!body.source) return NextResponse.json({ error: '缺少 source（源项目 id）' }, { status: 400 });
  try {
    const opts = { source: String(body.source), assetIds: Array.isArray(body.asset_ids) ? body.asset_ids : null, since: body.since != null ? Number(body.since) : null, dryRun: body.dry_run === true };
    const r = opts.dryRun ? syncAssetsFrom(id, opts) : withWriteContext('POST /api/projects/:id/assets/sync-from', () => syncAssetsFrom(id, opts));
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: e.code === 'NOT_FOUND' ? 404 : e.code === 'BAD_REQUEST' ? 400 : 500 });
  }
}
