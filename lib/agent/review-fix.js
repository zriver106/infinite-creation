// 按审片意见重出（12-12 Andy：「一定不要自己去做视频，要走 ic 工作流」）：
//   审片意见（lib/core/review-notes.js）→ 写稿按现行规则书重写这些镜（requirement 只放现象原文，修法写手自己定）
//   → 逐镜出片（追加候选，旧片保留）→ 成片验收（含「审片现象还在不在」）→ 过了自动选用
//   → 承接它的下一镜（衔接首帧）跟着重出、验收、选用 → 本章意见都解决了可选自动导出（导出即覆盖交付）。
// 一章一个任务（review-fix）；出片走全局渲染队列（regenerate 任务），本任务只编排、不占 GPU 槽。
// 验收没过：再出一条候选；两条都没过标 qa_fail（旧片仍选用），承接它的镜标 blocked 不出。Claude 调不到：停在 rendering，等补验。
import fs from 'node:fs';
import path from 'node:path';
import { Jobs, Chapters, Shots, ShotVideos, logger, loadConfig, projectDir } from '../core/index.js';
import { promptVersions } from '../core/prompt-edit.js';
import { linkOf } from '../core/cut-type.js';
import { isUiInsert } from '../core/ui-insert.js';
import { isConvertPending, isVoiceOverrun } from '../core/insert-convert.js';
import { stopJob, isAborted, markChapterWait } from './job-runner.js';
import { staleLeadIns } from '../core/lead-in-stale.js';
import { prevDependency } from './render-deps.js';
import { screenInsertOn, identityHardOn } from '../core/screen-insert-switch.js';
import { loadReviewNotes, saveReviewNotes, REVIEW_OPEN, REVIEW_WAITING, addReviewNotes } from '../core/review-notes.js';
import { deliveredTimeline as deliveredTimelineOf, parseTimeRange } from '../core/export-timeline.js';

export const REVIEW_FIX_JOB_TYPE = 'review-fix';
export const MAX_ATTEMPTS = 2;
/** 重出流水线：同时在途（一镜验收、一镜出片）的镜数（总导 12-15） */
export const PIPELINE_DEPTH = 2;
// 验收项里这几项没过不能选用；其余（站位细节、地标、切回、屏幕朝向）没过只记提醒——旧片同样会被这些项挑出来，不能因此卡住修审片问题
// hazard（硬伤：裸露、行驶车空驾驶座、同一手持物两处、多手断肢）没过也不选（12-13：原来漏了，硬伤片照样被选用）
// panel：视频模型自己画的光幕、空屏、全屏界面（Andy 12-13「类似的镜头都要不得」）
// audio：声音类审片意见改由听写核对判（12-13 26-33），和 review 同样是硬项
// lipsync（心声嘴动）先当提醒上线，空跑报误判率后再加进硬项（上线核对清单第 4 条）
export const HARD_QA_KEYS = ['review', 'duplicates', 'costume', 'crowd', 'hazard', 'panel', 'audio', 'eyeline_camera_stare'];
// 认人（identity）没过也不选：错人不放行（总导 12-13）；验收误判率没核过，开关 clipQa.identityHard 默认关
export const hardKeys = () => (identityHardOn() ? [...HARD_QA_KEYS, 'identity'] : HARD_QA_KEYS);
/** 撞衫（陌生人穿名单人物同款，duplicates kind=clothes）只提醒、不算硬项（总导 12-13：验收判撞衫三次翻 5/26；防撞衫靠写稿侧群演配色硬拦）。同一人出现两次（person）仍是硬项。 */
export const isClothesClash = (x) => !!x && x.key === 'duplicates' && !x.ok && x.kind === 'clothes';
// 撞衫（群演穿名单里某人同款同色）12-13 降成提醒；12-14 总导：观众会当成主角分身，恢复成硬项
const isHardBad = (x) => !!x && !x.ok && hardKeys().includes(x.key);

import http from 'node:http';
/** POST 本机接口，不设超时（导出要几分钟到十几分钟）。 */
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

const running = globalThis.__icReviewFix || (globalThis.__icReviewFix = new Map());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 改画面而不是提示词的镜：屏幕插入镜，和画面写成「屏幕特写插入」却没标插入镜的（改写成「插入：…」后自动标成插入镜）。 */
// 全屏插入镜转来的人物镜（画面还是「插入：…」，insert-convert.js）也先改画面，改完再写提示词
export const needsVisual = (s) => !!s && (isUiInsert(s) || isConvertPending(s) || isVoiceOverrun(s) || (screenInsertOn() && /^[^。，]{0,8}屏幕[^。，]{0,4}插入/.test(String(s.visual || ''))));

/** 写稿要求：只放审片现象原文，不写修法。 */
export function reviewRequirement(texts) {
  return '审片意见（成片里看到的现象，照原文）：\n' + texts.map((t) => '- ' + t).join('\n') + '\n按现行规则书找出提示词里导致这些现象的写法，自己定改法重写本镜；台词逐字不动，没问题的部分不改。';
}

/** 新片能不能选用：验收全过，或者硬项（审片现象、重复人、服装、人数）都过。 */
export function acceptQa(qa) {
  if (!qa) return { ok: false, why: '没有验收结果' };
  if (qa.verdict === 'pass') return { ok: true, warn: [] };
  const items = Array.isArray(qa.items) ? qa.items : [];
  const hardBad = items.filter(isHardBad);
  if (!items.length) return { ok: false, why: (qa.failed || []).join('；') || '验收没有结果' };
  if (hardBad.length) return { ok: false, why: (qa.failed || []).join('；') };
  return { ok: true, warn: qa.failed || [] };
}

/**
 * 出片顺序：要重写的镜，加上同章里「衔接首帧」承接它们的后续镜（一路往后，直到某镜不承接）。按镜号排。
 * 返回 [{ shot, rewrite:boolean, after?: 承接的上一镜 id }]
 */
export function renderOrder(targetIds, chapterShots) {
  const live = (chapterShots || []).filter((s) => s && s.status !== 'obsolete').sort((a, b) => a.idx - b.idx);
  const want = new Set(targetIds);
  const out = new Map();
  for (let i = 0; i < live.length; i++) {
    if (!want.has(live[i].id)) continue;
    // 本身有意见、又承接上一个目标镜的：保留 after（12-12 5-24：这里覆盖掉了 after，上一镜没过它也照出）
    out.set(live[i].id, { ...(out.get(live[i].id) || {}), shot: live[i], rewrite: true });
    // 插入镜（屏幕特写）不带承接镜：承接镜接的是插入镜前一镜的尾帧，插入镜重出不改它的开头（12-12 第10章镜3带出镜4–13白出两条）
    if (needsVisual(live[i])) continue;
    for (let j = i + 1; j < live.length; j++) {
      const l = linkOf(live[j]);
      if (!l || l.state !== 'head') break;
      if (!out.has(live[j].id)) out.set(live[j].id, { shot: live[j], rewrite: want.has(live[j].id), after: live[j - 1].id });
    }
  }
  return [...out.values()].sort((a, b) => a.shot.idx - b.shot.idx);
}

/**
 * 按切点拆镜后分意见（总导 12-15：台词、意见跟着时段走）：带「（交付版 a–b）」的按交付版时间线落到对应那几段；
 * 邻镜意见、没带时间的、对不上时间线的每段都挂一份。每段另加一条「按切点拆出」的要求（并回的短切写成推拉）。返回 Map(段 id → 意见[])。
 */
