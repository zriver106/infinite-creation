// 同场连续镜承接（总导 11-28 ④）：同一场、不是硬切、两镜机位相近，就用上一镜选中片的尾帧当本镜首帧（first_frame_source='prev_shot'）。
// 时间线和硬切从分镜取：scene_name 里的「第N场」相同才算同一场；本镜或上一镜写了换场 / 跳时 / 闪回 / 硬切就不接。
// 机位相近：本镜首机位和上一镜尾机位（没有就首机位）相距 ≤ 2 米、朝向差 ≤ 45°——差得远时首帧会把上一镜的角度硬塞进本镜。
// 只对走多视角流程的镜（本镜地点有过审总图）自动接；分镜手动设过首帧来源的不动。关闭：config.generation.chainFirstFrameAuto = false。
import { Shots, ShotVideos, Assets } from '../core/index.js';
import { rigOf } from '../core/camera-rig.js';
import { mvSceneOfShot } from '../core/scene-mv.js';
import { cutsIn, linkOf } from '../core/cut-type.js';
import { chainFirstFrameFromPrev, prevShotOf } from '../core/first-frame.js';

const BREAK_RE = /换场|转场|切场|跳时|跳切|硬切|次日|翌日|第二天|几天后|数日后|几个月后|多年后|同一时间|与此同时|另一边|闪回|回忆|梦境|梦里|黑场|淡出|淡入/;
const sceneNo = (s) => { const m = String((s && s.scene_name) || '').match(/第\s*(\d+)\s*场/); return m ? Number(m[1]) : null; };
const textOf = (s) => [s.camera, s.visual, typeof s.sub_shots === 'string' ? s.sub_shots : JSON.stringify(s.sub_shots || '')].join('\n');

const ids = (v) => { if (Array.isArray(v)) return v; try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
/** 上一镜最后一拍的文字：sub_shots 最后一条，没有就取画面最后一个「切」之后那段。 */
export function tailBeatText(prev) {
  const ss = ids(prev && prev.sub_shots);
  const last = ss.length ? ss[ss.length - 1] : null;
  if (last) return typeof last === 'string' ? last : [last.visual, last.action, last.text, last.desc].filter(Boolean).join(' ');
  const v = String((prev && prev.visual) || '');
  const parts = v.split(/(?:直接切|快切|视线切|硬切|动作匹配切|切回)[。，]?/);
  return parts[parts.length - 1] || v;
}
/** 上一镜尾帧里会出现、本镜却没绑的人（上一镜最后一拍点了名的绑定人物）。承接了，开头就是这个错人（12-12 20-23 开头是韩子骁）。 */
export function tailStrangers(shot, prev, nameOf) {
  if (!shot || !prev) return [];
  const mine = new Set(ids(shot.character_ids));
  // 只看最后一拍的主语（开头点名、画面拍的就是他）；只是提到、看向的人不算，免得把正常的同场连续镜都拆开
  const tail = String(tailBeatText(prev) || '').replace(/^[\s【][^】]*】?\s*/, (m) => (m.startsWith('【') ? '' : m)).trim();
  return ids(prev.character_ids).filter((id) => !mine.has(id)).map((id) => String(nameOf(id) || '').split('·')[0].trim())
    .filter((n) => n && tail.indexOf(n) >= 0 && tail.indexOf(n) <= 3);
}
const nameOfAsset = (id) => { try { const a = Assets.get(id); return a && a.name; } catch { return ''; } };

/** 要不要接、为什么。纯判断（测试直接用）。 */
export function chainDecision(shot, prev, { selected = true, nameOf = nameOfAsset } = {}) {
  if (!prev) return { on: false, why: '本章第一镜' };
  if (cutsIn(shot)) return { on: false, why: '本镜以「直接切」开头，不接上一镜尾帧' };
  // 衔接状态标了「无需衔接」（写手、人工或自动判的）就不自动接（12-12 20-23 手动改无需衔接后，同分镜连续子镜头规则又把尾帧钉回去）
  { const lk = linkOf(shot); if (lk && lk.state === 'none') return { on: false, why: '衔接状态是无需衔接（' + String(lk.reason || '').slice(0, 40) + '）' }; }
  const strangers = tailStrangers(shot, prev, nameOf);
  if (strangers.length) return { on: false, why: '上一镜尾帧是' + strangers.join('、') + '，本镜没有这个人，不接' };
  if (String(shot.first_frame_source || '')) return { on: false, why: '分镜已设首帧来源（' + shot.first_frame_source + '）' };
  if ((prev.chapter || '') !== (shot.chapter || '')) return { on: false, why: '跨章' };
  const a = sceneNo(shot); const b = sceneNo(prev);
  if (a == null || a !== b) return { on: false, why: '不是同一场' };
  if (BREAK_RE.test(textOf(shot))) return { on: false, why: '本镜写了硬切 / 换场 / 跳时' };
  if (BREAK_RE.test(textOf(prev))) return { on: false, why: '上一镜写了硬切 / 换场 / 跳时' };
  // 同一分镜内的连续子镜头（一镜到底拆出来的）一律接上，不看机位远近（需求定稿第四节「一镜到底」）
  if (Number(shot.segment_no) > 0 && Number(shot.segment_no) === Number(prev.segment_no)) return selected ? { on: true, why: '同一分镜内连续子镜头' } : { on: false, why: '上一镜还没有选中的片' };
  const r = rigOf(shot); const q = rigOf(prev);
  if (!r || !r.first || !q || !q.first) return { on: false, why: '两镜没都落机位，判断不了机位远近' };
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
