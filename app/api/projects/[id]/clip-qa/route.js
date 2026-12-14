// 成片验收补验（12-11）：Claude 调不到时出片后的验收记「未验收」，重新登录后在这里一键补。
//   GET  ?chapter=第N章   → { pending: [{ chapter, idx, shot_id, cand }], running }
//   GET  ?chapter=…&results=1 或 ?shot_id=… → { candidates: [{ idx, cand, selected, verdict, failed }] }
//   POST { chapter? }     → 后台逐镜补验选用片里没有验收文件的镜；Claude 又调不到就停
//   POST { …, notes:false } → 只验、写验收文件，不记审片意见（批量补验先列表、人挑硬伤再记）
//   POST { audio_only:true, chapters?:[…], shot_ids?:[…], again? } → 只补听写（CPU，不调 Claude），结果并进各候选验收文件；GET 的 audio 看进度和硬伤镜单（12-14）
//   POST { shot_ids:[…], again:true } → 指定镜的选用片按现行验收项重验（12-12：新增认人、画面字、肤色、说话人、静止后校准用）
//   POST { cand_ids:[…] } → 指定候选（选没选上都行）按现行验收项重验，不记审片意见；过了再走选用接口（12-14 23-2）
import { NextResponse } from 'next/server';
import { loadConfig } from '@/lib/core/config.js';
import { pendingClipQa, recheckClipQa, candidateQa, startAudioBackfill, audioBackfillState } from '@/lib/agent/clip-qa.js';

export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const chapter = new URL(req.url).searchParams.get('chapter') || '';
  const sp = new URL(req.url).searchParams;
  // ?results=1（配 chapter 或 shot_id）：各候选的验收结论，没意见的镜也看得到没过的原因（总导 12-12）
  if (sp.get('results') === '1' || sp.get('shot_id')) return NextResponse.json({ candidates: candidateQa(id, { shotId: sp.get('shot_id') || '', chapter }) });
  const pending = pendingClipQa(id, chapter);
  return NextResponse.json({ count: pending.length, pending, running: (globalThis.__icClipQaRecheck && globalThis.__icClipQaRecheck.get(id)) || null, audio: audioBackfillState(id) });
}

export async function POST(req, { params }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const shotIds = Array.isArray(body.shot_ids) ? body.shot_ids.map(String).slice(0, 200) : [];
  if (body.audio_only === true) {
    const r = await startAudioBackfill({ projectId: id, cfg: loadConfig() }, { chapters: Array.isArray(body.chapters) ? body.chapters.map(String) : [], shotIds: Array.isArray(body.shot_ids) ? body.shot_ids.map(String) : [], again: body.again === true, multiFirst: body.multi_first === true });
    return NextResponse.json(r, { status: r.error ? 409 : 200 });
  }
  const candIds = Array.isArray(body.cand_ids) ? body.cand_ids.map(String).slice(0, 50) : [];
  if (candIds.length) { const r = await recheckClipQa({ projectId: id, cfg: loadConfig(), report: () => {} }, '', { candIds, notes: false }); return NextResponse.json(r, { status: r.error ? 409 : 200 }); }
  const r = await recheckClipQa({ projectId: id, cfg: loadConfig(), report: () => {} }, String(body.chapter || ''), { ...(shotIds.length ? { shotIds, again: body.again === true } : {}), ...(body.notes === false ? { notes: false } : {}) });
  return NextResponse.json(r, { status: r.error ? 409 : 200 });
}
