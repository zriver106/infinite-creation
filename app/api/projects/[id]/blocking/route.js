// 站位表（总导 11-28：站位表进 IC，人物位置的唯一数据来源；数据由站位会话出）。
//   GET ?chapter=第17章            → 这一章的站位表（没有返回 404）
//   PUT { chapter, scenes:[…] } 或站位会话的草案数组 → 校验（母本、座位号、镜号区间）后整章写入；旧版存 blocking/history/。格式见 lib/core/blocking.js
import { NextResponse } from 'next/server';
import { withWriteContext } from '@/lib/core/index.js';
import { normalizeBlocking, saveBlocking, loadBlocking, fromDraftFormat } from '@/lib/core/blocking.js';

export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const chapter = new URL(req.url).searchParams.get('chapter') || '';
  const doc = loadBlocking(id, chapter);
  if (!doc) return NextResponse.json({ error: '这一章还没有站位表：' + chapter }, { status: 404 });
  return NextResponse.json(doc);
}

export async function PUT(req, { params }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  // 站位会话的草案格式（一章一个数组，每场带 entries / moves / empty_seats）也收，先转成本格式
  const input = Array.isArray(body) || (body && Array.isArray(body.scenes) && body.scenes.some((x) => x && x.entries)) ? fromDraftFormat(id, Array.isArray(body) ? body : body.scenes) : body;
  const { doc, errors } = normalizeBlocking(id, input);
  if (errors.length) return NextResponse.json({ error: '站位表没存：' + errors.join('；'), errors }, { status: 400 });
  return withWriteContext('PUT /api/projects/:id/blocking', async () => {
    const file = saveBlocking(id, doc);
    return NextResponse.json({ saved: true, chapter: doc.chapter, scenes: doc.scenes.length, people: doc.scenes.reduce((n, s) => n + s.people.length, 0), file });
  });
}
