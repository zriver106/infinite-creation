// 机位底图：一个机位一张，同机位的镜共用（lib/core/camera-plate.js）。
//   GET → { plates }（running 里有正在改的）
//   POST { action:'create', name, camera, background, source:{ path | video, t, project_id? } }
//   POST { action:'edit', id, prompt, region:[x0,y0,x1,y1], from?, ref_asset_ids? }  后台改一次，存成候选；最多 3 次
//   POST { action:'approve', id, rel, by }
//   POST { action:'apply', id, shot_ids, dry? }   挂到同机位的镜；提示词清空待重写
//   POST { action:'merge_shots', shot_ids:[前, 后] }  同机位相邻两镜合成一镜（拆镜的反操作，两镜原来不是一镜拆出来的也能合）
import { NextResponse } from 'next/server';
import { Shots, Assets, withWriteContext, resolveProjectPath } from '@/lib/core/index.js';
import { tx } from '@/lib/core/db.js';
import { loadConfig } from '@/lib/core/config.js';
import { shiftBlockingForInsert } from '@/lib/core/blocking.js';
import { mergeAdjacentShots } from '@/lib/core/shot-split.js';
import { activeJobOfChapter } from '@/lib/agent/index.js';
import { listPlates, createPlate, derivePlate, approvePlate, applyPlate, plateCoverageOfChapter } from '@/lib/core/camera-plate.js';
import { editPlate } from '@/lib/agent/camera-plate-edit.js';

export const dynamic = 'force-dynamic';
const running = globalThis.__icPlateRunning || (globalThis.__icPlateRunning = new Map());

export async function GET(_req, { params }) {
  const { id } = await params;
  return NextResponse.json({ plates: listPlates(id), running: Object.fromEntries(running) });
}
export async function POST(req, { params }) {
  const { id } = await params; const b = await req.json().catch(() => ({}));
  try {
    if (b.action === 'coverage') {
      const ch = String(b.chapter || '').trim();
      if (!ch) return NextResponse.json({ error: 'coverage 需要传 chapter' }, { status: 400 });
      return NextResponse.json(plateCoverageOfChapter(id, ch));
    }
    return await withWriteContext('POST /api/projects/:id/camera-plates#' + String(b.action || ''), async () => {
      if (b.action === 'create') return NextResponse.json(await createPlate(id, b));
      if (b.action === 'derive') return NextResponse.json(await derivePlate(id, String(b.parent_id || b.id || ''), b));
      if (b.action === 'approve') return NextResponse.json(approvePlate(id, String(b.id || ''), String(b.rel || ''), b.by));
      if (b.action === 'edit') {
        const pid = String(b.id || ''); if (running.get(pid) && !running.get(pid).error) return NextResponse.json({ error: '这张底图正在改' }, { status: 409 });
        const refAbs = (b.ref_asset_ids || []).map((x) => Assets.get(x)).filter((a) => a && a.project_id === id && a.image_path).map((a) => resolveProjectPath(id, a.image_path));
        running.set(pid, { at: Date.now() });
        editPlate({ projectId: id, cfg: loadConfig() }, pid, { ...b, refAbs }).then(() => running.delete(pid), (e) => running.set(pid, { error: e.message, at: Date.now() }));
        return NextResponse.json({ started: true });
      }
      if (b.action === 'apply') {
        const busy = (b.shot_ids || []).map((x) => Shots.get(x)).find((s) => s && activeJobOfChapter(id, s.chapter));
        if (busy && !b.dry) return NextResponse.json({ error: busy.chapter + '正在运行任务，等结束再挂' }, { status: 409 });
        return NextResponse.json(tx(() => applyPlate(id, String(b.id || ''), b.shot_ids, { dry: b.dry === true, allowConsecutive: b.allow_consecutive === true })));
      }
      if (b.action === 'merge_shots') {
        const a = Shots.get((b.shot_ids || [])[0]); if (a && activeJobOfChapter(id, a.chapter)) return NextResponse.json({ error: '本章正在运行任务，等结束再合' }, { status: 409 });
        const r = tx(() => mergeAdjacentShots(id, b.shot_ids));
        let blocking = null; try { blocking = shiftBlockingForInsert(id, r.merged.chapter, Number(r.merged.idx) + 2, { n: -1, why: '第' + r.merged.idx + '镜合并了后一镜' }); } catch (e) { blocking = { shifted: false, error: e.message }; }
        return NextResponse.json({ merged: { id: r.merged.id, idx: r.merged.idx, duration: r.merged.duration }, retired: r.retired, blocking });
      }
      return NextResponse.json({ error: 'action 只能是 create / derive / edit / approve / apply / merge_shots / coverage' }, { status: 400 });
    });
  } catch (e) { return NextResponse.json({ error: e.message, code: e.code }, { status: e.code === 'NOT_FOUND' ? 404 : 400 }); }
}
