// 资产出图编排（总导 11-26：Andy「制作资产也是要走 ic 工作流不是我们这边单独搞」）。
// 每分钟一拍（tick）：① 收图：各线程当前单在 am 工作区有新回图 → 拉回存档 → 起审图任务；② 派单：空闲线程按车道取下一张发给 am。
// 审图任务结束 → 过：写回原 asset_id（_MV 进下一格，D 过后拼 2×2）；不过：原线程退回，轮次 +1。
// 卡住：发出后 10 分钟没回图提示核查，20 分钟标「待对账」——不自动重派（结果不明的不重派）。发送没确认的同样只标「待对账」。
import fs from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { Jobs, Projects, Assets, Shots, projectDir, withWriteContext, logger } from '../core/index.js';
import { fillPropTemplates, isTemplateReq } from '../core/prop-autoslot.js';
import { fillMvNoteKeys, mvNoteStatus } from '../core/mv-note.js';
import { ensureUiMaster, shotsUsing, COMPOSE_VER } from '../core/ui-master-compose.js';
import { isRejectedUiMaster, UI_KINDS, UI_KIND_LABEL } from '../core/ui-master-fit.js';
import { getGapList } from '../core/asset-gaps.js';
import { amSend, amPut, amList, amGet, amPaths, amHistoryHas } from '../core/am-client.js';
import { isH3Thread, h3Threads, amAlso, noAm, h3Dispatch, h3List, h3Get, h3Has, H3_SESSION_PREFIX, youngerVariant } from '../core/h3-thread.js';
import { outfitBase, drawBlocker } from '../core/asset-image-work.js';
import { loadWork, saveWork, threadsOf, laneOf, stepsOf, candidateRows, castOf, noImageReason, outPrefix, buildDispatchText, buildReviseText, composeMv, writeAssetImage, mvSingleView, roundsDir, STALE_WARN_MIN, STALE_STOP_MIN, baseRefAbs, resolveBaseRef, baseReady, applyStageBaseRefs, locationDOf, cellImage, importedApprovedOf, imageComplete } from '../core/asset-image-work.js';
import { reviewResultPath, ASSET_IMAGE_SKILL } from './asset-image-review-mcp.js';
import { gradeRound, pickFallback } from '../core/asset-fallback.js';
import { skillDir } from './skill-engine.js';
import { runExternalAgent } from './external/runner.js';
import { promptWriteAgentId } from './prompt-write.js';
import { loadConfig } from '../core/config.js';
import { runParallelText } from '../core/render-gate.js';
import { deployWindowFinal } from '../core/deploy-window.js';
import { cellSpec, mvEmptySet } from './asset-cell-spec.js';
import { composeMv as composeCells, cellImage as cellCrop, mvSingleView as singleView, writeAssetImage as writeMain } from '../core/asset-image-work.js';
import { agentLimit } from '../core/agent-limits.js';
import { gradeImage, GRADE_PRESETS, GRADE_MAX_LEVEL } from './asset-grade.js';

export const DISPATCH_JOB = 'asset-image-dispatch';
export const REVIEW_JOB = 'asset-image-review';
export const MAX_ROUNDS = 3;
const IMG = /\.(png|jpe?g|webp)$/i;
const MIN = 60 * 1000;

function template() {
  try { const f = path.join(skillDir(ASSET_IMAGE_SKILL), 'references', '派单模板.md'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; } catch { return ''; }
}
// _MV 并行（总导 11-26）：A 审过后 B/C/D 拆成子单「<asset_id>#B」各自派线程、各自审图；baseOf 取回原资产 id
export const baseOf = (aid) => String(aid || '').split('#')[0];
const rowOf = (projectId, aid) => (getGapList(projectId).items || []).find((x) => x.asset_id === baseOf(aid));
const logJob = (projectId, type, checkpoint, detail, status = 'done') => {
  const j = Jobs.create({ projectId, type, checkpoint });
  Jobs.update(j.id, { status, phase: status === 'done' ? '完成' : status, detail: String(detail).slice(0, 2000), finishedAt: Date.now() });
  return j.id;
};

function refAbsOf(base) {
  if (!base || !base.asset_id) return '';
  const a = Assets.get(base.asset_id);
  return a && a.image_path ? path.join(projectDir(a.project_id), a.image_path) : '';
}

// 线程（总导 11-28）：本机 H3-Image 线程默认出图，am 线程留作备用（config.assetImage.amAlso=true 才派新单）。
// 按名字找线程（在途单、退回）用全部线程；派新单只用 H3（+ 开了备用时的 am）。
const allThreads = (projectId) => [...h3Threads(), ...threadsOf(projectId)];
const newThreads = (projectId) => [...h3Threads(), ...(amAlso() ? threadsOf(projectId) : [])];
const h3Kind = (row) => (row.kind === 'scene' ? 'scene' : row.kind === 'prop' ? 'prop' : 'character');

const defaultDeps = () => ({
  // 发单：H3 线程走本机出图（立刻算送达，后台排队）；am 线程照旧
  send: (session, text, extra = {}) => (String(session).startsWith(H3_SESSION_PREFIX) ? (!extra.outFile ? { ok: true, confirmed: true, noop: true } : h3Dispatch({ text, outFile: extra.outFile, images: extra.images || [], kind: extra.kind, refOnly: !!extra.refOnly })) : amSend(session, text)),
  put: amPut,
  // 收图：am 工作区和本机 H3 工作区合起来看；取图看文件在哪边
  list: async (dir) => { const h = h3List(dir); const a = await amList(dir).catch(() => null); return { ok: true, files: [...((a && a.ok && a.files) || []), ...((h && h.ok && h.files) || [])] }; },
  get: (remote, local) => (h3Has(remote) ? h3Get(remote, local) : amGet(remote, local)),
  historyHas: (session, marker) => (String(session).startsWith(H3_SESSION_PREFIX) ? true : amHistoryHas(session, marker)),
  runReview: (o) => runExternalAgent(o),
  agentId: promptWriteAgentId(loadConfig()),
  cellSpec: (projectId, row, step) => cellSpec(projectId, row, step),
});

// 参考图传不上去就整单不派（总导 11-27：am 网关改了接口，put 回 422，派单悄悄不带附图，审图结论全不算数）
const PUT_RETRY_MIN = 10;
async function mustPut(deps, local, remote, what) {
  const r = await deps.put(local, remote);
  if (!r || !r.ok) throw Object.assign(new Error('参考图传不上去（' + what + '）：' + String((r && r.error) || '没有返回').slice(0, 200)), { code: 'PUT_FAILED' });
  return remote;
}

/** 肯定没送到的发送失败（am 登录过期、传图失败、连不上）：可以放心重派，不会重复 */
const NOT_SENT_RE = /401|cookies expired|登录过期|参考图传不上去|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|socket hang up/;
const notSent = (sent) => !!(sent && (sent.auth || NOT_SENT_RE.test(String(sent.error || ''))));
function failRetry(w, aid, th, step, error) {
  const it = w.items[aid];
  Object.assign(it, { step, status: 'put_failed', note: String(error || '').slice(0, 200) + '；没派，' + PUT_RETRY_MIN + ' 分钟后自动重派（整单、带最新意见）', failed_at: Date.now(), thread: it.thread || (th && th.name) || '' });
  it.history.push({ at: Date.now(), action: 'put_failed', step, round: it.round, error: String(error || '').slice(0, 200) });
  if (th && w.threads[th.name] && w.threads[th.name].current === aid) w.threads[th.name].current = null;
}

/** 给某线程发一张（新单或 _MV 的下一格）。参考图有一张传不上去就不派，标 put_failed，过 10 分钟再试。 */
async function dispatch(projectId, w, th, aid, deps) {
  try { return await dispatchInner(projectId, w, th, aid, deps); }
  catch (e) {
    if (!e || e.code !== 'PUT_FAILED') throw e;
    const it = w.items[aid];
    if (!it) return;
    Object.assign(it, { status: 'put_failed', note: e.message + '；没派，' + PUT_RETRY_MIN + ' 分钟后自动重试', failed_at: Date.now(), thread: it.thread || th.name });
    it.history.push({ at: Date.now(), action: 'put_failed', step: it.step, round: it.round, error: e.message });
    if (w.threads[th.name] && w.threads[th.name].current === aid) w.threads[th.name].current = null;
    logJob(projectId, DISPATCH_JOB, { asset_id: aid, name: it.name, step: it.step, round: it.round, put_failed: true }, '没派：「' + it.name + '」' + (it.step && it.step !== 'main' ? it.step + ' 格' : '') + '——' + e.message, 'failed');
  }
}

async function dispatchInner(projectId, w, th, aid, deps) {
  const row = rowOf(projectId, aid);
  if (!row) return;
  const it = w.items[aid] || (w.items[aid] = { name: row.name, lane: laneOf(row), steps: stepsOf(row), stepIdx: 0, round: 1, approved: {}, returns: [], history: [] });
  it.thread = th.name;
  const step = it.steps[it.stepIdx];
  if (editLike(it)) return dispatchEdit(projectId, w, th, aid, row, deps);
  // 画不了的行不派（12-13：占位描述的道具、没写屏幕字的 UI 母版都退满 3 轮）：停在需人工、写清缺什么
  if (it.round === 1 && (step === 'main' || step === 'A')) {
    const why = drawBlocker(row, (Assets.get(row.asset_id) || {}).description || '');
    if (why) { Object.assign(it, { status: 'needs_human', note: why }); it.history.push({ at: Date.now(), action: 'draw_blocked', step }); saveWork(projectId, w); return; }
  }
  // H3 线程：参考图不用传 am 工作区，直接收本机路径（第一张当 <Picture 1>）
  const h3 = isH3Thread(th); const h3Images = [];
  const putRef = h3 ? async (_d, local, remote) => { h3Images.push(local); return remote; } : mustPut;
  const p = amPaths();
  const prefix = outPrefix(aid, step, it.round);
  const outFile = p.outDir + '/' + prefix + '_' + String(row.name).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) + '.png';
  const attach = [];
  let refRemote = '';
  const baseAbs = baseRefAbs(projectId, resolveBaseRef(projectId, row));
  if (baseAbs && (step === 'main' || step === 'A')) {
    refRemote = p.refDir + '/' + String(aid).slice(0, 8) + '_base' + path.extname(baseAbs);
    await putRef(deps, baseAbs, refRemote, '底图');
  }
  // 同一地点第二张 _MV 的 D：取本地点已定稿 _MV 的 D 格，只加机位标注（缺口第 17 条）
  let reuseD = '';
  if (step === 'D') {
    const d = locationDOf(projectId, row);
    if (d) { const remote = p.refDir + '/' + String(aid).slice(0, 8) + '_locD' + path.extname(d.abs); await putRef(deps, d.abs, remote, d.name + ' 的 D 格'); reuseD = remote + '（' + d.name + ' 的 D 格）'; attach.push(reuseD); }
  }
  for (const s of Object.keys(it.approved || {})) {
    // H3 图生图会照附图构图：B/C 换视角的单不把 A 当输入图（12-13 前院、服装店 B/C 连退三轮都是 A 的机位），只凭本格机位和文字出
    if (h3 && /^[BC]$/.test(step)) continue;
    const remote = p.refDir + '/' + String(aid).slice(0, 8) + '_' + s + '_ok' + path.extname(it.approved[s]);
    await putRef(deps, it.approved[s], remote, '已审过的 ' + s + ' 格'); attach.push(remote + '（' + s + ' 格）');
  }
  const style = (Projects.get(projectId) || {}).style || '';
  // 本格可见清单（总导 11-26 第 1、2 类）：从布局表和站位表推算这一格应数出几排、每排几张，人坐哪侧面朝哪，屏幕 / 椅子看到哪面
  let spec = '';
  if (deps.cellSpec && /_MV/.test(String(row.name || '')) && step !== 'main') {
    const cs = await deps.cellSpec(projectId, row, step);
    spec = (cs && cs.text) || '';
    it.cell_spec = spec;
    if (!spec && cs && cs.error) it.history.push({ at: Date.now(), action: 'cell_spec_failed', step, error: cs.error });
    // 说明里没定义这一格的机位：画不出来，派出去只会连退。停下等补说明，不占线程（12-13 前院 B 格）
    if (/^[BC]$/.test(step) && cs && cs.data && cellCameraUnknown(cs.data)) {
      Object.assign(it, { status: 'needs_human', note: '戏份说明没定义 ' + step + ' 格机位（站点、朝向、视场角），推不出这一格该画什么，先补说明再派：' + String((cs.data && cs.data.camera) || '').slice(0, 120) });
      it.history.push({ at: Date.now(), action: 'cell_camera_unknown', step });
      if (th && w.threads[th.name] && w.threads[th.name].current === aid) w.threads[th.name].current = null;
      saveWork(projectId, w); return;
    }
  }
  // 改派 am 的单：附上一轮的图和退回意见（脸、衣服照它，只改意见里写的）
  let carry = '';
  // 从 am 转回 H3 的单（Andy 12-13 不用 am）：H3 从头出，只带最新一条退回意见
  if (it.carry && h3) {
    const latest = [...(it.returns || [])].reverse().find((r) => r && r.step === step && r.note);
    const n = String((latest && latest.note) || it.carry.note || '').trim();
    if (n) carry = '【上一轮退回意见，这一轮必须改到】' + n;
    it.prefer_am = false;
  }
  if (it.carry && !h3) {
    if (it.carry.prev && fs.existsSync(it.carry.prev)) { const remote = p.refDir + '/' + String(aid).slice(0, 8) + '_prev_r' + (it.round - 1) + path.extname(it.carry.prev); await putRef(deps, it.carry.prev, remote, '上一轮的图'); carry = '上一轮的图：' + remote + '（脸、发型、衣服和其余都照它，只按下面的意见改）\n'; }
    const latest = [...(it.returns || [])].reverse().find((r) => r && r.step === step && r.note);
    carry += '【上一轮没过，照这里改】' + String((latest && latest.note) || it.carry.note || '').trim();
  }
  const text0 = buildDispatchText(row, { step, round: it.round, style, template: template(), outFile, refRemote, attachRemote: attach, reuseD, outfit: !!outfitBase(projectId, row), kind: row.kind === 'scene' ? 'scene' : row.kind === 'prop' ? 'prop' : 'character', cellSpec: spec });
  const text = carry ? text0 + '\n' + carry : text0;
  const sent = await deps.send(th.session, text, { outFile, images: h3Images, kind: h3Kind(row), refOnly: youngerVariant(row) });
  if (sent.confirmed) delete it.carry;
  if (!sent.confirmed && notSent(sent)) { failRetry(w, aid, th, step, sent.error); return; }
  Object.assign(it, { step, prefix, out_file: outFile, sent_at: Date.now(), status: sent.confirmed ? 'sent' : 'unconfirmed', note: sent.confirmed ? '' : (sent.error || '发送未确认') });
  it.history.push({ at: Date.now(), action: 'dispatch', step, round: it.round, thread: th.name, confirmed: !!sent.confirmed });
  w.threads[th.name] = { current: aid };
  logJob(projectId, DISPATCH_JOB, { asset_id: aid, name: row.name, step, round: it.round, thread: th.name, out_file: outFile }, (sent.confirmed ? '已派' : '发送未确认（待对账，不重发）') + '：「' + row.name + '」' + (step !== 'main' ? step + ' 格' : '') + ' r' + it.round + ' → ' + th.name);
}

/** H3 同一格连退几轮就改派 am（总导 12-12：赤膊浴巾图 H3 连退 4 轮都是腹肌，人工放行后出片两轮肌肉男）。 */
export const AM_AFTER = 3;
/** 这次退回要不要改派 am、派给哪条 am 线程：点名改派（prefer_am）且现在不在 am 上，或在 H3 上同一格已连退 AM_AFTER 轮（含这一次）。没有同车道 am 线程就 null。 */
export function rerouteAmThread(projectId, w, it, th) {
  if (noAm()) return null;   // 不用 am（Andy 12-13）
  if (th && !isH3Thread(th)) return null;   // 已经在 am 上
  const fails = (it.returns || []).filter((r) => r && r.step === it.step).length + 1;
  if (!it.prefer_am && fails < AM_AFTER) return null;
  const ams = threadsOf(projectId).filter((t) => t.lane === it.lane && !isH3Thread(t));
  if (!ams.length) return null;
  const busy = new Set(Object.entries(w.threads || {}).filter(([, v]) => v && v.current).map(([k]) => k));
  return ams.find((t) => !busy.has(t.name)) || ams[0];
}

