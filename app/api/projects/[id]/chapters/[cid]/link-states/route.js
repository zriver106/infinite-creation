// 本章衔接状态（Andy 12-05；外部会话补标用）：
//   GET  ：每镜的衔接状态（首帧：衔接首帧 / 无需衔接 / 未标；尾帧：下一镜是否接本镜）＋理由＋矛盾
//   POST ：{ auto?: true, items?: [{ idx, state: 衔接首帧|衔接尾帧|无需衔接, reason }] }，和 Agent 工具 set_link_states 同一套逻辑
//          auto:true＝本章没标的镜按剧本场次自动判一次落库（同一场相邻→衔接首帧；换场、插入镜→无需衔接；插入镜后一镜接前一镜）
// 单镜手改也可以走 POST /api/projects/:id/shots/:sid/first-frame { action:'link_state', state, reason }（4710 分镜页用的同一个）。
import { NextResponse } from 'next/server';
import { Chapters, Projects, Shots } from '@/lib/core/index.js';
import { linkView, linkContradictions } from '@/lib/core/cut-type.js';
import { leadInPrevOf } from '@/lib/core/lead-in.js';
import { createToolRuntime, runTool } from '@/lib/agent/tools.js';

export const dynamic = 'force-dynamic';

function load(id, cid) {
  if (!Projects.get(id)) return { err: NextResponse.json({ error: '项目不存在' }, { status: 404 }) };
  const ch = Chapters.get(cid);
  if (!ch || ch.project_id !== id) return { err: NextResponse.json({ error: '章节不存在' }, { status: 404 }) };
  return { ch };
}

export async function GET(_req, { params }) {
  const { id, cid } = await params;
  const { ch, err } = load(id, cid); if (err) return err;
  const list = Shots.listInNarrativeOrder(id);
  const shots = list.filter((s) => s.chapter === ch.title).map((s) => ({ shot_id: s.id, idx: s.idx, scene_name: s.scene_name || '', ...linkView(s, list), contradictions: linkContradictions(s, leadInPrevOf(s, list)) }));
  return NextResponse.json({ chapter: ch.title, shots });
}

export async function POST(req, { params }) {
  const { id, cid } = await params;
  const { ch, err } = load(id, cid); if (err) return err;
  const body = await req.json().catch(() => ({}));
  try {
    const ctx = createToolRuntime({ projectId: id, chapter: ch.title });
    const out = await runTool(ctx, 'set_link_states', { chapter: ch.title, ...(body.auto === true ? { auto: true } : {}), items: Array.isArray(body.items) ? body.items : [] });
    return NextResponse.json(JSON.parse(out));
  } catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
}
