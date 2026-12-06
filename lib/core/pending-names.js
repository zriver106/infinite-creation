// 拆镜时写了、资产库还没有的名字（shots.pending_names），资产线建好后按名字绑回（需求定稿第四节 11）。
// 只加不减：已绑的资产不动；绑上的名字从 pending_names 里去掉，剩下的照留。
import { Assets, Shots } from './db.js';
import { archivedIdSet, isArchivedAsset } from './asset-archive.js';
import { resolveNameFromMap } from '../shared/asset-policy.js';

const CAT = { 人物: ['character', 'character_ids'], 场景: ['scene', 'scene_ids'], 道具: ['prop', 'prop_ids'], 服装: ['costume', 'costume_ids'], 年龄变体: ['age', 'age_ids'] };

function nameMaps(projectId) {
  const archived = archivedIdSet(projectId);
  const assets = Assets.list(projectId).filter((a) => !isArchivedAsset(a, archived));
  const maps = {};
  for (const [, [cat]] of Object.entries(CAT)) {
    const m = {}; const dup = new Set();
    for (const a of assets) if (a.category === cat) { if (m[a.name] && m[a.name] !== a.id) dup.add(a.name); m[a.name] = a.id; }
    for (const a of assets) if (a.category === cat) for (const al of ((a.params && a.params.aliases) || [])) if (al && !m[al]) m[al] = a.id;
    for (const d of dup) delete m[d]; // 同名多个分不清，不自动绑
    maps[cat] = m;
  }
  return maps;
}

/** 按名字回填本项目（或某一章）所有带 pending_names 的子镜头。返回 { bound:[{shot, names}], left:[{shot, names}] }。 */
export function bindPendingNames(projectId, { chapter = '' } = {}) {
  const maps = nameMaps(projectId);
  const bound = []; const left = [];
  for (const s of Shots.list(projectId)) {
    if (chapter && s.chapter !== chapter) continue;
    let pend = null; try { pend = s.pending_names ? JSON.parse(s.pending_names) : null; } catch { pend = null; }
    if (!pend || typeof pend !== 'object') continue;
    const patch = {}; const rest = {}; const got = [];
    for (const [label, names] of Object.entries(pend)) {
      const def = CAT[label];
      if (!def) { rest[label] = names; continue; }
      const [cat, col] = def;
      for (const n of names || []) {
        const id = resolveNameFromMap(maps[cat], n);
        if (id) { patch[col] = [...new Set([...(patch[col] || s[col] || []), id])]; got.push(label + '「' + n + '」'); } else (rest[label] = rest[label] || []).push(n);
      }
    }
    const label = s.chapter + '第' + s.idx + '镜';
    if (Object.keys(patch).length) { Shots.update(s.id, patch); bound.push({ shot: label, names: got }); }
    Shots.setPlanFields(s.id, { pending_names: Object.keys(rest).length ? rest : '' });
    if (Object.keys(rest).length) left.push({ shot: label, names: Object.entries(rest).flatMap(([k, v]) => v.map((n) => k + '「' + n + '」')) });
  }
  return { bound, left };
}
