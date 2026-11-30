// Optional, shot/endpoint-owned coarse arm contract. Metres; actor-local +X
// anatomical right, +Y forward, Z height above floor. Never solves foot/yaw.
const own = (v, k) => Object.prototype.hasOwnProperty.call(v || {}, k);
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const vector = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
const keys = (v, allowed) => Object.keys(v).every((k) => allowed.includes(k));
export const armFields = (p) => own(p, 'arm_contacts') ? { arm_contacts: structuredClone(p.arm_contacts) } : {};
export const armSignature = (p) => JSON.stringify(['left', 'right'].map((s) => {
  const a = p?.arm_contacts?.[s]; return a ? [s, a.elbow, a.target?.role, a.target?.part, a.target?.local, a.basis] : null;
}));
export function localToWorld(p, q) {
  const a = p.yaw * Math.PI / 180; const c = Math.cos(a); const s = Math.sin(a);
  return [p.x + c * q[0] + s * q[1], p.y - s * q[0] + c * q[1], q[2]];
}
function worldToLocal(p, q) {
  const a = p.yaw * Math.PI / 180; const c = Math.cos(a); const s = Math.sin(a);
  const x = q[0] - p.x; const y = q[1] - p.y;
  return [c * x - s * y, s * x + c * y, q[2]];
}
const torso = (p) => p.pose === 'sit' ? [[-.21, -.18, .62], [.21, .08, 1.12]] : [[-.22, -.14, .92], [.22, .14, 1.5]];
const distance = (a, b) => Math.hypot(...a.map((n, i) => n - b[i]));
function crossesTorso(p, a, b) {
  a = worldToLocal(p, a); b = worldToLocal(p, b);
  const [lo, hi] = torso(p); let start = 0; let end = 1;
  // Centreline through the clear interior is an error. This is not a skin,
  // garment or finger collision solver; surface contact remains permitted.
  for (let i = 0; i < 3; i++) {
    const l = lo[i] + .02; const h = hi[i] - .02; const d = b[i] - a[i];
    if (Math.abs(d) < 1e-9) { if (a[i] <= l || a[i] >= h) return false; }
    else { const ts = [(l - a[i]) / d, (h - a[i]) / d].sort((x, y) => x - y); start = Math.max(start, ts[0]); end = Math.min(end, ts[1]); }
  }
  return end - start > 1e-6 && end > 0 && start < 1;
}
/** Returns evidence only for valid entries. Any error must reject the rig. */
export function resolveArmContacts(people = []) {
  const errors = []; const contacts = [];
  for (const p of people) {
    if (!own(p, 'arm_contacts')) continue;
    const label = String(p.role || '?') + ' arm_contacts'; const arms = p.arm_contacts;
    if (!object(arms) || !keys(arms, ['left', 'right'])) { errors.push(label + ' 只支持 left/right 对象'); continue; }
    for (const [side, arm] of Object.entries(arms)) {
      const fail = (m) => errors.push(label + '.' + side + '：' + m);
      if (!object(arm) || !keys(arm, ['elbow', 'target', 'basis']) || !vector(arm.elbow)
          || !object(arm.target) || !keys(arm.target, ['role', 'part', 'local']) || !vector(arm.target.local)
          || arm.target.part !== 'waist' || typeof arm.target.role !== 'string'
          || typeof arm.basis !== 'string' || !arm.basis.trim() || arm.basis.length > 1000) {
        fail('需要有限 elbow[3]、target:{role,part:"waist",local:[3]} 和核定源文 basis；不支持其他关节或部位'); continue;
      }
      const target = people.filter((q) => q.role === arm.target.role);
      if (!p.role || p.role === 'bg' || people.filter((q) => q.role === p.role).length !== 1 || target.length !== 1 || target[0] === p || target[0].role === 'bg') {
        fail('主体和目标必须为本端点唯一、不同的具名人物'); continue;
      }
      const q = target[0];
      if (![p, q].every((x) => [x.x, x.y, x.yaw].every((n) => typeof n === 'number' && Number.isFinite(n)) && ['stand', 'sit'].includes(x.pose))) {
        fail('主体/目标缺有效站位、朝向或站坐姿态'); continue;
      }
      const elbow = arm.elbow; const t = arm.target.local; const [lo, hi] = torso(q);
      const waistZ = q.pose === 'sit' ? [.64, .84] : [.94, 1.16];
      const outside = t[0] <= lo[0] + .001 || t[0] >= hi[0] - .001 || t[1] <= lo[1] + .001 || t[1] >= hi[1] - .001;
      if (!outside || t[0] < lo[0] - .025 || t[0] > hi[0] + .025 || t[1] < lo[1] - .025 || t[1] > hi[1] + .025 || t[2] < waistZ[0] || t[2] > waistZ[1]) {
        fail('腰部接触点须在代理躯干表面或其外侧2.5cm内，不能落进躯干内部'); continue;
      }
      if (Math.abs(elbow[0]) > .8 || Math.abs(elbow[1]) > .8 || elbow[2] < .3 || elbow[2] > 1.8 || (side === 'left' ? elbow[0] > -.05 : elbow[0] < .05)) {
        fail('肘点超出受限同侧手臂范围；不支持跨躯干解算'); continue;
      }
      const sign = side === 'left' ? -1 : 1;
      const shoulder = localToWorld(p, p.pose === 'sit' ? [sign * .24, -.05, 1.08] : [sign * .27, 0, 1.45]);
      const worldElbow = localToWorld(p, elbow); const wrist = localToWorld(q, t);
      const lengths = [distance(shoulder, worldElbow), distance(worldElbow, wrist)];
      if (lengths.some((n) => n < .08 || n > .45) || lengths[0] + lengths[1] > .8) { fail('肩-肘/肘-腕不可达（代理每段0.08–0.45m、合计不超过0.8m），不得挪人补偿'); continue; }
      const penetrated = people.filter((x) => ['sit', 'stand'].includes(x.pose) && [x.x, x.y, x.yaw].every(Number.isFinite))
        .filter((x) => crossesTorso(x, shoulder, worldElbow) || crossesTorso(x, worldElbow, wrist));
      if (penetrated.length) { fail('手臂中心线明显穿入躯干：' + penetrated.map((x) => x.role || 'bg').join('、')); continue; }
      contacts.push({ role: p.role, side, target: structuredClone(arm.target), basis: arm.basis,
        world: { shoulder, elbow: worldElbow, wrist }, lengths, proxy_only: true });
    }
  }
  return { errors, contacts };
}

