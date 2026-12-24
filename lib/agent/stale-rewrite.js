// 绑定、站位、机位改过（plan_stale）或 sub_shots 时间窗越界的镜：出片口会拒。所有出片入口统一先自动重写再出，
// 不再直接失败（总导 12-12：12-28 直接起重出第五次撞「绑定改过」；12-24：720p 整章重出撞旧镜 sub_shots 越界）。
import { Jobs, Shots, logger } from '../core/index.js';
import { stalePromptFields } from '../core/shot-provenance.js';
import { validateSubShots } from '../core/prompts.js';

/** 该分镜的 sub_shots 是否时间窗越界/起止无效（返回校验错误文案或 null）。 */
export function subShotTimeError(s) {
  if (!s || s.mode === 'ui_insert' || !s.sub_shots) return null;
  try { return validateSubShots(s.duration, s.sub_shots) || null; } catch { return null; }
}

/** 生成给 target='visual' 重写任务收敛 sub_shots 时间窗的明确修改要求。 */
export function subShotFixRequirement(shot, err = subShotTimeError(shot)) {
  if (!err) return '';
  const dur = Number((shot && shot.duration) || 0);
  return ('本镜 sub_shots 时间窗校验未通过：' + err + '。'
    + (dur > 0 ? '总时长（' + dur + ' 秒）锁定不可改，请只把 sub_shots 每段起止秒数收敛调整进 0–' + dur + ' 秒' : '请修正 sub_shots 每段起止秒数使其合法且不超过总时长')
    + '（保持原画面内容与台词语义不变）。').slice(0, 4000);
}

// 提示词比分镜旧（PROMPT_STALE，12-14 29-33）及 sub_shots 时间窗越界（12-24）也走这条：挡下来的镜先自动重写再出，不卡死等人
export function isPlanStale(s, { staleFields = stalePromptFields } = {}) {
  let st = null; try { st = s && s.plan_stale ? JSON.parse(s.plan_stale) : null; } catch { st = null; }
  if (st && st.at) return true;
  if (subShotTimeError(s)) return true;
  try { return !!s && staleFields(s).length > 0; } catch { return false; }
}
export const isPlanStaleError = (e) => !!e && (
  e.code === 'PLAN_STALE'
  || e.code === 'PROMPT_STALE'
  || e.code === 'SUBSHOT_TIME_INVALID'
  || /改过，提示词和首尾帧要按新的重出|提示词过期，先按现行分镜重写提示词|子分镜提示词的时间.*超过了总时长|子分镜提示词的时间.*起止无效/.test(String(e.message || ''))
);

