// SwotAtmk/infinite-creation · 开源地址 https://github.com/SwotAtmk/infinite-creation
import { NextResponse } from 'next/server';
import fs from 'node:fs';
import { leadInContext, leadInView } from '@/lib/agent/lead-in-ctx.js';
import { duplicateFlags } from '@/lib/agent/clip-qa.js';
import { linkView } from '@/lib/core/cut-type.js';
import { shiftBlockingForInsert } from '@/lib/core/blocking.js';
import { Shots, ShotVideos, Assets, Chapters, Projects, pickShotFields, idxTakenBy, validateShotContent, withWriteContext, firstFrameStatus, resolveProjectPath } from '@/lib/core/index.js';

export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  // 默认不含「已作废」镜（重写分镜后的残留旧镜）；审计 / 恢复时带 ?include_obsolete=1
  const includeObsolete = new URL(req.url).searchParams.get('include_obsolete') === '1';
  // 附带每个分镜的多候选视频列表（单选裁剪候选），前端据此渲染候选选择器
  // ic27：附带首帧槽位状态（承接上一镜时上一镜换了选中候选 → stale=true，卡片提示「首帧已过期」）
  const list = Shots.list(id, { includeObsolete });
  const exists = (rel) => { const a = resolveProjectPath(id, rel); return !!a && fs.existsSync(a); };
  const narrative = Shots.listInNarrativeOrder(id);
  const assets = Assets.list(id);
  const dup = new Map(duplicateFlags(id, { shots: list }).map((x) => [x.shot_id, x]));
  return NextResponse.json(list.map((s) => ({
    ...s,
    videos: ShotVideos.listByShot(s.id),
    first_frame_status: s.first_frame_source ? firstFrameStatus(s, list, { exists }) : null,
    // 承接上一镜 22 帧：本镜现在会不会接（手动 / 自动 / 不接 + 原因），以及选中候选里实际钉了几帧
    lead_in: leadInView(leadInContext(id, s, { narrative, assets })),
    lead_in_frames: ShotVideos.leadInInfoOfShot(s).frames,
    // 衔接状态（Andy 12-05）：首帧（本镜和上一镜）＋尾帧（下一镜是否衔接首帧）
    link: linkView(s, narrative),
    // 成片验收的「重复人」（选用片）：只提醒
    duplicate: dup.get(s.id) || null,
  })));
}

// 创建分镜（外部写入 API / 人工补镜）。只接受内容字段，见 lib/core/shot-write.js。
export async function POST(req, { params }) {
  const { id } = await params;
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const { patch, errors } = pickShotFields(body);
  if (errors.length) return NextResponse.json({ error: errors.join('；') }, { status: 400 });

  // 分镜按「章节标题」归属（shots.chapter 存标题，与 Chapters.remove 的级联口径一致）。
  // 省略 chapter（或传空串＝未指定）时落到第一章；指定了不存在的章节直接报错，避免写出看不见的孤儿分镜。
  // 先定归属再校验内容：validateShotContent 用「即将落库的值」，否则空 chapter 会被当成非法值。
  const chapters = Chapters.list(id);
  if (!chapters.length) return NextResponse.json({ error: '项目没有章节，请先创建章节' }, { status: 400 });
  const chapter = patch.chapter || chapters[0].title;
  if (!chapters.some((c) => c.title === chapter)) {
    return NextResponse.json({ error: '章节不存在：' + chapter }, { status: 400 });
  }
  patch.chapter = chapter;

  // 新建：按「即将落库的值」做跨字段校验（台词速度 / 说话人数），默认时长与 Shots.create 一致
  const contentErrors = validateShotContent(patch, {});
  if (contentErrors.length) return NextResponse.json({ error: contentErrors.join('；') }, { status: 400 });

  // idx 是章内唯一键：显式给 idx 时也不能与本章已有分镜撞号（撞号会让成片顺序不确定）
  if (patch.idx !== undefined) {
    const dup = idxTakenBy(Shots.list(id), chapter, patch.idx);
    if (dup) return NextResponse.json({ error: 'idx ' + patch.idx + ' 已被本章分镜占用——同一章内镜号必须唯一；省略 idx 可自动接在章内最大镜号之后' }, { status: 400 });
  }

  // 「在这一镜之前插入」：insert_at 是地址参数、不是分镜内容字段，所以走 query 而不进 body 白名单。
  // 插入会把该章 idx >= insert_at 的镜头整体后移一位（见 Shots.insertAt），避免撞号。
  const insertAtRaw = new URL(req.url).searchParams.get('insert_at');
  const insertAt = insertAtRaw == null || insertAtRaw === '' ? null : Math.trunc(Number(insertAtRaw));
  if (insertAt != null) {
    if (!Number.isFinite(insertAt) || insertAt < 1) {
      return NextResponse.json({ error: 'insert_at 必须是不小于 1 的整数' }, { status: 400 });
    }
    if (patch.idx !== undefined) {
      return NextResponse.json({ error: 'insert_at 与 idx 不能同时指定（插入位置由 insert_at 决定）' }, { status: 400 });
    }
  }

  return withWriteContext('POST /api/projects/:id/shots', async () => {
    const s = insertAt != null ? Shots.insertAt(id, chapter, insertAt, patch) : Shots.create(id, patch);
    // 插镜后本章站位表区间顺延，并标「待站位复核」（站位 12-04）
    let blocking = null;
    if (insertAt != null) { try { blocking = shiftBlockingForInsert(id, chapter, insertAt, { why: '插入第' + insertAt + '镜' }); } catch (e) { blocking = { shifted: false, error: e.message }; } }
    return NextResponse.json(blocking && blocking.shifted ? { ...s, blocking_shifted: blocking } : s);
  });
}
