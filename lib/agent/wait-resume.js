// 等图自动续出（总导 12-12）：因「缺图」「待审图」停下的镜，等它点名的资产出图、审过写回后，系统自己续出，不用人再点。
// 有审片意见的镜走「按意见重出」（承接镜跟着出）；没意见的直接重出这一镜。
// 出图端卡住（am 不在线，「已派单」超过 30 分钟没回图；或出图工作台没开）在章节行和 /wait-status 报出来，巡检读这个接口。
import { Projects, Shots, Assets, logger, withWriteContext, loadConfig } from '../core/index.js';
import { loadWork, allowedRow, queueReason } from '../core/asset-image-work.js';
import { loadReviewNotes, REVIEW_OPEN } from '../core/review-notes.js';
import { deployWindowFinal } from '../core/deploy-window.js';
import { isUiInsert } from '../core/ui-insert.js';
import { kindOf } from '../core/ui-master-fit.js';
import { COMPOSE_VER } from '../core/ui-master-compose.js';

export const WAIT_RE = /^(缺图|待审图)/;
export const AM_STUCK_MIN = 30;
const RETRY_MS = 30 * 60e3;
/** 同一张屏幕母版自动审连续这么多次没过，就停下标「需人工」，不再续出（总导 12-12：12-44/46 母版重合又不过，空转） */
export const AUTO_FAIL_MAX = 2;
const MIN = 60e3;

/** 资产能用了：有图、状态是定稿（没有状态的老资产有图就算）。 */
export function assetReady(a) { return !!(a && a.image_path && (!a.status || a.status === 'done')); }

/** 绑定、站位、机位改过，提示词还没按新的重写（出片口会拦）。 */
export function planStaleAt(s) { let st = null; try { st = s && s.plan_stale ? JSON.parse(s.plan_stale) : null; } catch { st = null; } return st && st.at ? Number(st.at) : 0; }
const isPlanStale = (s) => !!planStaleAt(s);

const arrOf = (v) => (Array.isArray(v) ? v : (() => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } })());

/** 停下原因里点名的资产名（「…」里的）。 */
export function namesInWait(error) {
  return [...String(error || '').matchAll(/「([^」]+)」/g)].map((m) => m[1]).filter((n) => !/^第\d+镜$/.test(n));
}

function paramsOf(a) { try { return typeof a.params === 'string' ? JSON.parse(a.params || '{}') : (a.params || {}); } catch { return {}; } }

/** 这个名字的母版自动审连续没过几次：每次重合成都是一张同名新资产，从最新往回数自动审判不过的张数；
 *  碰到人工退回（换版式）、审过或还没审的就停——人动过以后重新计数。
 *  合成代码升级（合成版本低于现行）或本镜现在判的版式变了（新加了版式）：旧的不过不算，重新计数（总导 12-12：新版式正是为这几镜加的，
 *  按新代码重合、自动审过了就自动续出，不用人点）。opts.shot 给了才比版式。返回 { n, why }。 */
export function autoFails(assets, name, { shot = null, ver = COMPOSE_VER } = {}) {
  const same = (assets || []).filter((a) => a && a.name === name).sort((x, y) => (y.created_at || 0) - (x.created_at || 0));
  let n = 0; let why = '';
  for (const a of same) {
    const um = paramsOf(a).ui_master || {};
    if (um.rejected || a.status === 'done' || !um.auto_review || um.auto_review.ok !== false) break;
    if (Number(um.v || 1) < ver) break;
    if (shot && um.kind) { let k = um.kind; try { k = kindOf(shot, assets, um.text || ''); } catch { /* 判不了就按原版式算 */ } if (k !== um.kind) break; }
    if (!n) why = (um.auto_review.problems || []).join('；');
    n++;
  }
  return { n, why };
}