/** 退回：原线程发返修意见，轮次 +1。 */
async function sendBack(projectId, w, aid, note, deps) {
  const it = w.items[aid]; const row = rowOf(projectId, aid);
  let th = allThreads(projectId).find((t) => t.name === it.thread);
  if (editLike(it) || (it.lock && isTwoStageCell(it))) {
    // 局部修改退回 / B/C 格方向已锁：还是以底图为底，带上这一条审图意见再改一轮（不从头重画）
    it.returns.push({ step: it.step, round: it.round, note });
    const edb = it.edit || it.lock;
    edb.review_note = note; it.round += 1; it.file = '';
    // 审图写的修改要求单独留一份；叠图卡退回时只带卡的话，不能把原要求冲掉（12-15 龙津小区 C 格第 7 轮：要求被一层层套没了）
    if (!String(note || '').startsWith(GATE_NOTE)) edb.request = note;
    if (it.thread && w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
    const th2 = th && isH3Thread(th) ? th : h3Threads().find((t) => t.lane === it.lane);
    if (!th2) { Object.assign(it, { status: 'needs_human', note: '没有本机 H3 线程做局部修改' }); return; }
    it.thread = th2.name;
    await dispatch(projectId, w, th2, aid, deps);
    return;
  }
  // 改派 am（总导 12-12）：这一单点名改派，或 H3 同一格连退 AM_AFTER 轮——换 am 线程从头派（am 没有这单的上下文），附上一轮的图和退回意见；全局配置不动
  const amTh = rerouteAmThread(projectId, w, it, th);
  if (amTh) {
    const prevFile = [it.file, ((it.pre_return || {}).approved || {})[it.step], (it.approved || {})[it.step]].find((f) => f && fs.existsSync(f)) || '';
    it.returns.push({ step: it.step, round: it.round, note });
    it.history.push({ at: Date.now(), action: 'reroute_am', step: it.step, round: it.round, from: it.thread || '', to: amTh.name, auto: !it.prefer_am });
    if (it.thread && w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
    it.prefer_am = true; it.round += 1; it.carry = { note, prev: prevFile }; it.file = '';
    await dispatch(projectId, w, amTh, aid, deps);
    return;
  }
  // 不用 am（Andy 12-13）：在 am 线程上的单退回时回本机 H3 同车道线程，整单重出、带这一条意见
  if (noAm() && (!th || !isH3Thread(th))) { const h = h3Threads().find((t) => t.lane === it.lane); if (h) { th = h; it.thread = h.name; it.prefer_am = false; } }
  // 改派 am 的那一单还没真正送到（cookie 过期 put_failed / 未确认，carry 还在）：am 线程没有这单的上下文，再退回要整单重派，
  // 退回意见换成这一条最新的，不带上一条（12-13 许曼宁的手机：颜色改白后 carry 仍是黑色那条）
  if (it.carry && th && !isH3Thread(th)) {
    it.returns.push({ step: it.step, round: it.round, note });
    it.history.push({ at: Date.now(), action: 'redispatch_am', step: it.step, round: it.round });
    it.round += 1; it.carry = { ...it.carry, note }; it.file = '';
    await dispatch(projectId, w, th, aid, deps);
    return;
  }
  // am 线程的单退回重出时改走本机 H3 线程（总导 11-28：am 留作备用）；am 开了备用、或这一单点名改派 am，才回原线程
  if ((!th || !isH3Thread(th)) && !amAlso() && !(it.prefer_am && !noAm())) { const h = h3Threads().find((t) => t.lane === it.lane); if (h) { th = h; it.thread = h.name; } }
  it.round += 1;
  const p = amPaths();
  it.prefix = outPrefix(aid, it.step, it.round);
  it.out_file = p.outDir + '/' + it.prefix + '_' + String(row.name).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) + '.png';
  it.returns.push({ step: it.step, round: it.round - 1, note });
  // H3 线程重出：上一轮的图当 <Picture 1>（照它改），其余已审过的格跟在后面
  // 不拿上一轮的图再编辑（试点：连着编辑三轮，皱纹、斑点、描边一轮比一轮重）：带着退回意见从原始底图 / 已审过的格重出一张
  // B/C 换视角：不给 A 和底图当输入图（图生图会照它构图，12-13 前院、服装店 B/C 三轮都是 A 的机位）
  const imgs = th && isH3Thread(th) && !/^[BC]$/.test(it.step) ? [baseRefAbs(projectId, resolveBaseRef(projectId, row)), ...Object.values(it.approved || {})].filter((f) => f && fs.existsSync(f)) : [];
  // 退回重出也重算本格可见清单（12-15 广场 B 格：资产描述补了机位，退回四轮用的还是首派时「机位 unknown」的旧清单；清单有缓存，描述没改就是原样）
  if (deps.cellSpec && /_MV/.test(String(row.name || '')) && /^[A-D]$/.test(String(it.step || ''))) {
    try { const cs = await deps.cellSpec(projectId, row, it.step); if (cs && cs.text) it.cell_spec = cs.text; else if (cs && cs.error) it.history.push({ at: Date.now(), action: 'cell_spec_failed', step: it.step, error: cs.error }); } catch { /* 算不出就沿用旧清单 */ }
  }
  const reviseText = buildReviseText(row, { step: it.step, round: it.round, note, outFile: it.out_file, cellSpec: it.cell_spec || '' });
  // H3 线程是从头重出：退回意见之外，把原派单的要求一并给它（am 线程有上下文，不用重复）
  const h3Text = th && isH3Thread(th) ? buildDispatchText(row, { step: it.step, round: it.round, style: (Projects.get(projectId) || {}).style || '', template: template(), outFile: it.out_file, outfit: !!outfitBase(projectId, row), kind: h3Kind(row), cellSpec: it.cell_spec || '' }) + '\n【上一轮退回意见，这一轮必须改到】' + String(note || '') : '';
  const sent = th ? await deps.send(th.session, h3Text || reviseText, { outFile: it.out_file, images: imgs, kind: h3Kind(row), refOnly: youngerVariant(row) }) : { confirmed: false, error: '线程没了' };
  if (!sent.confirmed && notSent(sent) && th && !isH3Thread(th)) {
    // am 登录过期 / 网络断：肯定没送到。改成整单重派（附上一轮的图、带这一条意见），cookie 恢复后自动派，不靠人点（总导 12-13）
    const prevFile = [it.file, ((it.pre_return || {}).approved || {})[it.step], (it.approved || {})[it.step]].find((f) => f && fs.existsSync(f)) || '';
    it.carry = { note, prev: prevFile };
    failRetry(w, aid, th, it.step, sent.error); return;
  }
  Object.assign(it, { sent_at: Date.now(), status: sent.confirmed ? 'sent' : 'unconfirmed', file: '' });
  it.history.push({ at: Date.now(), action: 'return', step: it.step, round: it.round, confirmed: !!sent.confirmed });
  logJob(projectId, DISPATCH_JOB, { asset_id: aid, name: row.name, step: it.step, round: it.round, thread: it.thread, returned: true }, '退回返修 r' + it.round + '：「' + row.name + '」' + (it.step !== 'main' ? it.step + ' 格' : '') + '——' + String(note).slice(0, 300));
}

/** 起审图任务（外部 Agent，受限工具集）；结束后读结论接着走。 */
function startReview(projectId, w, aid, deps) {
  const it = w.items[aid];
  const par = it.parent ? w.items[it.parent] : null;
  const sibs = { ...((par && par.approved) || {}), ...(it.approved || {}) };
  if (it.step !== 'compose') delete sibs[it.step];
  // 局部修改：原图、叠图（半透明重叠，有位移会出重影）、差异图（亮处是变了的）给审图看；SSIM 记下，判过时再卡一道
  const emptySet = mvEmptySet(it.name, (Assets.get(baseOf(aid)) || {}).description);
  if (emptySet && it.file && fs.existsSync(it.file)) quadrantZooms(it.file, roundsDir(projectId, baseOf(aid)), 'zoom_' + it.step + '_r' + it.round).forEach((f, i) => { sibs['Z' + (i + 1)] = f; });
  const ed = editLike(it);
  if (ed && ed.src && it.file) {
    const g = editGeometry(ed.src, it.file, roundsDir(projectId, baseOf(aid)));
    ed.ssim = g.ssim;
    const dr = geometryDrift(ed.src, it.file); ed.drift = dr ? Number(dr.drift.toFixed(3)) : null;
    sibs.ORIG = ed.src; if (g.overlay) sibs.OVERLAY = g.overlay; if (g.diff) sibs.DIFF = g.diff;
    quadrantPairs(ed.src, it.file, roundsDir(projectId, baseOf(aid)), 'cmp_' + it.step + '_r' + it.round).forEach((f, i) => { sibs['CMP' + (i + 1)] = f; });
    if (ed.region && ed.box) { const cpF = cropPair(ed.src, it.file, ed.box, path.join(roundsDir(projectId, baseOf(aid)), 'croppair_' + it.step + '_r' + it.round + '.png')); if (cpF) sibs.CROP = cpF; }
  }
  const cp = { asset_id: baseOf(aid), work_key: aid, name: it.name, step: it.step, round: it.round, file: it.file, approved: sibs, cell_spec: it.cell_spec || '', previous_returns: it.returns, assetImageReview: true, ...(mvEmptySet(it.name, (Assets.get(baseOf(aid)) || {}).description) ? { empty_set: true } : {}), ...(ed ? { edit: true, edit_note: ed.note || ed.review_note || '', edit_ssim: ed.ssim, edit_drift: ed.drift, ...(it.grade ? { grade: { preset: it.grade.preset, level: it.grade.level } } : {}), ...(ed.region ? { crop: true } : {}), ...(it.edit ? {} : { locked_base: true }) } : (isTwoStageCell(it) ? { two_stage: true } : {})), ...(it.step === 'compose' && dBorrowed(it, aid) ? { reused_d: true } : {}), ...(it.rereview ? { rereview: it.rereview.n } : {}) };
  // 同名的旧结论挪开：同一格再局部修改一次又是第 1 轮，审图结论文件名一样，不挪开就直接读到上一次的「过」（12-15 广场 A 第二、三次修改都没审就判过）
  const resF = reviewResultPath(projectId, { asset_id: baseOf(aid), step: it.step, round: it.round, rereview: it.rereview ? it.rereview.n : 0, edit: !!editLike(it) });
  if (fs.existsSync(resF)) { try { fs.renameSync(resF, resF.replace(/\.json$/, '.old_' + Date.now() + '.json')); } catch { /* 挪不开下面也会被拒 */ } }
  const job = Jobs.create({ projectId, type: REVIEW_JOB, checkpoint: cp });
  it.status = 'reviewing'; it.review_job = job.id; delete it.pre_return;
  it.history.push({ at: Date.now(), action: 'review_start', step: it.step, round: it.round, job: job.id });
  Jobs.update(job.id, { status: 'running', phase: '审图', detail: '「' + it.name + '」' + (it.step !== 'main' ? it.step + ' 格' : '') + ' r' + it.round });
  runParallelText(() => deps.runReview({ projectId, jobId: job.id, agentId: deps.agentId, assetImageReview: true, assetId: aid, renderDisabled: true, isAborted: () => false, onProgress: () => {} }), () => false, { jobId: job.id, gateKey: 'review', limit: agentLimit(projectId, 'review') })
    .catch((e) => e)
    .then((err) => onReviewDone(projectId, aid, job.id, deps, err));
}

/** 审图任务结束：按结论写回 / 进下一格 / 退回。 */
export async function onReviewDone(projectId, aid, jobId, deps = defaultDeps(), agentErr = null) {
  return withLock(projectId, async () => {
    const w = loadWork(projectId); const it = w.items[aid];
    if (!it || it.review_job !== jobId) return;
    const resF = reviewResultPath(projectId, { asset_id: baseOf(aid), step: it.step, round: it.round, rereview: it.rereview ? it.rereview.n : 0, edit: !!editLike(it) });
    if (!fs.existsSync(resF)) {
      it.review_failed_rereview = !!it.rereview;
      if (it.rereview) { it.last_rereview = { n: it.rereview.n, verdict: 'no_result', at: Date.now() }; delete it.rereview; }
      it.status = 'review_failed'; it.review_failed_at = Date.now(); it.note = '审图任务没交结论' + (agentErr && agentErr.message ? '：' + agentErr.message : '');
      Jobs.update(jobId, { status: 'failed', phase: '失败', error: it.note, finishedAt: Date.now() });
      saveWork(projectId, w); return;
    }
    const res = JSON.parse(fs.readFileSync(resF, 'utf8'));
    // 局部修改判过但叠图相似度太低：构图或物件位置变了，不替换，以原图为底再改（总导 12-15）
    const ed = editLike(it);
    if (ed && res.verdict === 'pass' && typeof ed.drift === 'number' && ed.drift >= EDIT_DRIFT_MAX) {
      res.verdict = 'return';
      const req = String(ed.note || ed.request || '').trim();
      res.return_note = GATE_NOTE + '，挪了位置或对不上的轮廓块占 ' + Math.round(ed.drift * 100) + '%（超过 ' + Math.round(EDIT_DRIFT_MAX * 100) + '%）：构图或物件位置变了。以 <Picture 1> 原图为底重改，建筑、物件的位置和轮廓一像素都别挪。' + (req ? '\n【要改的（原要求，照做）】' + req.slice(0, 800) : '');
      it.history.push({ at: Date.now(), action: 'edit_geometry_reject', step: it.step, round: it.round, ssim: ed.ssim, drift: ed.drift });
    }
    Jobs.update(jobId, { status: 'done', phase: '完成', detail: (res.verdict === 'pass' ? '审过' : '退回') + '：「' + it.name + '」' + (it.step !== 'main' ? it.step + ' 格' : '') + ' r' + it.round + (res.return_note ? '——' + res.return_note.slice(0, 300) : ''), finishedAt: Date.now() });
    it.history.push({ at: Date.now(), action: 'review', step: it.step, round: it.round, verdict: res.verdict, job: jobId });
    if (it.rereview) { finishRereview(projectId, w, aid, res); saveWork(projectId, w); return; }
    if (it.step === 'compose') {
      if (res.verdict === 'pass') { finishWrite(projectId, w, aid, it.file); saveWork(projectId, w); return; }
      Object.assign(it, { status: 'needs_human', note: '拼板核对没过（D 和 A/B/C 对不上），没写回：' + String(res.return_note || '').slice(0, 200) });
      if (w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
      saveWork(projectId, w); return;
    }
    if (res.verdict !== 'pass' && res.verdict !== 'return') {
      // 审图 Agent 判「需人工」（取不到底图等，总导 11-26）：停在这一行，线程让出来
      Object.assign(it, { status: 'needs_human', note: '审图判需人工（结论 ' + String(res.verdict) + '）：' + String(res.return_note || '').slice(0, 200) });
      if (w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
      saveWork(projectId, w); return;
    }
    if (res.verdict === 'return' && isTwoStageCell(it) && !it.lock) {
      // 两段走（总导 12-15）：第一段只定方向。方向审对、只差细节的这一版锁成底图，以后只在它上面局部改，不再从头重画碰方向的运气
      const dir = (Array.isArray(res.checklist) ? res.checklist : []).find((x) => x && /方向/.test(String(x.item || '')));
      if (dir && dir.ok === true && it.file && fs.existsSync(it.file)) {
        const keep = path.join(roundsDir(projectId, baseOf(aid)), 'lock_' + it.step + '_r' + it.round + path.extname(it.file));
        try { fs.mkdirSync(path.dirname(keep), { recursive: true }); fs.copyFileSync(it.file, keep); } catch { /* 拷不了就直接用原文件 */ }
        it.lock = { src: fs.existsSync(keep) ? keep : it.file, round: it.round, note: '', review_note: '' };
        it.history.push({ at: Date.now(), action: 'direction_locked', step: it.step, round: it.round });
      }
    }
    // 只剩光色不对（总导 12-15）：几何、内容审过了，本机调色，不再交 H3 重画；同一格最多调 GRADE_MAX_LEVEL 次，还不够就需人工
    if (res.verdict === 'return' && editLike(it) && (it.grade || (res.grade && GRADE_PRESETS[res.grade]))) {
      const tries = it.grade ? it.grade.level : 0;
      const preset = (res.grade && GRADE_PRESETS[res.grade]) ? res.grade : (it.grade && it.grade.preset);
      // 调过色后审图退回却没再填 grade：毛病不在光色，调色救不了
      if (!preset || tries >= GRADE_MAX_LEVEL || (it.grade && !res.grade)) {
        it.returns.push({ step: it.step, round: it.round, note: res.return_note });
        Object.assign(it, { status: 'needs_human', note: '本机调色 ' + tries + ' 次仍不过，需人工：' + String(res.return_note || '').slice(0, 200) });
        if (w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
        saveWork(projectId, w); return;
      }
      const from = it.grade ? it.grade.from : it.file;
      const level = it.grade && it.grade.preset === preset ? tries + 1 : 1;
      it.returns.push({ step: it.step, round: it.round, note: '本机调色「' + preset + '」第 ' + level + ' 档。' + String(res.return_note || '') });
      it.round += 1;
      const out = path.join(roundsDir(projectId, baseOf(aid)), it.step + '_r' + it.round + '_grade_' + preset + level + '.png');
      try { gradeImage(from, out, preset, level); } catch (e) {
        Object.assign(it, { status: 'needs_human', note: '本机调色失败：' + e.message });
        saveWork(projectId, w); return;
      }
      it.grade = { preset, level, from };
      it.file = out;
      it.history.push({ at: Date.now(), action: 'graded', step: it.step, round: it.round, preset, level });
      startReview(projectId, w, aid, deps); saveWork(projectId, w); return;
    }
    if (res.verdict === 'return') {
      // 返修到第 MAX_ROUNDS 轮还不过：标「需人工」，停在这一行，线程让给别的单（总导 11-26）
      if (it.round - roundsBase(it) >= MAX_ROUNDS) {
        it.returns.push({ step: it.step, round: it.round, note: res.return_note });
        // 兜底放行（总导 12-14）：最后 FALLBACK_TAIL 轮都只剩分寸类软项（身材、肌肉程度、配色深浅），模型压不住，选最轻的一轮放行，不停在「需人工」
        const fb = fallbackChoice(projectId, aid, it, { tail: FALLBACK_TAIL });
        if (fb) { applyFallback(projectId, w, aid, fb, '自动：最后 ' + FALLBACK_TAIL + ' 轮只剩软项', deps); saveWork(projectId, w); return; }
        Object.assign(it, { status: 'needs_human', note: '返修 ' + it.round + ' 轮仍不过，需人工：' + String(res.return_note || '').slice(0, 200) });
        if (w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
        saveWork(projectId, w); return;
      }
      await sendBack(projectId, w, aid, res.return_note, deps); saveWork(projectId, w); return;
    }
    stepPassed(projectId, w, aid, deps);
    saveWork(projectId, w);
  });
}

/** 这一格审过（审图过 / 人工审过）之后往下走。返回 next_step | parallel | child_done | compose_review | written。 */
function stepPassed(projectId, w, aid, deps) {
  const it = w.items[aid];
  if (it.edit) return editDone(projectId, w, aid, deps);
  it.approved = { ...(it.approved || {}), [it.step]: it.file };
  if (it.parent) return childDone(projectId, w, aid, deps);
  if (it.steps.length === 4 && it.step === 'A' && !it.redo_only) return fanOut(projectId, w, aid, deps);
  // 重审退回只重出退回的那一格：其余格已审过（从写回的 2×2 裁出来的）就跳过，直接拼板核对
  let nx = it.stepIdx + 1;
  if (it.redo_only) while (nx < it.steps.length && it.approved[it.steps[nx]]) nx += 1;
  if (nx < it.steps.length) { it.stepIdx = nx; it.round = 1; it.status = 'next_step'; return 'next_step'; }
  delete it.redo_only;
  if (it.steps.length === 4) { startCompose(projectId, w, aid, deps); return 'compose_review'; }
  finishWrite(projectId, w, aid, it.file);
  return 'written';
}

/** _MV 的 A 审过：B、C（和不能复用的 D）拆成子单同时派给空闲线程、各自审图；D 能复用同地点已定稿 _MV 的就直接用，不派 am。 */
function fanOut(projectId, w, aid, deps) {
  const it = w.items[aid];
  const row = rowOf(projectId, aid);
  const subs = [];
  for (const s of ['B', 'C', 'D']) {
    if (it.approved[s]) continue;
    if (s === 'D') {
      const d = row ? locationDOf(projectId, row) : null;
      if (d) { it.approved.D = d.abs; it.history.push({ at: Date.now(), action: 'reuse_d', from: d.asset_id }); continue; }
    }
    const key = aid + '#' + s;
    w.items[key] = { name: it.name, lane: it.lane, steps: [s], stepIdx: 0, step: s, round: 1, approved: { A: it.approved.A }, returns: [], history: [{ at: Date.now(), action: 'fan_out' }], parent: aid, status: 'next_step', thread: '' };
    subs.push(s);
  }
  if (w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
  it.children = subs.map((s) => aid + '#' + s);
  it.history.push({ at: Date.now(), action: 'fan_out', steps: subs });
  if (!subs.length) { startCompose(projectId, w, aid, deps); return 'compose_review'; }
  Object.assign(it, { status: 'parallel', note: 'A 已审过，' + subs.join('、') + ' 格并行出图' + (it.approved.D ? '；D 复用同地点已定稿的' : '') });
  return 'parallel';
}

/** 子单审过：交给母单；B/C/D 都齐了就拼 2×2、起拼板核对。 */
function childDone(projectId, w, aid, deps) {
  const it = w.items[aid]; const par = w.items[it.parent];
  it.status = 'passed'; it.note = '';
  if (w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
  if (!par) return 'child_done';
  par.approved = { ...(par.approved || {}), [it.step]: it.file };
  par.history.push({ at: Date.now(), action: 'child_passed', step: it.step });
  if (['A', 'B', 'C', 'D'].every((s) => par.approved[s])) { startCompose(projectId, w, it.parent, deps); return 'compose_review'; }
  par.note = '并行出图中：已审过 ' + ['B', 'C', 'D'].filter((s) => par.approved[s]).join('、') + '，还差 ' + ['B', 'C', 'D'].filter((s) => !par.approved[s]).join('、');
  return 'child_done';
}

// 挂 globalThis：server.js 启动时起的循环和 Next 路由各打包的那份模块共用同一把锁、同一张循环表，不会一拍两派
const locks = (globalThis.__icAssetImageLocks = globalThis.__icAssetImageLocks || new Map());
function withLock(projectId, fn) {
  const prev = locks.get(projectId) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(projectId, next.catch(() => {}));
  return next;
}

/** 一拍：收图 → 派单。deps 可注入（测试用假 am）。 */
export function tick(projectId, deps = defaultDeps()) {
  return withLock(projectId, async () => {
    try { applyStageBaseRefs(projectId); } catch { /* 挂底图失败不挡收图派单 */ }
    // 先补描述再派、再审（总导 12-12）：道具行描述还是模板句、还没定稿图的，按原著 / 身份默认补成实际外观
    try { fillPropTemplates(projectId); } catch (e) { logger.warn('补道具描述失败（不挡派单）：' + e.message); }
    try { fillMvNoteKeys(projectId); } catch (e) { logger.warn('补 _MV 戏份说明 key 失败（不挡派单）：' + e.message); }
    const w = loadWork(projectId);
    const threads = allThreads(projectId); const fresh = newThreads(projectId);
    const p = amPaths();
    // ⓪ 发送未确认的对账
    for (const [aid, it] of Object.entries(w.items)) {
      if (it.status !== 'unconfirmed' || !deps.historyHas) continue;
      const th = threads.find((t) => t.name === it.thread);
      if (th && it.out_file && await deps.historyHas(th.session, it.out_file)) { it.status = 'sent'; it.note = '对账：已送达'; it.history.push({ at: Date.now(), action: 'confirmed_by_history' }); }
      // 发送时就是登录过期 / 传图失败（肯定没送到，线程里也没有）：转成可重试，到点整单重派（12-13 许曼宁的手机、赤膊浴巾卡在未确认）
      else if (th && !isH3Thread(th) && NOT_SENT_RE.test(String(it.note || ''))) { if (!it.carry) it.carry = { note: '', prev: '' }; failRetry(w, aid, th, it.step, it.note); it.failed_at = 0; }
    }
    // ① 收图
    const waiting = Object.entries(w.items).filter(([, it]) => it.status === 'sent' || it.status === 'stale_warn');
    if (waiting.length) {
      const ls = await deps.list(p.outDir);
      const files = (ls && ls.ok && ls.files) || [];
      for (const [aid, it] of waiting) {
        const used = new Set(w.consumed || []);
        const key = (x) => x.name + '|' + (x.modifiedAt || x.size);
        const nm = String(it.name || '').replace(/[\/:*?"<>|s]+/g, '_');
        const voided = (w.voided_prefixes || []);
        const fresh = (x) => !used.has(key(x)) && !voided.some((vp) => x.name.startsWith(vp)) && (!x.modifiedAt || Date.parse(x.modifiedAt) >= (it.sent_at || 0) - 60000);
        const f = files.find((x) => IMG.test(x.name) && fresh(x) && x.name.startsWith(it.prefix))
          || (!editLike(it) && files.filter((x) => IMG.test(x.name) && !x.name.startsWith('media-generation') && fresh(x) && (x.name.includes(it.name) || x.name.includes(nm)) && (it.step === 'main' || new RegExp('_' + it.step + '(_|\.|$)').test(x.name))).sort((a, b) => String(b.modifiedAt).localeCompare(String(a.modifiedAt)))[0]);
        if (f) {
          const local = path.join(roundsDir(projectId, baseOf(aid)), it.step + '_r' + it.round + '_' + f.name);
          const g = await deps.get(p.outDir + '/' + f.name, local);
          // 交图不完整（文件截断，可能还在写）：不收、不审、不计轮次，下一拍重取；连着 3 拍都不完整标「交图不完整」等对账
          if (g && g.ok && !imageComplete(local)) {
            try { fs.unlinkSync(local); } catch { /* 删不掉下次覆盖 */ }
            it.incomplete = (it.incomplete || 0) + 1;
            it.history.push({ at: Date.now(), action: 'incomplete_image', step: it.step, round: it.round, file: f.name, n: it.incomplete });
            if (it.incomplete >= 3) { it.status = 'stale'; it.note = '交图不完整（文件截断）连续 3 次：待对账，让出图方重交（不计轮次）'; }
            continue;
          }
          let pasted = local;
          const edr = editLike(it);
          if (g && g.ok && edr && edr.region && edr.box) {
            try { pasted = pasteBack(edr.src, local, edr.box, path.join(roundsDir(projectId, baseOf(aid)), it.step + '_r' + it.round + '_pasted_' + f.name)); it.raw_file = local; }
            catch (e) { it.status = 'needs_human'; it.note = '裁块贴回失败：' + String((e && e.message) || e).slice(0, 120); (w.consumed = w.consumed || []).push(key(f)); continue; }
          }
          if (g && g.ok) { it.incomplete = 0; (w.consumed = w.consumed || []).push(key(f)); it.file = pasted; it.history.push({ at: Date.now(), action: 'received', step: it.step, round: it.round, file: f.name }); startReview(projectId, w, aid, deps); continue; }
        }
        const age = (Date.now() - (it.sent_at || 0)) / MIN;
        if (age >= STALE_STOP_MIN) { it.status = 'stale'; it.note = STALE_STOP_MIN + ' 分钟没回图：待对账（不自动重派）'; }
        else if (age >= STALE_WARN_MIN) { it.status = 'stale_warn'; it.note = STALE_WARN_MIN + ' 分钟没回图，核查中'; }
      }
    }
    // ①½ 重审没过、排队退回的：按原线程退回（原线程在忙就等它空）；手工线导入的没有原线程，取同车道空闲线程。附上原图和其余已审过的格
    for (const [aid, it] of Object.entries(w.items)) {
      if (it.status !== 'return_queued') continue;
      const busyNow = new Set(Object.entries(w.threads).filter(([, v]) => v && v.current && v.current !== aid).map(([k]) => k));
      const own = threads.find((t) => t.name === it.thread);
      const ownOk = own && (isH3Thread(own) || amAlso() || (it.prefer_am && !noAm()));
      const th = ownOk ? (busyNow.has(own.name) ? null : own) : fresh.find((t) => t.lane === it.lane && !busyNow.has(t.name));
      if (!th) continue;
      it.thread = th.name; w.threads[th.name] = { current: aid };
      let note = it.pending_return || '【重审退回】';
      if (it.rereview_src && fs.existsSync(it.rereview_src) && !isH3Thread(th)) {
        const remote = p.refDir + '/' + String(aid).slice(0, 8) + '_rr_' + it.step + path.extname(it.rereview_src);
        const r = await deps.put(it.rereview_src, remote); if (!r || !r.ok) { it.note = '参考图传不上去，退回没发，下一拍再试：' + String((r && r.error) || '').slice(0, 160); w.threads[th.name] = { current: null }; continue; } note += '\n原图（照它改，只改上面说的地方）：' + remote;
      }
      for (const s of (isH3Thread(th) ? [] : Object.keys(it.approved || {}))) {
        const remote = p.refDir + '/' + String(aid).slice(0, 8) + '_' + s + '_ok' + path.extname(it.approved[s]);
        const r = await deps.put(it.approved[s], remote); if (!r || !r.ok) { note = ''; break; } note += '\n已审过的 ' + s + ' 格（对照用，不重画）：' + remote;
      }
      if (!note) { it.note = '参考图传不上去，退回没发，下一拍再试'; w.threads[th.name] = { current: null }; continue; }
      delete it.pending_return;
      await sendBack(projectId, w, aid, note, deps);
    }
    // ①¾ 撤单（总导 12-10）：已派出、但这一行现在不该出图的（缺图单改成不出图 / 分镜里只在画外出声）——自动撤掉，不再收图、不进人工。
    //     在途的按文件前缀作废并在原线程补发一条作废；审图中的等它出结论再撤；已通过的不动。
    await withdrawNoImage(projectId, w, threads, deps);
    // ①⅞ 审图没交结论（外部 Agent 没起来、额度满、偶发退出；总导 12-10：10f2fa2b、许曼宁来电那单卡在这里）：同一格同一轮自动重审。
    retryFailedReviews(projectId, w, deps);
    // ② 派单（暂停时不派新单，在途的照常收图审图）：先接着派 _MV 的下一格（同线程），再给空闲线程派新单
    if (!w.running) { saveWork(projectId, w); return summary(w); }
    for (const [aid, it] of Object.entries(w.items)) {
      if (it.status === 'put_failed' && Date.now() - (it.failed_at || 0) >= PUT_RETRY_MIN * MIN) it.status = 'next_step';
      if (it.status !== 'next_step') continue;
      let th = threads.find((t) => t.name === it.thread);
      if (th && !isH3Thread(th) && !amAlso() && !(it.prefer_am && !noAm())) { const busyNow = new Set(Object.entries(w.threads).filter(([, v]) => v && v.current && v.current !== aid).map(([k]) => k)); th = fresh.find((t) => t.lane === it.lane && !busyNow.has(t.name)) || null; }   // am 单的下一格改走 H3
      if (!th && (it.parent || it.edit)) {
        // 子单 / 局部修改单：同车道空闲线程，先给母单原来的线程；局部修改只走本机 H3（要把定稿图当 <Picture 1>）
        const busyNow = new Set(Object.entries(w.threads).filter(([, v]) => v && v.current).map(([k]) => k));
        const pth = (w.items[it.parent || baseOf(aid)] || {}).thread;
        const pool = editLike(it) ? fresh.filter((t) => isH3Thread(t)) : fresh;
        th = pool.find((t) => t.lane === it.lane && t.name === pth && !busyNow.has(t.name)) || pool.find((t) => t.lane === it.lane && !busyNow.has(t.name));
      }
      if (th) await dispatch(projectId, w, th, aid, deps);
    }
    const busy = new Set(Object.entries(w.threads).filter(([, v]) => v && v.current).map(([k]) => k));
    const taken = new Set(Object.keys(w.items));
    // 底图是本项目资产、还没出图的先不派（站位 12-04：服装设定板赶在人物主图之前派出，没有底图可喂，「拿手机支架的青年」脸换了人）；底图有图后下一轮再派
    for (const name of closeOrphanUiMasters(projectId, w, candidateRows(projectId, w).filter((r) => !taken.has(r.asset_id)))) taken.add(name);
    const rows = [];
    for (const r of candidateRows(projectId, w)) if (!taken.has(r.asset_id) && baseReady(projectId, r) && await mvNoteReady(projectId, w, r, deps)) rows.push(r);
    for (const th of fresh) {
      if (busy.has(th.name)) continue;
      const row = rows.find((r) => laneOf(r) === th.lane && !taken.has(r.asset_id));
      if (!row) continue;
      taken.add(row.asset_id);
      await dispatch(projectId, w, th, row.asset_id, deps);
    }
    saveWork(projectId, w);
    return summary(w);
  });
}

// 屏幕母版只为某一镜建（描述里记着「（第N章 镜M）」）：那一镜已经退役或不在了、现役镜也没一个绑它、自己还没出图、没派出去 → 不派，自动关单：
// 资产归档、这一行标 dropped、记日志（12-12 总导：第22章重拆后「同学戊的手机·第10017/10018镜内容」两张旧母版还在排队）。
// 没记指向哪一镜的不动；刚建 30 分钟内的不动。返回关掉的 asset_id。
export const UI_MASTER_ROW = /UI\s*母版/;
const SHOT_PTR = /（(第\d+章)\s*镜(\d+)）/;
const ORPHAN_GRACE_MIN = 30;
export function closeOrphanUiMasters(projectId, w, rows, { shots = Shots.list(projectId), now = Date.now() } = {}) {
  const out = [];
  for (const r of rows || []) {
    if (!UI_MASTER_ROW.test(String(r.name || '')) || !r.asset_id) continue;
    const it = (w.items || {})[r.asset_id];
    if (it && it.status !== 'idle') continue;
    const a = Assets.get(r.asset_id);
    if (!a || a.status === 'archived' || a.image_path || now - Number(a.created_at || now) < ORPHAN_GRACE_MIN * MIN) continue;
    const m = SHOT_PTR.exec(String(a.description || ''));
    if (!m) continue;
    const alive = (s) => String(s.status || '') !== 'obsolete';
    if (shots.some((s) => alive(s) && s.chapter === m[1] && Number(s.idx) === Number(m[2]))) continue;
    if (shotsUsing(projectId, a.id, shots).some(alive)) continue;
    const why = '自动关单：屏幕母版指向的' + m[1] + '镜' + m[2] + '已退役，也没有现役镜在用';
    withWriteContext('asset-image: close orphan ui master', () => { Assets.update(a.id, { status: 'archived', error: '关单（无现役镜引用）：' + why }); }, { asset_id: a.id, reason: why });
    if (it) { Object.assign(it, { status: 'dropped', note: '已关单（无现役镜引用）：' + why }); (it.history = it.history || []).push({ at: now, action: 'drop_unused', reason: why }); }
    logJob(projectId, REVIEW_JOB, { asset_id: a.id, name: a.name, drop_unused: true, auto: true }, '关单：「' + a.name + '」——' + why);
    out.push(a.id);
  }
  return out;
}

export const REVIEW_RETRY_MAX = 3;
const QUOTA_ERR = /limit|额度|credit|429|rate.?limit|overloaded/i;
/** 审图没交结论的格自动重审：间隔 2 分钟起（额度 / 限流类 30 分钟起），按次数递增，同一格同一轮最多 3 次；还不行标「需人工」。重审（rereview）里挂的不在这里重跑。 */
export function retryFailedReviews(projectId, w, deps = defaultDeps(), now = Date.now()) {
  const out = [];
  for (const [aid, it] of Object.entries(w.items || {})) {
    if (it.status !== 'review_failed' || it.review_failed_rereview || !it.file || !fs.existsSync(it.file)) continue;
    const k = it.step + '|' + it.round;
    const rr = it.review_retry && it.review_retry.k === k ? it.review_retry : { k, n: 0 };
    if (rr.n >= REVIEW_RETRY_MAX) {
      Object.assign(it, { status: 'needs_human', note: '审图连续 ' + (rr.n + 1) + ' 次没交结论，需人工：' + String(it.note || '').slice(0, 160) });
      if (w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
      continue;
    }
    const wait = (QUOTA_ERR.test(String(it.note || '')) ? 30 : 2) * MIN * (rr.n + 1);
    if (now - Number(it.review_failed_at || 0) < wait) continue;
    it.review_retry = { k, n: rr.n + 1, at: now };
    it.history.push({ at: now, action: 'review_retry', step: it.step, round: it.round, n: rr.n + 1, why: String(it.note || '').slice(0, 160) });
    logJob(projectId, REVIEW_JOB, { asset_id: aid, name: it.name, step: it.step, round: it.round, retry: rr.n + 1 }, '自动重审：「' + it.name + '」' + (it.step !== 'main' ? it.step + ' 格' : '') + ' r' + it.round + ' 第 ' + (rr.n + 1) + ' 次（上次没交结论）');
    startReview(projectId, w, aid, deps);
    out.push(it.name);
  }
  return out;
}

const WITHDRAW_SKIP = new Set(['passed', 'done', 'reviewing', 'withdrawn']);
const INFLIGHT = new Set(['sent', 'unconfirmed', 'stale_warn', 'stale']);
/** 撤掉不该出图的行（见 tick ①¾）。返回撤掉的名字。 */
export async function withdrawNoImage(projectId, w, threads = allThreads(projectId), deps = defaultDeps(), { cast = castOf(projectId), rows = null } = {}) {
  const byId = new Map((rows || getGapList(projectId).items || []).filter((x) => x.asset_id && x.status !== 'void').map((x) => [x.asset_id, x]));
  const out = [];
  for (const [aid, it] of Object.entries(w.items || {})) {
    if (WITHDRAW_SKIP.has(it.status)) continue;
    const row = byId.get(baseOf(aid));
    const why = row ? noImageReason(row, cast) : '';
    if (!why) continue;
    let notified = null;
    if (INFLIGHT.has(it.status) && it.prefix) {
      (w.voided_prefixes = w.voided_prefixes || []).push(it.prefix);
      const th = threads.find((t) => t.name === it.thread);
      if (th && deps.send) {
        try { const r = await deps.send(th.session, '【作废】「' + it.name + '」r' + it.round + '（文件名 ' + it.prefix + ' 开头那张）不要再画；已经画了也不用交，交了 IC 也不收。原因：' + why + '。等下一条指令。'); notified = !!(r && r.confirmed); } catch { notified = false; }
      }
    }
    const from = it.status;
    Object.assign(it, { status: 'withdrawn', note: '已自动撤单：' + why });
    (it.history = it.history || []).push({ at: Date.now(), action: 'withdraw_no_image', from, reason: why, notified });
    if (w.threads && w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
    out.push(it.name);
    logJob(projectId, DISPATCH_JOB, { asset_id: aid, name: it.name, withdraw: true, from }, '撤单：「' + it.name + '」（原状态 ' + from + '）——' + why);
  }
  return out;
}

export function summary(w) {
  const by = {};
  for (const it of Object.values(w.items || {})) by[it.status] = (by[it.status] || 0) + 1;
  return { running: !!w.running, allow: (w.allow || []).length, items: Object.keys(w.items || {}).length, by_status: by, threads: w.threads };
}

const loops = (globalThis.__icAssetImageLoops = globalThis.__icAssetImageLoops || new Map());
/** 开 / 停。开时可给 allow（只派这些 asset_id，总导确认过的单子）。 */
function setRunningNow(projectId, running, { allow = null } = {}) {
  const w = loadWork(projectId);
  w.running = !!running;
  if (Array.isArray(allow)) { w.allow = allow.map(String); w.allow_at = Date.now(); }
  saveWork(projectId, w);
  ensureLoop(projectId);
  return summary(w);
}
/** 服务启动时把所有项目在跑的出图循环接上（总导 12-13：原来要有人读一次状态才接上，夜里重启后出图就停了） */
export function ensureAllLoops(list = () => Projects.list()) {
  let n = 0;
  for (const p of list() || []) { try { ensureLoop(p.id); if (loops.has(p.id)) n++; } catch (e) { logger.warn('接出图循环失败 ' + p.id + '：' + e.message); } }
  return n;
}
/** 服务重启后，第一次读状态时把循环接上。 */
export function ensureLoop(projectId) {
  const w = loadWork(projectId);
  const inflight = Object.values(w.items || {}).some((it) => ['sent', 'stale_warn', 'reviewing', 'return_queued'].includes(it.status));
  if ((w.running || inflight) && !loops.has(projectId)) {
    const t = setInterval(() => { if (!deployWindowFinal()) tick(projectId).catch(() => {}); }, MIN);   // 临上线不收图、不派单、不起审图，上完接着来
    if (t.unref) t.unref();
    loops.set(projectId, t);
  }
  if (!w.running && !inflight && loops.has(projectId)) { clearInterval(loops.get(projectId)); loops.delete(projectId); }
}

/** 口径变了：给每个线程单独发一句「之前的 X 作废，以本条为准」（站位：am 会沿用线程里的旧指令）。 */
export async function broadcast(projectId, text, deps = defaultDeps()) {
  const out = [];
  for (const th of threadsOf(projectId)) {
    const r = await deps.send(th.session, String(text));
    out.push({ thread: th.name, confirmed: !!r.confirmed });
    logJob(projectId, DISPATCH_JOB, { broadcast: true, thread: th.name }, (r.confirmed ? '已发' : '发送未确认') + '：口径通知 → ' + th.name + '：' + String(text).slice(0, 300));
  }
  return out;
}

/** 这一格这一轮是自动审图判过的（不是人工判过）：本轮最后一条判过记录是 review/pass。 */
export function passedByAutoReview(it, round) {
  const ev = ((it && it.history) || []).filter((h) => h && h.step === it.step && h.round === round && ((h.action === 'review' && h.verdict === 'pass') || h.action === 'manual_approve' || h.action === 'manual_done')).pop();
  return !!(ev && ev.action === 'review');
}

/**
 * 恢复撤掉的图（总导 12-12）：把这一行最近一次撤图 / 退回撤图拿掉的那张放回资产（文件还在才行），资产标 done；工作台这一行状态不动（重出照常）。
 */
function restoreRevokedNow(projectId, aid, reason = '') {
  const a = Assets.get(aid);
  if (!a || a.project_id !== projectId) throw Object.assign(new Error('资产不在本项目：' + aid), { code: 'NO_ASSET' });
  const w = loadWork(projectId);
  const it = w.items[aid];
  const h = ((it && it.history) || []).filter((x) => x && ['revoke', 'revoke_on_return'].includes(x.action) && x.removed).pop();
  if (!h) throw Object.assign(new Error('这一行没有撤过图，没有可恢复的'), { code: 'NOTHING' });
  const abs = path.isAbsolute(h.removed) ? h.removed : path.join(projectDir(projectId), h.removed);
  if (!fs.existsSync(abs)) throw Object.assign(new Error('撤掉的那张图文件已经不在：' + h.removed), { code: 'NO_FILE' });
  if (a.image_path === h.removed) return { asset_id: aid, restored: h.removed, already: true };
  const versions = [...(a.versions || [])]; if (a.image_path) versions.push(a.image_path);
  withWriteContext('asset-image: restore revoked', () => Assets.update(aid, { image_path: h.removed, versions, status: 'done', source: a.source && a.source !== 'none' ? a.source : 'h3' }), { asset_id: aid, reason });
  it.history.push({ at: Date.now(), action: 'restore_revoked', restored: h.removed, reason });
  saveWork(projectId, w);
  logJob(projectId, DISPATCH_JOB, { asset_id: aid, name: a.name, restore: true }, '恢复撤掉的图：「' + a.name + '」' + (reason ? '——' + reason : ''));
  return { asset_id: aid, restored: h.removed };
}
export const restoreRevoked = (projectId, ...a) => withLock(projectId, async () => restoreRevokedNow(projectId, ...a));

/** 撤图（站位 11-26：needs_human 被旧服务端当成审过写回了资产）：资产图恢复到上一版（没有上一版就清空），这一行标「需人工」。只在 IC 资产出图写回过的资产上用。 */
function revokeImageNow(projectId, aid, reason = '') {
  const a = Assets.get(aid);
  if (!a || a.project_id !== projectId) throw Object.assign(new Error('资产不在本项目：' + aid), { code: 'NO_ASSET' });
  const versions = [...(a.versions || [])];
  const prev = versions.pop() || '';
  const removed = a.image_path || '';
  Assets.update(aid, { image_path: prev, versions, status: prev ? 'done' : 'pending', source: prev ? a.source : 'none' });
  const w = loadWork(projectId);
  const it = w.items[aid];
  if (it) {
    Object.assign(it, { status: 'needs_human', note: '已撤图' + (reason ? '：' + reason : ''), image_path: '' });
    it.history.push({ at: Date.now(), action: 'revoke', removed, restored: prev, reason });
    if (w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
    saveWork(projectId, w);
  }
  logJob(projectId, DISPATCH_JOB, { asset_id: aid, name: a.name, revoke: true }, '撤图：「' + a.name + '」' + (prev ? '恢复到上一版' : '恢复成没图') + (reason ? '——' + reason : ''));
  return { asset_id: aid, removed, restored: prev };
}

/** 人工指定 D（总导 11-26）：_MV 这一行的 D 直接取同地点某张已定稿 _MV 的 D 格；A/B/C 都审过了就立刻拼 2×2 写回。 */
function setManualDNow(projectId, aid, fromAid, deps = defaultDeps(), { fromVersion = '' } = {}) {
  const row = rowOf(projectId, aid);
  if (!row || !/_MV/.test(String(row.name || ''))) throw Object.assign(new Error('只有 _MV 行能指定 D'), { code: 'NOT_MV' });
  const d = fromVersion ? ownVersionD(projectId, aid, fromVersion) : locationDOf(projectId, row, String(fromAid || ''));
  if (!d) throw Object.assign(new Error('取不到那张 _MV 的 D 格（要同项目、已有图的 _MV）'), { code: 'NO_D' });
  const w = loadWork(projectId);
  if (w.items[aid] && w.items[aid].status === 'parallel') throw Object.assign(new Error('B/C/D 并行出图中，等它们出完再指定 D'), { code: 'PARALLEL' });
  const it = w.items[aid] || (w.items[aid] = { name: row.name, lane: laneOf(row), steps: stepsOf(row), stepIdx: 0, round: 1, approved: {}, returns: [], history: [] });
  it.approved = { ...(it.approved || {}), D: d.abs };
  it.history.push({ at: Date.now(), action: 'manual_d', from: d.asset_id });
  let composed = false;
  if (['A', 'B', 'C'].every((s) => it.approved[s])) {
    // 缺口第 19 条：人工指定的 D 也要核（饮水机方位、幕墙、机位标注是不是本张的），拼板后起一轮拼板核对，过了才写回
    it.note = 'D 人工指定：' + d.name + '，拼板核对中';
    startCompose(projectId, w, aid, deps);
    composed = true;
  } else {
    it.note = 'D 已人工指定（' + d.name + '），等 A/B/C 审过后拼板';
  }
  saveWork(projectId, w);
  logJob(projectId, DISPATCH_JOB, { asset_id: aid, name: row.name, manual_d: d.asset_id }, '人工指定 D：「' + row.name + '」取「' + d.name + '」的 D 格' + (composed ? '，已拼 2×2，拼板核对中（过了才写回）' : '，等 A/B/C'));
  return { asset_id: aid, from: d.asset_id, composed };
}

/** 写回原 asset_id（旧版进 versions）；父角色基础形象＝第一套服装的，同一张也写给父角色。 */
function finishWrite(projectId, w, aid, final) {
  const it = w.items[aid];
  const src = String((it && it.thread) || '').startsWith('H3') ? 'h3' : 'am';   // 资产来源按出图线程标
  const rel = writeAssetImage(projectId, aid, final, { source: src });
  for (const pr of (getGapList(projectId).items || []).filter((x) => x.base_image_asset_id === aid && x.asset_id && x.status !== 'void')) {
    try { writeAssetImage(projectId, pr.asset_id, final, { source: src }); } catch { /* 父行写不进去不影响本资产 */ }
  }
  Object.assign(it, { status: 'passed', image_path: rel, passed_at: Date.now() });
  if (w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
  // 写回后描述还是模板句的：按这张定稿图写描述（总导 12-12；不等，失败只记日志）
  try { const a = Assets.get(baseOf(aid)); if (a && isTemplateReq(a.description)) import('./describe-from-image.js').then((m) => m.describeFromImage(projectId, loadConfig(), { asset_ids: [a.id] })).catch((e) => logger.warn('按图写描述失败：' + e.message)); } catch { /* 不挡写回 */ }
}

const NOTE_FILL_LIVE = new Set(['running', 'queued', 'pending']);
/**
 * 派 _MV 前核戏份说明（总导 12-12：后台点按钮要能走通，说明不全 IC 自己补）：缺布局表、出入口、机位、站位或动线的，
 * 先起一次资产分析补写这一份说明（依据剧本、原著和场景底图），补完下一拍再派。补过一次还不齐、或起不了任务的照派，记在工作项里。
 * 资产分析在忙（同项目一次只跑一个）就等。返回 true = 可以派。
 */
export async function mvNoteReady(projectId, w, row, deps = {}) {
  const st = (deps.mvNoteStatus || mvNoteStatus)(projectId, row);
  if (!st || !st.missing.length) return true;
  w.note_fill = w.note_fill || {};
  const f = w.note_fill[row.asset_id];
  if (f && f.gave_up) return true;
  if (f && f.job) {
    const j = (deps.getJob || ((id) => Jobs.get(id)))(f.job);
    if (j && NOTE_FILL_LIVE.has(j.status)) return false;
    f.gave_up = Date.now(); f.still_missing = st.missing;
    return true;
  }
  try {
    const job = await (deps.startNoteFill || startNoteFill)(projectId, row, st);
    w.note_fill[row.asset_id] = { job: job.id, key: st.key, missing: st.missing, at: Date.now() };
    return false;
  } catch (e) {
    if (e && e.code === 'PROJECT_BUSY') return false;
    w.note_fill[row.asset_id] = { error: String((e && e.message) || e), key: st.key, missing: st.missing, at: Date.now(), gave_up: Date.now() };
    return true;
  }
}

/** 起资产分析补写一份 _MV 的戏份说明：章节范围取绑着底图的镜所在章。 */
async function startNoteFill(projectId, row, st) {
  const { submitAssetAnalyzeJob } = await import('./asset-analyze.js');
  const baseId = row.base_ref && row.base_ref.asset_id;
  const nums = Shots.list(projectId).filter((s) => s.status !== 'obsolete' && baseId && (s.scene_ids || []).includes(baseId))
    .map((s) => Number((String(s.chapter || '').match(/第(\d+)章/) || [])[1])).filter((n) => n > 0);
  const range = nums.length ? [Math.min(...nums), Math.max(...nums)] : null;
  const place = String(row.name || '').replace(/_MV$/, '');
  const req = '只补写一份戏份说明：' + (st.key ? '「' + st.key + '」' : '（还没有，按地点 ID 新写一份）') + '，地点「' + place + '」，给它的多视角定义图（_MV）用。缺：' + st.missing.join('、')
    + '。依据剧本、原著和场景底图写；只改这一份，地点表和别的说明不动。';
  return submitAssetAnalyzeJob({ projectId, chapters: range, requirement: req }).job;
}

/** 拼 2×2，起一轮「拼板核对」审图（缺口第 19 条：D 和 A/B/C 是否一致；人工指定的 D 也核），过了才写回。 */
function startCompose(projectId, w, aid, deps = defaultDeps()) {
  const it = w.items[aid];
  const final = composeMv(['A', 'B', 'C', 'D'].map((s) => it.approved[s]), path.join(roundsDir(projectId, aid), 'MV_2x2_' + Date.now().toString(36) + '.png'));
  Object.assign(it, { step: 'compose', round: (it.compose_round || 0) + 1, file: final });
  it.compose_round = it.round;
  it.history.push({ at: Date.now(), action: 'compose', file: path.basename(final) });
  startReview(projectId, w, aid, deps);
}

/** 局部修改叠图比对（总导 12-15：几何有变就不能替换）：灰度 160×90 轻模糊后的 SSIM；12-15 空跑：同几何的阶段变体（只加人）0.71–1.0，从头重画的同格两轮 20/30 低于 0.80。 */
export const EDIT_SSIM_MIN = 0.8;   // 只留作记录，不再用来卡
/**
 * 几何漂移（12-15 总导批：改比轮廓位置）：两图缩到 384×216 灰度取梯度幅值，切 12×9 块，每块在 ±10 像素内找最佳对齐；
 * 对得上但挪了 ≥4 像素的块、对不上的块，占有纹理块的比例。光线、色调整体变不影响（龙津小区 C 格第 5、6 轮改光改对了，灰度相似度 0.24、0.40 被误退）。
 * 12-15 空跑今天 27 张局部修改（人工标 7 张真漂移）：≥0.25 误退 2/20（原灰度卡 6/20），拦住 4/7，另 3 张审图几何行已判不过。
 */
export const EDIT_DRIFT_MAX = 0.25;
function grayRaw(abs, W, H) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', abs, '-vf', 'scale=' + W + ':' + H + ':flags=bilinear,format=gray', '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'], { timeout: 60000, maxBuffer: 1 << 24 });
  return r.status === 0 && r.stdout && r.stdout.length === W * H ? r.stdout : null;
}
function gradMag(buf, W, H) {
  const m = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const xl = x ? x - 1 : x, xr = x < W - 1 ? x + 1 : x, yu = y ? y - 1 : y, yd = y < H - 1 ? y + 1 : y;
    const gx = (buf[y * W + xr] - buf[y * W + xl]) / (xr - xl || 1), gy = (buf[yd * W + x] - buf[yu * W + x]) / (yd - yu || 1);
    m[y * W + x] = Math.hypot(gx, gy);
  }
  return m;
}
export function geometryDrift(origAbs, newAbs) {
  const W = 384, H = 216, GX = 12, GY = 9, R = 10;
  const a0 = grayRaw(origAbs, W, H), b0 = grayRaw(newAbs, W, H);
  if (!a0 || !b0) return null;
  const A = gradMag(a0, W, H), B = gradMag(b0, W, H);
  const bw = Math.floor(W / GX), bh = Math.floor(H / GY);
  let n = 0, moved = 0, nomatch = 0;
  for (let i = 0; i < GY; i++) for (let j = 0; j < GX; j++) {
    const y0 = i * bh, x0 = j * bw;
    let s = 0, s2 = 0; for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const v = A[(y0 + y) * W + x0 + x]; s += v; s2 += v * v; }
    const N = bw * bh, ma = s / N, sa = Math.sqrt(Math.max(0, s2 / N - ma * ma));
    if (sa < 4) continue;   // 没纹理的块（天空、白墙）不算
    n++;
    // 先算不挪的；别的位置要明显更好（高 0.02 以上）才算挪了——纹理重复或平的块各处都对得上，不能挑到第一个试的位置（12-15 自测：同一张图比自己得 0.42）
    const nccAt = (dx, dy) => {
      const yy = y0 + dy, xx = x0 + dx;
      if (yy < 0 || xx < 0 || yy + bh > H || xx + bw > W) return -2;
      let t = 0, t2 = 0, ab = 0;
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const u = A[(y0 + y) * W + x0 + x] - ma, v = B[(yy + y) * W + xx + x]; t += v; t2 += v * v; ab += u * v; }
      const mb = t / N, vb = t2 - N * mb * mb; return ab / (Math.sqrt(sa * sa * N * Math.max(vb, 1e-6)) + 1e-6);
    };
    let best = nccAt(0, 0), bd = 0;
    for (let dy = -R; dy <= R; dy += 2) for (let dx = -R; dx <= R; dx += 2) {
      if (!dx && !dy) continue;
      const c = nccAt(dx, dy);
      if (c > best + 0.02) { best = c; bd = Math.hypot(dx, dy); }
    }
    if (best <= 0.3) nomatch++; else if (bd >= 4) moved++;
  }
  return n ? { drift: (moved + nomatch) / n, moved: moved / n, nomatch: nomatch / n, blocks: n } : null;
}
/** 返修轮数上限从哪一轮起算：人工退回、方向锁定都重新给 MAX_ROUNDS 轮（12-15 公交 B 第 6 轮锁底图后退一次就停在需人工）。 */
export const roundsBase = (it) => Math.max(Number((it && it.cap_from) || 0), it && it.lock ? Number(it.lock.round || 0) : 0);
/** 局部修改审图用：原图和新图各切四个象限，同一象限左原图、右新图并排（12-15 广场 A：改了个空，整图和差异图都看不出）。 */
export function quadrantPairs(origAbs, newAbs, outDir, tag) {
  const out = [];
  try {
    fs.mkdirSync(outDir, { recursive: true });
    [['0', '0'], ['iw/2', '0'], ['0', 'ih/2'], ['iw/2', 'ih/2']].forEach(([x, y], i) => {
      const f = path.join(outDir, tag + '_CMP' + (i + 1) + '.png');
      const c = 'scale=1280:720:flags=lanczos,crop=640:360:' + x.replace('iw/2', '640') + ':' + y.replace('ih/2', '360') + ',scale=960:540:flags=lanczos';
      const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', origAbs, '-i', newAbs, '-filter_complex', '[0]' + c + '[a];[1]' + c + '[b];[a][b]hstack=inputs=2', '-frames:v', '1', f], { timeout: 60000 });
      if (r.status === 0 && fs.existsSync(f)) out.push(f);
    });
  } catch { /* 拼不了就只看整图和叠图 */ }
  return out.length === 4 ? out : [];
}
/** 空场审图用的放大图：整张切成四个象限、各放大到原图宽（12-15 广场 A：远处几个像素高的小人影，整图看判成没人）。 */
export function quadrantZooms(abs, outDir, tag) {
  const out = [];
  try {
    fs.mkdirSync(outDir, { recursive: true });
    [['0', '0'], ['iw/2', '0'], ['0', 'ih/2'], ['iw/2', 'ih/2']].forEach(([x, y], i) => {
      const f = path.join(outDir, tag + '_Z' + (i + 1) + '.png');
      const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', abs, '-vf', 'crop=iw/2:ih/2:' + x + ':' + y + ',scale=iw*2:ih*2:flags=lanczos', '-frames:v', '1', f], { timeout: 60000 });
      if (r.status === 0 && fs.existsSync(f)) out.push(f);
    });
  } catch { /* 切不了就只看整图 */ }
  return out.length === 4 ? out : [];
}
/** _MV 的 B/C 格（换视角从头画的格）：两段走（总导 12-15）。 */
export const isTwoStageCell = (it) => !!it && !it.edit && /^[BC]$/.test(String(it.step || '')) && /_MV/.test(String(it.name || ''));
/** 这一轮是不是「在底图上局部改」：点名局部修改，或 B/C 格方向锁定之后的返修轮。返回 { src, note, review_note, ssim } 那个对象，否则 null。 */
export function editLike(it) {
  if (!it) return null;
  if (it.edit) return it.edit;
  if (it.lock && it.lock.src && Number(it.round) > Number(it.lock.round)) return it.lock;
  return null;
}
export function editGeometry(origAbs, newAbs, outDir) {
  const res = { ssim: null, overlay: '', diff: '' };
  try {
    const r = spawnSync('ffmpeg', ['-hide_banner', '-i', origAbs, '-i', newAbs, '-lavfi', '[0]scale=160:90,format=gray,gblur=sigma=1[x];[1]scale=160:90,format=gray,gblur=sigma=1[y];[x][y]ssim', '-f', 'null', '-'], { encoding: 'utf8', timeout: 60000 });
    const m = String(r.stderr || '').match(/All:([0-9.]+)/); if (m) res.ssim = Number(m[1]);
    fs.mkdirSync(outDir, { recursive: true });
    const stamp = Date.now().toString(36);
    res.overlay = path.join(outDir, 'edit_overlay_' + stamp + '.png');
    res.diff = path.join(outDir, 'edit_diff_' + stamp + '.png');
    const sz = '[1]scale=1280:720[b];[0]scale=1280:720[a]';
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', origAbs, '-i', newAbs, '-filter_complex', sz + ';[a][b]blend=all_mode=average', '-frames:v', '1', res.overlay], { timeout: 60000 });
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', origAbs, '-i', newAbs, '-filter_complex', sz + ';[a][b]blend=all_mode=difference,eq=contrast=3:brightness=0.1', '-frames:v', '1', res.diff], { timeout: 60000 });
  } catch { /* 比对图出不来就只靠 SSIM */ }
  return res;
}

/** 裁块修图（总导 12-15：H3 整张局部修改删不掉远处小人影、多出的座位）：region 是要改的区域（占这一格宽高的比例），往外各留一圈，凑成 16:9 再放大送 H3。 */
export function normRegion(region) {
  if (region == null || region === '') return null;
  const r = typeof region === 'string' ? (() => { try { return JSON.parse(region); } catch { return null; } })() : region;
  const n = (v) => Number(v);
  if (!r || ![r.x, r.y, r.w, r.h].every((v) => Number.isFinite(n(v)))) throw Object.assign(new Error('region 要写 {x,y,w,h}，都是占这一格宽高的比例（0–1）'), { code: 'BAD_REGION' });
  const x = n(r.x), y = n(r.y), w = n(r.w), h = n(r.h);
  if (x < 0 || y < 0 || w <= 0.01 || h <= 0.01 || x + w > 1.0001 || y + h > 1.0001) throw Object.assign(new Error('region 超出这一格或太小'), { code: 'BAD_REGION' });
  if (w > 0.6 || h > 0.6) throw Object.assign(new Error('region 太大（宽或高超过这一格的 60%）：大范围的改动直接整格局部修改'), { code: 'BAD_REGION' });
  return { x, y, w, h };
}
export function imageSize(abs) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', abs], { encoding: 'utf8', timeout: 30000 });
  const m = String(r.stdout || '').trim().match(/^(\d+)x(\d+)/); return m ? { W: Number(m[1]), H: Number(m[2]) } : null;
}
/** 算裁块框（像素）：区域往外各留一圈（区域宽高的一半、至少图宽 4%），再扩成 16:9，贴边就往里挪。 */
export function cropBox(region, W, H) {
  const rx = region.x * W, ry = region.y * H, rw = region.w * W, rh = region.h * H;
  const m = Math.max(rw, rh) * 0.5 + W * 0.04;
  let w = rw + 2 * m, h = rh + 2 * m;
  if (w / h > 16 / 9) h = w * 9 / 16; else w = h * 16 / 9;
  w = Math.min(w, W); h = Math.min(h, H, w * 9 / 16); w = Math.min(w, h * 16 / 9);
  let x = rx + rw / 2 - w / 2, y = ry + rh / 2 - h / 2;
  x = Math.max(0, Math.min(W - w, x)); y = Math.max(0, Math.min(H - h, y));
  const R = (v) => Math.round(v / 2) * 2;
  const b = { x: R(x), y: R(y), w: R(w), h: R(h) };
  b.w = Math.min(b.w, W - b.x); b.h = Math.min(b.h, H - b.y);
  // 贴回时的过渡带：区域外到裁块边的那一圈（贴着原图边的那一侧不用过渡）
  const f = (d, atEdge) => (atEdge ? 0 : Math.max(2, Math.round(d * 0.8)));
  b.fl = f(rx - b.x, b.x <= 0); b.fr = f(b.x + b.w - (rx + rw), b.x + b.w >= W); b.ft = f(ry - b.y, b.y <= 0); b.fb = f(b.y + b.h - (ry + rh), b.y + b.h >= H);
  return b;
}
export function cropForEdit(srcAbs, box, outAbs) {
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', srcAbs, '-vf', 'crop=' + box.w + ':' + box.h + ':' + box.x + ':' + box.y + ',scale=1280:720:flags=lanczos', '-frames:v', '1', outAbs], { timeout: 60000 });
  return outAbs;
}
/** 把 H3 改好的放大块缩回原尺寸贴回原图：区域里整块换，外圈渐变过渡，接缝看不出来。 */
export function pasteBack(srcAbs, editedAbs, box, outAbs) {
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  const t = [];
  if (box.fl) t.push('X/' + box.fl); if (box.fr) t.push('(W-1-X)/' + box.fr); if (box.ft) t.push('Y/' + box.ft); if (box.fb) t.push('(H-1-Y)/' + box.fb);
  let a = '255'; for (const e of t) a = 'min(' + a + ',255*' + e + ')';
  const fc = '[1]scale=' + box.w + ':' + box.h + ':flags=lanczos,format=rgba,geq=r=\'r(X,Y)\':g=\'g(X,Y)\':b=\'b(X,Y)\':a=\'clip(' + a + ',0,255)\'[p];[0]format=rgba[o];[o][p]overlay=x=' + box.x + ':y=' + box.y + ':format=rgb,format=rgb24';
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', srcAbs, '-i', editedAbs, '-filter_complex', fc, '-frames:v', '1', outAbs], { timeout: 120000 });
  return outAbs;
}
/** 要改的区域在裁块里的位置，写成派单里的「横向 a%–b%、纵向 c%–d%」。 */
export function regionInCrop(ed) {
  const b = ed && ed.box, r = ed && ed.region, sz = ed && ed.src_size;
  if (!b || !r || !sz) return '的中间';
  const pc = (v) => Math.max(0, Math.min(100, Math.round(v * 100)));
  const x0 = (r.x * sz.W - b.x) / b.w, x1 = ((r.x + r.w) * sz.W - b.x) / b.w, y0 = (r.y * sz.H - b.y) / b.h, y1 = ((r.y + r.h) * sz.H - b.y) / b.h;
  return '从左往右 ' + pc(x0) + '%–' + pc(x1) + '%、从上往下 ' + pc(y0) + '%–' + pc(y1) + '% 的位置（这一块外圈只是给你看周围、对齐用，保持原样）';
}
/** 审图用：原图、贴回后的图在裁块框这一块各放大，左右并排（看改没改到、接缝有没有痕迹）。 */
export function cropPair(origAbs, newAbs, box, outAbs) {
  try {
    const c = 'crop=' + box.w + ':' + box.h + ':' + box.x + ':' + box.y + ',scale=960:540:flags=lanczos';
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', origAbs, '-i', newAbs, '-filter_complex', '[0]' + c + '[a];[1]' + c + '[b];[a][b]hstack=inputs=2', '-frames:v', '1', outAbs], { timeout: 60000 });
    return outAbs;
  } catch { return ''; }
}

/** 意见是不是要改光线、天色或色调（12-15 龙津小区 C 格：派单开头写死「天色、光线、色调都不动」，和要改光的意见打架）。只认「改成／压暗／提亮」这类要求，「暖光保留」这种不算。 */
const LIGHT_ASK = /(改成|改为|调成|换成|压暗|调暗|提亮|调亮|变成)[^。；\n]{0,14}(天|夜|白天|阳光|光|色调|色温|亮|暗)|(天色|天空|光线|灯光|色调|色温|亮度)[^。；\n]{0,10}(改成|改为|调成|换成|压暗|调暗|提亮|调亮|变成|改到|改光|不对)|只改光|改光/;
export function asksLight(ed) { return !!ed && LIGHT_ASK.test([ed.note, ed.request, ed.review_note].filter(Boolean).join('\n')); }
const GATE_NOTE = '和原图叠起来比对';
/** 局部修改的派单正文：定稿图当 <Picture 1>，只改意见写的地方。 */
export function editDispatchText(row, it, outFile) {
  const desc = (Assets.get(baseOf(row.asset_id)) || {}).description || '';
  const ed = editLike(it) || {};
  return [
    '【局部修改】「' + row.name + '」' + it.step + ' 格 第 ' + it.round + ' 轮。<Picture 1> 是这一格' + (it.edit ? '已经定稿的图' : '机位方向已经审对的一版（锁定的底图）') + '，以它为底只改下面写的地方，其余一律照 <Picture 1> 原样：构图、机位、画幅、透视、建筑和物件的位置和数量、地面' + (asksLight(ed) ? '都不动；这一轮要改的是天色、光线或色调，照下面写的改，只改颜色和明暗，不挪任何东西' : '、天色、光线方向、色调都不动') + '；不要重新构图、不要换画风。',
    ed.region ? '【注意】<Picture 1> 不是整张图，是从这一格里裁出来、放大的一小块；要改的东西在这一块里' + regionInCrop(ed) + '。改完原样交回这一块（同样的取景和大小，16:9），不要补全成整张场景，不要拉远、不要挪动任何东西；四周边缘那一圈要和 <Picture 1> 一模一样，改完会贴回原图。' : '',
    ed.note ? '【要改的】' + String(ed.note) : '',
    ed.review_note ? (it.edit ? '【上一轮审图意见，这一轮必须改到】' : '【要改的（审图意见）】') + ed.review_note : '',
    mvEmptySet(row.name, desc) ? '这一张是空场：改完画里一个人都不能有（近景、远景小人影、马路边、窗外、玻璃和镜面倒影里都不能有）；去掉人的地方补成那里本来该有的地面、路面、墙面或景物。' : '',
    '单幅出图，不加文字、不拼格。文件名：' + outFile,
  ].filter(Boolean).join('\n');
}

async function dispatchEdit(projectId, w, th, aid, row, deps) {
  const it = w.items[aid];
  const step = it.step;
  if (!isH3Thread(th)) { Object.assign(it, { status: 'next_step', thread: '' }); return; }
  const ed = editLike(it);
  if (!ed.src || !fs.existsSync(ed.src)) { Object.assign(it, { status: 'needs_human', note: '底图不在了：' + ed.src }); return; }
  const p = amPaths();
  const prefix = String(baseOf(aid)).slice(0, 8) + (it.edit ? '_edit' + step + 'e' + (it.edit.seq || 1) : '_lock' + step) + '_r' + it.round;
  const outFile = p.outDir + '/' + prefix + '_' + String(row.name).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) + '.png';
  let img = ed.src;
  if (ed.region) {
    const sz = imageSize(ed.src);
    if (!sz) { Object.assign(it, { status: 'needs_human', note: '底图读不出尺寸：' + ed.src }); return; }
    ed.box = cropBox(ed.region, sz.W, sz.H); ed.src_size = sz;
    try { img = cropForEdit(ed.src, ed.box, path.join(roundsDir(projectId, baseOf(aid)), 'crop_' + step + '_e' + (ed.seq || 1) + '_r' + it.round + '.png')); }
    catch (e) { Object.assign(it, { status: 'needs_human', note: '裁块失败：' + String((e && e.message) || e).slice(0, 120) }); return; }
  }
  const sent = await deps.send(th.session, editDispatchText(row, it, outFile), { outFile, images: [img], kind: h3Kind(row), refOnly: youngerVariant(row) });
  if (!sent.confirmed && notSent(sent)) { failRetry(w, aid, th, step, sent.error); return; }
  Object.assign(it, { step, prefix, out_file: outFile, sent_at: Date.now(), status: sent.confirmed ? 'sent' : 'unconfirmed', note: sent.confirmed ? '' : (sent.error || '发送未确认') });
  it.history.push({ at: Date.now(), action: 'dispatch_edit', step, round: it.round, thread: th.name, confirmed: !!sent.confirmed });
  w.threads[th.name] = { current: aid };
  logJob(projectId, DISPATCH_JOB, { asset_id: aid, name: row.name, step, round: it.round, thread: th.name, out_file: outFile, edit: true }, (sent.confirmed ? '已派局部修改' : '发送未确认（待对账，不重发）') + '：「' + row.name + '」' + step + ' 格 r' + it.round + ' → ' + th.name);
}

/** 局部修改审过：替换母单这一格；资产主图是单张（就是 A）或 2×2 的，换成新图 / 用新格重拼。其余格不动、不重审。 */
function editDone(projectId, w, aid, deps = defaultDeps()) {
  const it = w.items[aid]; const base = baseOf(aid); const step = it.step;
  const par = w.items[base];
  if (par && par.approved && par.approved[step]) { par.approved[step] = it.file; par.history.push({ at: Date.now(), action: 'cell_edited', step, file: path.basename(it.file) }); }
  const a = Assets.get(base);
  const mainAbs = a && a.image_path ? (path.isAbsolute(a.image_path) ? a.image_path : path.join(projectDir(projectId), a.image_path)) : '';
  let rel = '';
  if (mainAbs && fs.existsSync(mainAbs)) {
    if (singleView(mainAbs)) { if (step === 'A') rel = writeMain(projectId, base, it.file, { source: 'h3' }); }
    else {
      const cells = ['A', 'B', 'C', 'D'].map((s) => (s === step ? it.file : cellCrop(projectId, base, mainAbs, s, a.name)));
      if (cells.every((f) => f && fs.existsSync(f))) rel = writeMain(projectId, base, composeCells(cells, path.join(roundsDir(projectId, base), 'MV_2x2_edit' + step + '_' + Date.now().toString(36) + '.png')), { source: 'h3' });
    }
  }
  Object.assign(it, { status: 'passed', passed_at: Date.now(), image_path: rel, note: '局部修改审过，已替换 ' + step + ' 格' + (rel ? '，资产主图已换新' : '') });
  it.history.push({ at: Date.now(), action: 'edit_done', step, main: rel });
  // 母单停在拼板核对（需人工）：改好的格换进去，重拼再核一次（12-15 L01 走廊：B、D 各改一处，拼板核对没过停着）
  if (par && par.step === 'compose' && par.status === 'needs_human' && ['A', 'B', 'C', 'D'].every((s) => par.approved && par.approved[s] && fs.existsSync(par.approved[s]))) {
    const busy = Object.entries(w.items).some(([k, x]) => k !== aid && baseOf(k) === base && /#edit/.test(k) && x && EDIT_BUSY.has(x.status));
    if (!busy) { par.history.push({ at: Date.now(), action: 'recompose_after_edit', step }); try { startCompose(projectId, w, base, deps); } catch (e) { par.note = '重拼失败：' + e.message; } }
  }
  if (w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
  return 'edited';
}

const EDIT_BUSY = new Set(['sent', 'unconfirmed', 'stale_warn', 'reviewing', 'next_step', 'return_queued', 'put_failed']);
/**
 * 以定稿图为底局部修改某一格（总导 12-15：门前广场 A 格只去掉路人，几何、物件、光线不动，已出的片和 B/C/D 还能对得上）。
 * 不退回母单、不重置别的格、不等并行出图；新开一张「<asset_id>#edit<格>」单，本机 H3 拿定稿图当 <Picture 1> 改，审过替换这一格和资产主图。
 */
export async function cellEdit(projectId, aid, { note = '', step = '', region = null } = {}) {
  if (!String(note).trim()) throw Object.assign(new Error('要写改什么'), { code: 'NO_NOTE' });
  const reg = normRegion(region);
  return withLock(projectId, async () => {
    const base = baseOf(aid); const row = rowOf(projectId, base);
    if (!row) throw Object.assign(new Error('缺图单里没有这一行'), { code: 'NO_ROW' });
    const st = String(step || 'A').toUpperCase();
    if (!/_MV/.test(String(row.name || '')) || !['A', 'B', 'C', 'D'].includes(st)) throw Object.assign(new Error('局部修改只用于 _MV 的 A/B/C/D 格'), { code: 'BAD_STEP' });
    const w = loadWork(projectId); const par = w.items[base];
    let src = par && par.approved ? par.approved[st] : '';
    if (!src || !fs.existsSync(src)) {
      const a = Assets.get(base);
      const mainAbs = a && a.image_path ? (path.isAbsolute(a.image_path) ? a.image_path : path.join(projectDir(projectId), a.image_path)) : '';
      src = mainAbs && fs.existsSync(mainAbs) ? cellCrop(projectId, base, mainAbs, st, row.name) : '';
    }
    if (!src || !fs.existsSync(src)) throw Object.assign(new Error('这一格还没有定稿图，不能局部修改'), { code: 'NO_SOURCE' });
    const key = base + '#edit' + st;
    if (w.items[key] && EDIT_BUSY.has(w.items[key].status)) throw Object.assign(new Error('这一格的局部修改还在进行'), { code: 'BUSY' });
    const sibs = { ...((par && par.approved) || {}) }; delete sibs[st];
    // 第几次局部修改这一格：出图文件名、审图结论文件名都带上，免得接到上一次的图、读到上一次的结论（12-15 广场 A 第二、三次修改都读成了第一次的结论）
    const seq = Number((w.items[key] && w.items[key].edit && w.items[key].edit.seq) || 0) + 1;
    w.items[key] = { name: row.name, lane: laneOf(row), steps: [st], stepIdx: 0, step: st, round: 1, approved: sibs, returns: [], history: [{ at: Date.now(), action: 'cell_edit', step: st, note, src, seq, ...(reg ? { region: reg } : {}) }], status: 'next_step', thread: '', edit: { src, note, seq, ...(reg ? { region: reg } : {}) } };
    saveWork(projectId, w);
    return { asset_id: key, step: st, status: 'next_step', src, ...(reg ? { region: reg } : {}) };
  });
}

/**
 * 人工指定本机调色（总导 12-15）：几何、内容已经审对、只剩光色的格，以定稿格（或 from='lock' 时这一格锁定的底图）为底按档调色，调完进审图，审过替换。
 */
export async function gradeCell(projectId, aid, { step = '', preset = '', level = 1, from = '' } = {}, deps = defaultDeps()) {
  if (!GRADE_PRESETS[preset]) throw Object.assign(new Error('preset 只能是：' + Object.keys(GRADE_PRESETS).join('、')), { code: 'BAD_PRESET' });
  return withLock(projectId, async () => {
    const base = baseOf(aid); const row = rowOf(projectId, base);
    if (!row) throw Object.assign(new Error('缺图单里没有这一行'), { code: 'NO_ROW' });
    const st = String(step || 'A').toUpperCase();
    if (!/_MV/.test(String(row.name || '')) || !['A', 'B', 'C', 'D'].includes(st)) throw Object.assign(new Error('本机调色只用于 _MV 的 A/B/C/D 格'), { code: 'BAD_STEP' });
    const w = loadWork(projectId); const par = w.items[base];
    let src = '';
    if (from === 'lock') { const li = Object.entries(w.items).find(([k, x]) => baseOf(k) === base && x && x.lock && x.step === st); src = li ? li[1].lock.src : ''; }
    else src = par && par.approved ? par.approved[st] : '';
    if (!src || !fs.existsSync(src)) {
      if (from === 'lock') throw Object.assign(new Error('这一格没有锁定的底图'), { code: 'NO_SOURCE' });
      const a = Assets.get(base);
      const mainAbs = a && a.image_path ? (path.isAbsolute(a.image_path) ? a.image_path : path.join(projectDir(projectId), a.image_path)) : '';
      src = mainAbs && fs.existsSync(mainAbs) ? cellCrop(projectId, base, mainAbs, st, row.name) : '';
    }
    if (!src || !fs.existsSync(src)) throw Object.assign(new Error('这一格还没有定稿图'), { code: 'NO_SOURCE' });
    const key = base + '#edit' + st;
    if (w.items[key] && EDIT_BUSY.has(w.items[key].status)) throw Object.assign(new Error('这一格的局部修改还在进行'), { code: 'BUSY' });
    const sibs = { ...((par && par.approved) || {}) }; delete sibs[st];
    const seq = Number((w.items[key] && w.items[key].edit && w.items[key].edit.seq) || 0) + 1;
    const lv = Math.max(1, Math.min(GRADE_MAX_LEVEL, Number(level) || 1));
    const out = path.join(roundsDir(projectId, base), st + '_e' + seq + '_r1_grade_' + preset + lv + '.png');
    gradeImage(src, out, preset, lv);
    const note = '本机调色「' + preset + '」：只改颜色和明暗，像素位置不动';
    w.items[key] = { name: row.name, lane: laneOf(row), steps: [st], stepIdx: 0, step: st, round: 1, approved: sibs, returns: [], history: [{ at: Date.now(), action: 'grade_cell', step: st, preset, level: lv, src, seq }], status: 'reviewing', thread: '', file: out, edit: { src, note, request: note, seq }, grade: { preset, level: lv, from: src } };
    startReview(projectId, w, key, deps);
    saveWork(projectId, w);
    return { asset_id: key, step: st, preset, level: lv, file: out, src };
  });
}

/** 人工重拼：_MV 四格都有定稿、母单停在拼板核对（需人工）时，用现在的四格重拼 2×2 再核一次。 */
export async function recompose(projectId, aid, deps = defaultDeps()) {
  return withLock(projectId, async () => {
    const base = baseOf(aid); const w = loadWork(projectId); const it = w.items[base];
    if (!it || !/_MV/.test(String(it.name || ''))) throw Object.assign(new Error('只用于 _MV'), { code: 'BAD_ITEM' });
    if (['sent', 'reviewing'].includes(it.status)) throw Object.assign(new Error('还在出图 / 审图中'), { code: 'BUSY' });
    const miss = ['A', 'B', 'C', 'D'].filter((s) => !(it.approved && it.approved[s] && fs.existsSync(it.approved[s])));
    if (miss.length) throw Object.assign(new Error('这几格还没有定稿：' + miss.join('、')), { code: 'NO_CELLS' });
    it.history.push({ at: Date.now(), action: 'recompose_manual' });
    startCompose(projectId, w, base, deps);
    saveWork(projectId, w);
    return { asset_id: base, step: 'compose', round: it.round, file: it.file };
  });
}

/** 人工退回（缺口第 18 条）：某一行、某一格填退回意见，在原线程出 rN+1。行还没进 IC 出图（手工线导入）的，按车道挑线程新开。 */
export async function manualReturn(projectId, aid, { note = '', step = '', to_am = false, lock = false, lock_round = 0 } = {}, deps = defaultDeps()) {
  if (!String(note).trim()) throw Object.assign(new Error('要写退回意见'), { code: 'NO_NOTE' });
  return withLock(projectId, async () => {
    const row = rowOf(projectId, aid);
    if (!row) throw Object.assign(new Error('缺图单里没有这一行'), { code: 'NO_ROW' });
    const w = loadWork(projectId);
    const it = w.items[aid] || (w.items[aid] = { name: row.name, lane: laneOf(row), steps: stepsOf(row), stepIdx: 0, round: 0, approved: {}, returns: [], history: [] });
    if (it.status === 'parallel') throw Object.assign(new Error('B/C/D 并行出图中：退回请在下面「↳ 某格」那一行做'), { code: 'PARALLEL' });
    if (it.steps.length > 1 && !String(step || '').trim()) throw Object.assign(new Error('_MV 要自己选退哪一格（A/B/C/D），不默认'), { code: 'NO_STEP' });
    const want = String(step || '').toUpperCase() || (it.step && it.step !== 'compose' ? it.step : it.steps[it.steps.length - 1]);
    const idx = it.steps.indexOf(want === 'MAIN' ? 'main' : want);
    if (idx < 0) throw Object.assign(new Error('这一行没有「' + want + '」格（可选：' + it.steps.join('/') + '）'), { code: 'BAD_STEP' });
    // _MV 的 A 是 B/C/D 的对照：A 还没过就退 B/C/D，会在没有定稿 A 时单出一格（12-13 店门外_MV 退了 B）
    const firstOpen = it.steps.findIndex((st) => !(it.approved && it.approved[st]));
    if (it.steps.length > 1 && it.steps[0] === 'A' && firstOpen === 0 && idx > 0 && (it.history || []).some((h) => h && h.step === 'A')) throw Object.assign(new Error('A 格还没审过，先退 A；A 过了 IC 会照 A 重新派 ' + it.steps.slice(1).join('/')), { code: 'A_NOT_APPROVED' });
    if (!it.thread) {
      const threads = newThreads(projectId).filter((t) => t.lane === it.lane);
      const busy = new Set(Object.entries(w.threads).filter(([, v]) => v && v.current).map(([k]) => k));
      const th = threads.find((t) => !busy.has(t.name)) || threads[0];
      if (!th) throw Object.assign(new Error('没有「' + it.lane + '」车道的出图线程'), { code: 'NO_THREAD' });
      it.thread = th.name;
    }
    Object.assign(it, { stepIdx: idx, step: it.steps[idx], round: Math.max(1, it.round || 0) });
    it.pre_return = { stepIdx: it.stepIdx, step: it.step, round: it.round, approved: { ...(it.approved || {}) }, status: it.status, note: it.note || '' };
    if (it.approved) delete it.approved[it.step];
    w.threads[it.thread] = { current: aid };
    it.history.push({ at: Date.now(), action: 'manual_return', step: it.step, note, ...(to_am ? { to_am: true } : {}) });
    if (to_am && !noAm()) it.prefer_am = true;   // 只这一单改派 am（总导 12-12），全局配置不动
    // 退回时资产图怎么办（总导 12-12，两次合成一条）：
    //   当前图是这一轮自动审过写回的（口罩已摘下 r1 自动审错放、几分钟后人工退回）→ 退回这一轮之前的定稿，没有就清空标待出，免得等图续出拿错图出片；
    //   当前图是人工判过的定稿（浴巾 r4，第24章、30-1 一直在用）→ 不动，新一轮审过才替换。
    if (it.steps.length === 1 && it.pre_return && it.pre_return.status === 'passed' && passedByAutoReview(it, it.pre_return.round)) {
      const a = Assets.get(aid);
      if (a && a.image_path) {
        const versions = [...(a.versions || [])]; const prev = versions.pop() || '';
        withWriteContext('asset-image: manual return revoke', () => Assets.update(aid, { image_path: prev, versions, status: prev ? 'done' : 'pending', source: prev ? a.source : 'none' }), { asset_id: aid, reason: note });
        it.history.push({ at: Date.now(), action: 'revoke_on_return', removed: a.image_path, restored: prev });
      }
    }
    it.cap_from = it.round;   // 人工退回重新给 MAX_ROUNDS 轮
    // 人工判方向对、锁这一版当底图（总导 12-15 两段走：沿街人行道 B 第 3 轮方向对，只去人）
    if (lock) {
      if (!isTwoStageCell(it)) throw Object.assign(new Error('锁底图只用于 _MV 的 B/C 格'), { code: 'BAD_LOCK' });
      // lock_round：锁更早的某一轮（总导 12-15 L03 门前广场 B：第 4 轮方向对，第 5–7 轮又转回朝北，锁最新一轮锁错）
      let src = it.file; let srcRound = it.round;
      if (Number(lock_round) > 0 && Number(lock_round) !== Number(it.round)) {
        const dir = roundsDir(projectId, baseOf(aid));
        const hit = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => f.startsWith(it.step + '_r' + Number(lock_round) + '_') && /\.(png|jpe?g|webp)$/i.test(f)) : null;
        if (!hit) throw Object.assign(new Error('这一格没有第 ' + lock_round + ' 轮的图'), { code: 'NO_SOURCE' });
        src = path.join(dir, hit); srcRound = Number(lock_round);
      }
      if (!src || !fs.existsSync(src)) throw Object.assign(new Error('这一格没有最新一轮的图可锁'), { code: 'NO_SOURCE' });
      const keep = path.join(roundsDir(projectId, baseOf(aid)), 'lock_' + it.step + '_r' + srcRound + path.extname(src));
      fs.mkdirSync(path.dirname(keep), { recursive: true }); fs.copyFileSync(src, keep);
      it.lock = { src: keep, round: srcRound, note: '', review_note: '' };
      it.history.push({ at: Date.now(), action: 'direction_locked', step: it.step, round: srcRound, manual: true });
    }
    await sendBack(projectId, w, aid, '【人工退回】' + note, deps);
    saveWork(projectId, w);
    return { asset_id: aid, step: it.step, round: it.round, thread: it.thread, status: it.status, ...(it.lock ? { locked_from: it.lock.src } : {}) };
  });
}

/** 人工审过（缺口第 21 条）：「需人工」等停住的那一格，人工判过（写理由，记成人工审核记录），接着往下走（下一格 / 拼板核对 / 写回）。 */
/** 这一格这一轮的自动审图是不是因体型、年龄退回的（人物、服装、年龄图）。返回退回原文或 ''。 */
export function bodyMismatchOf(projectId, aid, it) {
  const a = Assets.get(aid);
  if (!a || !['character', 'costume', 'age'].includes(a.category)) return '';
  const f = path.join(roundsDir(projectId, baseOf(aid)), 'review_' + it.step + '_r' + it.round + '.json');
  let r = null; try { r = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return ''; }
  if (!r || r.verdict !== 'return') return '';
  const fails = [String(r.return_note || ''), ...((r.checklist || []).filter((x) => x && x.ok === false).map((x) => String(x.item || '') + String(x.seen || '')))];
  const hit = fails.find((t) => /体型|身材|偏瘦|偏胖|发福|肌肉|腹肌|胸肌|健壮|年龄|年纪|显老|显小/.test(t));
  return hit || '';
}

// ── 兜底放行（总导 12-14）：跟视频「两轮没过选最轻」对齐 ──
// 连退几轮只剩分寸类软项不过时，在已出的各轮里按 IC 审图结果挑最轻的一轮放行（硬项要全过），标「兜底放行」，
// 记进 asset_gaps/fallback_approved.jsonl（小问题清单的来源）。硬项不过照常退。全库空跑：需人工 90 行里，最后 2 轮都只剩软项的 1 行。
export const FALLBACK_TAIL = 2;
/** 这一格已出各轮的审图分级（重审结果按它审的那一轮盖掉原结论）。 */
export function roundGrades(projectId, aid, it) {
  const dir = roundsDir(projectId, baseOf(aid));
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir);
  const rr = {};
  for (const f of files.filter((x) => /^review_rereview\d+_/.test(x) && x.endsWith('_' + it.step + '.json'))) {
    try { const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); const n = Number(d.round); if (n && (!rr[n] || d.at > rr[n].at)) rr[n] = d; } catch { /* 坏文件跳过 */ }
  }
  const out = [];
  for (let n = 1; n <= (Number(it.round) || 1); n++) {
    let res = null;
    try { res = JSON.parse(fs.readFileSync(path.join(dir, 'review_' + it.step + '_r' + n + '.json'), 'utf8')); } catch { /* 这一轮没审图结论 */ }
    if (rr[n]) res = rr[n];
    const img = files.find((f) => f.startsWith(it.step + '_r' + n + '_') && /\.(png|jpe?g|webp)$/i.test(f));
    if (res) out.push({ round: n, grade: gradeRound(res), file: img ? path.join(dir, img) : '' });
  }
  return out;
}
/** 挑兜底放行的一轮；tail>0 时要求最后 tail 轮都只剩软项（自动触发用），tail=0 只要有一轮只剩软项（人工点「兜底放行」用）。 */
export function fallbackChoice(projectId, aid, it, { tail = 0 } = {}) {
  const rounds = roundGrades(projectId, aid, it);
  const softOnly = (r) => r && r.grade && !r.grade.pass && !r.grade.empty && !r.grade.hard.length && r.grade.soft.length;
  if (tail > 0) { const last = rounds.slice(-tail); if (last.length < tail || !last.every(softOnly)) return null; }
  return pickFallback(rounds);
}
function applyFallback(projectId, w, aid, fb, why, deps) {
  const it = w.items[aid];
  const rec = { verdict: 'pass', source: '兜底放行', why, asset_id: aid, name: it.name, step: it.step, picked_round: fb.round, of_rounds: it.round, score: fb.grade.score, soft: fb.grade.soft.map((p) => p.text).slice(0, 6), file: fb.file, at: Date.now() };
  const dir = roundsDir(projectId, baseOf(aid));
  fs.writeFileSync(path.join(dir, 'review_' + it.step + '_r' + fb.round + '_fallback.json'), JSON.stringify(rec, null, 2));
  try { fs.appendFileSync(path.join(path.dirname(dir), '..', 'fallback_approved.jsonl'), JSON.stringify(rec) + '\n'); } catch { /* 记不上不挡放行 */ }
  it.file = fb.file;
  it.history.push({ at: Date.now(), action: 'fallback_approve', step: it.step, round: fb.round, reason: why });
  logJob(projectId, REVIEW_JOB, { asset_id: aid, name: it.name, step: it.step, round: fb.round, fallback: true }, '兜底放行：「' + it.name + '」' + (it.step !== 'main' ? it.step + ' 格' : '') + ' 选 r' + fb.round + '（共 ' + it.round + ' 轮，只剩软项：' + rec.soft.slice(0, 2).join('；').slice(0, 80) + '）');
  const next = stepPassed(projectId, w, aid, deps);
  it.note = '兜底放行 r' + fb.round + '（' + why + '）' + (next === 'next_step' ? '，排下一格' : '');
  it.fallback = { round: fb.round, at: rec.at };
  return { asset_id: aid, picked_round: fb.round, score: fb.grade.score, next };
}
function fallbackApproveNow(projectId, aid, { reason = '' } = {}, deps = defaultDeps()) {
  const w = loadWork(projectId); const it = w.items[aid];
  if (!it) throw Object.assign(new Error('这一行还没进 IC 出图'), { code: 'NO_ITEM' });
  if (['sent', 'reviewing'].includes(it.status)) throw Object.assign(new Error('这一格还在出图 / 审图中，等它停下'), { code: 'BUSY' });
  const fb = fallbackChoice(projectId, aid, it, { tail: 0 });
  if (!fb) throw Object.assign(new Error('已出的各轮都有硬项没过（或没有审图结论），不能兜底放行，照常退回'), { code: 'NO_SOFT_ONLY' });
  const r = applyFallback(projectId, w, aid, fb, '人工点兜底放行' + (String(reason).trim() ? '：' + String(reason).trim() : ''), deps);
  saveWork(projectId, w);
  return r;
}

function manualApproveNow(projectId, aid, { reason = '', step = '', round = 0, geometry_checked = false, override = false } = {}, deps = defaultDeps()) {
  if (!String(reason).trim()) throw Object.assign(new Error('要写一句理由'), { code: 'NO_REASON' });
  if (Number(round) > 0) return adoptRoundNow(projectId, aid, { reason, step, round: Number(round), geometryChecked: geometry_checked === true, override: override === true }, deps);
  const w = loadWork(projectId);
  const it = w.items[aid];
  if (!it) throw Object.assign(new Error('这一行还没进 IC 出图，没有可判的图'), { code: 'NO_ITEM' });
  if (it.status === 'rejected' || (it.ui_master_auto && isRejectedUiMaster(Assets.get(aid)))) throw Object.assign(new Error('这张 UI 母版已退回作废，不能再判过'), { code: 'REJECTED' });
  const st = String(step || it.step || '').trim() || it.step;
  if (st !== it.step) throw Object.assign(new Error('只能判当前这一格（' + it.step + '）'), { code: 'BAD_STEP' });
  if (!it.file || !fs.existsSync(it.file)) throw Object.assign(new Error('当前这一格还没有回图，没法判过'), { code: 'NO_FILE' });
  if (['sent', 'reviewing'].includes(it.status)) throw Object.assign(new Error('这一格还在出图 / 审图中，等它停下再人工判'), { code: 'BUSY' });
  // 体型、年龄不符不能人工放行（总导 12-12：赤膊浴巾图 H3 连退 4 轮都是腹肌，人工放行后第30章出片两轮肌肉男）：换线程或改描述，重出
  const bodyWhy = bodyMismatchOf(projectId, aid, it);
  if (bodyWhy) throw Object.assign(new Error('这一轮自动审因体型 / 年龄不符退回（' + bodyWhy.slice(0, 120) + '），不能人工判过；退回重出（可换出图线程），或先改描述'), { code: 'BODY_MISMATCH' });
  const rec = { verdict: 'pass', source: '人工审过', reason: String(reason).trim(), asset_id: aid, step: it.step, round: it.round, at: Date.now() };
  const f = path.join(roundsDir(projectId, baseOf(aid)), 'review_' + it.step + '_r' + it.round + '_manual.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(rec, null, 2));
  it.history.push({ at: Date.now(), action: 'manual_approve', step: it.step, round: it.round, reason: rec.reason });
  logJob(projectId, REVIEW_JOB, { asset_id: aid, name: it.name, step: it.step, round: it.round, manual: true }, '人工审过：「' + it.name + '」' + (it.step !== 'main' ? it.step + ' 格' : '') + ' r' + it.round + '——' + rec.reason);
  if (it.step === 'compose') { finishWrite(projectId, w, aid, it.file); saveWork(projectId, w); return { asset_id: aid, next: 'written' }; }
  const next = stepPassed(projectId, w, aid, deps);
  if (next === 'next_step') it.note = '人工审过 ' + it.step + '，排下一格';
  saveWork(projectId, w);
  return { asset_id: aid, next };
}

/**
 * 采用以前的某一轮（总导 12-15 龙津小区 C 格：第 5、6 轮改光改对了、审图判过，被旧的灰度相似度卡误退）。
 * 只认这一轮审图判过、且局部修改的这一轮现在的轮廓挪位卡也过的；采用后照常写回（局部修改格替换、两段走的格进下一格）。
 */
// geometryChecked：要改的那一块面积大（整棵树冠换形）时轮廓挪位卡会把它算成挪位（12-15 后院 C 第 3 轮 0.28）；
// 人工并排核过几何没动、审图几何行也判过的，带 geometry_checked 采用，挪位数照记
function adoptRoundNow(projectId, aid, { reason, step, round, geometryChecked = false, override = false }, deps) {
  const w = loadWork(projectId); const it = w.items[aid];
  if (!it) throw Object.assign(new Error('这一行还没进 IC 出图'), { code: 'NO_ITEM' });
  const st = String(step || it.step || '').trim() || it.step;
  if (st !== it.step) throw Object.assign(new Error('只能采用当前这一格（' + it.step + '）的轮次'), { code: 'BAD_STEP' });
  if (round >= Number(it.round)) throw Object.assign(new Error('采用以前的轮次：round 要小于当前第 ' + it.round + ' 轮；当前这一轮直接判过'), { code: 'BAD_ROUND' });
  if (['sent', 'reviewing'].includes(it.status)) throw Object.assign(new Error('这一格还在出图 / 审图中，等它停下再采用'), { code: 'BUSY' });
  const dir = roundsDir(projectId, baseOf(aid));
  const isEdit = !!(it.edit || (it.lock && round > Number(it.lock.round || 0)));
  let res = null;
  for (const f of [isEdit ? 'review_edit_' + st + '_r' + round + '.json' : '', 'review_' + st + '_r' + round + '.json'].filter(Boolean)) { try { res = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); break; } catch { /* 下一个 */ } }
  // override：审图没判过、只差观众看不出的细节，人工核过方向和几何后照样采用（总导 12-15 L03 门前广场 B 第 4 轮只缺西侧一两棵树）；要写理由、带 geometry_checked，记成人工越过审图
  const overridden = !!(override && res && res.verdict !== 'pass');
  if (overridden && (!geometryChecked || String(reason || '').trim().length < 10)) throw Object.assign(new Error('越过审图采用要带 geometry_checked 和理由（写清没判过的是哪项、为什么不挡）'), { code: 'BAD_OVERRIDE' });
  if (!res || (res.verdict !== 'pass' && !overridden)) throw Object.assign(new Error('第 ' + round + ' 轮审图没有判过，不能采用'), { code: 'NOT_PASSED' });
  const files = fs.readdirSync(dir).filter((f) => f.startsWith(st + '_r' + round + '_') && /\.(png|jpe?g|webp)$/i.test(f) && !/_grade_/.test(f));
  const img = files.find((f) => /_pasted_/.test(f)) || files[0];
  if (!img) throw Object.assign(new Error('第 ' + round + ' 轮的图不在了'), { code: 'NO_FILE' });
  const file = path.join(dir, img);
  let drift = null;
  if (isEdit) {
    const src = it.edit ? it.edit.src : it.lock.src;
    const d = src && fs.existsSync(src) ? geometryDrift(src, file) : null;
    drift = d ? Number(d.drift.toFixed(3)) : null;
    const geoRow = (Array.isArray(res.checklist) ? res.checklist : []).find((x) => x && String(x.item || '').includes('几何'));
    if (geometryChecked && !(geoRow && geoRow.ok === true)) throw Object.assign(new Error('第 ' + round + ' 轮审图的「几何对原图」行没判过，不能按人工核过几何采用'), { code: 'DRIFT' });
    if (!geometryChecked && (drift == null || drift >= EDIT_DRIFT_MAX)) throw Object.assign(new Error('第 ' + round + ' 轮轮廓挪位 ' + (drift == null ? '算不出' : Math.round(drift * 100) + '%') + '，超过 ' + Math.round(EDIT_DRIFT_MAX * 100) + '%，不能直接采用；人工并排核过几何没动的，带 geometry_checked:true'), { code: 'DRIFT' });
  }
  const rec = { verdict: 'pass', source: overridden ? '采用以前轮次（人工越过审图，原结论 ' + res.verdict + '）' : '采用以前轮次', ...(overridden ? { override: true, review_verdict: res.verdict } : {}), reason: String(reason).trim(), asset_id: aid, step: st, round, of_rounds: it.round, drift, ...(geometryChecked ? { geometry_checked: true } : {}), file, at: Date.now() };
  fs.writeFileSync(path.join(dir, 'review_' + st + '_r' + round + '_adopt.json'), JSON.stringify(rec, null, 2));
  it.file = file;
  it.history.push({ at: Date.now(), action: 'adopt_round', step: st, round, of_rounds: it.round, drift, reason: rec.reason });
  logJob(projectId, REVIEW_JOB, { asset_id: aid, name: it.name, step: st, round, manual: true }, '采用以前轮次：「' + it.name + '」' + (st !== 'main' ? st + ' 格' : '') + ' r' + round + '（共 ' + it.round + ' 轮）——' + rec.reason);
  if (it.edit) { const r = editDone(projectId, w, aid, deps); saveWork(projectId, w); return { asset_id: aid, adopted_round: round, drift, next: r }; }
  if (it.step === 'compose') { finishWrite(projectId, w, aid, it.file); saveWork(projectId, w); return { asset_id: aid, adopted_round: round, next: 'written' }; }
  const next = stepPassed(projectId, w, aid, deps);
  it.note = '采用第 ' + round + ' 轮' + (next === 'next_step' ? '，排下一格' : '');
  saveWork(projectId, w);
  return { asset_id: aid, adopted_round: round, drift, next };
}

// ── 退回系统合成的 UI 母版（出图工作台，12-11）──
const paramsOfAsset = (a) => { const p = a && a.params; if (!p) return {}; if (typeof p === 'string') { try { return JSON.parse(p) || {}; } catch { return {}; } } return p; };
const idsOf = (x) => (Array.isArray(x) ? x : (() => { try { return JSON.parse(x || '[]'); } catch { return []; } })());
/**
 * 退回：这张合成母版不能用。资产作废（status=archived，params.ui_master.rejected 记原因、时间、换的版式），写变更记录；
 * 用它的插入镜解绑、标 pending 并写明缺图原因（不出片；同字同版式不再自动合成）；出图工作台这一行标 rejected。
 * kind（title/computer/app/phone/panel）给了：按新版式给这些镜重新合成一张（仍是待审）；不给：等换版式重做或上传母版绑上。
 */
function rejectUiMasterNow(projectId, aid, { reason = '', kind = '', retract = false } = {}, deps = {}) {
  const why = String(reason || '').trim(); const redo = String(kind || '').trim();
  if (!why) throw Object.assign(new Error('要写一句退回原因'), { code: 'NO_REASON' });
  const a = Assets.get(aid);
  if (!a || a.project_id !== projectId) throw Object.assign(new Error('资产不在本项目：' + aid), { code: 'NO_ASSET' });
  const p = paramsOfAsset(a); const um = p.ui_master;
  if (!um || !um.auto) throw Object.assign(new Error('只有系统合成的 UI 母版能在这里退回'), { code: 'NOT_AUTO_UI' });
  if (isRejectedUiMaster(a)) throw Object.assign(new Error('这张已经退回过了'), { code: 'ALREADY_REJECTED' });
  // 审过的也能撤回重做，但要显式 retract（12-12 30-2 黑底字卡被误审过，审片意见要的是手机锁屏）
  if (a.status === 'done' && !retract) throw Object.assign(new Error('这张已审过定稿，不在待审里（确实审错了要撤回，带 retract:true）'), { code: 'ALREADY_DONE' });
  if (redo && !UI_KINDS.includes(redo)) throw Object.assign(new Error('版式只能是 ' + UI_KINDS.join(' / ')), { code: 'BAD_KIND' });
  if (redo && redo === um.kind && Number(um.v || 1) >= COMPOSE_VER) throw Object.assign(new Error('换的版式和原来一样（' + (UI_KIND_LABEL[redo] || redo) + '），合出来还是同一张'), { code: 'SAME_KIND' });
  const users = shotsUsing(projectId, aid);
  const label = (k) => UI_KIND_LABEL[k] || k;
  const shotNote = '缺图：UI 母版「' + a.name + '」已退回（' + why + '）' + (redo ? '，按' + label(redo) + '版式重新合成' : '；换版式重新合成或上传母版绑上前不出片');
  withWriteContext('POST /api/projects/:id/asset-images reject_ui_master', () => {
    Assets.update(aid, { status: 'archived', error: '退回：' + why, params: { ...p, ui_master: { ...um, rejected: { reason: why, at: Date.now(), redo_kind: redo } } } });
    for (const s of users) {
      const drop = (ids) => idsOf(ids).filter((id) => id !== aid);
      Shots.update(s.id, { costume_ids: drop(s.costume_ids), prop_ids: drop(s.prop_ids), scene_ids: drop(s.scene_ids), character_ids: drop(s.character_ids), status: s.status === 'generating' ? s.status : 'pending', error: shotNote });
    }
  }, { asset_id: aid, reason: why, redo_kind: redo });
  const w = loadWork(projectId);
  const it = w.items[aid];
  if (it) {
    Object.assign(it, { status: 'rejected', note: '已退回：' + why + (redo ? '（换' + label(redo) + '版式重新合成）' : '') });
    it.history.push({ at: Date.now(), action: 'ui_master_reject', reason: why, redo_kind: redo, shots: users.map((s) => s.id) });
    saveWork(projectId, w);
  }
  logJob(projectId, REVIEW_JOB, { asset_id: aid, name: a.name, ui_master_reject: true, redo_kind: redo, shots: users.length }, '人工退回 UI 母版：「' + a.name + '」（' + label(um.kind) + '版式）——' + why + '；' + users.length + ' 镜解绑' + (redo ? '，按' + label(redo) + '版式重新合成' : '，停在缺图'));
  const recomposed = []; const errors = [];
  if (redo) {
    const ensure = deps.ensure || ensureUiMaster;
    for (const s of users) {
      try { const r = ensure(projectId, Shots.get(s.id)); if (r && r.asset) recomposed.push({ shot_id: s.id, idx: s.idx, chapter: s.chapter, asset_id: r.asset.id, name: r.asset.name, kind: r.kind || redo, composed: !!r.composed }); else if (r && r.blocked) errors.push({ shot_id: s.id, idx: s.idx, error: r.reason }); }
      catch (e) { errors.push({ shot_id: s.id, idx: s.idx, error: String((e && e.message) || e) }); }
    }
  }
  return { asset_id: aid, status: 'rejected', redo_kind: redo, shots: users.map((s) => ({ shot_id: s.id, chapter: s.chapter || '', idx: s.idx })), recomposed, errors };
}

/** 本张资产的旧版本（含当前图）里取 D 格（缺口第 23 条）。rel 必须是本资产 image_path 或 versions 里的。 */
function ownVersionD(projectId, aid, rel) {
  const a = Assets.get(aid);
  const list = [a && a.image_path, ...((a && a.versions) || [])].filter(Boolean);
  if (!list.includes(rel)) throw Object.assign(new Error('不是这张资产的版本：' + rel), { code: 'BAD_VERSION' });
  const abs = path.join(projectDir(projectId), rel);
  if (!fs.existsSync(abs)) throw Object.assign(new Error('旧版本文件不在了：' + rel), { code: 'NO_FILE' });
  const d = cellImage(projectId, aid, abs, 'D', a.name);
  if (!d) throw Object.assign(new Error('这一版是单张图，没有 D 格：' + rel), { code: 'NO_D' });
  return { asset_id: aid, name: a.name + '（本张旧版）', abs: d };
}

// ── 重审（总导 11-26：手工线导入成已审定稿的图 IC 从没审过，Andy 退回了 L01 工位区 _MV）──
// 用现在的审图 Agent 和必核项重审已经写回的图。过了不动；不过按 on_fail：needs_human 标「需人工」（图不动），return 按原线程退回那一格。
export const REREVIEW_ON_FAIL = ['needs_human', 'return'];
export const REREVIEW_SCOPES = ['imported', 'all'];
const BUSY = ['sent', 'unconfirmed', 'stale_warn', 'reviewing', 'next_step', 'return_queued', 'parallel'];

/** 要重审的行：给了 asset_ids 就只看这些；否则 scope=imported（手工线导入的）/ all（已写回的全部）。在途的跳过并写明。 */
export function rereviewTargets(projectId, { scope = '', asset_ids = null } = {}) {
  const w = loadWork(projectId);
  const ids = Array.isArray(asset_ids) && asset_ids.length ? new Set(asset_ids.map(String)) : null;
  const targets = []; const skipped = [];
  for (const x of (getGapList(projectId).items || [])) {
    if (x.status === 'void' || x.need_image === false || !x.asset_id) continue;
    if (ids && !ids.has(x.asset_id)) continue;
    const imported = !!importedApprovedOf(projectId, x.asset_id);
    if (!ids && scope === 'imported' && !imported) continue;
    const a = Assets.get(x.asset_id);
    if (!a || !a.image_path || !fs.existsSync(path.join(projectDir(projectId), a.image_path))) { if (ids) skipped.push({ asset_id: x.asset_id, name: x.name, why: '还没有写回的图' }); continue; }
    const it = w.items[x.asset_id];
    if (it && BUSY.includes(it.status)) { skipped.push({ asset_id: x.asset_id, name: x.name, why: '正在出图 / 审图（' + it.status + '），等它停下再重审' }); continue; }
    targets.push({ row: x, asset: a, imported });
  }
  return { targets, skipped };
}

export function reReview(projectId, { asset_ids = null, scope = '', on_fail = 'needs_human' } = {}, deps = defaultDeps()) {
  if (!REREVIEW_ON_FAIL.includes(on_fail)) throw Object.assign(new Error('on_fail 只能是 ' + REREVIEW_ON_FAIL.join(' / ')), { code: 'BAD_ON_FAIL' });
  if (!(Array.isArray(asset_ids) && asset_ids.length) && !REREVIEW_SCOPES.includes(scope)) throw Object.assign(new Error('给 asset_ids，或 scope = imported（手工线导入的）/ all（已写回的全部）'), { code: 'BAD_SCOPE' });
  return withLock(projectId, async () => {
    const { targets, skipped } = rereviewTargets(projectId, { scope, asset_ids });
    const w = loadWork(projectId);
    for (const { row, asset } of targets) {
      const aid = row.asset_id;
      const isMv = /_MV/.test(String(row.name || ''));
      const it = w.items[aid] || (w.items[aid] = { name: row.name, lane: laneOf(row), steps: stepsOf(row), stepIdx: 0, round: 0, approved: {}, returns: [], history: [] });
      const abs = path.join(projectDir(projectId), asset.image_path);
      const n = (it.rereview_count || 0) + 1;
      it.rereview_count = n;
      it.rereview = { n, on_fail, image_path: asset.image_path };
      it.approved = isMv ? Object.fromEntries(['A', 'B', 'C', 'D'].map((c) => [c, cellImage(projectId, aid, abs, c, row.name)])) : {};
      Object.assign(it, { step: isMv ? 'compose' : 'main', stepIdx: it.steps.length - 1, round: Math.max(1, it.round || 0), file: abs, note: '重审中（第 ' + n + ' 次）' });
      it.history.push({ at: Date.now(), action: 'rereview_start', n, on_fail, image_path: asset.image_path });
      startReview(projectId, w, aid, deps);
    }
    saveWork(projectId, w);
    if (targets.length || skipped.length) logJob(projectId, REVIEW_JOB, { rereview: true, scope: scope || 'selected', on_fail, count: targets.length }, '重审：' + targets.length + ' 张进审图' + (skipped.length ? '，跳过 ' + skipped.length + ' 张（' + skipped.slice(0, 5).map((x) => x.name + '：' + x.why).join('；') + '）' : '') + '；不过时' + (on_fail === 'return' ? '按原线程退回' : '标需人工'));
    return { queued: targets.map((t) => ({ asset_id: t.row.asset_id, name: t.row.name, imported: t.imported })), skipped, on_fail };
  });
}

/** 重审结论：过 → 已通过（图不动）；不过 → 需人工，或排队按原线程退回那一格（只重出那一格，其余格沿用，重出后拼板核对过了才写回）。 */
function finishRereview(projectId, w, aid, res) {
  const it = w.items[aid]; const rr = it.rereview; delete it.rereview;
  const note = String(res.return_note || '');
  it.last_rereview = { n: rr.n, verdict: res.verdict, on_fail: rr.on_fail, at: Date.now(), note: note.slice(0, 300) };
  it.history.push({ at: Date.now(), action: 'rereview', n: rr.n, verdict: res.verdict });
  if (res.verdict === 'pass') { Object.assign(it, { status: 'passed', note: '重审过（第 ' + rr.n + ' 次），图没动' }); return; }
  if (res.verdict !== 'return' || rr.on_fail === 'needs_human') { Object.assign(it, { status: 'needs_human', note: '重审没过（图没动，等人看）：' + note.slice(0, 200) }); return; }
  const isMv = it.steps.length === 4;
  const redo = isMv ? String(res.redo_step || 'A').toUpperCase() : 'main';
  const idx = Math.max(0, it.steps.indexOf(redo));
  const src = (it.approved || {})[redo] || it.file;
  if (isMv) delete it.approved[redo]; else it.approved = {};
  Object.assign(it, { stepIdx: idx, step: it.steps[idx], status: 'return_queued', redo_only: true, rereview_src: src, pending_return: '【重审退回】' + note, note: '重审没过，排队退回' + (isMv ? ' ' + redo + ' 格' : '') + '（等原线程空闲）：' + note.slice(0, 160) });
}

/** 单张 _MV 补齐 B/C/D（总导 12-15）：只有 A 一个朝向的 _MV（老项目导入、只存了 A），把现图当审过的 A，
 *  B、C（和不能复用的 D）照常 fanOut 并行出图、审图，齐了拼 2×2 核对后写回。反打、侧面有了依据，正面拍主角的镜不再自己编背景。
 *  dry：只列出哪些 _MV 是单张、哪些章在用。 */
export function fillMvCells(projectId, { asset_ids = null, dry = false } = {}, deps = defaultDeps()) {
  const want = Array.isArray(asset_ids) && asset_ids.length ? new Set(asset_ids) : null;
  const rows = (getGapList(projectId).items || []).filter((x) => x.status !== 'void' && x.kind === 'scene' && /_MV/.test(String(x.name || '')) && x.asset_id && (!want || want.has(x.asset_id)));
  const single = [];
  for (const x of rows) {
    const a = Assets.get(x.asset_id);
    if (!a || !a.image_path) continue;
    const abs = path.join(projectDir(projectId), a.image_path);
    if (fs.existsSync(abs) && mvSingleView(abs)) single.push({ row: x, abs });
  }
  const list = single.map(({ row }) => ({ asset_id: row.asset_id, name: row.name, location_id: row.location_id || '' }));
  if (dry) return Promise.resolve({ single: list, checked: rows.length });
  return withLock(projectId, async () => {
    const w = loadWork(projectId);
    const queued = []; const skipped = [];
    for (const { row, abs } of single) {
      const aid = row.asset_id;
      const old = w.items[aid];
      if (old && BUSY.includes(old.status)) { skipped.push({ asset_id: aid, name: row.name, why: '正在出图 / 审图（' + old.status + '）' }); continue; }
      const it = w.items[aid] = { ...(old || {}), name: row.name, lane: laneOf(row), steps: stepsOf(row), stepIdx: 0, step: 'A', round: 1, approved: { A: abs }, returns: (old && old.returns) || [], history: [...((old && old.history) || []), { at: Date.now(), action: 'fill_cells', from: path.basename(abs) }], thread: '' };
      delete it.redo_only; delete it.rereview;
      fanOut(projectId, w, aid, deps);
      queued.push({ asset_id: aid, name: row.name, status: it.status, children: it.children || [] });
    }
    saveWork(projectId, w);
    if (queued.length) logJob(projectId, REVIEW_JOB, { fill_cells: true, count: queued.length }, '单张 _MV 补 B/C/D：' + queued.map((q) => q.name).join('、'));
    return { queued, skipped, checked: rows.length };
  });
}

/** 撤回在途的单（缺口第 13 条）：退错了 / 派错了的那一单，在原线程补发一条「作废上一条」，它交回来的图不收（按文件前缀记作废）。
 *  人工退回撤回时，恢复退回前的已审格；这一行标「需人工」，等人重新退回或审过。审图中的不能撤（等它出结论）。 */
export async function cancelInflight(projectId, aid, { reason = '' } = {}, deps = defaultDeps()) {
  if (!String(reason).trim()) throw Object.assign(new Error('要写一句撤回原因'), { code: 'NO_REASON' });
  return withLock(projectId, async () => {
    const w = loadWork(projectId);
    const it = w.items[aid];
    if (!it) throw Object.assign(new Error('这一行没有在途的单'), { code: 'NO_ITEM' });
    if (it.status === 'reviewing') throw Object.assign(new Error('这一格在审图中，等审图出结论再处理'), { code: 'BUSY' });
    if (!['sent', 'unconfirmed', 'stale_warn', 'stale', 'return_queued'].includes(it.status)) throw Object.assign(new Error('这一行不在途（' + it.status + '），没有可撤的单'), { code: 'NOT_INFLIGHT' });
    let sent = null;
    if (it.status !== 'return_queued') {
      (w.voided_prefixes = w.voided_prefixes || []).push(it.prefix);
      const th = allThreads(projectId).find((t) => t.name === it.thread);
      const text = '【作废】上一条指令作废：「' + it.name + '」' + (it.step !== 'main' ? it.step + ' 格' : '') + ' r' + it.round + '（文件名 ' + it.prefix + ' 开头那张）不要再画；已经画了也不用交，交了 IC 也不收。原因：' + String(reason).trim() + '。等下一条指令。';
      sent = th ? await deps.send(th.session, text) : { confirmed: false, error: '线程没了' };
    }
    const undo = it.pre_return;
    if (undo && (it.history || []).slice(-1)[0] && ['return', 'manual_return'].includes(it.history.slice(-1)[0].action)) {
      Object.assign(it, { stepIdx: undo.stepIdx, step: undo.step, approved: undo.approved });
    }
    delete it.pre_return; delete it.pending_return;
    Object.assign(it, { status: 'needs_human', note: '已撤回 ' + (it.step !== 'main' ? it.step + ' 格 ' : '') + 'r' + it.round + '：' + String(reason).trim() + (sent && !sent.confirmed ? '（作废通知发送未确认，去线程里核一下）' : '') });
    it.history.push({ at: Date.now(), action: 'cancel', step: it.step, round: it.round, prefix: it.prefix || '', reason: String(reason).trim(), notified: sent ? !!sent.confirmed : null });
    if (w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
    saveWork(projectId, w);
    logJob(projectId, DISPATCH_JOB, { asset_id: aid, name: it.name, cancel: true, prefix: it.prefix || '' }, '撤回：「' + it.name + '」' + (it.step !== 'main' ? it.step + ' 格' : '') + ' r' + it.round + (sent ? (sent.confirmed ? '，已在原线程发作废' : '，作废通知发送未确认') : '（还没发出，直接取消）') + '——' + String(reason).trim());
    return { asset_id: aid, status: it.status, step: it.step, notified: sent ? !!sent.confirmed : null };
  });
}

/**
 * 人工结单（站位 12-05）：这一项的图已经人工做好、经 assets/upload 入库，出图任务里这一行结掉，不再派、不再审，approve 也不会拿旧轮次的图盖掉。
 * 在途（已发出、审图中）的先 cancel；资产上没有图的不让结。
 */
export async function manualDone(projectId, aid, { reason = '' } = {}, deps = defaultDeps()) {
  if (!String(reason).trim()) throw Object.assign(new Error('要写一句结单原因（图是怎么来的）'), { code: 'NO_REASON' });
  return withLock(projectId, async () => {
    const w = loadWork(projectId);
    const it = w.items[aid];
    if (!it) throw Object.assign(new Error('出图任务里没有这一行'), { code: 'NO_ITEM' });
    if (['reviewing', 'sent', 'unconfirmed', 'stale_warn'].includes(it.status)) throw Object.assign(new Error('这一行还在途（' + it.status + '），先 cancel 再结单'), { code: 'INFLIGHT' });
    const a = Assets.get(aid);
    if (!a || !a.image_path) throw Object.assign(new Error('资产上还没有图：先经 assets/upload 入库再结单'), { code: 'NO_IMAGE' });
    delete it.pre_return; delete it.pending_return;
    Object.assign(it, { status: 'passed', image_path: a.image_path, passed_at: Date.now(), manual_done: true, note: '人工结单：' + String(reason).trim() });
    it.history.push({ at: Date.now(), action: 'manual_done', step: it.step, round: it.round, image: a.image_path, reason: String(reason).trim() });
    if (w.threads[it.thread] && w.threads[it.thread].current === aid) w.threads[it.thread].current = null;
    saveWork(projectId, w);
    logJob(projectId, DISPATCH_JOB, { asset_id: aid, name: it.name, manual_done: true }, '人工结单：「' + it.name + '」图已人工入库（' + a.image_path + '）——' + String(reason).trim());
    return { asset_id: aid, status: it.status, image_path: a.image_path };
  });
}

/** D 是不是借来的（总导 11-26）：最近一次定 D 是自动复用同地点 _MV 的，或人工指定了别的 _MV 的 D → 拼板核对机位标注不算不一致；人工取本张旧版本的 D 照旧核机位标注。 */
function dBorrowed(it, aid) {
  const last = (it.history || []).filter((h) => h.action === 'reuse_d' || h.action === 'manual_d').slice(-1)[0];
  if (!last) return false;
  return last.action === 'reuse_d' || (last.from && last.from !== baseOf(aid));
}

// 人工操作和 tick / 审图回调串行（站位 11-28：tick 拿着旧状态等 am 收发几十秒，最后整份写回，把中间的人工通过、start/allow 覆盖了）：
// 这几个改 image_work.json 的入口一律进同一把项目锁排队，返回 Promise。
export const setRunning = (projectId, ...a) => withLock(projectId, async () => setRunningNow(projectId, ...a));
export const revokeImage = (projectId, ...a) => withLock(projectId, async () => revokeImageNow(projectId, ...a));
export const setManualD = (projectId, ...a) => withLock(projectId, async () => setManualDNow(projectId, ...a));
export const manualApprove = (projectId, ...a) => withLock(projectId, async () => manualApproveNow(projectId, ...a));
export const fallbackApprove = (projectId, ...a) => withLock(projectId, async () => fallbackApproveNow(projectId, ...a));
export const rejectUiMaster = (projectId, ...a) => withLock(projectId, async () => rejectUiMasterNow(projectId, ...a));

// ── 关单：没有现役镜在用的行（12-12 总导：第29章「江澈的手机·第10023镜」母版只挂在作废镜上，返修 3 轮停在需人工）──
// 只关没人用的：现役镜（不含作废镜）一个都没绑它才行；在途的先撤回。资产归档（不删图），这一行标 dropped，写变更记录。
const DROP_BLOCK = new Set(['sent', 'reviewing', 'next_step', 'return_queued', 'unconfirmed', 'stale_warn']);
function dropUnusedNow(projectId, aid, { reason = '' } = {}) {
  const why = String(reason || '').trim();
  if (!why) throw Object.assign(new Error('要写一句关单原因'), { code: 'NO_REASON' });
  const a = Assets.get(aid);
  if (!a || a.project_id !== projectId) throw Object.assign(new Error('资产不在本项目：' + aid), { code: 'NO_ASSET' });
  const live = shotsUsing(projectId, aid).filter((s) => String(s.status || '') !== 'obsolete');
  if (live.length) throw Object.assign(new Error('还有 ' + live.length + ' 个现役镜在用，不能关单：' + live.map((s) => s.chapter + '镜' + s.idx).join('、')), { code: 'IN_USE', shots: live.map((s) => ({ shot_id: s.id, chapter: s.chapter, idx: s.idx })) });
  const w = loadWork(projectId);
  const it = w.items[aid];
  if (it && DROP_BLOCK.has(it.status)) throw Object.assign(new Error('这一行还在途（' + it.status + '），先撤回再关单'), { code: 'IN_FLIGHT' });
  withWriteContext('POST /api/projects/:id/asset-images drop_unused', () => { Assets.update(aid, { status: 'archived', error: '关单（无现役镜引用）：' + why }); }, { asset_id: aid, reason: why });
  if (it) { Object.assign(it, { status: 'dropped', note: '已关单（无现役镜引用）：' + why }); it.history.push({ at: Date.now(), action: 'drop_unused', reason: why }); saveWork(projectId, w); }
  logJob(projectId, REVIEW_JOB, { asset_id: aid, name: a.name, drop_unused: true }, '关单：「' + a.name + '」没有现役镜在用——' + why);
  return { asset_id: aid, status: 'dropped' };
}
export const dropUnused = (projectId, ...a) => withLock(projectId, async () => dropUnusedNow(projectId, ...a));

/** 本格机位推不出（cell spec 的 camera 写 unknown / 未定义 / 无法推） */
export function cellCameraUnknown(d) {
  const c = String((d && d.camera) || '').trim();
  return !c || /^unknown|未定义|没有写\s*[BC]|无法(?:从说明)?推|推不出/.test(c);
}
