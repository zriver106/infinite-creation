// 资产出图（总导 11-26：Andy「制作资产也是要走 ic 工作流」）：派 am、收图、审图、写回 / 退回都在 IC 里。
// GET  → 状态（各资产当前格、轮次、状态；线程）
// POST { action: 'plan' }                      → 要（重）出图的行：没图的、或缺图单行在图之后改过的（纯读，列给总导确认）
// POST { action: 'threads', threads: [...] }   → 设 am 线程表 [{ name, session, lane: person|scene|prop }]（项目设置；线程数 = 表长）
// POST { action: 'start', allow?: [asset_id] } → 开始（allow 给了就只派这些）
// POST { action: 'pause' }                     → 暂停派新单（在途的照常收图、审图）
// POST { action: 'tick' }                      → 立刻走一拍（平时每分钟自动一拍）
// POST { action: 'cancel', asset_id, reason } → 撤回在途的单：原线程补发「作废上一条」，它交回来的图不收；人工退回的撤回恢复退回前的已审格，行标需人工
// POST { action: 'rereview', asset_ids? | scope: imported|all, on_fail: needs_human|return } → 重审已写回的图：过了不动，不过标需人工或按原线程退回那一格
// POST { action: 'approve', asset_id, reason, step? } → 人工审过：停住的这一格人工判过（记人工审核记录），接着下一格 / 拼板 / 写回；round:N 采用以前审过的轮次，override:true＋geometry_checked＋理由 可越过没判过的审图
// POST { action: 'set_d', ..., from_version }   → D 取本张旧版本（只改局部重出时）
// POST { action: 'return', asset_id, note, step? } → 人工退回：在原线程出 rN+1（step 是 A/B/C/D 或空）；lock:true 锁最新一轮当底图只改细节，lock_round:N 锁第 N 轮
// POST { action: 'set_d', asset_id, from_asset_id } → 人工指定 D：取同地点那张已定稿 _MV 的 D 格，A/B/C 都审过就拼板写回
// POST { action: 'manual_done', asset_id, reason } → 人工结单：图已人工做好、经 assets/upload 入库，这一行结掉（在途的先 cancel）
// POST { action: 'drop_unused', asset_id, reason } → 关单：没有现役镜在用的行（作废镜不算），资产归档、这一行标 dropped；有镜在用返回 409 和镜号
// POST { action: 'revoke', asset_id, reason }  → 撤图：恢复上一版（没有就清空），这一行标需人工
// POST { action: 'scene_plates', rows:[{name,requirement,location_id}] } → 缺图单加「地点·空场·朝向」行并建槽
// POST { action: 'bind_scene_plates', plate_ids, scene_asset_id, chapters?, dry? } → 审过的空场图绑到同地点每一镜
// POST { action: 'broadcast', text }           → 口径变了，给每个线程发一句「之前的 X 作废，以本条为准」
// GET 里的 ui_masters：系统合成、待审的屏幕字 UI 母版（图、名字、版式、母版字、哪些镜在用）；批准用 approve（asset_id, reason）
// POST { action: 'reject_ui_master', asset_id, reason, kind? } → 退回合成母版：作废、解绑用它的镜（停在缺图不出片）；kind 给了就按新版式重新合成（待审）
import { NextResponse } from 'next/server';
import { Assets, Projects, withWriteContext, loadConfig } from '@/lib/core/index.js';
import { loadWork, staleRows, threadsOf, rowsWithStatus, THREADS_KEY } from '@/lib/core/asset-image-work.js';
import { h3Threads, amAlso } from '@/lib/core/h3-thread.js';
import { getLocations } from '@/lib/core/locations.js';
import { setRunning, ensureLoop, tick, summary, broadcast, revokeImage, restoreRevoked, setManualD, manualReturn, cellEdit, manualApprove, reReview, cancelInflight, manualDone, rejectUiMaster, dropUnused } from '@/lib/agent/asset-image.js';
import { pendingUiMasters } from '@/lib/core/ui-master-compose.js';
import { addScenePlateRows, bindScenePlates } from '@/lib/core/scene-plates.js';

export const dynamic = 'force-dynamic';
const LANES = ['person', 'scene', 'prop'];

