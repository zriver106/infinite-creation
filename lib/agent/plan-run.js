// 提示词任务按场做（需求「分镜并进提示词」，总导 12-06 批）：一场一场 plan_scene 落库、逐段写提示词。
// 状态记在 <项目>/plan_runs/<jobId>.json（plan_scene 在 MCP 子进程里跑，收尾在父进程的任务里做）：
//   第一次 plan_scene：本章现有分镜整体镜号 +10000 挪到后面（不作废，记下来），新段从 1 起排；
//   第 k 场：作废本任务里第 k 场及之后已写的段（重规划要按顺序重做后面的场），镜号接在前面各场之后；
//   收尾：剧本里每一场都规划过 → 作废挪开的旧镜；没写完 → 作废本任务的新段，旧镜挪回原号（不留半章）。
import fs from 'node:fs';
import path from 'node:path';
import { Shots, Chapters } from '../core/index.js';
import { projectDir } from '../core/config.js';

export const PLAN_SHIFT = 10000;

function fileOf(projectId, jobId) { return path.join(projectDir(projectId), 'plan_runs', String(jobId) + '.json'); }
export function loadPlanRun(projectId, jobId) {
  try { return JSON.parse(fs.readFileSync(fileOf(projectId, jobId), 'utf8')); } catch { return null; }
}
function savePlanRun(projectId, jobId, run) {
  const f = fileOf(projectId, jobId);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(run, null, 1));
}

/** 剧本里的场号（【第N场…】按出现顺序）。 */
export function scriptSceneNos(script) {
  return [...String(script || '').matchAll(/【\s*第\s*(\d+)\s*场/g)].map((m) => Number(m[1])).filter((n, i, a) => a.indexOf(n) === i);
}

/** plan_scene 写库前：准备好这一场的镜号起点。返回 { idxBase, run }。 */
export function beginScene(projectId, jobId, chapter, sceneNo) {
  let run = loadPlanRun(projectId, jobId);
  if (!run) {
    // 第一次：本章现有分镜挪到镜号 10000 之后，记下来（收尾时作废或挪回）
    const old = Shots.list(projectId).filter((s) => s.chapter === chapter);
    for (const s of old) Shots.update(s.id, { idx: Number(s.idx) + PLAN_SHIFT });
    run = { chapter, oldIds: old.map((s) => s.id), scenes: {} };
  }
  // 重规划第 k 场：本任务里第 k 场及之后写过的段一律作废，后面的场要重做
  for (const [k, ids] of Object.entries(run.scenes)) {
    if (Number(k) >= Number(sceneNo)) {
      for (const id of ids) { try { Shots.retire(id, { reason: '同一任务里重新规划第' + sceneNo + '场' }); } catch { /* 生成中的不动 */ } }
      delete run.scenes[k];
    }
  }
  const idxBase = Object.values(run.scenes).reduce((n, ids) => n + ids.length, 0);
  savePlanRun(projectId, jobId, run);
  return { idxBase, run };
}

/** plan_scene 写库后：记下这一场的新段。 */
export function endScene(projectId, jobId, sceneNo, ids) {
  const run = loadPlanRun(projectId, jobId) || { scenes: {}, oldIds: [] };
  run.scenes[String(sceneNo)] = ids;
  savePlanRun(projectId, jobId, run);
}

/** 任务收尾：剧本每一场都规划过 → 作废旧镜；没写完 → 作废新段、旧镜挪回。返回 { complete, planned, missing, retired, restored }。 */
export function finishPlanRun(projectId, jobId) {
  const run = loadPlanRun(projectId, jobId);
  if (!run) return null;
  const ch = Chapters.list(projectId).find((c) => c.title === run.chapter);
  const want = scriptSceneNos(ch && ch.script);
  const planned = Object.keys(run.scenes).map(Number);
  const missing = want.filter((n) => !planned.includes(n));
  const complete = want.length > 0 && !missing.length;
  let retired = 0; let restored = 0;
  if (complete) {
    for (const id of run.oldIds || []) { try { if (Shots.retire(id, { reason: '提示词任务按剧本重新拆段，旧镜作废（任务 ' + String(jobId).slice(0, 8) + '）' })) retired++; } catch { /* 生成中的留着 */ } }
  } else {
    for (const ids of Object.values(run.scenes)) for (const id of ids) { try { Shots.retire(id, { reason: '提示词任务没写完，新段作废、旧镜挪回' }); } catch { /* 生成中的留着 */ } }
    for (const id of run.oldIds || []) { const s = Shots.get(id); if (s && Number(s.idx) > PLAN_SHIFT) { Shots.update(id, { idx: Number(s.idx) - PLAN_SHIFT }); restored++; } }
  }
  savePlanRun(projectId, jobId, { ...run, finished: Date.now(), complete, missing });
  return { complete, planned, missing, retired, restored };
}
