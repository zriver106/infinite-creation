// 审片意见（12-12 Andy：问题走 IC 工作流解决）：审片看到的「镜号＋现象」进 IC 存档，IC 按现行规则书自己重写、出片、验收、选用。
//   GET  ?chapter=第N章&status=open,qa_fail      → { notes, counts }
//   POST { action:'add', notes:[{ chapter, idx | shot_id, text, level?, category?, source? }] } → 加意见（同镜同现象不重复）
//   POST { action:'import', chapter, markdown, levels?:['A','B'], source? } → 审片明细表（| # | 时间码 | 镜号 | 类别 | 级别 | 现象 | 依据 |）整表导入
//   POST { action:'fix', chapter, note_ids?, rewrite?:true, export?:false } → 起「按审片意见重出」任务（重写 → 出片 → 验收 → 选用 → 可选导出）
//   POST { action:'close', note_id, reason }       → 人工关闭一条（记理由）
//   POST { action:'reopen', note_id, reason }      → 重新打开
//   POST { action:'batch', items:[{ chapter, idxs?|shot_ids? }], rule_only?:true, export?:true, source? } → 加进多章批量重出队列（按章串行，重启续接；12-14）
//     no_fallback:true → 重出还不过的不按最轻兜底，记待定（?pending=1 列出；总导 12-14）
//   POST { action:'batch_stop' }                   → 队列跑完当前这章就停
//   GET  ?batch=1                                  → { batch, recent }；?qa_fails=1 → { shots }（验收不过的镜单，给页面勾）
import { NextResponse } from 'next/server';
import { Projects, Shots, Jobs, Assets } from '@/lib/core/index.js';
import { expandTimedNotes } from '@/lib/core/export-timeline.js';
import { addReviewNotes, listReviewNotes, updateReviewNote, parseReviewTable, chapterTitleOf, REVIEW_STATUSES } from '@/lib/core/review-notes.js';
import { startReviewFix, REVIEW_FIX_JOB_TYPE, hardKeys, isClothesClash, listPending } from '@/lib/agent/review-fix.js';
import { addToBatch, stopBatch, editBatch, activeBatch, latestBatches, qaFailShots, ensureDriver } from '@/lib/agent/review-batch.js';

export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const u = new URL(req.url);
  if (u.searchParams.get('batch') === '1') { const recent = latestBatches(id, 3); return NextResponse.json({ batch: activeBatch(id), recent }); }
  if (u.searchParams.get('pending') === '1') return NextResponse.json({ pending: listPending(id) });
  if (u.searchParams.get('qa_fails') === '1') return NextResponse.json({ shots: qaFailShots(id, { isHard: (x) => hardKeys().includes(x.key) && !isClothesClash(x) }) });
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
    // 带 time 的意见按交付版时间线对镜号，连同前后各 1 镜一起挂（总导 12-15）
    const { liveDescendants } = await import('@/lib/core/shot-split.js');
    const ex = expandTimedNotes(id, body.notes, { descendantsOf: (sid) => { const s = Shots.get(sid); return s && s.status === 'obsolete' ? liveDescendants(id, sid) : []; } });
    // 意见和本镜绑定资产的衣着颜色冲突的挂不上；确实要改资产的带 allow_asset_conflict:true（总导 12-15）
    const r = addReviewNotes(id, ex.items, shots(), { assets: Assets.list(id) });
    return NextResponse.json({ ...r, errors: [...ex.errors, ...(r.errors || [])] });
  }
  if (action === 'import') {
    const chapter = chapterTitleOf(body.chapter);
    if (!chapter || !String(body.markdown || '').trim()) return NextResponse.json({ error: '要 chapter 和 markdown（审片明细表）' }, { status: 400 });
    const items = parseReviewTable(body.markdown, chapter, { levels: Array.isArray(body.levels) && body.levels.length ? body.levels.map((x) => String(x).toUpperCase()) : ['A', 'B'], source: String(body.source || '') });
    return NextResponse.json({ parsed: items.length, ...addReviewNotes(id, items, shots(), { assets: Assets.list(id) }) });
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
  if (action === 'batch') {
    const items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
    if (!items.length) return NextResponse.json({ error: 'items 要是非空数组：[{ chapter, idxs? }]' }, { status: 400 });
    const r = addToBatch(id, items.map((x) => ({ ...x, chapter: chapterTitleOf(x.chapter), rule_only: x.rule_only !== undefined ? x.rule_only : body.rule_only, export: x.export !== undefined ? x.export : body.export, no_fallback: x.no_fallback !== undefined ? x.no_fallback : body.no_fallback, split_cuts: x.split_cuts !== undefined ? x.split_cuts : body.split_cuts })), { source: String(body.source || '') });
    if (!r.added && !r.merged) return NextResponse.json({ error: r.bad.length ? r.bad.join('；') : '这些镜都已在队列里', code: 'DUPLICATE', ...r }, { status: 409 });
    return NextResponse.json(r);
  }
  if (action === 'batch_edit') {
    try { return NextResponse.json({ job: editBatch(id, { item: String(body.item || ''), op: String(body.op || '') }) }); }
    catch (e) { return NextResponse.json({ error: e.message, code: e.code }, { status: { NOT_FOUND: 404, NOT_PENDING: 409, NO_MOVE: 409, BAD_OP: 400 }[e && e.code] || 500 }); }
  }
  if (action === 'batch_stop') {
    const j = stopBatch(id);
    return j ? NextResponse.json({ job: j }) : NextResponse.json({ error: '没有在跑的批量重出' }, { status: 404 });
  }
  if (action === 'close' || action === 'reopen') {
    if (!body.note_id || !String(body.reason || '').trim()) return NextResponse.json({ error: '要 note_id 和 reason' }, { status: 400 });
    const n = updateReviewNote(id, String(body.note_id), { status: action === 'close' ? 'closed' : 'open', note: String(body.reason) }, action);
    return n ? NextResponse.json(n) : NextResponse.json({ error: '意见不存在' }, { status: 404 });
  }
  return NextResponse.json({ error: '未知 action：' + action }, { status: 400 });
}
