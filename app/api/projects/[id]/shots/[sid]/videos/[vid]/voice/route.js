// 画面用这条候选（vid），声音用同一镜的另一条候选：合成一条新候选，默认不选用（select:true 就顺手选用）。只用于不动嘴的台词。
//   POST { from_video_id, start?, end?, at?, mute_bed?, select? }   秒；start / end 不给就自动找有声的那一段，at 不给就放在片头
import { NextResponse } from 'next/server';
import { Shots, ShotVideos } from '@/lib/core/index.js';
import { makeVoiceTake } from '@/lib/core/take-voice.js';

export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id, sid, vid } = await params;
  const body = await req.json().catch(() => ({}));
  try {
    const r = await makeVoiceTake(id, sid, vid, body);
    if (body.select === true) { ShotVideos.setSelected(sid, r.video.id); Shots.update(sid, { video_path: r.video.video_path, status: 'done', error: '' }); }
    return NextResponse.json({ ...r, video: ShotVideos.get(r.video.id) });
  } catch (e) { return NextResponse.json({ error: e.message, code: e.code }, { status: { NOT_FOUND: 404, SHOT_BUSY: 409 }[e.code] || 400 }); }
}
