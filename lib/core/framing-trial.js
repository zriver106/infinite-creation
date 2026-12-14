// 一镜一机位的两种改法验证（总导 12-13，14 镜实测站位 11/14 不过，其中 5 镜是块内切点偏、景别不对）。
// 两种做法写成规则、挂开关，让 IC 用不带意见的重写自己按规则重新拆分镜、写提示词、出片，验的是规则本身：
//   A：一个生成段只用一个机位。机位一变就拆成两镜分别生成（拆镜走 IC 现有的按刻拆镜）。
//   B：一镜之内只用一个机位，只许同一机位的推、拉、摇、跟；原来要换机位的地方改成运镜带过去。
// 开关：项目 context.framing_trial = { <shot_id>: 'A' | 'B' }（只对试验镜生效，不影响别的镜）；
// 以后定稿后可设 config.json framing.mode = 'A' | 'B' 全局生效。
import fs from 'node:fs';
import path from 'node:path';
import { Projects, Shots, Jobs, projectDir, loadConfig } from './index.js';
import { tx } from './db.js';
import { momentsOfShot, splitShotManually, camKey, sameCamAsPrev } from './shot-split.js';
import { shiftBlockingForInsert } from './blocking.js';

export const TRIAL_KEY = 'framing_trial';
export const FRAMING_RULES = Object.freeze({
  A: {
    zh: '【规则 A：一镜一机位】这一镜只用一个机位：景别、机位朝向从头到尾不变，镜内不写「直接切」「视线切」，只许这个机位上的小幅推拉。',
    en: 'Framing rule A (one camera per clip): this clip is one continuous take from one camera position and one shot size from 0s to the end. No cuts, no "[Shot 2]", no change of angle; only a slight push-in or pull-back on this same camera.',
  },
  B: {
    zh: '【规则 B：一镜一机位，换景别靠运镜】这一镜只用一个机位，镜内不写「直接切」「视线切」。原来要切到别人、换景别的地方，改成同一机位的推、拉、摇、跟带过去（例：三人中景慢推到某人近景；从说话人摇到听的人），每段写清运镜从哪到哪、几秒到位。台词、时长、在场的人不变。',
    en: 'Framing rule B (one camera, moves instead of cuts): this clip is one continuous take from one camera position. No hard cuts and no "[Shot 2]"; every change of subject or shot size is a camera move on this same camera (push-in, pull-back, pan, follow), with where the move starts, where it ends and the seconds it takes.',
  },
});

export function trialMap(projectId) { return ((Projects.get(projectId) || {}).context || {})[TRIAL_KEY] || {}; }
/** 这一镜要守的机位规则：试验名单优先，其次 config.framing.mode；没有返回 '' */
export function framingModeOf(projectId, shotId, cfg) {
  const m = trialMap(projectId)[shotId];
  if (m === 'A' || m === 'B') return m;
  let c = cfg; try { c = c || loadConfig(); } catch { c = {}; }
  const g = c && c.framing && c.framing.mode;
  return g === 'A' || g === 'B' ? g : '';
}
export function setTrial(projectId, ids, mode) {
  const cur = { ...trialMap(projectId) };
  for (const id of ids) { if (mode) cur[id] = mode; else delete cur[id]; }
  Projects.setContextKey(projectId, TRIAL_KEY, cur);
  return cur;
}

export const MIN_SPLIT_SEC = 3;
/** 相邻两刻机位不同的交界（秒，取第一个）；没有返回 null */
export function firstCameraChange(shot) {
  const ms = momentsOfShot(shot);
  if (!ms) return null;
  let t = 0;
  for (let k = 1; k < ms.length; k++) {
    t += ms[k - 1].seconds;
    if (camKey(ms[k].camera) && camKey(ms[k].camera) !== camKey(ms[k - 1].camera)) return t;
  }
  return null;
}

/** 所有机位变化的交界（秒） */
export function cameraChanges(shot) {
  const ms = momentsOfShot(shot);
  if (!ms) return [];
  const out = []; let t = 0;
  let cur = camKey(ms[0].camera);
  for (let k = 1; k < ms.length; k++) {
    t += ms[k - 1].seconds;
    if (sameCamAsPrev(ms[k].camera) || !camKey(ms[k].camera)) continue;
    if (camKey(ms[k].camera) !== cur) out.push(t);
    cur = camKey(ms[k].camera);
  }
  return out;
}
/** 拆点：第一个两边都不短于 3 秒的机位交界（总导 12-13：短于 3 秒的并进相邻同机位或改镜内推拉，压出片次数）；没有返回 null */
export function splitPointOf(shot, min = MIN_SPLIT_SEC) {
  const dur = (momentsOfShot(shot) || []).reduce((a, m) => a + m.seconds, 0);
  return cameraChanges(shot).find((t) => t >= min && dur - t >= min) ?? null;
}
/** 拆完的一镜按哪条规则写：只剩一个机位 → A；还有机位变化（短于 3 秒没拆开的）→ B，镜内用运镜带过去 */
export function modeAfterSplit(shot) { return cameraChanges(shot).length ? 'B' : 'A'; }

