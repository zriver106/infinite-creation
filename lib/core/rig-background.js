// Resolve background proxies from shot-filtered blocking, before rendering either endpoint.
// per_table/tables count background only; seated_per_table includes seated named people.
const arr = (v) => Array.isArray(v) ? v : [];
const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
const exactCount = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0;

export function withRigBackground(M, rig, blocking) {
  if (!blocking) return rig; // Legacy rigs keep the renderer's existing master-fill contract.
  const seats = arr(M?.seats).filter((s) => s.id && s.table && Array.isArray(s.at) && s.at.length >= 2 && s.at.slice(0, 2).every(Number.isFinite));
  const byId = new Map(seats.map((s) => [s.id, s]));
  const position = (p) => {
    const seat = byId.get(p.seat);
    const at = Number.isFinite(p.x) && Number.isFinite(p.y) ? [p.x, p.y] : Array.isArray(p.at) ? p.at : seat?.at;
    return { ...p, x: at?.[0], y: at?.[1], table: seat?.table || p.table, pose: p.pose || (p.seat ? 'sit' : 'stand') };
  };
  const lastPosition = (p) => {
    if (!p.to) return position(p);
    const base = { ...p };
    // A destination replaces location, not posture. A yaw/pose-only delta keeps location.
    // Clear stale source coordinates/ownership before applying a new seat or point.
    if (p.to.seat || Array.isArray(p.to.at) || (Number.isFinite(p.to.x) && Number.isFinite(p.to.y))) {
      for (const key of ['seat', 'table', 'at', 'x', 'y']) delete base[key];
    }
    return position({ ...base, ...p.to });
  };
  const ownedSeats = (p) => seats.filter((s) => s.id === p.seat || (Number.isFinite(p.x) && Number.isFinite(p.y) && Math.hypot(s.at[0] - p.x, s.at[1] - p.y) <= 0.45));
  const people = arr(rig.people).filter((p) => p.role && p.role !== 'bg');
  const endpoints = arr(blocking.people).map((p) => ({ role: p.role, first: position(p), last: lastPosition(p) }));
  // Keep all blocking actors (including offscreen), plus actual renderer actors. The latter
  // may contain extra named proxies; their seats must not be counted as available either.
  for (const p of people) endpoints.push({ role: p.role,
    first: !p.only || p.only === 'first' ? position(p) : null,
    last: !p.only || p.only === 'last' ? position(p) : null });
  // Reserve both ends: standing up or walking toward a chair does not free it for an extra.
  const reserved = new Set(endpoints.flatMap((p) => [p.first, p.last]).filter(Boolean).flatMap(ownedSeats).map((s) => s.id));
  const empty = new Set(arr(blocking.empty).map((e) => typeof e === 'string' ? e : e.seat));
  const crowd = blocking.crowd || {};
  const diagnostics = { source: 'blocking', frames: {}, issues: [] };
  if (crowd.total != null) diagnostics.issues.push({ code: 'total_unresolved', value: crowd.total, reason: 'total supplies no exact per-seat/table assignment' });
  for (const id of empty) if (reserved.has(id)) diagnostics.issues.push({ code: 'empty_named_conflict', seat: id });
  const tables = [...new Set([...seats.map((s) => s.table), ...Object.keys(crowd.tables || {}), ...Object.keys(crowd.seated_per_table || {})])];
  for (const which of ['first', 'last']) {
    if (!rig[which]) continue;
    const frame = diagnostics.frames[which] = {};
    for (const table of tables) {
      const available = seats.filter((s) => s.table === table && !reserved.has(s.id) && !empty.has(s.id));
      const named = new Set(endpoints.filter((p) => {
        const q = p[which];
        return q?.pose === 'sit' && (q.table === table || ownedSeats(q).some((s) => s.table === table));
      }).map((p, i) => p.role || `unnamed:${i}`)).size;
      const source = has(crowd.seated_per_table, table) ? 'seated_per_table' : has(crowd.tables, table) ? 'tables' : 'per_table';
      const declared = source === 'per_table' ? crowd.per_table : crowd[source][table];
      const requested = exactCount(declared) ? Math.max(0, declared - (source === 'seated_per_table' ? named : 0)) : null;
      const placed = requested == null ? 0 : Math.min(requested, available.length);
      frame[table] = { source, declared: declared ?? null, named_seated: named, requested, capacity: available.length, placed };
      if (requested == null) diagnostics.issues.push({ code: 'count_unresolved', frame: which, table, value: declared ?? null });
      if (source === 'seated_per_table' && exactCount(declared) && named > declared) diagnostics.issues.push({ code: 'named_exceeds_total', frame: which, table, named, declared });
      if (requested > available.length) diagnostics.issues.push({ code: 'capacity_shortfall', frame: which, table, requested, capacity: available.length, placed });
      for (const s of available.slice(0, placed)) people.push({ role: 'bg', seat: s.id, table, x: s.at[0], y: s.at[1], yaw: s.yaw || 0, pose: 'sit', only: which });
    }
  }
  return { ...rig, bg_from_master: false, people, background_resolution: diagnostics };
}
