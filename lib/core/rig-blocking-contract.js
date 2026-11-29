// A camera may change framing, never the authoritative actors' world state.
// Pure, endpoint-based checks; no text parsing, asset-name guessing or mutation.
import { fixedActorChanges, fixedCameraErrors } from './actor-end-state.js';
const numeric = (v) => v !== null && v !== '' && Number.isFinite(Number(v));
const roleOf = (p) => String(p?.role || '').normalize('NFC').trim();
const yawDistance = (a, b) => Math.abs(((Number(a) - Number(b)) % 360 + 540) % 360 - 180);
const POSITION_EPS = 0.015; // Accept only the rounding of coordinates to two decimals.
const YAW_EPS = 0.1;

export function rigBlockingErrors(bk, rig) {
  if (!bk || !rig) return [];
  const errors = [];
  if (bk.scene_id && rig.scene_id !== bk.scene_id) errors.push('机位场景与权威站位表不一致，请重新落机位');
  const registered = new Map();
  for (const p of bk.people || []) {
    const role = roleOf(p);
    if (!role || role === 'bg') continue;
    if (registered.has(role)) errors.push('权威站位表中' + role + '在同一镜有多个状态条目，请先消除歧义');
    else registered.set(role, p);
  }
  for (const which of ['first', 'last']) {
    const label = which === 'first' ? '首态' : '末态';
    const seen = new Set();
    for (const p of rig.people || []) {
      if (p.only && !['first', 'last'].includes(p.only)) {
        errors.push('人物占位' + roleOf(p) + '的only必须是first或last');
        continue;
      }
      if (p.only && p.only !== which) continue;
      const role = roleOf(p); const base = registered.get(role);
      // Unregistered extras are owned by the scene context. Do not infer an
      // identity from a partial name or apply a different person's state.
      if (!base) continue;
      if (seen.has(role)) errors.push(label + '：' + role + '重复占位，同一人物只能有一个位置');
      seen.add(role);
      const expected = which === 'last' && base.to ? base.to : base;
      const mismatches = [];
      if (![p.x, p.y, expected.x, expected.y].every(numeric)
          || Math.hypot(Number(p.x) - Number(expected.x), Number(p.y) - Number(expected.y)) > POSITION_EPS) mismatches.push('坐标');
      if (![p.yaw, expected.yaw].every(numeric) || yawDistance(p.yaw, expected.yaw) > YAW_EPS) mismatches.push('朝向');
      if (p.pose !== expected.pose) mismatches.push('站坐姿态');
      if (p.seat != null && String(p.seat) !== String(expected.seat || '')) mismatches.push('座位');
      if (mismatches.length) errors.push(label + '：' + role + '的' + mismatches.join('、') + '与当前权威站位表冲突；请重新落机位，不得为入画改人');
    }
  }
  return [...new Set(errors)];
}

export function withBlockingValidation(validation, bk, rig) {
  const errors = [...new Set([...(validation?.errors || []), ...rigBlockingErrors(bk, rig)])];
  return { ...validation, ok: Boolean(validation?.ok) && errors.length === 0, errors };
}

// Legacy FIXED rigs without any endpoint had only an opening actor state.
// Validate that state before completion; only the absent ending may be filled.
// An explicit last camera or split actor state must never be silently repaired.
export function rigBlockingErrorsBeforeCompletion(bk, rig, shot) {
  const cameraErrors = fixedCameraErrors(shot, rig);
  if (!bk || !rig) return cameraErrors;
  const missingEnd = !rig.last && !(rig.people || []).some((p) => p.only);
  if (!missingEnd) return [...cameraErrors, ...rigBlockingErrors(bk, rig)];
  const changes = new Set(fixedActorChanges(shot, bk.people).map((p) => roleOf(p)));
  const opening = { ...bk, people: (bk.people || []).map((p) => changes.has(roleOf(p)) ? { ...p, to: undefined } : p) };
  return [...cameraErrors, ...rigBlockingErrors(opening, rig)];
}