/** 规则 A：按机位变化把一镜拆开，每镜不短于 3 秒（走 IC 的按刻拆镜，原镜作废可恢复）。返回拆出来的镜 id（不拆返回原 id）。 */
export function splitAtCameraChanges(projectId, shotId, { nameOf = () => '', maxSplits = 6 } = {}) {
  const out = []; let cur = Shots.get(shotId); let n = 0;
  if (!cur) throw Object.assign(new Error('分镜不存在'), { code: 'NOT_FOUND' });
  for (;;) {
    const at = splitPointOf(cur);
    if (at == null || n >= maxSplits) { out.push(cur.id); break; }
    const r = tx(() => splitShotManually(projectId, cur.id, { at, nameOf }));
    try { shiftBlockingForInsert(projectId, cur.chapter, Number(r.first.idx) + 1, { why: '规则 A 一镜一机位：第' + r.first.idx + '镜按机位拆开' }); } catch { /* 站位表顺延失败不挡拆镜，出片前会提示复核 */ }
    out.push(r.first.id); cur = Shots.get(r.second.id); n += 1;
  }
  return out;
}

const TERMINAL = new Set(['done', 'failed', 'cancelled', 'error']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function trialLog(projectId, rec) {
  try { fs.appendFileSync(path.join(projectDir(projectId), 'framing_trial.jsonl'), JSON.stringify({ at: Date.now(), ...rec }) + '\n'); } catch { /* 记录失败不挡 */ }
}
async function waitJob(id, { pollMs = 5000, maxMs = 60 * 60000 } = {}) {
  const until = Date.now() + maxMs;
  for (;;) { const j = Jobs.get(id); if (!j || TERMINAL.has(j.status)) return j; if (Date.now() > until) return j; await sleep(pollMs); }
}
async function submitWhenFree(submit, { pollMs = 30000, maxMs = 60 * 60000 } = {}) {
  const until = Date.now() + maxMs;
  for (;;) {
    try { return await submit(); } catch (e) { if (!e || e.code !== 'CHAPTER_BUSY' || Date.now() > until) throw e; await sleep(pollMs); }
  }
}

/**
 * 跑一组试验：A 先按机位拆镜；B 先按规则重写分镜（visual/sub_shots/camera）。然后不带意见写提示词、出片（追加候选、不选用）。
 * deps 可注入（测试）。返回 { mode, shots }，出片任务在后台跑，过程记 framing_trial.jsonl。
 */
export async function runFramingTrial(projectId, { mode, shotIds, nameOf = () => '', deps = {} } = {}) {
  if (mode !== 'A' && mode !== 'B') throw Object.assign(new Error('mode 只能是 A 或 B'), { code: 'BAD_MODE' });
  const submitWrite = deps.submitWrite || (async (a) => (await import('../agent/prompt-write.js')).submitPromptWriteJob(a));
  const startRender = deps.startRender || (async (a) => (await import('../agent/job-runner.js')).startRegenerateJob(a));
  const wait = deps.waitJob || waitJob;
  const byCh = new Map();
  for (const id of shotIds) {
    const s = Shots.get(id); if (!s) continue;
    let ids = [id];
    if (mode === 'A') ids = splitAtCameraChanges(projectId, id, { nameOf });
    if (mode === 'A') { for (const k of ['A', 'B']) { const g = ids.filter((x) => modeAfterSplit(Shots.get(x) || {}) === k); if (g.length) setTrial(projectId, g, k); } }
    else setTrial(projectId, ids, mode);
    trialLog(projectId, { mode, step: mode === 'A' ? 'split' : 'mark', from: id, idx: s.idx, chapter: s.chapter, shots: ids });
    if (!byCh.has(s.chapter)) byCh.set(s.chapter, []);
    byCh.get(s.chapter).push(...ids);
  }
  const run = async () => {
    for (const [chapter, ids] of byCh) {
      try {
        const bIds = mode === 'B' ? ids : ids.filter((x) => trialMap(projectId)[x] === 'B');
        if (bIds.length) {
          const v = await submitWhenFree(() => submitWrite({ projectId, chapter: { title: chapter }, shotIds: bIds, target: 'visual' }));
          const vj = await wait((v.job && v.job.id) || v.id);
          trialLog(projectId, { mode, step: 'visual', chapter, job: vj && vj.id, status: vj && vj.status });
        }
        const w = await submitWhenFree(() => submitWrite({ projectId, chapter: { title: chapter }, shotIds: ids }));
        const wj = await wait((w.job && w.job.id) || w.id);
        trialLog(projectId, { mode, step: 'prompt', chapter, job: wj && wj.id, status: wj && wj.status });
        for (const id of ids) {
          const j = await startRender({ projectId, shotId: id, render: true, append: true, onProgress: () => {} });
          trialLog(projectId, { mode, step: 'render', chapter, shot: id, job: j && j.id });
        }
      } catch (e) { trialLog(projectId, { mode, step: 'error', chapter, error: String((e && e.message) || e).slice(0, 300) }); }
    }
  };
  const p = run();
  if (deps.await) await p;
  return { mode, chapters: [...byCh].map(([chapter, ids]) => ({ chapter, shots: ids })) };
}
