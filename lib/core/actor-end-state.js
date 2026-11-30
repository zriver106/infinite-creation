// A fixed camera can still need two image anchors when an actor changes state.
// This never authorizes a cut or a camera move, and never guesses action timing.
import { withoutCutProhibitions, transitionOfRig } from './shot-transition.js';
import { armSignature } from './arm-contact.js';
import { orientationSignature } from './actor-orientation.js';

export function isFixedCameraDeclared(shot) {
  return /^\s*(?:FIXED\b|固定(?:镜头|机位))/i.test(String(shot?.camera || ''));
}

export function isLockedCameraShot(shot) {
  const camera = String(shot?.camera || '');
  if (!isFixedCameraDeclared(shot)) return false;
  const source = withoutCutProhibitions([camera, shot?.visual, typeof shot?.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot?.sub_shots || '')].join('\n'));
  // Remove only complete, bounded prohibitions. Do not erase whole negative
  // sentences: "禁止运镜，但尾段缓推" and double negatives remain ambiguous.
  const motion = '(?:横移巡拍|镜头移动|运镜|推镜|推近|拉镜|拉远|摇镜|切镜|硬切|缓推|缓拉|变焦|推拉|平移|横移)';
  // A list such as “无切镜、推近或变焦” is one bounded prohibition.
  // Commas/sentence boundaries never extend it into a subsequent action.
  const noMotion = new RegExp('(^|[，,。；;\\n/·：:、])\\s*(?:(?:本镜|全镜|镜内|镜头|摄影机|机位)\\s*)?(?:全程|始终)?\\s*(?:禁止|不得|不要|无需|不允许|不能|没有|不|无)(?:新增|任何)?' + motion + '(?:\\s*(?:、|或|和|与|/)\\s*' + motion + ')*(?=$|[\\s，,。；;/·：:、])', 'g');
  const text = source.replace(noMotion, '$1');
  // A FIXED heading alone is insufficient (some existing sub-shots say 缓拉).
  return !/\b(?:CUT|MOVE|PAN|TILT|DOLLY|TRACK|ZOOM)\b|硬切|切镜|缓推|缓拉|推近|拉远|跟拍|横移|推镜|拉镜|摇镜|运镜|(?:镜头|摄影机|机位)[^，,。；;\n]{0,16}(?:推|拉|摇|移|跟|升|降)/i.test(text);
}

const yawDiff = (a, b) => Math.abs(((Number(a || 0) - Number(b || 0)) % 360 + 540) % 360 - 180);
export function sameCamera(a, b) {
  if (![a, b].every((c) => Array.isArray(c?.pos) && c.pos.length === 2 && c.pos.every((n) => Number.isFinite(Number(n))) && Number.isFinite(Number(c.yaw)))) return false;
  if (Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1]) > 1e-6 || yawDiff(a.yaw, b.yaw) > 1e-6) return false;
  return [['eye', 1.45], ['pitch', 0], ['roll', 0], ['lens_mm', 28]].every(([k, fallback]) => Math.abs(Number(a[k] ?? fallback) - Number(b[k] ?? fallback)) <= 1e-6);
}

// A contradictory movement phrase cannot silently revoke the owning FIXED
// declaration. Only the validated explicit CUT contract permits two cameras.
export function fixedCameraErrors(shot, rig) {
  if (!isFixedCameraDeclared(shot) || !rig?.first || !rig?.last) return [];
  try {
    if (transitionOfRig(shot, rig).type === 'cut') return [];
  } catch (e) { return [e.message]; }
  return sameCamera(rig.first, rig.last) ? [] : ['FIXED连续镜头的首尾相机必须相同（pos、eye、yaw、pitch、roll、lens_mm）；人物姿态或持物可变化。请回源确认镜头设计并重新落机位，不能自动复制端点或放宽运镜阈值掩盖冲突。'];
}

export function actorStateDiffers(a, b) {
  return !!a && !!b && (Math.hypot(a.x - b.x, a.y - b.y) > 1e-6 || yawDiff(a.yaw, b.yaw) > 1e-6 || a.pose !== b.pose || String(a.seat || '') !== String(b.seat || '') || armSignature(a) !== armSignature(b) || orientationSignature(a) !== orientationSignature(b));
}

/** Resolve normalized blockingForShot state (to.seat already has table/coordinates), clearing a departed seat/table. */
export function blockingAtEndpoint(blocking, which) {
  if (!blocking || which !== 'last') return blocking;
  return { ...blocking, people: (blocking.people || []).map((p) => {
    if (!p.to) return p;
    const { to, ...base } = p;
    if (to.seat || Array.isArray(to.at) || (Number.isFinite(to.x) && Number.isFinite(to.y))) {
      for (const key of ['seat', 'table', 'at', 'x', 'y']) delete base[key];
    }
    return { ...base, ...to };
  }) };
}

export function fixedActorChanges(shot, people) {
  return isLockedCameraShot(shot) ? (people || []).filter((p) => p.to && actorStateDiffers(p, p.to)) : [];
}

export function fixedActorEndCamera(shot, rig, people) {
  // Only fill a missing camera endpoint. An authored end camera/description
  // must survive intact so validation can expose a conflicting fixed rig.
  if (rig?.last) return rig;
  const changes = fixedActorChanges(shot, people);
  if (!rig?.first || !changes.length) return rig;
  // Copy only optics/geometry. Copying first.desc would keep the opening action.
  const camera = Object.fromEntries(['pos', 'eye', 'yaw', 'pitch', 'roll', 'lens_mm', 'angle'].filter((k) => rig.first[k] != null).map((k) => [k, Array.isArray(rig.first[k]) ? [...rig.first[k]] : rig.first[k]]));
  const end = changes.map((p) => p.role + '在本镜末尾' + (p.to.pose === 'sit' ? '坐着' : '站着') + '，位置和朝向以尾帧人物占位为准').join('；');
  return { ...rig, last: { ...camera, desc: end + '。这是动作完成后的末态；摄影机全程固定，没有切镜。' } };
}

