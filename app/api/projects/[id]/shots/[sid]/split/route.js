// SwotAtmk/infinite-creation · 开源地址 https://github.com/SwotAtmk/infinite-creation
import { NextResponse } from 'next/server';
import { Shots, Assets, withWriteContext } from '@/lib/core/index.js';
import { screenInsertOn } from '@/lib/core/screen-insert-switch.js';
import { tx } from '@/lib/core/db.js';
import { shiftBlockingForInsert } from '@/lib/core/blocking.js';
import { planManualSplit, splitShotManually, splitOutScreenInsert, unsplitShot } from '@/lib/core/shot-split.js';
import { activeJobOfChapter } from '@/lib/agent/index.js';

export const dynamic = 'force-dynamic';

// 单镜拆两镜（总导 12-11）：按子分镜时间轴在两刻交界处拆。
//   GET  ?at=秒  → 预览：可选切点、前后两镜的时长 / 画面 / 台词（不落库）
//   POST {at}    → 拆：原镜作废（可恢复），前一半落原镜号，后一半插在原镜号 +1，后面镜号顺延、站位表顺延待复核；
//                   两镜提示词清空，交 IC 重新写后再出片。本章有任务在跑时不拆。
//   DELETE        → 撤销拆镜（sid 是拆前的母镜）：拆出来的现役镜作废、母镜按原镜号恢复、后面镜号和站位表往回挪（总导 12-13）
//   POST {screen_insert:true} → 把子段里的「插入手机 / 屏幕……」拆成单独的屏幕插入镜（ui_insert，本机用 UI 母版合成字），前后各成一镜（总导 12-12 5-24）
function load(id, sid) {
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== id) return { res: NextResponse.json({ error: '分镜不存在' }, { status: 404 }) };
  return { shot };
}
const brief = (H, lines) => ({ duration: H.duration, visual: H.visual, dialogue: lines.join('\n'), sub_shots: H.sub_shots });
const status = (e) => ({ NOT_FOUND: 404, SHOT_BUSY: 409, OBSOLETE: 409 }[e && e.code] || 400);

export async function GET(req, { params }) {
  const { id, sid } = await params;
  const g = load(id, sid); if (g.res) return g.res;
  try {
    const p = planManualSplit(g.shot, new URL(req.url).searchParams.get('at'));
    return NextResponse.json({ idx: g.shot.idx, at: p.at, points: p.points, first: brief(p.A, p.dl.a), second: { ...brief(p.B, p.dl.b), hard_cut: p.hardCut } });
  } catch (e) { return NextResponse.json({ error: e.message }, { status: status(e) }); }
}

export async function POST(req, { params }) {
  const { id, sid } = await params;
  const g = load(id, sid); if (g.res) return g.res;
  if (activeJobOfChapter(id, g.shot.chapter)) return NextResponse.json({ error: '本章正在运行任务，等任务结束再拆' }, { status: 409 });
  const body = await req.json().catch(() => ({}));
  const names = new Map(Assets.list(id).map((a) => [a.id, a.name]));
  try {
    if (body && body.screen_insert && !screenInsertOn()) return NextResponse.json({ error: '全屏插入镜已关（12-13：屏幕字改为叠在实拍画面上，见第五批）；要临时打开，config.json 设 screenInsert.split=true' }, { status: 409 });
    if (body && body.screen_insert) {
      return await withWriteContext('POST /api/projects/:id/shots/:sid/split#screen_insert', async () => {
        const r = tx(() => splitOutScreenInsert(id, sid, { nameOf: (x) => names.get(x) || '' }));
        const ids = [r.insert, ...r.others].map((s) => Number(s.idx)).sort((a, b) => a - b);
        const blocking = [];
        for (let i = 1; i < ids.length; i++) { try { blocking.push(shiftBlockingForInsert(id, g.shot.chapter, Number(g.shot.idx) + i, { why: '第' + g.shot.idx + '镜拆出屏幕插入镜' })); } catch (e) { blocking.push({ shifted: false, error: e.message }); } }
        return NextResponse.json({
          insert: { id: r.insert.id, idx: r.insert.idx, duration: r.insert.duration, visual: r.insert.visual },
          others: r.others.map((s) => ({ id: s.id, idx: s.idx, duration: s.duration })), blocking,
          todo: '前后镜提示词已清空交 IC 重写；插入镜本机用 UI 母版合成',
        });
      });
    }
    return await withWriteContext('POST /api/projects/:id/shots/:sid/split', async () => {
      const r = tx(() => splitShotManually(id, sid, { at: body && body.at, nameOf: (x) => names.get(x) || '' }));
      let blocking = null;
      try { blocking = shiftBlockingForInsert(id, g.shot.chapter, Number(g.shot.idx) + 1, { why: '第' + g.shot.idx + '镜拆成两镜' }); } catch (e) { blocking = { shifted: false, error: e.message }; }
      const next = Shots.list(id).find((s) => s.chapter === g.shot.chapter && Number(s.idx) === Number(g.shot.idx) + 2);
      return NextResponse.json({
        at: r.at, original: { id: r.original.id, idx: r.original.idx, status: r.original.status },
        first: { id: r.first.id, idx: r.first.idx, duration: r.first.duration },
        second: { id: r.second.id, idx: r.second.idx, duration: r.second.duration },
        blocking,
        next_needs_rerender: next && next.first_frame_source === 'prev_shot' ? { id: next.id, idx: next.idx, why: '首帧接的是原镜尾帧，拆后要按新的上一镜重出' } : null,
        todo: '两镜提示词已清空：交 IC 写稿（或单镜「从零写」）后再出片',
      });
    });
  } catch (e) { return NextResponse.json({ error: e.message }, { status: status(e) }); }
}

export async function DELETE(_req, { params }) {
  const { id, sid } = await params;
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== id) return NextResponse.json({ error: '分镜不存在' }, { status: 404 });
  if (activeJobOfChapter(id, shot.chapter)) return NextResponse.json({ error: '本章正在运行任务，等任务结束再撤销拆镜' }, { status: 409 });
  try {
    return await withWriteContext('DELETE /api/projects/:id/shots/:sid/split', async () => {
      const r = tx(() => unsplitShot(id, sid));
      let blocking = null;
      const gap = r.retired.length - 1;
      if (gap > 0) { try { blocking = shiftBlockingForInsert(id, shot.chapter, r.idx + 1 + gap, { n: -gap, why: '撤销拆镜，还原第' + r.idx + '镜' }); } catch (e) { blocking = { shifted: false, error: e.message }; } }
      return NextResponse.json({ restored: { id: r.restored.id, idx: r.restored.idx, status: r.restored.status }, retired: r.retired, blocking });
    });
  } catch (e) {
    const code = e && e.code;
    return NextResponse.json({ error: e.message, code }, { status: code === 'NOT_FOUND' ? 404 : (code === 'NOT_SPLIT' || code === 'SHOT_BUSY' || code === 'IDX_TAKEN') ? 409 : 500 });
  }
}
