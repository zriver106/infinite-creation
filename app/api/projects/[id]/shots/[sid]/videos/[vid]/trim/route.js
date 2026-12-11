// 这条候选片头剪几帧（24 帧＝1 秒）。只记数，原片不动；导出、配乐、字幕对时都按剪好的算。重出的新片不带这个数。
import { NextResponse } from 'next/server';
import { Shots, ShotVideos } from '@/lib/core/index.js';

export const dynamic = 'force-dynamic';
const MAX_TRIM = 72;

export async function POST(req, { params }) {
  const { id, sid, vid } = await params;
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== id) return NextResponse.json({ error: '分镜不存在' }, { status: 404 });
  const v = ShotVideos.get(vid);
  if (!v || v.shot_id !== sid) return NextResponse.json({ error: '候选视频不存在' }, { status: 404 });
  const { frames } = await req.json().catch(() => ({}));
  if (!Number.isInteger(frames) || frames < 0 || frames > MAX_TRIM) return NextResponse.json({ error: 'frames 要是 0–' + MAX_TRIM + ' 的整数（24 帧＝1 秒）' }, { status: 400 });
  ShotVideos.setTrimHead(vid, frames);
  return NextResponse.json(ShotVideos.listByShot(sid));
}
