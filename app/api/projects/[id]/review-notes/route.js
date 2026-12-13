// 审片意见（12-12 Andy：问题走 IC 工作流解决）：审片看到的「镜号＋现象」进 IC 存档，IC 按现行规则书自己重写、出片、验收、选用。
//   GET  ?chapter=第N章&status=open,qa_fail      → { notes, counts }
//   POST { action:'add', notes:[{ chapter, idx | shot_id, text, level?, category?, source? }] } → 加意见（同镜同现象不重复）
//   POST { action:'import', chapter, markdown, levels?:['A','B'], source? } → 审片明细表（| # | 时间码 | 镜号 | 类别 | 级别 | 现象 | 依据 |）整表导入
//   POST { action:'fix', chapter, note_ids?, rewrite?:true, export?:false } → 起「按审片意见重出」任务（重写 → 出片 → 验收 → 选用 → 可选导出）
//   POST { action:'close', note_id, reason }       → 人工关闭一条（记理由）
//   POST { action:'reopen', note_id, reason }      → 重新打开
import { NextResponse } from 'next/server';
import { Projects, Shots, Jobs } from '@/lib/core/index.js';
import { addReviewNotes, listReviewNotes, updateReviewNote, parseReviewTable, chapterTitleOf, REVIEW_STATUSES } from '@/lib/core/review-notes.js';
import { startReviewFix, REVIEW_FIX_JOB_TYPE } from '@/lib/agent/review-fix.js';

export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const u = new URL(req.url);
  const notes = listReviewNotes(id, { chapter: u.searchParams.get('chapter') || '', status: u.searchParams.get('status') || '' });
  const counts = Object.fromEntries(REVIEW_STATUSES.map((s) => [s, notes.filter((n) => n.status === s).length]));
  const jobs = Jobs.list ? (Jobs.list(id) || []).filter((j) => j.type === REVIEW_FIX_JOB_TYPE && ['running', 'queued'].includes(j.status)) : [];
  return NextResponse.json({ notes, counts, running: jobs.map((j) => ({ id: j.id, chapter: (j.checkpoint || {}).chapter, phase: j.phase, detail: j.detail })) });
}

// 点名的镜：shot_ids，或本章镜号 idxs（[1, 23] 或 "1,23"）
function pickedShotIds(all, chapter, body) {
  if (Array.isArray(body.shot_ids) && body.shot_ids.length) return body.shot_ids.map(String);
  const raw = Array.isArray(body.idxs) ? body.idxs : String(body.idxs || '').split(/[,，、\s]+/);
  const want = new Set(raw.map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0));
  if (!want.size) return null;
  return all.filter((s) => s.chapter === chapter && s.status !== 'obsolete' && want.has(Number(s.idx))).map((s) => s.id);
}

export async function POST(req, { params }) {
  const { id } = await params;
  if (Projects.get && !Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || '');
  const shots = () => Shots.list(id);
  if (action === 'add') {
    if (!Array.isArray(body.notes) || !body.notes.length) return NextResponse.json({ error: 'notes 要是非空数组' }, { status: 400 });
    return NextResponse.json(addReviewNotes(id, body.notes, shots()));
  }
  if (action === 'import') {
    const chapter = chapterTitleOf(body.chapter);
    if (!chapter || !String(body.markdown || '').trim()) return NextResponse.json({ error: '要 chapter 和 markdown（审片明细表）' }, { status: 400 });
    const items = parseReviewTable(body.markdown, chapter, { levels: Array.isArray(body.levels) && body.levels.length ? body.levels.map((x) => String(x).toUpperCase()) : ['A', 'B'], source: String(body.source || '') });
    return NextResponse.json({ parsed: items.length, ...addReviewNotes(id, items, shots()) });
  }
  if (action === 'fix') {
    const chapter = chapterTitleOf(body.chapter);
    if (!chapter) return NextResponse.json({ error: '要 chapter' }, { status: 400 });
    try {
      const r = startReviewFix({ projectId: id, chapter, noteIds: Array.isArray(body.note_ids) && body.note_ids.length ? body.note_ids : null, rewrite: body.rewrite !== false, exportAfter: body.export === true, ruleOnly: body.rule_only === true, shotIds: pickedShotIds(shots(), chapter, body) });
      return NextResponse.json(r);
    } catch (e) {
      const st = { NO_CHAPTER: 404, BUSY: 409, NOTHING: 409 }[e && e.code] || 500;
      return NextResponse.json({ error: e.message, code: e.code, job: e.job }, { status: st });
    }
  }
  if (action === 'close' || action === 'reopen') {
    if (!body.note_id || !String(body.reason || '').trim()) return NextResponse.json({ error: '要 note_id 和 reason' }, { status: 400 });
    const n = updateReviewNote(id, String(body.note_id), { status: action === 'close' ? 'closed' : 'open', note: String(body.reason) }, action);
    return n ? NextResponse.json(n) : NextResponse.json({ error: '意见不存在' }, { status: 404 });
  }
  return NextResponse.json({ error: '未知 action：' + action }, { status: 400 });
}
