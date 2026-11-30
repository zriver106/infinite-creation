// Optional shot/endpoint-owned orientation. World compass degrees; never solve
// feet, chair placement, torso/head angles from a gaze target or a failed image.
const own = (v, k) => Object.prototype.hasOwnProperty.call(v || {}, k);
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = v => typeof v === 'number' && Number.isFinite(v);
const delta = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
export const orientationFields = p => own(p, 'orientation') ? { orientation: structuredClone(p.orientation) } : {};
export const orientationSignature = p => own(p, 'orientation') ? JSON.stringify(p.orientation) : 'absent';
export const orientationYaws = p => ({ base: p.yaw, torso: p.orientation?.torso_yaw ?? p.yaw,
  head: p.orientation?.head_yaw ?? p.orientation?.torso_yaw ?? p.yaw });

export function orientationShapeErrors(value) {
  if (!object(value) || Object.keys(value).some(k => !['torso_yaw', 'head_yaw', 'gaze', 'basis'].includes(k))) return ['orientation只支持torso_yaw、head_yaw、gaze和basis'];
  if (!Object.keys(value).length) return []; // Explicit release, not an absent declaration.
  const errors = [];
  if (typeof value.basis !== 'string' || !value.basis.trim() || value.basis.length > 1000) errors.push('orientation需要核定源动作basis（不超过1000字符）');
  if (!['torso_yaw', 'head_yaw', 'gaze'].some(k => own(value, k))) errors.push('orientation缺少显式上身、头部或目光目标');
  for (const k of ['torso_yaw', 'head_yaw']) if (own(value, k) && !finite(value[k])) errors.push('orientation.' + k + '必须为有限世界罗盘角');
  if (own(value, 'gaze') && (!object(value.gaze) || Object.keys(value.gaze).some(k => !['role', 'part'].includes(k))
    || typeof value.gaze.role !== 'string' || !value.gaze.role.trim() || value.gaze.part !== 'face')) errors.push('orientation.gaze需要具名role与part:"face"');
  return errors;
}

export function resolveOrientations(people = []) {
  const errors = [], orientations = [];
  for (const p of people) {
    if (!own(p, 'orientation')) continue;
    const es = orientationShapeErrors(p.orientation);
    if (es.length) { errors.push(...es.map(e => String(p.role || '?') + '：' + e)); continue; }
    if (!p.role || p.role === 'bg' || people.filter(q => q.role === p.role).length !== 1 || !finite(p.yaw)) {
      errors.push('orientation主体必须是本端唯一具名人物且有有限身体基准yaw'); continue;
    }
    const o = p.orientation;
    if (!Object.keys(o).length) continue;
    if (o.gaze) {
      const targets = people.filter(q => q.role === o.gaze.role);
      if (targets.length !== 1 || targets[0] === p || targets[0].role === 'bg') errors.push(p.role + '：目光目标必须是同端唯一其他具名人物（可在画外）');
    }
    const y = orientationYaws(p);
    orientations.push({ role: p.role, base_yaw: y.base, torso_yaw: y.torso, head_yaw: y.head,
      explicit: { torso: own(o, 'torso_yaw'), head: own(o, 'head_yaw'), gaze: own(o, 'gaze') },
      ...(o.gaze ? { gaze: structuredClone(o.gaze) } : {}), basis: o.basis, proxy_only: true });
  }
  const changedTorso = p => finite(p?.orientation?.torso_yaw) && finite(p.yaw) && delta(p.orientation.torso_yaw, p.yaw) > 1e-6;
  for (const p of people) for (const arm of Object.values(object(p.arm_contacts) ? p.arm_contacts : {})) {
    const target = people.find(q => q.role === arm?.target?.role);
    if (changedTorso(p) || changedTorso(target)) errors.push(p.role + '：上身独立转动与当前arm_contacts主体/目标耦合尚未支持，须回源设计，不自动移动人物或手臂');
  }
  return { errors: [...new Set(errors)], orientations };
}

// Like arm_contacts, an explicit rig declaration owns only that shot/endpoint.
// Preserve {} as a release; missing at the other end never inherits it silently.
export function preserveRigOrientations(people, original) {
  const result = [];
  for (const p of people) {
    const entries = (p.only ? [p.only] : ['first', 'last']).map(which => {
      const matches = (original || []).filter(q => q.role === p.role && (!q.only || q.only === which) && own(q, 'orientation'));
      if (matches.length > 1) throw new Error('重复的端点orientation：' + p.role + '/' + which);
      return { ...p, ...(matches.length ? orientationFields(matches[0]) : {}), only: which };
    });
    if (!p.only && orientationSignature(entries[0]) === orientationSignature(entries[1])) { const { only, ...one } = entries[0]; result.push(one); }
    else result.push(...entries);
  }
  for (const p of original || []) if (own(p, 'orientation')) for (const which of p.only ? [p.only] : ['first', 'last']) {
    if (!result.some(q => q.role === p.role && (!q.only || q.only === which))) throw new Error('站位映射不能静默丢弃端点orientation：' + p.role + '/' + which);
  }
  return result;
}