export function distributeSplitNotes(projectId, orig, pieces, plan, ns, deps = {}) {
  const tl = (() => { try { return (deps.timelineOf || ((pid, ch) => deliveredTimelineOf(pid, ch)))(projectId, orig.chapter); } catch { return null; } })();
  const row = tl && (tl.shots || []).find((r) => r.shot_id === orig.id);
  let t = 0; const wins = pieces.map((p) => { const a = t; t += Number(p.duration) || 0; return { p, a, b: t }; });
  const ms = plan.moments || [];
  const at = (k) => ms.slice(0, k).reduce((n, m) => n + m.seconds, 0);
  const targetsOf = (n) => {
    if (/^【邻镜意见/.test(String(n.text || ''))) return wins;
    const m = /（交付版 ([^）]+)）/.exec(String(n.text || ''));
    const r = m && row ? parseTimeRange(m[1]) : null;
    if (!r) return wins;
    const a = r[0] - row.start; const b = r[1] - row.start;
    const hit = wins.filter((w) => w.a < b + 0.5 && w.b > a - 0.5);
    return hit.length ? hit : wins;
  };
  const all = loadReviewNotes(projectId);
  const copies = [];
  for (const n0 of ns) {
    const n = all.find((x) => x.id === n0.id); if (!n) continue;
    const tg = targetsOf(n);
    n.history = [...(n.history || []), { at: Date.now(), action: 'split_cuts', from: n.shot_id, to: tg.map((w) => w.p.id) }];
    n.shot_id = tg[0].p.id; n.idx = String(tg[0].p.idx);
    for (const w of tg.slice(1)) copies.push({ chapter: orig.chapter, shot_id: w.p.id, text: n.text, level: n.level, category: n.category, source: n.source || '' });
  }
  saveReviewNotes(projectId, all);
  const live = Shots.list(projectId);
  wins.forEach((w, i) => {
    const merged = (plan.merged || []).filter((k) => at(k) > w.a - 1e-6 && at(k) < w.b - 1e-6).map((k) => at(k) - w.a);
    copies.push({ chapter: orig.chapter, shot_id: w.p.id, source: '按切点拆镜', level: 'B',
      text: '按切点拆镜：本镜是原第' + orig.idx + '镜 ' + w.a + '–' + w.b + ' 秒那一段（第 ' + (i + 1) + '/' + wins.length + ' 段）。一条片只用一种景别，本镜里不切；台词、心声、系统声照本段原时段。' +
        (merged.length ? '本镜第 ' + merged.join('、') + ' 秒原来写的切短于 2 秒，并进本镜：写成推近、拉开或摇过去，不切。' : '') });
  });
  addReviewNotes(projectId, copies, live);
  const out = new Map(); const now = loadReviewNotes(projectId);
  for (const w of wins) out.set(w.p.id, now.filter((n) => n.shot_id === w.p.id && REVIEW_OPEN.has(n.status)));
  return out;
}

/** 拆镜后把意见挂到前一半（镜号不变）。 */
function repointNotes(projectId, ids, first) {
  const notes = loadReviewNotes(projectId);
  for (const n of notes) {
    if (!ids.includes(n.id)) continue;
    n.history = [...(n.history || []), { at: Date.now(), action: 'split_dense', from: n.shot_id, to: first.id }];
    n.shot_id = first.id; n.idx = String(first.idx);
  }
  saveReviewNotes(projectId, notes);
}

function setNotes(projectId, ids, patch, action) {
  const notes = loadReviewNotes(projectId);
  for (const n of notes) {
    if (!ids.includes(n.id)) continue;
    Object.assign(n, patch);
    n.history = [...(n.history || []), { at: Date.now(), action, ...(patch.status ? { status: patch.status } : {}), ...(patch.result ? { result: patch.result } : {}) }];
  }
  saveReviewNotes(projectId, notes);
}

const defaultDeps = () => ({
  submitPromptWrite: async (a) => (await import('./prompt-write.js')).submitPromptWriteJob(a),
  // 无意见重写前的画面预检：现有画面过不了现行画面存稿检查的，先重写画面（总导 12-13）
  visualPrecheck: async (projectId, shots) => { const m = await import('./prompt-write-mcp.js'); const origins = m.originVisuals(projectId); return new Map(shots.map((s) => [s.id, m.visualPrecheck(projectId, s, { origins })])); },
  stopChild: (id) => stopJob(id),  // 和取消接口同一个停止标记：子任务自己收尾成「已取消」
  startRegenerate: async (a) => (await import('./job-runner.js')).startRegenerateJob(a),
  unavailable: async (cfg) => (await import('./clip-qa.js')).claudeUnavailable(cfg),
  qa: async (ctx, shot, video, cand) => (await import('./clip-qa.js')).qaClip(ctx, shot, video, cand, []),
  // 导出走同一个导出接口；整集合成常超过 fetch 默认 5 分钟的等待，会误报「fetch failed」（12-12 第27、30章其实导出成功），这里不设超时
  exportChapter: async (projectId, chapter) => postLocal('/api/projects/' + projectId + '/export', { chapter }),
  readyToExport: async (...a) => (await import('./export-ready.js')).readyToExport(...a),
  addExportWait: (w) => { import('./export-ready.js').then((m) => m.addExportWait(w)).catch((e) => logger.warn('记导出等待失败：' + e.message)); },
  wait: sleep,
  getJob: (id) => Jobs.get(id),
  qaFile: (projectId, cand) => path.join(projectDir(projectId), 'frames', 'qa', cand + '.json'),
  staleLeadIns: (shots) => staleLeadIns(shots),
  getVideo: (id) => ShotVideos.get(id),
  listVideos: (sid) => ShotVideos.listByShot(sid),
  settleStale: (ctx, deps, x) => settleStaleByFallback(ctx, deps, x),
  markWait: (id, on) => markChapterWait(id, on),
  // 写手没写成的镜查一下参考图凑不凑得齐（超 9 张时写手连 brief 都拿不到，12-14 10-11）；查不出就空
  refsProblem: async (projectId, shot) => {
    try {
      const { assembleShotReferences } = await import('../core/refs.js');
      const { Projects, Assets } = await import('../core/index.js');
      await assembleShotReferences({ cfg: loadConfig(), project: Projects.get(projectId), shot, assets: Assets.list(projectId), upload: false });   // 不用 preview：preview 不算站位图，少数一张（12-14 10-11 报空）
      return '';
    } catch (e) { return String((e && e.message) || e).slice(0, 120); }
  },
  rewrittenIds: async (projectId, jobId) => [...((await import('./prompt-write-mcp.js')).rewrittenIdsOfJob(projectDir(projectId), jobId) || [])],
  // 已出过片、要读的规则超预算（too_dense）的镜：写稿那边只给没出片的镜自动拆段，出过片的写手只能跳过，按意见重出就一直拿旧稿出（12-12 14-10 两轮）。
  // 这里在刻之间拆成两镜（原镜作废可恢复，站位表顺延），两半都不超预算才拆；返回 { first, second } 或 null
  splitDense: async (projectId, shot) => {
    const RB = await import('../core/rule-book.js');
    const { expressionSwitchValues } = await import('../shared/index.js');
    const { planSplit, splitShotManually } = await import('../core/shot-split.js');
    const { Projects, Assets, withWriteContext } = await import('../core/index.js');
    const idx = RB.loadRuleIndex('h3-prompt-writing'); const project = Projects.get(projectId);
    if (!idx || !project) return null;
    const cost = (x) => !!RB.requiredRanges(idx, x, project, { switches: expressionSwitchValues(project), extraIndexes: RB.promptExtraIndexes() }).too_dense;
    if (!cost(shot)) return null;
    const plan = planSplit(shot, cost);
    if (!plan) return null;
    const names = new Map(Assets.list(projectId).map((a) => [a.id, a.name]));
    const { tx } = await import('../core/db.js');
    return withWriteContext('review-fix:split_dense', () => tx(() => splitShotManually(projectId, shot.id, { at: plan.A.duration, nameOf: (x) => names.get(x) || '' })));
  },
  // 按切点拆镜（总导 12-15）：只拆本来就要重出的有意见镜；原镜作废可恢复。返回 { pieces, plan } 或 null
  splitCuts: async (projectId, shot, { afterEach } = {}) => {
    const { splitShotAtCuts } = await import('../core/shot-split.js');
    const { Assets, withWriteContext } = await import('../core/index.js');
    const names = new Map(Assets.list(projectId).map((a) => [a.id, a.name]));
    const { tx } = await import('../core/db.js');
    const done = [];
    const r = withWriteContext('review-fix:split_cuts', () => tx(() => splitShotAtCuts(projectId, shot.id, { nameOf: (x) => names.get(x) || '', afterEach: (s) => done.push({ chapter: s.chapter, idx: s.idx }) })));
    for (const s of done) if (afterEach) await afterEach(s);
    return r;
  },
  afterSplit: async (projectId, shot) => {
    try { const { shiftBlockingForInsert } = await import('../core/blocking.js'); shiftBlockingForInsert(projectId, shot.chapter, Number(shot.idx) + 1, { why: '第' + shot.idx + '镜规则超预算拆成两镜' }); } catch (e) { logger.warn('review-fix: 拆镜后站位表顺延失败：' + e.message); }
  },
  selectedOf: (shotId) => { try { return ShotVideos.selectedForShot(shotId); } catch { return null; } },
  // 断开承接：本镜改无需衔接（硬切），摘掉钉上的上一镜尾帧；上一镜一帧不动
  breakLink: (projectId, shot, prev) => {
    Shots.setCutIn(shot.id, { state: 'none', reason: '承接断开：开头承接的第' + prev.idx + '镜尾帧有毛病，第' + prev.idx + '镜已是终版不再改，本镜按自己的首帧硬切（直接切）', at: Date.now() });
    // 提示词是按「承接上一镜尾帧」写的（开头那一两秒写的是上一镜的画面）：标过期，出片口会先重写再出（12-13 7-19：断开后照旧稿出，开头还是邵廷岳独占）
    { const c0 = Shots.get(shot.id) || shot; let st = null; try { st = c0.plan_stale ? JSON.parse(c0.plan_stale) : null; } catch { st = null; }
      Shots.setPlanFields(shot.id, { plan_stale: { at: Date.now(), what: [...new Set([...((st && st.what) || []), '衔接断开'])] } }); }
    const cur = Shots.get(shot.id) || shot;
    if (['prev_clip22', 'none', 'prev_shot'].includes(String(cur.first_frame_source || ''))) Shots.setFrameAnchor(shot.id, { first_frame_source: '', first_frame_path: '', first_frame_from_shot_id: '', first_frame_from_video_id: '' });
  },
  // 承接段里就有的毛病记到上一镜（它的选用片尾帧要改），返回上一镜；同样的话不重复记
  prevDependency: (projectId, shot) => prevDependency(projectId, shot),
  noteInherited: (projectId, shot, inh) => {
    const pv = ShotVideos.get(inh.prevCandId); const prev = pv ? Shots.get(pv.shot_id) : null;
    if (!prev || prev.status === 'obsolete') return null;
    const text = '（按意见重出查到）第' + shot.idx + '镜开头承接本镜尾帧，承接的那几帧里就有毛病，本镜选用片的结尾要改：' + String(inh.why).slice(0, 400);
    addReviewNotes(projectId, [{ shot_id: prev.id, text, level: 'A', category: 'inherited', source: 'review-fix' }], [prev]);
    return prev;
  },
});

