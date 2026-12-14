// 绑定、站位、机位改过（plan_stale）的镜：出片口会拒（「重写提示词后才能出片」）。所有出片入口统一先重写再出，
// 不再直接失败（总导 12-12：12-28 直接起重出第五次撞「绑定改过」；按意见重出、等图续出已经这么做，单镜重出、整章出片补上）。
import { Jobs, Shots, logger } from '../core/index.js';
import { stalePromptFields } from '../core/shot-provenance.js';

// 提示词比分镜旧（PROMPT_STALE，12-14 29-33）也走这条：挡下来的镜先自动重写提示词再出，不卡死等人（总导 12-14）
export function isPlanStale(s, { staleFields = stalePromptFields } = {}) {
  let st = null; try { st = s && s.plan_stale ? JSON.parse(s.plan_stale) : null; } catch { st = null; }
  if (st && st.at) return true;
  try { return !!s && staleFields(s).length > 0; } catch { return false; }
}
export const isPlanStaleError = (e) => !!e && (e.code === 'PLAN_STALE' || e.code === 'PROMPT_STALE' || /改过，提示词和首尾帧要按新的重出|提示词过期，先按现行分镜重写提示词/.test(String(e.message || '')));

const TERMINAL = new Set(['done', 'failed', 'cancelled', 'error']);
/** 起本章这几镜的提示词重写任务并等它结束；重写后还是过期的返回它们。deps 可注入（测试）。 */
export async function rewriteStaleShots(projectId, chapter, shotIds, { ownerJobId = '', report = () => {}, aborted = () => false, why = '绑定 / 站位改过', deps = {} } = {}) {
  const ids = [...new Set((shotIds || []).filter(Boolean))];
  if (!ids.length) return { rewritten: [], still: [] };
  const submit = deps.submit || (async (a) => (await import('./prompt-write.js')).submitPromptWriteJob(a));
  const getJob = deps.getJob || ((id) => Jobs.get(id));
  const getShot = deps.getShot || ((id) => Shots.get(id));
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  report('第' + ids.map((id) => (getShot(id) || {}).idx).join('、') + '镜' + why + '：先写提示词再出片');
  // 本章有别的任务（导出、别的重写）在跑：等它让出来再重写，不直接判失败（12-13 第22章第4镜）
  const giveUp = Date.now() + 40 * 60000;
  let r;
  const mark = deps.markWait || (async (on) => { try { (await import('./job-runner.js')).markChapterWait(ownerJobId, on); } catch { /* 测试环境 */ } });
  try {
  for (;;) {
    try { r = await submit({ projectId, chapter: { title: chapter }, shotIds: ids, ownerJobId }); break; }
    catch (e) {
      if (!e || e.code !== 'CHAPTER_BUSY' || aborted() || Date.now() > giveUp) throw e;
      await mark(true);
      report('第' + ids.map((id) => (getShot(id) || {}).idx).join('、') + '镜' + why + '：本章有任务在跑，等它结束再写提示词');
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
  const still = ids.filter((id) => isPlanStale(getShot(id)));
  return { rewritten: ids.filter((id) => !still.includes(id)), still, job: jid };
}