export async function GET(_req, { params }) {
  const { id } = await params;
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  ensureLoop(id);
  const w = loadWork(id);
  const items = Object.entries(w.items || {}).map(([aid, it]) => ({ asset_id: aid, name: it.name, lane: it.lane, thread: it.thread, step: it.step, round: it.round, status: it.status, note: it.note || '', approved: Object.keys(it.approved || {}), review_job: it.review_job || '' }));
  // 资产分析的存疑（没定的）也给界面显示（总导 11-26）
  const doubts = (getLocations(id).doubts || []).filter((d) => d && !String(d.decided || '').trim());
  return NextResponse.json({ ...summary(w), threads_config: threadsOf(id), h3_threads: h3Threads(), am_also: amAlso(), items, rows: rowsWithStatus(id, w), doubts, ui_masters: pendingUiMasters(id) });
}

export async function POST(req, { params }) {
  const { id } = await params;
  if (!Projects.get(id)) return NextResponse.json({ error: '项目不存在' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || '');
  if (action === 'plan') return NextResponse.json({ rows: staleRows(id) });
  // 场景空场图（总导 12-15）：scene_plates 加缺图单行并建槽（工作台下一拍出图、审图）；bind_scene_plates 审过后绑到同地点每一镜（dry 只列）
  if (action === 'scene_plates') {
    try { return NextResponse.json({ rows: withWriteContext('POST /api/projects/:id/asset-images scene_plates', () => addScenePlateRows(id, body.rows)) }); }
    catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
  }
  if (action === 'bind_scene_plates') {
    try { return NextResponse.json(bindScenePlates(id, { plate_ids: body.plate_ids, scene_asset_id: String(body.scene_asset_id || ''), chapters: body.chapters, dry: body.dry === true })); }
    catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
  }
  if (action === 'threads') {
    const t = Array.isArray(body.threads) ? body.threads : null;
    if (!t || !t.length) return NextResponse.json({ error: 'threads 要给数组 [{name, session, lane}]' }, { status: 400 });
    const bad = t.filter((x) => !x || !String(x.name || '').trim() || !String(x.session || '').trim() || !LANES.includes(x.lane));
    if (bad.length) return NextResponse.json({ error: '每个线程要有 name、session，lane 只能是 ' + LANES.join('/') }, { status: 400 });
    return withWriteContext('POST /api/projects/:id/asset-images threads', () => {
      Projects.setContextKey(id, THREADS_KEY, t.map((x) => ({ name: String(x.name).trim(), session: String(x.session).trim(), lane: x.lane })));
      return NextResponse.json({ threads: threadsOf(id) });
    });
  }
  if (action === 'start') {
    if (!threadsOf(id).length) return NextResponse.json({ error: '还没设 am 线程（action: threads）' }, { status: 400 });
    return NextResponse.json(await setRunning(id, true, { allow: Array.isArray(body.allow) ? body.allow : null }));
  }
  if (action === 'pause') return NextResponse.json(await setRunning(id, false));
  if (action === 'tick') return NextResponse.json(await tick(id));
  if (action === 'cancel') {
    try { return NextResponse.json(await cancelInflight(id, String(body.asset_id || ''), { reason: String(body.reason || '') })); } catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
  }
  if (action === 'drop_unused') {
    try {
      const a0 = Assets.get(String(body.asset_id || ''));
      const r = await dropUnused(id, String(body.asset_id || ''), { reason: String(body.reason || '') });
      // 关单后，等这张图的续出一起作废（总导 12-13：作废资产时挂在镜上的续出也一起清）
      let dropped = [];
      try { const { dropPendingRegenerates, shotsWaitingOnAsset } = await import('@/lib/agent/regen-dedupe.js'); dropped = dropPendingRegenerates(id, shotsWaitingOnAsset(id, a0), '资产「' + String((a0 && a0.name) || '') + '」已关单'); } catch { /* 去重失败不影响关单 */ }
      return NextResponse.json(dropped.length ? { ...r, regenerates_dropped: dropped } : r);
    } catch (e) { return NextResponse.json({ error: e.message, code: e.code || '', shots: e.shots || [] }, { status: e.code === 'IN_USE' ? 409 : 400 }); }
  }
  if (action === 'manual_done') {
    try { return NextResponse.json(await manualDone(id, String(body.asset_id || ''), { reason: String(body.reason || '') })); } catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
  }
  if (action === 'mv_fill_cells') {
    try { const { fillMvCells } = await import('@/lib/agent/asset-image.js'); const r = await fillMvCells(id, { asset_ids: Array.isArray(body.asset_ids) ? body.asset_ids : null, dry: !!body.dry }); if (!body.dry) ensureLoop(id); return NextResponse.json(r); } catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
  }
  if (action === 'rereview') {
    try { const r = await reReview(id, { asset_ids: Array.isArray(body.asset_ids) ? body.asset_ids : null, scope: String(body.scope || ''), on_fail: String(body.on_fail || 'needs_human') }); ensureLoop(id); return NextResponse.json(r); } catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
  }
  if (action === 'fallback') {
    try { const { fallbackApprove } = await import('@/lib/agent/asset-image.js'); return NextResponse.json(await fallbackApprove(id, String(body.asset_id || ''), { reason: String(body.reason || '') })); } catch (e) { return NextResponse.json({ error: e.message, code: e.code || '' }, { status: 400 }); }
  }
  if (action === 'approve') {
    try { return NextResponse.json(await manualApprove(id, String(body.asset_id || ''), { reason: String(body.reason || ''), step: String(body.step || ''), round: Number(body.round || 0), geometry_checked: body.geometry_checked === true, override: body.override === true })); } catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
  }
  if (action === 'return') {
    try { return NextResponse.json(await manualReturn(id, String(body.asset_id || ''), { note: String(body.note || ''), step: String(body.step || ''), to_am: body.to_am === true, lock: body.lock === true, lock_round: Number(body.lock_round || 0) })); } catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
  }
  // 以定稿图为底局部修改某一格（总导 12-15：只去掉人，几何、物件、光线不动）
  if (action === 'edit_cell') {
    try { return NextResponse.json(await cellEdit(id, String(body.asset_id || ''), { note: String(body.note || ''), step: String(body.step || ''), region: body.region == null ? null : body.region })); } catch (e) { return NextResponse.json({ error: e.message, code: e.code || '' }, { status: 400 }); }
  }
  // 本机调色（总导 12-15）：几何、内容已审对、只剩光色的格；preset 五档之一，from='lock' 用这一格锁定的底图
  if (action === 'grade_cell') {
    try { const { gradeCell } = await import('@/lib/agent/asset-image.js'); return NextResponse.json(await gradeCell(id, String(body.asset_id || ''), { step: String(body.step || ''), preset: String(body.preset || ''), level: Number(body.level || 1), from: String(body.from || '') })); } catch (e) { return NextResponse.json({ error: e.message, code: e.code || '' }, { status: 400 }); }
  }
  if (action === 'recompose') {
    try { const { recompose } = await import('@/lib/agent/asset-image.js'); return NextResponse.json(await recompose(id, String(body.asset_id || ''))); } catch (e) { return NextResponse.json({ error: e.message, code: e.code || '' }, { status: 400 }); }
  }
  if (action === 'reject_ui_master') {
    try { return NextResponse.json(await rejectUiMaster(id, String(body.asset_id || ''), { reason: String(body.reason || ''), kind: String(body.kind || ''), retract: body.retract === true })); } catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
  }
  if (action === 'set_d') {
    try { return NextResponse.json(await setManualD(id, String(body.asset_id || ''), String(body.from_asset_id || ''), undefined, { fromVersion: String(body.from_version || '') })); } catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
  }
  if (action === 'describe_from_image') {
    // 按定稿图写描述（总导 12-12）：asset_ids 不给 = 所有「有审过的图、描述是模板句」的；给了 = 这些先核描述和图对不对得上，对不上才改
    try {
      const { describeFromImage } = await import('@/lib/agent/describe-from-image.js');
      const r = await describeFromImage(id, loadConfig(), { asset_ids: Array.isArray(body.asset_ids) ? body.asset_ids.map(String) : null, dryRun: body.dry_run === true });
      return NextResponse.json({ results: r });
    } catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
  }
  if (action === 'restore_revoked') {
    const aid = String(body.asset_id || '');
    if (!aid) return NextResponse.json({ error: 'restore_revoked 要给 asset_id' }, { status: 400 });
    try { return NextResponse.json(await restoreRevoked(id, aid, String(body.reason || ''))); } catch (e) { return NextResponse.json({ error: e.message, code: e.code }, { status: 400 }); }
  }
  if (action === 'revoke') {
    const aid = String(body.asset_id || '');
    if (!aid) return NextResponse.json({ error: 'revoke 要给 asset_id' }, { status: 400 });
    try { return NextResponse.json(await revokeImage(id, aid, String(body.reason || ''))); } catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
  }
  if (action === 'broadcast') {
    const text = String(body.text || '').trim();
    if (!text) return NextResponse.json({ error: 'broadcast 要给 text（例：之前的「国漫」段作废，以本条为准）' }, { status: 400 });
    return NextResponse.json({ sent: await broadcast(id, text) });
  }
  return NextResponse.json({ error: 'action 只能是 plan / threads / start / pause / tick / broadcast / revoke / set_d / return / approve / rereview / cancel / manual_done / drop_unused / reject_ui_master' }, { status: 400 });
}