async function waitJob(deps, id, { maxMs = 6 * 3600e3, aborted } = {}) {
  const t0 = Date.now();
  for (;;) {
    const j = deps.getJob(id);
    if (!j) return { status: 'missing' };
    if (!['running', 'queued', 'pending'].includes(j.status)) return j;
    // 本任务被取消：子任务（写稿、出片）一起停，不让它按旧规则接着写、接着出（12-13 第4、12、13章取消后写稿子任务还在跑）
    if (aborted && aborted()) { try { if (deps.stopChild) deps.stopChild(id); } catch { /* 停不掉也先返回 */ } return { status: 'cancelled' }; }
    if (Date.now() - t0 > maxMs) return { status: 'timeout' };
    await deps.wait(5000);
  }
}

/**
 * 这次出片任务自己的失败原因（12-12 12-28：出片任务因「绑定改过」被拒，镜上还留着 16:02 的旧「缺图」，被误判成等母版，一直不重写也不出）。
 * 任务失败就以任务的报错为准；任务没报错才看镜上的 error。
 */
/** 缺资产（出片前依赖闸门拦下）：直接停、走补图，不再抽下一条（总导 12-13 13-3 同一个错连重试三次） */
/** 本章有别的任务在跑：排队等它让出来再写稿，不直接判失败（总导 12-13 13-3 两次「已有任务在跑」直接失败）；最多等 40 分钟 */
export async function submitWhenChapterFree(deps, ctx, submit, jobId, report = () => {}) {
  const giveUp = Date.now() + (deps.busyMaxMs || 40 * 60000);
  try {
    for (;;) {
      try { return await submit(); }
      catch (e) {
        if (!e || e.code !== 'CHAPTER_BUSY' || (ctx.aborted && ctx.aborted()) || Date.now() > giveUp) throw e;
        deps.markWait(jobId, true);
        report('本章有别的任务在跑（' + String((e.job && e.job.type) || '') + ' ' + String((e.job && e.job.id) || '').slice(0, 8) + '），排队等它结束再写稿');
        await deps.wait(deps.busyPollMs || 30000);
      }
    }
  } finally { deps.markWait(jobId, false); }
}
export function isMissingAssets(errNow, cur) {
  return /^(第\d+镜)?缺图/.test(String(errNow || '')) || /依赖的资产尚未生成完成|ASSETS_PENDING/.test(String(errNow || ''));
}
export function jobError(done, cur) {
  if (done && done.status === 'failed' && done.error) return String(done.error);
  return String((cur && cur.error) || '');
}

/**
 * 屏幕插入镜：本机用 UI 母版合成，不走视频模型、不做成片验收——母版在出图工作台人工审过就是验收。
 * 母版刚合成或还在待审 → waiting_master（不算失败、不重试）；出了新片 → 选用。
 */
async function renderInsert(ctx, deps, shot, report) {
  const before = new Set(ShotVideos.listByShot(shot.id).map((v) => v.id));
  report('出片 第' + shot.idx + '镜（屏幕插入，UI 母版合成）');
  const job = await deps.startRegenerate({ projectId: ctx.projectId, shotId: shot.id, render: true, append: true, parentJobId: ctx.jobId || '', onProgress: () => {} });
  const done = await waitJob(deps, job.id, { aborted: ctx.aborted });
  if (done.status === 'cancelled' || (ctx.aborted && ctx.aborted())) return { status: 'cancelled' };
  const cur = Shots.get(shot.id) || shot;
  const cand = ShotVideos.listByShot(shot.id).filter((v) => !before.has(v.id)).sort((a, b) => b.idx - a.idx)[0];
  if (cand) {
    ShotVideos.setSelected(shot.id, cand.id);
    Shots.update(shot.id, { video_path: cand.video_path, status: 'done', error: '' });
    return { status: 'selected', cand: cand.id, warn: [] };
  }
  const errNow = jobError(done, cur);
  if (/^(第\d+镜)?(待审图|缺图)/.test(errNow)) return { status: 'waiting_master', why: errNow };
  return { status: 'render_fail', why: errNow || '没出新片' };
}

/**
 * 承接镜验收没过的毛病，是不是在开头承接上一镜尾帧的那几帧里就有（12-12 12-29：12-28 选用片尾帧左右耳各一部手机，
 * 12-29 接它的尾帧，重出两次都还是两部）：验收写的时间点落在承接段（lead_in_frames / 24 秒）以内的算。
 * 返回 { prevCandId, headSec, why } 或 null。纯函数，可测。
 */
export function inheritedFromLeadIn(cand, why) {
  const n = Number(cand && cand.lead_in_frames) || 0;
  if (!n || !(cand && cand.lead_in_from)) return null;
  const headSec = n / 24 + 0.05;
  const times = [...String(why || '').matchAll(/(\d+(?:\.\d+)?)\s*(?:s|秒)/g)].map((m) => Number(m[1]));
  return times.some((t) => t <= headSec) ? { prevCandId: cand.lead_in_from, headSec: Math.round(headSec * 100) / 100, why: String(why || '') } : null;
}

/** 上一镜还要重做：它还有开着的意见（等图、等母版、没过、阻断都算），或停在缺图、待审图。 */
export function prevWillRedo(projectId, prev, notes = null) {
  if (!prev || !prev.id) return false;
  if (/^(缺图|待审图)/.test(String(prev.error || ''))) return true;
  return (notes || loadReviewNotes(projectId)).some((n) => n.shot_id === prev.id && REVIEW_OPEN.has(n.status));
}

