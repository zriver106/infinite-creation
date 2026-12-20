// 重出收尾时自己核「能不能导出」（总导 12-14：今晚导出前的三条都是外面脚本 chk_ready.py 只读核，靠人看了再叫导）。
//   挡导出的：① 全屏插入镜没转完；② 转过的镜选用的还是转之前的旧片；③ 承接过期（本章内，开头接的是上一镜换下的旧片尾帧）；
//   ④ 本章还有别的任务在跑：等它，最多 30 分钟；还没完就记「等某任务」落盘，由后台每分钟看一次，那个任务收尾时再核一次，满足就导。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { Jobs, Shots, ShotVideos, Projects, Chapters, logger, projectDir, DATA_DIR } from '../core/index.js';
import { isUiInsert } from '../core/ui-insert.js';
import { isConvertPending } from '../core/insert-convert.js';
import { staleLeadIns } from '../core/lead-in-stale.js';
import { linkOf } from '../core/cut-type.js';
import { checkStaleForPipeline } from '../core/storyboard-stale.js';

export const WAIT_MAX_MS = 30 * 60 * 1000;
export const MAX_HOPS = 6;   // 等完一个又来一个：最多接着等 6 个任务，再不空就记下不等
const ACTIVE = new Set(['running', 'queued', 'adopted']);

/** 转过的镜（最早的改写存档原稿是「插入：」）→ 最后一次改写时间。 */
export function conversionTimes(projectId, deps = {}) {
  const out = new Map(); const first = new Map();
  let text = '';
  try { text = deps.historyText != null ? deps.historyText : fs.readFileSync(path.join(projectDir(projectId), 'prompt_history.jsonl'), 'utf8'); } catch { return out; }
  for (const line of text.split(String.fromCharCode(10))) {
    if (!line.includes('"rewrite_visual"')) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (r.action !== 'rewrite_visual' || !r.shot_id) continue;
    const id = String(r.shot_id);
    if (!first.has(id)) first.set(id, r);
    if (String(first.get(id).visual || '').trimStart().startsWith('插入')) out.set(id, Math.max(out.get(id) || 0, Number(r.ts) || 0));
  }
  return out;
}

/** 挡导出的条目（不含「有任务在跑」）：[{ kind, text, idxs }]。 */
export function exportBlockers(projectId, chapter, deps = {}) {
  const shots = (deps.shots || Shots.list(projectId)).filter((s) => s.chapter === chapter && s.status !== 'obsolete' && s.status !== 'deleted');
  const sel = deps.selectedOf || ((id) => ShotVideos.selectedForShot(id));
  const out = [];
  const ins = shots.filter((s) => isUiInsert(s) || isConvertPending(s)).map((s) => s.idx);
  if (ins.length) out.push({ kind: 'insert', idxs: ins, text: '全屏插入镜还没转完：镜 ' + ins.join('、') });
  const conv = deps.conversions || conversionTimes(projectId, deps);
  const old = shots.filter((s) => conv.has(String(s.id))).filter((s) => { const v = sel(s.id); return !v || Number(v.created_at) < conv.get(String(s.id)); }).map((s) => s.idx);
  if (old.length) out.push({ kind: 'old_clip', idxs: old, text: '转过的镜选用的还是转之前的旧片：镜 ' + old.join('、') });
  // 承接过期分两种（总导 12-14）：真接续镜（接上一镜尾帧，link 状态 head）开头会跳，挡；硬切镜导出时裁掉开头就行，只报不挡
  const st = staleSplit(shots, deps);
  if (st.cont.length) out.push({ kind: 'stale_lead_in', idxs: st.cont, text: '真接续镜接的是上一镜换下来的旧片尾帧：镜 ' + st.cont.join('、') });
  // Batch 2 强门禁：剧本已变、分镜过期（未带 ack_script_change 且非 stale_gate=warn）挡导出
  if (deps.checkStale !== false) {
    try {
      const proj = deps.project !== undefined ? deps.project : Projects.get(projectId);
      const chRow = deps.chapterRow !== undefined ? deps.chapterRow : (proj && Chapters.list(projectId).find((c) => c.title === chapter || c.id === chapter));
      if (proj && chRow) {
        const sb = (deps.checkStaleFn || checkStaleForPipeline)(proj, chRow, shots, { ack: !!deps.ackScriptChange });
        if (sb && sb.block) out.push({ kind: 'storyboard_stale', idxs: [], text: sb.text });
      }
    } catch { /* 查库失败不挡单测 */ }
  }
  return out;
}

/** 本章承接过期的镜（跨章不算）：cont=真接续（挡），cut=硬切（导出裁开头，只报）。 */
export function staleSplit(shots, deps = {}) {
  let stale = [];
  try { stale = (deps.staleLeadIns || staleLeadIns)(shots).filter((x) => !x.cross); } catch { stale = []; }
  const isCont = deps.isCont || ((sh) => { const l = linkOf(sh); return !!l && l.state === 'head'; });
  return { cont: stale.filter((x) => isCont(x.shot)).map((x) => x.shot.idx), cut: stale.filter((x) => !isCont(x.shot)).map((x) => x.shot.idx), contIds: stale.filter((x) => isCont(x.shot)).map((x) => x.shot.id) };
}

/** 本章除了自己（和自家子任务）以外在跑的任务。 */
export function otherBusy(projectId, chapter, selfId = '', deps = {}) {
  const J = deps.Jobs || Jobs;
  const all = J.list(projectId);
  const fam = new Set([selfId].filter(Boolean));
  for (const j of all) { const par = j.checkpoint && j.checkpoint.parent; if (par && fam.has(par)) fam.add(j.id); }
  const ids = new Set((deps.shots || Shots.list(projectId)).filter((s) => s.chapter === chapter).map((s) => s.id));
  return all.find((j) => !fam.has(j.id) && j.type !== 'review-batch' && ACTIVE.has(j.status) && j.checkpoint
    && (j.checkpoint.chapter === chapter || j.checkpoint.subject === chapter || ids.has(j.checkpoint.subject))) || null;
}

