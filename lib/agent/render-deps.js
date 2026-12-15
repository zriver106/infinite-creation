// 重出流水线的依赖判断（总导 12-15：上一条候选在跑验收时 GPU 就出下一镜；接力镜除外）。
// 本镜出片时要读上一镜「当前选中片」的，就得等上一镜验收、选定之后再出：
//   ① 承接上一镜末 22 帧（lead-in，写分镜标的连续＋无缝）；② 自动把上一镜尾帧钉成本镜首帧（同场连续、机位相近）；
//   ③ 分镜已设首帧来源为上一镜（prev_shot）；④ 衔接状态标了 head（接上一镜）。其余镜不读上一镜的片，可以先出。
import { Shots } from '../core/index.js';
import { linkOf } from '../core/cut-type.js';
import { prevShotOf } from '../core/first-frame.js';
import { leadInContext } from './lead-in-ctx.js';
import { chainDecision } from './continuity.js';
import { mvSceneOfShot } from '../core/scene-mv.js';

/** 本镜出片要不要等上一镜的结果。返回 { wait:boolean, prev_id, why }。判断不了按要等（保守）。 */
export function prevDependency(projectId, shot, deps = {}) {
  try {
    const shots = deps.shots || Shots.list(projectId);
    const prev = prevShotOf(shot, shots);
    if (!prev) return { wait: false, prev_id: '', why: '本章第一镜' };
    if (String(shot.first_frame_source || '') === 'prev_shot') return { wait: true, prev_id: prev.id, why: '首帧来源是上一镜' };
    const lk = linkOf(shot);
    if (lk && lk.state === 'head') return { wait: true, prev_id: prev.id, why: '衔接状态接上一镜' };
    const lc = (deps.leadInContext || leadInContext)(projectId, shot);
    if (lc && lc.decision && lc.decision.on) return { wait: true, prev_id: (lc.prev && lc.prev.id) || prev.id, why: '承接上一镜 22 帧' };
    const isMv = deps.mvSceneOfShot ? deps.mvSceneOfShot(projectId, shot) : mvSceneOfShot(projectId, shot);
    if (isMv) {
      const d = (deps.chainDecision || chainDecision)(shot, prev, { selected: true });
      if (d && d.on) return { wait: true, prev_id: prev.id, why: '自动钉上一镜尾帧（' + d.why + '）' };
    }
    return { wait: false, prev_id: prev.id, why: '不读上一镜的片' };
  } catch (e) {
    return { wait: true, prev_id: '', why: '判断出错，按要等：' + e.message };
  }
}