/** 出完一镜：找本次新候选、等/补验收、按 acceptQa 决定选不选。 */
async function renderOne(ctx, deps, shot, report, { allowFallback = false, onRendered = null } = {}) {
  if (isUiInsert(shot)) return renderInsert(ctx, deps, shot, report);
  const before = new Set(ShotVideos.listByShot(shot.id).map((v) => v.id));
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    report('出片 第' + shot.idx + '镜（第 ' + attempt + ' 条候选）');
    const job = await deps.startRegenerate({ projectId: ctx.projectId, shotId: shot.id, render: true, append: true, parentJobId: ctx.jobId || '', onProgress: () => {} });
    const done = await waitJob(deps, job.id, { aborted: ctx.aborted });
    if (done.status === 'cancelled' || (ctx.aborted && ctx.aborted())) return { status: 'cancelled' };
    const cand = ShotVideos.listByShot(shot.id).filter((v) => !before.has(v.id)).sort((a, b) => b.idx - a.idx)[0];
    // 出片前停在缺图（服装状态等资产线出图，12-12）：不再抽第二条，等图
    if (!cand) { const cur = Shots.get(shot.id) || {}; const errNow = jobError(done, cur); if (isMissingAssets(errNow, cur)) return { status: 'waiting_master', why: /^(第\d+镜)?缺图/.test(String(cur.error || '')) ? String(cur.error) : errNow }; if (/PLAN_STALE|改过，提示词和首尾帧要按新的重出/.test(errNow)) return { status: 'render_fail', why: errNow }; if (attempt < MAX_ATTEMPTS) continue; return { status: 'render_fail', why: done.error || '没出新候选' }; }
    before.add(cand.id);
    if (onRendered) { try { onRendered(); } catch { /* 只是放下一镜的信号 */ } onRendered = null; }
    // 出片时已在后台验收；等它的结果，等不到（超时）就自己验一次
    let qa = null;
    const f = deps.qaFile(ctx.projectId, cand.id);
    for (let k = 0; k < 120 && !qa; k++) { if (fs.existsSync(f)) { try { qa = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { qa = null; } } if (!qa) await deps.wait(5000); }
    if (!qa) {
      const why = await deps.unavailable(ctx.cfg);
      if (why) return { status: 'unverified', cand: cand.id, why: '调不到 Claude：' + why };
      qa = await deps.qa(ctx, Shots.get(shot.id), cand.video_path, cand.id);
    }
    const acc = acceptQa(qa);
    if (acc.ok) {
      ShotVideos.setSelected(shot.id, cand.id);
      Shots.update(shot.id, { video_path: cand.video_path, status: 'done', error: '' });
      return { status: 'selected', cand: cand.id, warn: acc.warn };
    }
    report('第' + shot.idx + '镜第 ' + attempt + ' 条验收没过：' + String(acc.why).slice(0, 200));
    // 毛病在承接上一镜尾帧那几帧里就有：再出本镜也一样。
    // 往前追责最多一步（总导 12-12 第5章 24 怪 23、23 修好又怪 22）：上一镜本来就要重做（有自己的意见、等图）才交给它修、本镜等上一镜；
    // 上一镜已是终版（选用了、没开着的意见）就不再给它记意见——断开承接，本镜按自己的首帧硬切重出
    const inh = inheritedFromLeadIn(cand, acc.why);
    if (inh) {
      const pv = ShotVideos.get(inh.prevCandId); const prev = pv ? Shots.get(pv.shot_id) : null;
      if (prev && !prevWillRedo(ctx.projectId, prev) && deps.selectedOf(prev.id)) {
        deps.breakLink(ctx.projectId, shot, prev);
        report('第' + shot.idx + '镜开头承接的第' + prev.idx + '镜尾帧有毛病，第' + prev.idx + '镜已是终版：断开承接，本镜硬切重出');
        if (attempt < MAX_ATTEMPTS) continue;
        return { status: 'qa_fail', cand: cand.id, why: acc.why, broke_link: prev.idx };
      }
      return { status: 'qa_fail', cand: cand.id, why: acc.why, inherited: inh };
    }
    if (attempt === MAX_ATTEMPTS) return (typeof allowFallback === 'function' ? allowFallback() : allowFallback) ? fallbackPick(ctx, deps, shot, { status: 'qa_fail', cand: cand.id, why: acc.why }) : { status: 'qa_fail', cand: cand.id, why: acc.why };
  }
  return { status: 'qa_fail' };
}

/**
 * 两轮都没过（总导 12-13：原来跟进2 自己看图挑，会话只是 IC 操作员，不能再这样）：按 IC 成片验收结果，从本镜全部候选里选问题最轻的一条。
 * 硬伤（hazard）、听写（audio：缺台词、重复念、多出人声）没过的先排除；再按硬项（审片现象、重复人、服装、人数）没过的条数、总共没过的条数从少到多，同分取新的。
 * 选上了：意见标 fallback（标红、挂着），照常导出；全是硬伤或都没验收结果：仍是 qa_fail。
 */
