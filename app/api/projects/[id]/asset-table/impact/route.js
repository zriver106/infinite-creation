// 影响报告：GET /api/projects/:id/asset-table/impact?asset_id=...（改描述、换主图之前先看：几集几镜、已写提示词、已出片、已交付）
import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { Projects, ShotVideos, readDeliveryLog, readDeliverySettings } from '@/lib/core/index.js';
import { impactReport } from '@/lib/core/asset-table.js';

export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const aid = new URL(req.url).searchParams.get('asset_id') || '';
  const eps = new Set(readDeliveryLog(id, 100000).filter((e) => e && e.status === 'ok' && e.ep != null).map((e) => Number(e.ep)));
  // 交付目录里已有 EPn.mp4 的也算已交付（主交付里是旧流程片时，换资产同样要重制覆盖）
  try { const dir = readDeliverySettings(Projects.get(id)).dir; if (dir) for (const f of fs.readdirSync(dir)) { const m = /^EP(\d+)\.mp4$/i.exec(f); if (m && fs.statSync(path.join(dir, f)).isFile()) eps.add(Number(m[1])); } } catch { /* 读不到交付目录不挡 */ }
  const r = impactReport(id, aid, { deliveredEps: eps, listVideos: (sid) => ShotVideos.listByShot(sid) });
  if (!r) return NextResponse.json({ error: '资产不存在或不属于本项目' }, { status: 404 });
  return NextResponse.json(r);
}