const TERMINAL = new Set(['done', 'failed', 'cancelled', 'error']);
/** 起本章这几镜的重写任务并等它结束；若含 sub_shots 越界先跑 target='visual' 收敛 sub_shots，再写 video_prompt；重写后仍过期的返回它们。deps 可注入（测试）。 */
export async function rewriteStaleShots(projectId, chapter, shotIds, { ownerJobId = '', report = () => {}, aborted = () => false, why = '绑定 / 站位改过', deps = {} } = {}) {
  const ids = [...new Set((shotIds || []).filter(Boolean))];
  if (!ids.length) return { rewritten: [], still: [] };
  const submit = deps.submit || (async (a) => (await import('./prompt-write.js')).submitPromptWriteJob(a));
  const getJob = deps.getJob || ((id) => Jobs.get(id));
  const getShot = deps.getShot || ((id) => Shots.get(id));
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const mark = deps.markWait || (async (on) => { try { (await import('./job-runner.js')).markChapterWait(ownerJobId, on); } catch { /* 测试环境 */ } });
  const submitAndWait = async (payload, waitMsg) => {
    const giveUp = Date.now() + 40 * 60000;
    let r;
    try {
      for (;;) {
        try { r = await submit(payload); break; }
        catch (e) {
          if (!e || e.code !== 'CHAPTER_BUSY' || aborted() || Date.now() > giveUp) throw e;
          await mark(true);
          report(waitMsg);
          await sleep(deps.busyPollMs || 30000);
        }
      }
    } finally { await mark(false); }
    const jid = (r && r.job && r.job.id) || (r && r.id) || '';
    if (jid) {
      const until = Date.now() + 40 * 60000;
      for (;;) {
        const j = getJob(jid);
        if (!j || TERMINAL.has(j.status)) { if (j && j.status !== 'done') logger.warn('重写提示词任务没成：' + jid + ' ' + (j.error || j.status)); break; }
        if (aborted() || Date.now() > until) break;
        await sleep(deps.pollMs || 5000);
      }
    }
    return jid;
  };

  // Phase 1：若有镜的 sub_shots 时间窗越界，先走 target='visual' 把 sub_shots 收敛进 duration 内（save_shot_visual 硬检 validateSubShots）
  const badSubEntries = ids.map((id) => {
    const sh = getShot(id);
    const err = subShotTimeError(sh);
    return err ? { id, shot: sh, err } : null;
  }).filter(Boolean);
  let visualJob = '';
  if (badSubEntries.length) {
    const badIds = badSubEntries.map((x) => x.id);
    const subReqs = Object.fromEntries(badSubEntries.map((x) => [x.id, subShotFixRequirement(x.shot, x.err)]));
    const label = '第' + badIds.map((id) => (getShot(id) || {}).idx).join('、') + '镜 sub_shots 时间越界';
    report(label + '：先收敛 sub_shots 再写提示词');
    visualJob = await submitAndWait(
      { projectId, chapter: { title: chapter }, shotIds: badIds, target: 'visual', ownerJobId, requirements: subReqs },
      label + '：本章有任务在跑，等它结束再收敛 sub_shots',
    );
  }

  // Phase 2：重写 video_prompt（跳过 Phase 1 仍未收敛成功的越界镜，避免空写旧 sub_shots 浪费令牌）
  const promptIds = badSubEntries.length ? ids.filter((id) => !subShotTimeError(getShot(id))) : ids;
  let jid = '';
  if (promptIds.length && !aborted()) {
    // 本镜还挂着没出完的审片意见（打开的、正在重写／出片的）：重写时照样带上（总导 12-16 第4章第34镜）
    const requirements = deps.requirements !== undefined ? deps.requirements : await liveNoteRequirements(projectId, promptIds, deps);
    const promptReqs = {};
    if (requirements && typeof requirements === 'object') {
      const keep = new Set(promptIds);
      for (const [k, v] of Object.entries(requirements)) if (keep.has(k)) promptReqs[k] = v;
    }
    const label = '第' + promptIds.map((id) => (getShot(id) || {}).idx).join('、') + '镜' + why;
    report(label + '：先写提示词再出片');
    jid = await submitAndWait(
      { projectId, chapter: { title: chapter }, shotIds: promptIds, ownerJobId, ...(Object.keys(promptReqs).length ? { requirements: promptReqs } : {}) },
      label + '：本章有任务在跑，等它结束再写提示词',
    );
  }
  const still = ids.filter((id) => isPlanStale(getShot(id)));
  return { rewritten: ids.filter((id) => !still.includes(id)), still, job: jid || visualJob, ...(visualJob ? { visualJob } : {}) };
}

const LIVE_NOTE = new Set(['open', 'qa_fail', 'blocked', 'waiting_master', 'waiting_prev', 'rewriting', 'rendering']);
/** 这几镜还没出完的审片意见 → { 镜 id: 写稿要求 }；没有的镜不给。deps.loadNotes / deps.formatReq 测试注入。 */
export async function liveNoteRequirements(projectId, ids, deps = {}) {
  let notes = [];
  try { notes = deps.loadNotes ? deps.loadNotes(projectId) : (await import('../core/review-notes.js')).loadReviewNotes(projectId); } catch { notes = []; }
  const out = {}; let fmt = deps.formatReq || null;
  for (const id of ids) {
    const texts = (notes || []).filter((n) => n && String(n.shot_id) === String(id) && LIVE_NOTE.has(n.status) && String(n.text || '').trim()).map((n) => String(n.text).trim());
    if (!texts.length) continue;
    if (!fmt) fmt = (await import('./review-fix.js')).reviewRequirement;
    out[id] = fmt(texts).slice(0, 4000);
  }
  return out;
}