/** 当前这版提示词（最近一次改稿之后）出的候选里，验收没过的条数 */
/** 承接已过期的镜里真要重出的：同章、现在仍接上一镜尾帧（head），且还没对着上一镜现在的选用片出过两条 */
/** 承接已过期、已对着上一镜现在的选用片出过两条还没选上的：直接兜底，只在这些新候选里选最轻的（不留接旧尾帧那条，导出时接缝不跳；总导 12-13） */
export function staleToSettle(stale, deps = {}) {
  return (stale || []).filter((x) => { const l = linkOf(x.shot); return !x.cross && l && l.state === 'head' && staleTried(x, deps) >= 2; });
}
// 对着上一镜现在的选用片出过几条：候选的承接来源就是它
function staleTried(x, deps) { try { if (!x.current) return 0; return (deps.listVideos ? deps.listVideos(x.shot.id) : []).filter((v) => String(v.lead_in_from || '') === String(x.current)).length; } catch { return 0; } }
export function settleStaleByFallback(ctx, deps, x) {
  return fallbackPick(ctx, deps, x.shot, { status: 'qa_fail', why: '承接已过期，对着上一镜现选片出过两条都没过' }, { only: (c) => String(c.lead_in_from || '') === String(x.current || '') });
}
export function staleToRerender(stale, deps = {}) {
  return (stale || []).filter((x) => { const l = linkOf(x.shot); return !x.cross && l && l.state === 'head' && staleTried(x, deps) < 2; });
}
export function failedOnCurrentPrompt(projectId, shotId, deps = {}) {
  let since = 0;
  try { const v = (deps.promptVersions || promptVersions)(shotId); since = v && v[0] ? Number(v[0].ts) || 0 : 0; } catch { since = 0; }
  const qaFile = deps.qaFile || ((pid, cand) => path.join(projectDir(pid), 'frames', 'qa', cand + '.json'));
  try {
    return (deps.listCands || ((id) => ShotVideos.listByShot(id)))(shotId).filter((v) => {
      if (Number(v.created_at) < since) return false;
      try { const f = qaFile(projectId, v.id); return fs.existsSync(f) && JSON.parse(fs.readFileSync(f, 'utf8')).verdict === 'fail'; } catch { return false; }
    }).length;
  } catch { return 0; }
}
/** 这次任务开始前，本镜有没有验收没过的候选（= 已经没过至少一轮） */
export function hadFailedCandidate(projectId, shotId, before = Date.now(), deps = {}) {
  const qaFile = deps.qaFile || ((pid, cand) => path.join(projectDir(pid), 'frames', 'qa', cand + '.json'));
  try {
    return (deps.listCands || ((id) => ShotVideos.listByShot(id)))(shotId).some((v) => {
      if (Number(v.created_at) >= before) return false;
      try { const f = qaFile(projectId, v.id); return fs.existsSync(f) && JSON.parse(fs.readFileSync(f, 'utf8')).verdict === 'fail'; } catch { return false; }
    });
  } catch { return false; }
}
export function rankCandidates(cands) {
  const scored = cands.filter((c) => c && c.qa && Array.isArray(c.qa.items) && c.qa.items.length).map((c) => {
    const bad = c.qa.items.filter((x) => !x.ok);
    // 听写没过（缺台词、重复念、多出人声）和硬伤一样直接排除（总导 12-13 22-7：兜底选中的缺一句台词，导出才拦）
    return { c, hazard: bad.some((x) => x.key === 'hazard' || x.key === 'audio'), hard: bad.filter(isHardBad).length, clash: bad.some(isClothesClash) ? 1 : 0, total: bad.length, failed: c.qa.failed || bad.map((x) => x.key) };
  }).filter((x) => !x.hazard);
  // 硬项少的先；硬项一样时没撞衫提醒的先（撞衫降成提醒后不白降，总导 12-13）；再看总共几项没过（撞衫也算一项）
  scored.sort((a, b) => a.hard - b.hard || a.clash - b.clash || a.total - b.total || (b.c.idx || 0) - (a.c.idx || 0));
  return scored;
}
/** 根因清单（总导 12-13：两轮兜底都选不出的镜自动进 ic迭代 的根因清单，不等人报）：data/projects/<id>/root_cause_queue.jsonl */
export function rootCauseQueue(projectId, shot, why, detail = '') {
  try {
    const f = path.join(projectDir(projectId), 'root_cause_queue.jsonl');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify({ at: Date.now(), chapter: shot.chapter, idx: shot.idx, shot_id: shot.id, why, detail: String(detail || '').slice(0, 500) }) + '\n');
  } catch (e) { logger.warn('写根因清单失败：' + e.message); }
}
/** 待定清单（总导 12-14「这次再重出还不过的，不要再按最轻放行，标成待定」）：不兜底的任务里重出仍没过的镜，data/projects/<id>/pending_decision.jsonl */
export const PENDING_FILE = 'pending_decision.jsonl';
export function markPending(projectId, shot, r = {}, jobId = '') {
  try {
    const f = path.join(projectDir(projectId), PENDING_FILE);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify({ at: Date.now(), chapter: shot.chapter, idx: shot.idx, shot_id: shot.id, cand: r.cand || '', status: r.status || 'qa_fail', why: String(r.why || '').slice(0, 500), job: jobId }) + '\n');
  } catch (e) { logger.warn('写待定清单失败：' + e.message); }
}
/** 读待定清单：同一镜只留最后一条；之后又换上了验收通过的选用片的去掉。 */
export function listPending(projectId, deps = {}) {
  let lines = [];
  try { lines = fs.readFileSync(deps.pendingFile || path.join(projectDir(projectId), PENDING_FILE), 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; }
  const last = new Map();
  for (const l of lines) { try { const x = JSON.parse(l); last.set(x.shot_id, x); } catch { /* 坏行跳过 */ } }
  const selectedOf = deps.selectedOf || ((id) => ShotVideos.selectedForShot(id));
  const qaFile = deps.qaFile || ((pid, cand) => path.join(projectDir(pid), 'frames', 'qa', cand + '.json'));
  return [...last.values()].filter((x) => {
    try { const sel = selectedOf(x.shot_id); if (!sel || Number(sel.created_at) <= Number(x.at)) return true; const q = JSON.parse(fs.readFileSync(qaFile(projectId, sel.id), 'utf8')); return !(q.verdict === 'pass' || acceptQa(q).ok); } catch { return true; }   // 只有提醒、被选用的也算过（12-15 3-23、26-13 选用后仍列待定）
  });
}
/** 候选的承接来源仍是上一镜现在的选用片（没钉尾帧的都算） */
export function leadInFresh(c, deps = {}) {
  if (!c || !(Number(c.lead_in_frames) > 0) || !c.lead_in_from) return true;
  const getVideo = deps.getVideo || ((id) => ShotVideos.get(id));
  const selectedOf = deps.selectedOf || ((id) => ShotVideos.selectedForShot(id));
  const from = getVideo(c.lead_in_from); if (!from) return false;
  const cur = selectedOf(from.shot_id);
  return !!cur && String(cur.id) === String(c.lead_in_from);
}
function fallbackPick(ctx, deps, shot, fail, { only } = {}) {
  let cands = [];
  try {
    cands = ShotVideos.listByShot(shot.id).map((v) => { let qa = null; try { const f = deps.qaFile(ctx.projectId, v.id); if (fs.existsSync(f)) qa = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { qa = null; } return { ...v, qa }; });
  } catch { return fail; }
  if (only) cands = cands.filter(only);
  // 钉了上一镜尾帧的候选，只留接上一镜现在选用片的：接的是上一镜已换下的旧片，选上后导出被「承接已过期」拦住（12-14 3-2 兜底选了 03:20 接旧尾帧那条）
  cands = cands.filter((c) => leadInFresh(c));
  const best = rankCandidates(cands)[0];
  if (!best) { rootCauseQueue(ctx.projectId, shot, '两轮都没过，候选全是硬伤或没有验收结果，没选、不导出（交付留旧版）', fail.why); return { ...fail, root_cause: true }; }
  ShotVideos.setSelected(shot.id, best.c.id);
  Shots.update(shot.id, { video_path: best.c.video_path, status: 'done', error: '' });
  return { status: 'fallback', cand: best.c.id, why: '两轮都没过，IC 按验收结果选了问题最轻的一条（第 ' + (best.c.idx || '?') + ' 条，没过：' + String((best.failed || []).join('；')).slice(0, 200) + '）', last_fail: fail.why || '' };
}

/**
 * 起一章的「按审片意见重出」。noteIds 不给 = 本章所有待处理意见（open / qa_fail / blocked）。
 * opts.rewrite=false：不重写（稿子已经改好，只出片验收选用）。opts.export=true：本章意见都解决了就导出（导出即覆盖交付）。
 */
/** 绑定、站位、机位改过，提示词还没按新的重写（出片口会拦）。 */
/** 整章导出前还没好的镜：等图、等母版（缺图 / 待审图），或现役镜还没有片。 */
export function unfinishedShots(shots) {
  return (shots || []).filter((s) => s && s.status !== 'obsolete' && (/^(第\d+镜)?(缺图|待审图)/.test(String(s.error || '')) || !String(s.video_path || '').trim()));
}
export { isPlanStale } from './stale-rewrite.js';
import { isPlanStale } from './stale-rewrite.js';
import { applyCastAutobind } from '../core/cast-autobind.js';

// ruleOnly（Andy 12-13「规则没迭代，解决 480 问题正式跑 720 也没用」）：不带审片意见，只按现行规则书重写再出片；意见只留着给验收核对「毛病还在不在」。
// shotIds：点名的镜（单镜 / 多选），没挂意见的也重写重出。
/** 导出结果怎么写（12-14 EP14：导出成了、交付被音轨核对拦下，摘要却写「已导出」）：交付没成就写「导出被拦：原因」，不许报完成。 */
export function exportResultText(er) {
  if (er && er.window) return '上线窗口中，导出已排队，重启后自动导';
  const d = er && er.delivery;
  if (d && d.status === 'failed') return '导出被拦：交付没成（EP' + (d.ep == null ? '?' : d.ep) + '）：' + (d.error || '未知原因');
  if (er && er.interp === 'queued') return '已导出，插帧排队中，插完再交付';
  return '已导出' + (d && d.status === 'ok' ? '并交付' : '');
}
export function startReviewFix({ projectId, chapter, noteIds = null, rewrite = true, exportAfter = false, staleShotIds = [], ruleOnly = false, shotIds = null, resume = null, noFallback = false, splitCuts = false, writtenIds = null, deps: d = {} }) {
  const deps = { ...defaultDeps(), ...d };
  const ch = Chapters.list(projectId).find((c) => c.title === chapter);
  if (!ch) throw Object.assign(new Error('章节不存在：' + chapter), { code: 'NO_CHAPTER' });
  const key = projectId + '|' + chapter;
  if (running.get(key)) throw Object.assign(new Error('「' + chapter + '」正在按审片意见重出'), { code: 'BUSY', job: running.get(key) });
  const pick = Array.isArray(shotIds) && shotIds.length ? new Set(shotIds.map(String)) : null;
  const all = loadReviewNotes(projectId).filter((n) => n.chapter === chapter && (!pick || pick.has(String(n.shot_id))) && (noteIds ? noteIds.includes(n.id) : (REVIEW_OPEN.has(n.status) || n.status === 'rewriting' || n.status === 'rendering')));
  const pickedAtStart = pick ? Shots.list(projectId).filter((s) => s.chapter === chapter && s.status !== 'obsolete' && pick.has(String(s.id))) : [];  // rewriting/rendering：上次任务被重启打断的，接着做
  // 承接已过期的镜（上一镜换了选用片）没有意见也要重出（总导 12-12）
  // 跨章承接（第 1 镜接上一章末镜）只提醒，不自动重出（总导 12-12：一章一集，集间本来断开）
  // 连带在哪儿停（总导 12-13 第6章 6-16 一镜带出 23–31 五镜）：
  //   ① 这一镜现在是硬切（cut_in 无需衔接）：开头本来就不接上一镜，旧片的承接帧导出时裁掉，不必重出；
  //   ② 已经对着上一镜现在的选用片重出过两条还没选上：再出也是同样结果，交给两轮兜底，不在每次任务里重复出。
  const staleAll = (() => { try { return deps.staleLeadIns(Shots.list(projectId).filter((s) => s.chapter === chapter)); } catch { return []; } })();
  const staleAtStart = staleToRerender(staleAll, deps);
  const staleSettled = [];
  // 绑定、站位、机位改过（plan_stale）的镜没有意见也要先重写再出：直接出片会被「重写提示词后才能出片」挡下（12-12 第12章镜28 换绑口罩状态后续出被拦）。
  // 还在等图 / 等审图的先不动，等图齐了由等图续出带进来，免得每次点都白重写
  // 绑定 / 站位改过（plan_stale）的镜只在要出片时带：等图续出点名的（本轮换绑、图已齐），或还没有选用片、不在等图的。
  // 已选用、没意见的好镜带着旧标记（12-12 第12章 20 镜带上午自动绑场景留的标记）不带，旧标记留着等 720p 重生时一起重写
  // 画面点名的有名人物（固定座位的同事等）没绑：开工先按画面扫全章补绑，补上的镜跟着重写重出（12-15 1-26：意见只挂在别的镜，
  // 这一镜没重写，邻座同事没绑、换成了另一个人；人物自动补绑原来只在写这一镜时跑）
  const castSwept = [];
  for (const s of Shots.list(projectId).filter((x) => x.chapter === chapter && x.status !== 'obsolete' && !isUiInsert(x))) {
    try { const add = (deps.castAutobind || applyCastAutobind)(projectId, s); if (add && add.length) castSwept.push({ shot: s, names: add.map((x) => x.name) }); }
    catch (e) { logger.warn('review-fix: 第' + s.idx + '镜人物补绑没跑成：' + e.message); }
  }
  const hasSel = (id) => { try { return !!(deps.selectedOf || ((x) => ShotVideos.selectedForShot(x)))(id); } catch { return false; } };
  const planStaleAtStart = Shots.list(projectId).filter((s) => s.chapter === chapter && s.status !== 'obsolete' && !isUiInsert(s) && isPlanStale(s)
    && (staleShotIds.includes(s.id) || (!hasSel(s.id) && !/^(缺图|待审图)/.test(String(s.error || '')))));
  // 没挂意见、也没出过片的现役镜（拆镜新镜、上次出片失败的）：一起出，不然整章永远缺这一镜（12-12 5-24 出片超时后没人补）
  const unrenderedAtStart = Shots.list(projectId).filter((s) => s.chapter === chapter && s.status !== 'obsolete' && !String(s.video_path || '').trim() && !hasSel(s.id)
    && !/^(第\d+镜)?(缺图|待审图)/.test(String(s.error || '')) && !planStaleAtStart.some((x) => x.id === s.id));
  if (pick && !pickedAtStart.length) throw Object.assign(new Error('「' + chapter + '」里没有点名的这些镜（或已作废）'), { code: 'NOTHING' });
  if (!all.length && !staleAtStart.length && !planStaleAtStart.length && !unrenderedAtStart.length && !pickedAtStart.length) throw Object.assign(new Error('「' + chapter + '」没有待处理的审片意见'), { code: 'NOTHING' });
  const priorFail = new Set(all.filter((n) => n.status === 'qa_fail').map((n) => n.shot_id));
  // 第三轮及以后也要自动兜底（总导 12-13 22-10：第三轮没进兜底，得人工排）：本镜在这次任务之前已有验收没过的候选，就算已经没过一轮；
  // 而且当前这版提示词（prompt_history 最近一次改稿之后）出的候选已经没过两条——新规则重写的镜先给满两次机会，很早以前的旧候选不算（总导 12-13）
  const startedAt = Date.now();
  const failedBefore = (sid) => priorFail.has(sid) || hadFailedCandidate(projectId, sid, startedAt, deps);
  const canFallback = (sid) => failedBefore(sid) && failedOnCurrentPrompt(projectId, sid, deps) >= MAX_ATTEMPTS;
  const job = Jobs.create({ projectId, type: REVIEW_FIX_JOB_TYPE, checkpoint: { subject: chapter, chapter, notes: all.map((n) => n.id), rewrite, export: exportAfter, ...(ruleOnly ? { rule_only: true } : {}), ...(noFallback ? { no_fallback: true } : {}), ...(splitCuts ? { split_cuts: true } : {}), ...(pick ? { shot_ids: [...pick] } : {}), ...(resume ? { resume } : {}), ...(writtenIds && writtenIds.length ? { written_ids: [...writtenIds].map(String) } : {}) } });
  running.set(key, job.id);
  const report = (detail, phase = '') => { try { Jobs.update(job.id, { ...(phase ? { phase } : {}), detail: String(detail).slice(0, 500) }); } catch { /* 记进度失败不影响 */ } };
  // 取消接口给 review-fix 打的是停止标记（stopJob），状态还停在 running：两样都认
  const stopFlag = isAborted(job.id);
  const ctx = { projectId, jobId: job.id, cfg: loadConfig(), aborted: () => { if (stopFlag()) return true; const j = Jobs.get(job.id); return !!(j && j.status === 'cancelled'); } };
  (async () => {
    const summary = [];
    // 不兜底（no_fallback）：承接过期出过两条没过的也不按最轻换，记待定
    if (noFallback) for (const x of staleToSettle(staleAll, deps)) { markPending(projectId, x.shot, { status: 'qa_fail', why: '承接已过期，对着上一镜现选片出过两条都没过（不兜底）' }, job.id); staleSettled.push(x.shot.idx + ' 承接过期两条没过，待定'); }
    if (!noFallback) for (const x of staleToSettle(staleAll, deps)) { try { const r = deps.settleStale(ctx, deps, x); staleSettled.push(x.shot.idx + (r.status === 'fallback' ? ' 承接过期已兜底换成接新尾帧的最轻一条' : ' 承接过期两条都是硬伤，进根因清单')); } catch (e) { logger.warn('承接过期兜底失败：' + e.message); } }
    try {
      Jobs.update(job.id, { status: 'running', phase: '准备' });
      let shots = Shots.list(projectId).filter((s) => s.chapter === chapter);
      const liveIds = new Set(shots.filter((s) => s.status !== 'obsolete').map((s) => s.id));
      const gone = all.filter((n) => !liveIds.has(n.shot_id));
      if (gone.length) setNotes(projectId, gone.map((n) => n.id), { status: 'stale_shot' }, 'shot_obsolete');
      const notes = all.filter((n) => liveIds.has(n.shot_id));
      const byShot = new Map();
      for (const n of notes) byShot.set(n.shot_id, [...(byShot.get(n.shot_id) || []), n]);
      // ①⁰ 已出过片、规则超预算写不了的有意见镜：先拆成两镜，意见挂到前一半，后一半带同样的要求一起重写、重出
      if (rewrite) {
        for (const [sid, ns] of [...byShot]) {
          const s = shots.find((x) => x.id === sid);
          if (!s || isUiInsert(s) || needsVisual(s) || !s.video_path || ns.every((n) => REVIEW_WAITING.has(n.status))) continue;
          let sp = null;
          try { sp = await deps.splitDense(projectId, s); } catch (e) { logger.warn('review-fix: 第' + s.idx + '镜超预算拆镜失败：' + e.message); }
          if (!sp) continue;
          await deps.afterSplit(projectId, s);
          repointNotes(projectId, ns.map((n) => n.id), sp.first);
          byShot.delete(sid); byShot.set(sp.first.id, ns); byShot.set(sp.second.id, ns);
          liveIds.delete(sid); liveIds.add(sp.first.id); liveIds.add(sp.second.id);
          summary.push(s.idx + ' 要读的规则超预算，已拆成 ' + sp.first.idx + '、' + sp.second.idx + ' 两镜重写');
        }
        shots = Shots.list(projectId).filter((s) => s.chapter === chapter);
      }
      // ①¹ 按切点拆镜（总导 12-15，批量队列里勾了 split_cuts 才拆）：一条片只用一种景别，镜里写了切的按切点拆成几镜一起重写重出；
      //     只拆本来要重出的有意见镜，已过审的选用片不动；意见按交付版时间分到各段，台词按时刻分，绑定按段收窄
      if (rewrite && splitCuts) {
        for (const [sid, ns] of [...byShot]) {
          const s = Shots.get(sid);
          if (!s || s.status === 'obsolete' || isUiInsert(s) || needsVisual(s) || ns.every((n) => REVIEW_WAITING.has(n.status))) continue;
          let sp = null;
          try { sp = await deps.splitCuts(projectId, s, { afterEach: (x) => deps.afterSplit(projectId, x) }); } catch (e) { logger.warn('review-fix: 第' + s.idx + '镜按切点拆镜失败：' + e.message); }
          if (!sp || !sp.pieces || sp.pieces.length < 2) continue;
          const per = distributeSplitNotes(projectId, s, sp.pieces, sp.plan, ns, deps);
          byShot.delete(sid); liveIds.delete(sid);
          for (const p of sp.pieces) { byShot.set(p.id, per.get(p.id) || []); liveIds.add(p.id); }
          summary.push(s.idx + ' 镜里有 ' + sp.plan.cuts.length + ' 处切，已按切点拆成 ' + sp.pieces.map((p) => p.idx).join('、') + ' 镜重写' + (sp.plan.merged.length ? '（' + sp.plan.merged.length + ' 处短于 2 秒并回推拉）' : ''));
        }
        shots = Shots.list(projectId).filter((s) => s.chapter === chapter);
      }
      // 重出目标：有意见的镜＋承接已过期的镜（没意见，跟着上一镜的新选用片重出；它后面的承接镜照常跟着）
      const staleIds = [...new Set([...staleAtStart.map((x) => x.shot.id), ...planStaleAtStart.map((s) => s.id), ...unrenderedAtStart.map((s) => s.id), ...pickedAtStart.map((s) => s.id), ...castSwept.map((x) => x.shot.id)])].filter((sid) => liveIds.has(sid));
      if (castSwept.length) summary.push('画面里有名人物没绑，已补绑并重出：' + castSwept.map((x) => x.shot.idx + '（' + x.names.join('、') + '）').join('、'));
      const pickedIds = new Set(pickedAtStart.map((s) => s.id));
      if (ruleOnly) summary.push('不带意见，按现行规则书重写' + (pickedIds.size ? '（点名 ' + pickedAtStart.map((s) => s.idx).join('、') + '）' : ''));
      if (unrenderedAtStart.length) summary.push('还没出过片 ' + unrenderedAtStart.map((s) => s.idx).join('、') + '，一起出');
      if (staleAtStart.length) summary.push('承接已过期 ' + staleAtStart.map((x) => x.shot.idx).join('、') + '，跟着重出');
  if (staleSettled.length) summary.push(staleSettled.join('；'));
      if (planStaleAtStart.length) summary.push('绑定 / 站位改过 ' + planStaleAtStart.map((s) => s.idx).join('、') + '，重写提示词后重出');
      const targets = [...new Set([...byShot.keys(), ...staleIds])];
      // ① 重写：普通镜重写视频提示词；屏幕插入镜重写画面（必见字在画面里，提示词不用）。
      //    等母版审过的（waiting_master）上次已经重写过，不再重写。
      //    但绑定改过（plan_stale）的照样要重写：不重写出片口就拒（12-12 12-28 等图后换绑，一直卡在等母版）。
      const staleNow = new Set(shots.filter((s) => isPlanStale(s)).map((s) => s.id));
      const toWrite = [...byShot].filter(([sid, ns]) => ns.some((n) => !REVIEW_WAITING.has(n.status)) || staleNow.has(sid));
      //    跟着重出的承接镜（本身没意见）也按现行规则书重写提示词、不带意见：旧稿按旧绑定和旧规则书写的，
      //    绑定可能已经变了（自动绑场景后旧稿还写「不用场景图」，12-12 第13章镜39）。屏幕插入镜不动画面。
      if (rewrite && (toWrite.length || staleIds.length)) {
        const byIdAll = new Map(shots.map((s) => [s.id, s]));
        for (const it of renderOrder(targets, shots)) {
          if (!byShot.has(it.shot.id) && !needsVisual(byIdAll.get(it.shot.id))) toWrite.push([it.shot.id, []]);
        }
      }
      // 点名的镜没挂意见也要重写（屏幕插入镜重写画面）
      if (rewrite) for (const sid of pickedIds) if (liveIds.has(sid) && !toWrite.some(([x]) => x === sid)) toWrite.push([sid, []]);
      // 上线重启前这一轮已经写完的镜（checkpoint.written_ids，续接时带过来）不再重写（12-15 01:25：第1、2章刚写完 16、19 镜就遇上线重启，续上后整章重写，GPU 又空 20 分钟）
      const doneWrite = new Set((writtenIds || []).map(String));
      if (doneWrite.size) for (let k = toWrite.length - 1; k >= 0; k--) if (doneWrite.has(String(toWrite[k][0]))) toWrite.splice(k, 1);
      const unwritten = new Set();
      const writeJobs = [];
      if (rewrite && toWrite.length) {
        const wNotes = toWrite.flatMap(([, ns]) => ns);
        setNotes(projectId, wNotes.map((n) => n.id), { status: 'rewriting' }, 'rewrite');
        report('按现行规则书重写 ' + toWrite.length + ' 镜', '重写');
        const byId = new Map(shots.map((s) => [s.id, s]));
        // 画面层的规则（S-029 不加人不加道具、转镜画面、时间轴）只写提示词修不到：现有画面先过一遍现行画面存稿检查，不过的先重写画面（总导 12-13）
        const visualBad = new Set();
        try {
          const pre = await deps.visualPrecheck(projectId, toWrite.map(([sid]) => byId.get(sid)).filter((s0) => s0 && !needsVisual(s0)));
          for (const [sid, errs] of pre || []) if (errs && errs.length) { visualBad.add(sid); summary.push('第' + (byId.get(sid) || {}).idx + '镜画面先重写：' + errs.join('；').slice(0, 160)); }
        } catch (e) { logger.warn('画面预检失败（按原样只写提示词）：' + e.message); }
        // 先改画面再写提示词：转人物镜的插入镜两步都要（画面改完不再是「插入：」，接着写提示词）
        for (const target of ['visual', 'video_prompt']) {
          const part = toWrite.filter(([sid]) => {
            const s0 = byId.get(sid);
            if (target === 'visual') return needsVisual(s0) || visualBad.has(sid);
            if (!needsVisual(s0)) return true;
            // 画面这一轮改过的镜（转插入、念字超时、屏幕插入），改完不再要改画面就接着写提示词（12-14 29-33：念字超时的镜只改了画面和台词，拿 00:52 的旧提示词出片，多念 3 句旧台词）
            const now = Shots.get(sid);
            return !!now && !needsVisual(now);
          });
          if (!part.length) continue;
          const requirements = ruleOnly ? {} : Object.fromEntries(part.filter(([, ns]) => ns.length).map(([sid, ns]) => [sid, reviewRequirement(ns.map((n) => n.text))]));
          const w = await submitWhenChapterFree(deps, ctx, () => deps.submitPromptWrite({ projectId, chapter: ch, shotIds: part.map(([sid]) => sid), requirements, ...(target === 'visual' ? { target: 'visual' } : {}), ownerJobId: job.id, onProgress: () => {} }), job.id, report);
          const wj = await waitJob(deps, w.job.id, { aborted: ctx.aborted });
          writeJobs.push(w.job.id);
          if (wj.status !== 'done') { setNotes(projectId, wNotes.map((n) => n.id), { status: 'open' }, 'rewrite_failed'); throw new Error('重写没完成：' + (wj.error || wj.status)); }
        }
        // 写稿任务「完成」不等于每镜都写了（规则超预算的写手会跳过）：有意见的镜稿子没变，就不拿旧稿重出（12-12 14-10 旧稿出了两轮同一个毛病）
        // 以写稿任务自己的存档记录为准（写手判断旧稿已改对、原样再存一次也算写了，12-12 12-14）
        const written = new Set();
        for (const wid of writeJobs) { try { for (const x of await deps.rewrittenIds(projectId, wid)) written.add(String(x)); } catch { /* 读不到就按没写 */ } }
        try { const cur = Jobs.get(job.id); Jobs.update(job.id, { checkpoint: { ...(cur.checkpoint || {}), written_ids: [...new Set([...(doneWrite || []), ...written])] } }); } catch { /* 记不上只影响重启后多写一遍 */ }
        for (const [sid, ns] of toWrite) {
          if (!ns.length && !pickedIds.has(sid) && !ruleOnly) continue;
          const now = Shots.get(sid);
          if (now && !written.has(String(sid))) {
            unwritten.add(sid);
            // 没写成的镜不能悄悄丢（12-14 10-11 承接过期镜写手拿不到 brief，只在摘要里一句「没重写成」，整章照样像做完了）：记根因清单，摘要写原因
            let why = ''; try { why = await (deps.refsProblem || (async () => ''))(projectId, now); } catch { why = ''; }
            rootCauseQueue(projectId, now, '写稿没写成，没出片（' + (ns.length ? '有意见' : pickedIds.has(sid) ? '点名' : '承接过期 / 绑定改过') + '）' + (why ? '：' + why : ''), '写稿任务 ' + writeJobs.join('、'));
            if (!ns.length) { summary.push(now.idx + ' 没重写成，未出片' + (why ? '（' + why + '）' : '') + '，已记根因清单'); continue; }
            setNotes(projectId, ns.map((n) => n.id), { status: 'blocked', result: { status: 'blocked', why: '按意见重写没写成，没拿旧稿重出：' + (why || '写稿任务没存这一镜（原因看写稿任务 ' + writeJobs.map((x) => String(x).slice(0, 8)).join('、') + ' 的日志）') } }, 'rewrite_skipped');
            summary.push(now.idx + ' 没重写成，未出片' + (why ? '（' + why + '）' : ''));
          }
        }
      }
      // ② 逐镜出片、验收、选用；承接镜跟着
      const order = renderOrder(targets, Shots.list(projectId).filter((s) => s.chapter === chapter));
      const failed = new Set();
      // 流水线（总导 12-15：GPU 每镜出 2.5 分钟、等验收空 3 分钟）：上一镜出完片进验收，就开始出下一镜；
      // 本镜要读上一镜选中片的（承接 22 帧、钉尾帧、衔接 head）先等上一镜验收落定。同时在途最多 PIPELINE_DEPTH 镜，结果按镜号顺序落账。
      const pend = [];   // { it, ids, p }
      let stopLoop = false;
      const settle = async (rec) => {
        const r = await rec.p;
        const { it, ids } = rec;
        if (r.status === 'cancelled') { stopLoop = true; return; }
        if (r.status === 'unverified') { if (ids.length) setNotes(projectId, ids, { status: 'rendering', result: r }, 'unverified'); await Promise.allSettled(pend.map((x) => x.p)); throw new Error('第' + it.shot.idx + '镜出了片但验收不了（' + r.why + '），停在这里；补验后再点一次'); }
        if (r.status !== 'selected' && r.status !== 'fallback' && !(r.status === 'waiting_master' && isUiInsert(it.shot))) failed.add(it.shot.id);
        const pendingNow = noFallback && r.status === 'qa_fail';
        if (pendingNow) markPending(projectId, it.shot, r, job.id);   // 普通镜等服装状态出图：没出新片，承接它的镜照旧不重出   // 插入镜等母版：承接镜接的是插入镜前一镜，照出
        if (ids.length) setNotes(projectId, ids, { status: r.status === 'selected' ? 'selected' : r.status === 'fallback' ? 'fallback' : r.status === 'waiting_master' ? 'waiting_master' : 'qa_fail', result: { ...r, ...(ruleOnly ? { rule_only: true } : {}), ...(pendingNow ? { pending: '待定' } : {}) } }, r.status);
        if (r.broke_link) summary.push(it.shot.idx + ' 开头承接的第' + r.broke_link + '镜尾帧有毛病，第' + r.broke_link + '镜已是终版：断开承接改硬切，下一轮本镜自己重出');
        if (r.inherited) { const prev = deps.noteInherited(projectId, it.shot, r.inherited); summary.push(it.shot.idx + ' 的毛病在开头承接的上一镜尾帧里' + (prev ? '，已给第' + prev.idx + '镜记意见，下一轮先修它' : '')); }
        summary.push(it.shot.idx + (r.status === 'fallback' ? ' 两轮没过，IC 选了问题最轻的一条（标红）' : r.status === 'selected' ? ' 选用' + (r.warn && r.warn.length ? '（提醒 ' + r.warn.length + ' 项）' : '') : r.status === 'waiting_master' ? ' 等母版审过' : (pendingNow ? ' 待定（重出仍没过，不兜底）' : ' 没过') + (r.why ? '（' + String(r.why).replace(/\s+/g, ' ').slice(0, 60) + (r.cand ? '；验收文件 frames/qa/' + String(r.cand).slice(0, 8) + '…' : '') + '）' : '')));
      };
      const drainOne = async () => { const rec = pend.shift(); if (rec) await settle(rec); };
      // 等到某镜（及排在它前面的）都落定
      const drainUntil = async (shotId) => { while (pend.some((x) => x.it.shot.id === shotId)) await drainOne(); };
      for (const it of order) {
        if (ctx.aborted() || stopLoop) break;
        // 本镜依赖的上一镜还在途：先等它落定（failed 才准）
        if (it.after) await drainUntil(it.after);
        const dep = (deps.prevDependency || prevDependency)(projectId, Shots.get(it.shot.id) || it.shot);
        if (dep.wait) { if (dep.prev_id) await drainUntil(dep.prev_id); else while (pend.length) await drainOne(); }
        if (stopLoop) break;
        const ids = (byShot.get(it.shot.id) || []).map((n) => n.id);
        if (unwritten.has(it.shot.id)) { failed.add(it.shot.id); continue; }
        // 上一镜没过：它的旧选用片还在，尾帧没变。本身没意见的承接镜不用重出；有意见的照常出，接旧片尾帧（12-12 第10章一镜没过卡住后面九镜）
        if (it.after && failed.has(it.after) && !ids.length) { failed.add(it.shot.id); summary.push(it.shot.idx + ' 不用重出（上一镜没过，仍接旧片）'); continue; }
        // 上一镜还要重做（本轮没过、还有开着的意见，或停在等图、等母版）：这一镜先不出，挂「等上一镜」，等上一镜出了新片再出
        // （12-12 5-24 接 5-23 旧尾帧出片，开头的毛病全是旧尾帧带来的，白出一镜）。上一镜已是终版、不会再重做的，才接旧片照出。
        if (it.after && failed.has(it.after)) {
          const prev = Shots.get(it.after) || {};
          if (prevWillRedo(projectId, prev)) {
            failed.add(it.shot.id);
            setNotes(projectId, ids, { status: 'waiting_prev', result: { status: 'waiting_prev', prev_id: prev.id, prev_idx: prev.idx, prev_video: prev.video_path || '', why: '等上一镜（第' + prev.idx + '镜）重做出新片后再出' } }, 'waiting_prev');
            summary.push(it.shot.idx + ' 等上一镜（第' + prev.idx + '镜）');
            continue;
          }
        }
        if (ids.length) setNotes(projectId, ids, { status: 'rendering' }, 'render');
        // 上一轮已经没过（意见停在 qa_fail）、这一轮又没过：IC 按验收选最轻的一条（第二轮）
        // 出完片（进验收）就放下一镜；在途满了先落定最早那镜
        let rendered; const renderedP = new Promise((res) => { rendered = res; });
        const p = renderOne(ctx, deps, Shots.get(it.shot.id), (x) => report(x, '出片'), { allowFallback: () => !noFallback && canFallback(it.shot.id), onRendered: () => rendered() });
        pend.push({ it, ids, p });
        await Promise.race([renderedP, p.catch(() => {})]);
        while (pend.length >= PIPELINE_DEPTH) await drainOne();
      }
      while (pend.length) await drainOne();
      // ③ 导出
      // 挂在已作废镜上的意见不算「有镜没过」：镜已经不在成片里，先标 stale_shot（12-15 第26章：12-13 作废的旧镜留着一条 qa_fail，整章一直不导出）
      const liveNow = new Set(Shots.list(projectId).filter((s) => s.chapter === chapter && s.status !== 'obsolete').map((s) => s.id));
      const leftAll = loadReviewNotes(projectId).filter((n) => n.chapter === chapter && REVIEW_OPEN.has(n.status) && n.status !== 'open');
      const goneLeft = leftAll.filter((n) => !liveNow.has(n.shot_id));
      if (goneLeft.length) setNotes(projectId, goneLeft.map((n) => n.id), { status: 'stale_shot' }, 'shot_obsolete');
      const left = leftAll.filter((n) => liveNow.has(n.shot_id));
      // 没挂意见、但还在等图 / 等母版、或还没出过片的镜（拆镜新镜、换绑后等图）：整章不完整，不导出覆盖交付（总导 12-12 第15章）
      const unfinished = exportAfter ? unfinishedShots(Shots.list(projectId).filter((s) => s.chapter === chapter)) : [];
      if (exportAfter && unfinished.length) summary.push('第' + unfinished.map((s) => s.idx).join('、') + '镜还在等图或没出过片，不导出');
      if (exportAfter && !ctx.aborted() && !left.length && !failed.size && !unfinished.length) {
        // 导出前自己核（12-14 B）：全屏插入清零、转过的镜选了新片、本章承接没过期、本章没有别的任务在跑（等最多 30 分钟，还在跑就记「等某任务」，它收尾时再核）
        const rd = await deps.readyToExport(projectId, chapter, job.id, { aborted: ctx.aborted, report });
        if (rd.action === 'blocked') summary.push('不导出：' + rd.text);
        else if (rd.action === 'wait') { deps.addExportWait({ projectId, chapter, waitJob: rd.job.id, from: job.id }); summary.push('本章还有任务在跑（' + rd.job.type + ' ' + rd.job.id.slice(0, 8) + '），等它收尾再核一次导出'); }
        else {
          report('本章意见都已解决，导出覆盖交付', '导出');
          const er = await deps.exportChapter(projectId, chapter);
          summary.push(exportResultText(er));
        }
      } else if (exportAfter && (left.length || failed.size)) summary.push('有镜没过，不导出');
      const cancelled = ctx.aborted();
      // 有镜没写成不能算「完成」悄悄过去（总导 12-16 第3章第28镜）：任务记下没写成的镜，批量重出那边条目标「没写成」
      const unw = [...unwritten].map((sid) => (Shots.get(sid) || {}).idx).filter((x) => x != null);
      if (unw.length) { try { const cur = Jobs.get(job.id); Jobs.update(job.id, { checkpoint: { ...(cur.checkpoint || {}), unwritten_idxs: unw } }); } catch { /* 记不上只影响批量那边的标记 */ } }
      Jobs.update(job.id, { status: cancelled ? 'cancelled' : 'done', phase: cancelled ? '已取消' : (unw.length ? '完成（第' + unw.join('、') + '镜没写成）' : '完成'), detail: summary.join('；').slice(0, 2000), finishedAt: Date.now() });
    } catch (e) {
      logger.warn('按审片意见重出失败', { projectId, chapter, error: e.message });
      Jobs.update(job.id, { status: 'failed', phase: '失败', error: String(e.message || e).slice(0, 1000), detail: summary.join('；').slice(0, 1500), finishedAt: Date.now() });
    } finally { running.delete(key); }
  })();
  return { job: Jobs.get(job.id), notes: all.length };
}