export function hasFixedActorEndState(shot, rig) {
  if (!isLockedCameraShot(shot) || !sameCamera(rig?.first, rig?.last)) return false;
  const people = rig.people || [];
  return people.some((p) => p.only && ['first', 'last'].includes(p.only) && (
    !people.some((q) => q.role === p.role && (!q.only || q.only !== p.only))
    || people.some((q) => q.role === p.role && q.only && q.only !== p.only && actorStateDiffers(p, q))
  ));
}

const tag = (which) => 'IC_STATE_' + which.toUpperCase();
const re = (which) => new RegExp('\\[\\[' + tag(which) + '\\]\\]([\\s\\S]*?)\\[\\[/' + tag(which) + '\\]\\]', 'g');
export const actorStateSection = (which, body) => `[[${tag(which)}]]\n${body}\n[[/${tag(which)}]]`;
export const actorStateText = (text, which) => [...String(text || '').matchAll(re(which))].map((m) => m[1]).join('\n');

export function ensureActorStateSpace(text, core, full = core) {
  if (!String(core || '').includes('[[IC_STATE_FIRST]]')) return null;
  let result = String(text || ''); let added = false;
  const norm = (s) => String(s).replace(/[\s\p{P}\p{S}]+/gu, '');
  for (const which of ['first', 'last']) {
    const body = actorStateText(core, which).trim();
    if (!body) throw new Error('人物起止状态缺少一端的空间说明');
    const current = actorStateText(result, which);
    if (current && body.split(/(?<=\.)\s+/).every((s) => norm(current).includes(norm(s)))) continue;
    added = true;
    if (current) result = result.replace(re(which), (_, old) => actorStateSection(which, body + '\n' + old.trim()));
    else {
      const block = actorStateSection(which, actorStateText(full, which).trim() || body) + '\n';
      const first = which === 'last' ? re('first').exec(result) : null;
      const desc = /detailed_description:\s*\n/.exec(result);
      const at = first ? first.index + first[0].length : desc ? desc.index + desc[0].length : 0;
      result = result.slice(0, at) + '\n' + block + result.slice(at);
    }
  }
  return { text: result, added };
}

export function actorStateChecks(text, space, checker, names = {}) {
  if (!space?.state_segments) return null;
  const errors = space.state_segments.flatMap((s) => {
    const body = actorStateText(text, s.which);
    return body ? checker(body, s.facings, names).map((m) => s.which + '：' + m) : ['缺少人物' + s.which + '状态范围，不能把首态当成全镜不变'];
  });
  // Unscoped action prose may legitimately describe a turn/sit during the shot.
  // Only explicit whole-shot invariants outside the scopes are compared to both ends.
  const outside = String(text || '').replace(re('first'), '').replace(re('last'), '').split(/(?<=[.!?。！？\n])/)
    .filter((s) => /throughout|entire shot|whole shot|一直|全程|始终/i.test(s)).join('\n');
  return [...errors, ...new Set(space.state_segments.flatMap((s) => checker(outside, s.facings, names)).map((m) => '全镜不变描述与人物起止状态冲突：' + m))];
}

export function actorPoseMismatches(text, facings, names = {}) {
  const sentences = String(text || '').split(/(?<=[.!?。！？\n])/);
  const out = [];
  for (const f of facings || []) {
    if (!['sit', 'stand'].includes(f.pose)) continue;
    const alias = [f.role, ...(names[f.role] || [])].filter(Boolean);
    const hits = sentences.filter((s) => alias.some((name) => s.includes(name)));
    const expected = f.pose === 'sit' ? /\bseated\b|\bsitting\b|坐/ : /\bstanding\b|站/;
    const opposite = f.pose === 'sit' ? /\bstanding\b|站/ : /\bseated\b|\bsitting\b|坐/;
    if (hits.some((s) => opposite.test(s) && !expected.test(s))) out.push(f.role + '：该状态应为' + (f.pose === 'sit' ? '坐姿' : '站姿') + '，提示词写成相反姿态');
  }
  return out;
}

export function stripActorStateMarkers(text) {
  const prompt = String(text || '');
  const clean = prompt.split(/(<d>[\s\S]*?<\/d>)/g).map((part) => {
    if (part.startsWith('<d>')) {
      if (/\[\[\/?IC_STATE_/.test(part)) throw new Error('人物状态标记不得进入对白');
      return part;
    }
    return part.replace(/\[\[\/?IC_STATE_(?:FIRST|LAST)\]\]/g, '');
  }).join('').trimEnd();
  return clean;
}

export function lockedCameraPrompt(text) {
  const clean = stripActorStateMarkers(text).split(/(<d>[\s\S]*?<\/d>)/g).map((part) => part.startsWith('<d>') ? part : part.replace(/The whole shot is one continuous camera move from the opening frame to the final keyframe, with no cut and no dissolve\.?/gi, '')).join('');
  const instruction = 'The whole shot is one continuous shot with a locked camera: keep camera position, orientation and focal length unchanged, with no cut and no dissolve. Only the actors perform the scripted action naturally from their opening state to their final state; preserve its original timing and dialogue. Opening and final state labels are production instructions, never visible text or spoken words.';
  return clean.includes(instruction) ? clean : clean + '\n' + instruction;
}