// —— 等某任务收尾再核（落盘，跨重启） ——
const waitsFile = () => path.join(DATA_DIR, 'export_waits.json');
export function readWaits(file = waitsFile()) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; } }
function writeWaits(list, file = waitsFile()) { try { fs.writeFileSync(file, JSON.stringify(list, null, 1)); } catch (e) { logger.warn('写导出等待单失败：' + e.message); } }
function logWait(entry) { try { const f = path.join(DATA_DIR, 'logs', 'export-waits.jsonl'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n'); } catch { /* 记不下不影响 */ } }

export function addExportWait({ projectId, chapter, waitJob, from, body = {} }, deps = {}) {
  const file = deps.file || waitsFile();
  const list = readWaits(file).filter((w) => !(w.projectId === projectId && w.chapter === chapter));
  list.push({ projectId, chapter, waitJob, from, body, hops: 0, at: (deps.now || Date.now)() });
  writeWaits(list, file); logWait({ event: 'wait', projectId, chapter, waitJob, from });
  ensureWaitWatcher();
}

/** 看一遍等待单：被等的任务收尾了就再核；满足就导，挡着就记原因不再等，又有别的任务就接着等那个。 */
export async function checkWaits(deps = {}) {
  const J = deps.Jobs || Jobs; const file = deps.file || waitsFile();
  const list = readWaits(file); if (!list.length) return [];
  const keep = []; const done = [];
  for (const w of list) {
    const j = J.get(w.waitJob);
    if (j && ACTIVE.has(j.status)) { keep.push(w); continue; }
    if (j && j.status === 'interrupted') {   // 被重启打断：有续接任务就等它
      const next = J.list(w.projectId).find((x) => x.checkpoint && x.checkpoint.resume && x.checkpoint.resume.from === j.id);
      if (next) { keep.push({ ...w, waitJob: next.id }); continue; }
    }
    const busy = otherBusy(w.projectId, w.chapter, '', deps);
    if (busy) {
      if ((w.hops || 0) + 1 >= MAX_HOPS) { done.push({ ...w, result: '本章接连有任务在跑（已等 ' + MAX_HOPS + ' 个），不再等：' + busy.type + ' ' + busy.id.slice(0, 8) }); continue; }
      keep.push({ ...w, waitJob: busy.id, hops: (w.hops || 0) + 1 }); continue;
    }
    const bl = exportBlockers(w.projectId, w.chapter, deps);
    if (bl.length) { done.push({ ...w, result: '不导出：' + bl.map((b) => b.text).join('；') }); continue; }
    try {
      const r = await (deps.exportChapter || ((pid, ch, body) => postLocal('/api/projects/' + pid + '/export', { ...body, chapter: ch })))(w.projectId, w.chapter, w.body || {});
      done.push({ ...w, result: r && r.window ? '上线窗口中，导出已排队' : '已导出' });
    } catch (e) { done.push({ ...w, result: '导出没起来：' + e.message }); }
  }
  writeWaits(keep, file);
  for (const d of done) {
    logWait({ event: 'settled', projectId: d.projectId, chapter: d.chapter, from: d.from, result: d.result });
    try { const f = J.get(d.from); if (f) J.update(d.from, { detail: String((f.detail || '') + '；收尾后再核：' + d.result).slice(0, 500) }); } catch { /* 记不上不影响 */ }
  }
  return done;
}

export function ensureWaitWatcher({ every = 60000 } = {}) {
  if (globalThis.__icExportWaitWatcher) return;
  globalThis.__icExportWaitWatcher = setInterval(() => { checkWaits().catch((e) => logger.warn('导出等待单出错：' + e.message)); }, every);
  if (globalThis.__icExportWaitWatcher.unref) globalThis.__icExportWaitWatcher.unref();
}

function postLocal(p, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: Number(process.env.PORT || 4610), path: encodeURI(p), method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } }, (res) => {
      let buf = ''; res.setEncoding('utf8'); res.on('data', (c) => { buf += c; });
      res.on('end', () => { let j = {}; try { j = JSON.parse(buf); } catch { /* 非 JSON */ } if (res.statusCode >= 400) reject(new Error(j.error || ('导出失败 ' + res.statusCode))); else resolve(j); });
    });
    req.setTimeout(0); req.on('error', reject); req.end(data);
  });
}

/**
 * review-fix 收尾用：核挡项，等本章别的任务最多 30 分钟。返回 { action:'export' } / { action:'blocked', text } / { action:'wait', job }。
 */
export async function readyToExport(projectId, chapter, selfId, { aborted = () => false, report = () => {}, deps = {} } = {}) {
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = deps.now || Date.now;
  const t0 = now();
  for (;;) {
    const bl = exportBlockers(projectId, chapter, deps);
    if (bl.length) return { action: 'blocked', text: bl.map((b) => b.text).join('；'), blockers: bl };
    const busy = otherBusy(projectId, chapter, selfId, deps);
    if (!busy) return { action: 'export' };
    if (aborted()) return { action: 'blocked', text: '任务已停止' };
    if (now() - t0 >= (deps.waitMax != null ? deps.waitMax : WAIT_MAX_MS)) return { action: 'wait', job: busy };
    report('本章还有任务在跑（' + busy.type + ' ' + busy.id.slice(0, 8) + '），等它跑完再导出', '等导出');
    await sleep(deps.pollMs || 30000);
  }
}
