// SwotAtmk/infinite-creation · 开源地址 https://github.com/SwotAtmk/infinite-creation
// ic27 首尾帧衔接：分镜卡片的首帧 / 尾帧槽位。
//   POST { action: 'chain_prev' }                    承接上一镜（抽上一镜当前选中候选的最后一帧，CPU ffmpeg，不碰 GPU）
//   POST { action: 'set', which: 'first'|'last', path } 手动指定（path 为 /media 上传返回的项目内相对路径）
//   POST { action: 'clear', which: 'first'|'last' }  清空槽位（只清引用，图片文件保留）
//   POST { action: 'lead_in', value: 'on'|'off'|'auto' } 承接上一镜 22 帧（含声音）：on=接，off=不接，auto=按默认规则（同场景、时间连续才接）
// 返回更新后的分镜（含 first_frame_status）。
import { NextResponse } from 'next/server';
import { Shots, chainFirstFrameFromPrev, setUploadedFrame, clearFrame, firstFrameStatus, resolveProjectPath, withWriteContext } from '@/lib/core/index.js';
import fs from 'node:fs';
import { LEAD_IN_SOURCE, LEAD_IN_OFF } from '@/lib/core/lead-in.js';
import { cutsIn, normalizeLink, linkView, isInsert } from '@/lib/core/cut-type.js';
import { leadInContext, leadInView } from '@/lib/agent/lead-in-ctx.js';

export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id, sid } = await params;
  const body = await req.json().catch(() => ({}));
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== id) return NextResponse.json({ error: '分镜不存在' }, { status: 404 });
  if (shot.status === 'generating' || shot.status === 'queued') {
    return NextResponse.json({ error: '第' + shot.idx + '镜正在生成中，等出完再改首/尾帧' }, { status: 409 });
  }
  if (shot.mode === 'first_last') {
    return NextResponse.json({ error: '本镜是「首尾帧」模式（插入时上传的两张图），不使用卡片首帧槽位' }, { status: 400 });
  }
  const action = String(body.action || '');
  const which = body.which === 'last' ? 'last' : 'first';
  return withWriteContext('POST /api/projects/:id/shots/:sid/first-frame', async () => {
    try {
      let extra = {};
      if (action === 'chain_prev') {
        const r = await chainFirstFrameFromPrev(id, sid);
        // 人点了承接：记成人工标的衔接，出片时不因为「直接切」被摘掉
        if (cutsIn(shot)) Shots.setCutIn(sid, { state: 'head', reason: '手动承接上一镜尾帧', at: Date.now() });
        extra = { chained: { prev_shot_id: r.prev_shot_id, prev_idx: r.prev_idx, video_id: r.video_id, reused: r.reused } };
      } else if (action === 'set') {
        if (!body.path) return NextResponse.json({ error: '缺少 path' }, { status: 400 });
        setUploadedFrame(id, sid, which, String(body.path), { allowConsecutive: body.allow_consecutive === true });
      } else if (action === 'clear') {
        clearFrame(id, sid, which);
      } else if (action === 'lead_in') {
        const v = String(body.value || '');
        if (!['on', 'off', 'auto'].includes(v)) return NextResponse.json({ error: 'value 只能是 on / off / auto' }, { status: 400 });
        // 旧开关并进衔接状态（需求定稿第四节 12）：on＝衔接首帧、off＝无需衔接，只写衔接状态；首帧来源里不再存 prev_clip22 / none，残留的清掉
        const cur = Shots.get(sid);
        if (cur && (cur.first_frame_source === LEAD_IN_SOURCE || cur.first_frame_source === LEAD_IN_OFF)) Shots.setFrameAnchor(sid, { first_frame_source: '', first_frame_path: '', first_frame_from_shot_id: '', first_frame_from_video_id: '' });
        if (v === 'on' || v === 'off') Shots.setCutIn(sid, { state: v === 'on' ? 'head' : 'none', reason: '手动' + (v === 'on' ? '承接' : '不承接') + (body.reason ? '：' + String(body.reason).slice(0, 200) : ''), at: Date.now() });

      } else if (action === 'link_state') {
        // 衔接状态（Andy 12-05）：{ state: 衔接首帧 | 无需衔接 | 衔接尾帧, reason }；衔接尾帧＝让下一镜衔接首帧
        const link = normalizeLink(body);
        if (link.state === 'tail') {
          const list = Shots.listInNarrativeOrder(id); const i = list.findIndex((x) => x.id === sid);
          const next = list.slice(i + 1).find((x) => !isInsert(x));
          if (!next) return NextResponse.json({ error: '后面没有下一镜，标不了衔接尾帧' }, { status: 400 });
          Shots.setCutIn(next.id, { state: 'head', reason: '上一镜标了衔接尾帧：' + link.reason, at: Date.now() });
        } else Shots.setCutIn(sid, link);
        if (shot.first_frame_source === LEAD_IN_SOURCE || shot.first_frame_source === LEAD_IN_OFF) Shots.setFrameAnchor(sid, { first_frame_source: '', first_frame_path: '', first_frame_from_shot_id: '', first_frame_from_video_id: '' });
        extra.link = linkView(Shots.get(sid), Shots.listInNarrativeOrder(id));
      } else {
        return NextResponse.json({ error: 'action 只能是 chain_prev / set / clear / lead_in / link_state' }, { status: 400 });
      }
      const s = Shots.get(sid);
      const status = firstFrameStatus(s, Shots.list(id), { exists: (rel) => { const a = resolveProjectPath(id, rel); return !!a && fs.existsSync(a); } });
      return NextResponse.json({ ...s, first_frame_status: status, lead_in: leadInView(leadInContext(id, s)), ...extra });
    } catch (e) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
  });
}