/** 本项目在等图的镜：[{ shot, assets, ready }]。点名的资产都能用了才算 ready；一个也对不上的不算（不知道在等什么，不乱续）。
 *  屏幕插入镜例外：它的母版是出片时才重合成、自动审的（旧版重合、退回后换版式重合），不出片就永远等不到——每 30 分钟重试一次（本机 ffmpeg，不占 GPU）。 */
export function waitingShots(shots, assets) {
  const byName = new Map(); for (const a of assets || []) if (a && a.status !== 'archived') byName.set(a.name, a);
  const archivedNames = new Set((assets || []).filter((a) => a && a.status === 'archived').map((a) => a.name).filter((n) => !byName.has(n)));
  const byId = new Map((assets || []).filter(Boolean).map((a) => [a.id, a]));
  const out = [];
  for (const s of shots || []) {
    if (!s || s.status === 'obsolete' || !WAIT_RE.test(String(s.error || ''))) continue;
    const names = namesInWait(s.error);
    const as = names.map((n) => byName.get(n)).filter(Boolean);
    if (isUiInsert(s)) {
      const f = names.map((n) => ({ name: n, ...autoFails(assets, n, { shot: s }) })).find((x) => x.n >= AUTO_FAIL_MAX);
      if (f) { out.push({ shot: s, assets: as, ready: false, manual: { name: f.name, asset_id: (byName.get(f.name) || {}).id || '', fails: f.n, why: f.why } }); continue; }
    }
    // 点名的资产都已作废（换回原服装后误建槽归档了，12-12 5-1）：停因过时，按本镜现在绑的资产判——都有图就续
    if (!as.length && names.length && names.every((n) => archivedNames.has(n))) {
      const bound = ['scene_ids', 'prop_ids', 'costume_ids', 'age_ids'].flatMap((k) => arrOf(s[k])).map((id) => byId.get(id)).filter(Boolean);
      out.push({ shot: s, assets: bound, ready: bound.every(assetReady), stale_wait: true });
      continue;
    }
    out.push({ shot: s, assets: as, ready: isUiInsert(s) || (as.length > 0 && as.every(assetReady)) });
  }
  return out;
}

/** 出图端卡住的：等图的镜点名的资产，在出图工作台「已派单」超过 30 分钟没回图，或工作台没开、没派单。 */
export function stuckAssets(waiting, work, now = Date.now(), reasonOf = null) {
  const w = work || { items: {}, running: false };
  const seen = new Map();
  for (const x of waiting || []) {
    if (x.ready) continue;
    for (const a of x.assets) {
      if (assetReady(a) || seen.has(a.id)) continue;
      const it = (w.items || {})[a.id];
      if (it && ['sent', 'stale_warn', 'stale', 'unconfirmed'].includes(it.status)) {
        const mins = Math.floor((now - (it.sent_at || now)) / MIN);
        if (mins >= AM_STUCK_MIN) seen.set(a.id, { asset_id: a.id, name: a.name, minutes: mins, why: '已派单 ' + mins + ' 分钟没回图（出图端可能不在线）' });
      } else if (!it || it.status === 'idle') {
        // 没派出去的也要报（12-12：「口罩已摘下」进了缺图单、工作台开着，被「只出选中的」名单挡住一直没派，这里没报）
        const mins = Math.floor((now - Number(a.created_at || now)) / MIN);
        if (!w.running) seen.set(a.id, { asset_id: a.id, name: a.name, minutes: mins, why: '出图工作台没开，还没派单' });
        else if (!allowedRow(w, a.id, a.created_at)) seen.set(a.id, { asset_id: a.id, name: a.name, minutes: mins, why: '不在出图工作台「只出选中的」名单里，没派' });
        else if (mins >= AM_STUCK_MIN) { let r = ''; try { r = reasonOf ? reasonOf(a.id) : ''; } catch { r = ''; } seen.set(a.id, { asset_id: a.id, name: a.name, minutes: mins, why: '工作台开着，建槽 ' + mins + ' 分钟还没派：' + (r || '不在缺图单、或底图还没图') }); }
      }
    }
  }
  return [...seen.values()];
}

