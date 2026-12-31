// 交付目录设置（按项目）：projects.context 的 delivery_dir / delivery_enabled 两个键，Projects.setContextKey 单键合并。
// 界面只在「系统设置 - 通用配置」里（带项目选择），项目设置弹窗里不重复放。
// GET 另外带回最近 10 条交付记录（logs/delivery.jsonl），给界面显示「交付失败」。
import { NextResponse } from 'next/server';
import path from 'node:path';
import {
  Projects, withWriteContext, readDeliverySettings, readDeliveryLog,
  DELIVERY_DIR_KEY, DELIVERY_ENABLED_KEY, DELIVERY_PREVIEW_KEY, DELIVERY_UPSCALE_KEY, DELIVERY_UPSCALE_MODES,
} from '@/lib/core/index.js';
import { validateDeliveryDir } from '@/lib/core/delivery-copy.js';

export const dynamic = 'force-dynamic';

function payload(id) {
  const p = Projects.get(id);
  return { ...readDeliverySettings(p), canvas: ((p && p.context) || {}).export_canvas === 'source' ? 'source' : '1080', stale_gate: ((p && p.context) || {}).stale_gate || 'auto', log: readDeliveryLog(id, 10) };
}

export async function GET(_req, { params }) {
  const { id } = await params;
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  return NextResponse.json(payload(id));
}

// body: { dir?: string（空串 = 清空，不交付）, enabled?: boolean,
//         preview?: string（预出片标签如 '480p'：交到 交付目录\EP<N>.mp4、原尺寸；空串 = 正式交付 EP<N>.mp4 1080/30）,
//         canvas?: 'source' | '1080'（导出合成画布：source 按片段原尺寸，1080 放大到 1920×1080） }
export async function PUT(req, { params }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const writes = [];
  if (body && body.dir !== undefined) {
    if (typeof body.dir !== 'string') return NextResponse.json({ error: 'dir 必须是字符串' }, { status: 400 });
    const raw = body.dir.trim();
    if (raw) {
      const v = validateDeliveryDir(raw);
      if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
      writes.push([DELIVERY_DIR_KEY, path.resolve(v.dir)]);
    } else {
      writes.push([DELIVERY_DIR_KEY, '']);
    }
  }
  if (body && body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') return NextResponse.json({ error: 'enabled 只能是 true / false' }, { status: 400 });
    writes.push([DELIVERY_ENABLED_KEY, body.enabled]);
  }
  if (body && body.preview !== undefined) {
    if (typeof body.preview !== 'string' || !/^([0-9a-z]{1,12})?$/i.test(body.preview.trim())) return NextResponse.json({ error: 'preview 是 1–12 位字母数字标签（如 480p），空串 = 正式交付' }, { status: 400 });
    writes.push([DELIVERY_PREVIEW_KEY, body.preview.trim()]);
  }
  if (body && body.canvas !== undefined) {
    if (body.canvas !== 'source' && body.canvas !== '1080') return NextResponse.json({ error: "canvas 只能是 'source' / '1080'" }, { status: 400 });
    writes.push(['export_canvas', body.canvas]);
  }
  if (body && body.stale_gate !== undefined) {
    if (!['auto', 'warn', 'block'].includes(body.stale_gate)) return NextResponse.json({ error: "stale_gate 只能是 'auto' / 'warn' / 'block'（剧本已变、分镜过期时导出：auto＝480p 预出片提醒、720p 及以上或正式交付拦）" }, { status: 400 });
    writes.push(['stale_gate', body.stale_gate]);
  }
  if (body && body.upscale !== undefined) {
    if (!DELIVERY_UPSCALE_MODES.includes(body.upscale)) return NextResponse.json({ error: "upscale 只能是 'lanczos' / 'local_1080p'" }, { status: 400 });
    writes.push([DELIVERY_UPSCALE_KEY, body.upscale]);
  }
  if (!writes.length) return NextResponse.json({ error: '缺少 dir / enabled / preview / upscale / canvas / stale_gate' }, { status: 400 });
  return withWriteContext('PUT /api/projects/:id/delivery', () => {
    for (const [k, v] of writes) Projects.setContextKey(id, k, v);
    return NextResponse.json(payload(id));
  });
}
