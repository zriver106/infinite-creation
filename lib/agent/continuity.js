// 同场连续镜承接（总导 11-28 ④）：同一场、不是硬切、两镜机位相近，就用上一镜选中片的尾帧当本镜首帧（first_frame_source='prev_shot'）。
// 场次优先取机位的站位表记录（含所属章、有效镜号区间），旧数据兼容 scene_name 的「第N场」；不同母本不接。
// 本镜或上一镜写了换场 / 跳时 / 闪回 / 硬切就不接。
// 机位相近：本镜首机位和上一镜尾机位（没有就首机位）相距 ≤ 2 米、朝向差 ≤ 45°——差得远时首帧会把上一镜的角度硬塞进本镜。
// 只对走多视角流程的镜（本镜地点有过审总图）自动接；分镜手动设过首帧来源的不动。关闭：config.generation.chainFirstFrameAuto = false。
import { Shots, ShotVideos } from '../core/index.js';
import { rigOf } from '../core/camera-rig.js';
import { mvSceneOfShot } from '../core/scene-mv.js';
import { chainFirstFrameFromPrev, prevShotOf } from '../core/first-frame.js';

const BREAK_RE = /换场|转场|切场|跳时|跳切|硬切|次日|翌日|第二天|几天后|数日后|几个月后|多年后|同一时间|与此同时|另一边|闪回|回忆|梦境|梦里|黑场|淡出|淡入/;
const sceneNo = (s) => { const m = String((s && s.scene_name) || '').match(/第\s*(\d+)\s*场/); return m ? Number(m[1]) : null; };
const textOf = (s) => [s.camera, s.visual, typeof s.sub_shots === 'string' ? s.sub_shots : JSON.stringify(s.sub_shots || '')].join('\n');

const sceneKey = (value) => {
  const text = String(value ?? '').trim();
  const m = text.match(/^(?:第\s*)?(\d+)(?:\s*场)?$/);
  return m ? String(Number(m[1])) : text;
};

// 有站位表记录却已跨章或不在有效镜号内，不能退回旧名称把它当成同场。
function blockingScene(shot, rig) {
  const b = rig.blocking;
  if (b == null) return { present: false };
  const range = b.shots;
  const idx = Number(shot.idx);
  const scene = sceneKey(b.scene);
  const valid = !!scene && b.chapter === shot.chapter && Array.isArray(range)
    && range.length === 2 && range.every(Number.isInteger) && Number.isInteger(idx)
    && range[0] <= idx && idx <= range[1];
  return { present: true, valid, scene };
}

function sameScene(shot, prev, rig, prevRig) {
  const a = blockingScene(shot, rig); const b = blockingScene(prev, prevRig);
  if ((a.present && !a.valid) || (b.present && !b.valid)) return false;
  if (a.present && b.present) return a.scene === b.scene;
  const oldA = sceneNo(shot); const oldB = sceneNo(prev);
  if (oldA == null || oldA !== oldB) return false;
  // 只有一侧完成新落位时，旧场次必须和站位表记录一致，不能仅凭地点名猜场次。
  return (!a.present || a.scene === String(oldA)) && (!b.present || b.scene === String(oldB));
}

/** 要不要接、为什么。纯判断（测试直接用）。 */
export function chainDecision(shot, prev, { selected = true } = {}) {
  if (!prev) return { on: false, why: '本章第一镜' };
  if (String(shot.first_frame_source || '')) return { on: false, why: '分镜已设首帧来源（' + shot.first_frame_source + '）' };
  if ((prev.chapter || '') !== (shot.chapter || '')) return { on: false, why: '跨章' };
  const r = rigOf(shot); const q = rigOf(prev);
  if (!r || !r.first || !q || !q.first) return { on: false, why: '两镜没都落机位，判断不了机位远近' };
  if (!r.scene_id || !q.scene_id || r.scene_id !== q.scene_id) return { on: false, why: '不是同一场景母本' };
  if (!sameScene(shot, prev, r, q)) return { on: false, why: '不是同一场' };
  if (BREAK_RE.test(textOf(shot))) return { on: false, why: '本镜写了硬切 / 换场 / 跳时' };
  if (BREAK_RE.test(textOf(prev))) return { on: false, why: '上一镜写了硬切 / 换场 / 跳时' };
  const qe = q.last || q.first;
  const dist = Math.hypot(r.first.pos[0] - qe.pos[0], r.first.pos[1] - qe.pos[1]);
  let dy = Math.abs(((Number(r.first.yaw) - Number(qe.yaw)) % 360 + 540) % 360 - 180);
  if (dist > 2 || dy > 45) return { on: false, why: '机位差得远（' + dist.toFixed(1) + ' 米、转 ' + Math.round(dy) + '°），接了会把上一镜角度带进来' };
  if (!selected) return { on: false, why: '上一镜还没有选中的片' };
  return { on: true, why: '同一场、连续、机位相近（' + dist.toFixed(1) + ' 米、' + Math.round(dy) + '°）' };
}

/** 出片前调用：该接就抽上一镜尾帧挂成首帧。返回 { on, why }。 */
export async function autoChainFirstFrame(ctx, shot, deps = {}) {
  const cfg = ctx.cfg || {};
  if ((cfg.generation || {}).chainFirstFrameAuto === false) return { on: false, why: '自动承接已关' };
  if (!mvSceneOfShot(ctx.projectId, shot)) return { on: false, why: '不是多视角流程的镜' };
  const prev = prevShotOf(shot, Shots.list(ctx.projectId));
  const selected = !!(prev && (deps.selectedForShot || ShotVideos.selectedForShot)(prev.id));
  const d = chainDecision(shot, prev, { selected });
  if (!d.on) return d;
  await (deps.chain || chainFirstFrameFromPrev)(ctx.projectId, shot.id);
  return d;
}