/** 一拍：能续的镜按章续出。deps 可注入（测试）。返回 [{ chapter, how, shots }]。 */
export async function resumeTick(projectId, deps = {}) {
  const d = { listShots: (pid) => Shots.list(pid), listAssets: (pid) => Assets.list(pid), notes: (pid) => loadReviewNotes(pid),
    startReviewFix: async (a) => (await import('./review-fix.js')).startReviewFix(a),
    startRegenerate: async (a) => (await import('./job-runner.js')).startRegenerateJob(a), tried: G.tried, now: Date.now(), ...deps };
  const waiting = waitingShots(d.listShots(projectId), d.listAssets(projectId));
  // 同一镜 30 分钟内只起一次：按镜记，不按停下原因记（12-12：母版重合后原因文字变了，3 分钟就又起了一次）
  // 自动审连续不过的母版：在资产上标「需人工」（出图工作台标红），不再续出
  for (const x of waiting.filter((y) => y.manual)) { try { (d.markManual || markManual)(x.manual); } catch (e) { logger.warn('标需人工失败：' + e.message); } }
  const ready = waiting.filter((x) => x.ready);
  // 等上一镜的镜（12-12 5-24）：上一镜不再要重做（出了新片选用、意见都关了，也没停在等图）就续出这一章
  const allNotes = d.notes(projectId);
  const shotById = new Map(d.listShots(projectId).map((s) => [s.id, s]));
  for (const n of allNotes.filter((x) => x.status === 'waiting_prev')) {
    const s = shotById.get(n.shot_id); const prevId = n.result && n.result.prev_id;
    if (!s || !prevId || ready.some((x) => x.shot.id === s.id)) continue;
    const prev = shotById.get(prevId);
    if (!prev || /^(缺图|待审图)/.test(String(prev.error || '')) || allNotes.some((m) => m.shot_id === prevId && REVIEW_OPEN.has(m.status))) continue;
    ready.push({ shot: s, assets: [], ready: true, after_prev: true });
  }
  const byCh = new Map();
  for (const x of ready) {
    const k = projectId + '|' + x.shot.id;
    if ((d.tried.get(k) || 0) > d.now - RETRY_MS) continue;
    // 同一次改动（plan_stale.at 相同）只带去重写一次：重写没成、还是过期的不每 30 分钟空转，等人看或绑定再变
    const sa = planStaleAt(x.shot);
    if (sa && d.tried.get(k + '|stale') === sa) continue;
    byCh.set(x.shot.chapter, [...(byCh.get(x.shot.chapter) || []), x.shot]);
  }
  const done = [];
  for (const [chapter, shots] of byCh) {
    const ids = new Set(shots.map((s) => s.id));
    const notes = d.notes(projectId).filter((n) => ids.has(n.shot_id) && (REVIEW_OPEN.has(n.status) || n.status === 'rendering'));
    const noted = new Set(notes.map((n) => n.shot_id));
    // 绑定改过（plan_stale）的镜：要先重写提示词才能出片，走按意见重出（重写→出片），不直接起重出（12-12 第12章镜28）
    const stale = shots.filter((s) => !noted.has(s.id) && isPlanStale(s));
    // 起任务时带上本章所有开着的意见，和人点「按意见重出」一样（总导 12-12：只带等图那几条，其余意见无人值守时没人点）；
    // 已阻断的（blocked）不带：它们要先解开阻断，自动续出每 30 分钟带一次只会重复失败
    const waitIds = new Set(notes.map((n) => n.id));
    const chapterNotes = d.notes(projectId).filter((n) => waitIds.has(n.id) || (n.chapter === chapter && ((REVIEW_OPEN.has(n.status) && n.status !== 'blocked') || n.status === 'rewriting' || n.status === 'rendering')));
    try {
      if (notes.length || stale.length) { await d.startReviewFix({ projectId, chapter, noteIds: chapterNotes.map((n) => n.id), staleShotIds: stale.map((s) => s.id) }); done.push({ chapter, how: 'review-fix', shots: shots.filter((s) => noted.has(s.id)).map((s) => s.idx), notes: chapterNotes.length }); }
      if (stale.length && !notes.length) done.push({ chapter, how: 'review-fix', shots: stale.map((s) => s.idx), notes: chapterNotes.length });
      for (const s of shots.filter((x) => !noted.has(x.id) && !isPlanStale(x))) { await d.startRegenerate({ projectId, shotId: s.id, render: true, append: true, adoptIfPass: true }); done.push({ chapter, how: 'regenerate', shots: [s.idx] }); }
      for (const s of shots) { d.tried.set(projectId + '|' + s.id, d.now); if (planStaleAt(s)) d.tried.set(projectId + '|' + s.id + '|stale', planStaleAt(s)); }
    } catch (e) {
      if (e && e.code === 'BUSY') continue;   // 这章正在按意见重出：下一拍再看
      for (const s of shots) d.tried.set(projectId + '|' + s.id, d.now);
      logger.warn('等图续出失败 ' + chapter + '：' + ((e && e.message) || e));
    }
  }
  if (done.length) logger.info('等图续出：' + done.map((x) => x.chapter + ' ' + x.how + ' ' + x.shots.join('、')).join('；'));
  return done;
}