// Preserve single-shot action ownership when authority regenerates floor/seat
// states. An endpoint-only declaration never leaks into the other endpoint.
export function preserveRigArmContacts(people, original) {
  const result = [];
  for (const p of people) {
    const endpoints = p.only ? [p.only] : ['first', 'last'];
    const entries = endpoints.map((which) => {
      const matches = (original || []).filter((q) => q.role === p.role && (!q.only || q.only === which) && own(q, 'arm_contacts'));
      if (matches.length > 1) throw new Error('重复的端点手臂契约：' + p.role + '/' + which);
      return { ...p, ...(matches.length ? armFields(matches[0]) : {}), only: which };
    });
    if (!p.only && own(entries[0], 'arm_contacts') === own(entries[1], 'arm_contacts') && armSignature(entries[0]) === armSignature(entries[1])) { const { only, ...one } = entries[0]; result.push(one); }
    else result.push(...entries);
  }
  for (const p of original || []) {
    if (!own(p, 'arm_contacts')) continue;
    for (const which of p.only ? [p.only] : ['first', 'last']) {
      if (!result.some((q) => q.role === p.role && (!q.only || q.only === which))) throw new Error('站位映射不能静默丢弃端点手臂契约：' + p.role + '/' + which + '；请明确该端点人物及动作');
    }
  }
  return result;
}