function markManual(m) {
  if (!m.asset_id) return;
  const a = Assets.get(m.asset_id);
  if (!a || String(a.error || '').startsWith('需人工')) return;
  withWriteContext('wait-resume', () => Assets.update(a.id, { error: ('需人工：自动审连续 ' + m.fails + ' 次没过，已停止自动续出；换版式或改画面后在出图工作台退回重合。最近一次：' + (m.why || '')).slice(0, 500) }));
}

const G = (globalThis.__icWaitResume = globalThis.__icWaitResume || { timer: null, tried: new Map() });

/** 起每分钟一拍的续出循环（进程里只起一个；临上线窗口不动）。章节列表接口调用时顺手确保它在跑。 */
export function ensureWaitResume() {
  if (G.timer) return;
  G.timer = setInterval(() => {
    if (deployWindowFinal()) return;
    for (const p of Projects.list()) resumeTick(p.id).catch((e) => logger.warn('等图续出出错：' + e.message));
    // 验收通道恢复后自动补验被跳过的镜（总导 12-12）
    import('./clip-qa.js').then((m) => { const cfg = loadConfig(); for (const p of Projects.list()) m.autoRecheckTick(p.id, cfg).catch((e) => logger.warn('自动补验出错：' + e.message)); }).catch(() => {});
  }, MIN);
  if (G.timer.unref) G.timer.unref();
}

/** 给章节行和巡检：每章在等图的镜、能续的、出图端卡住的。 */
export function waitStatus(projectId) {
  const waiting = waitingShots(Shots.list(projectId), Assets.list(projectId));
  const wk = loadWork(projectId);
  const stuck = stuckAssets(waiting, wk, Date.now(), (aid) => queueReason(projectId, aid, wk));
  const byCh = {};
  for (const x of waiting) {
    const c = (byCh[x.shot.chapter] = byCh[x.shot.chapter] || { waiting: [], ready: [], stuck: [] });
    c.waiting.push(x.shot.idx); if (x.ready) c.ready.push(x.shot.idx);
    if (x.manual && !c.stuck.some((y) => y.asset_id === x.manual.asset_id)) c.stuck.push({ asset_id: x.manual.asset_id, name: x.manual.name, minutes: 0, why: '母版自动审连续 ' + x.manual.fails + ' 次没过，需人工：' + String(x.manual.why || '').slice(0, 120) });
    for (const a of x.assets) { const s = stuck.find((y) => y.asset_id === a.id); if (s && !c.stuck.some((y) => y.asset_id === s.asset_id)) c.stuck.push(s); }
  }
  return { chapters: byCh, stuck };
}
