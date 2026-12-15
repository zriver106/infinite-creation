// 场景空场图（总导 12-15）：一个地点的场景图送不进出片（旧 _MV 标了不送、总图没过审、机位图挂在作废镜上），
// 这个地点的镜就只能靠文字搭场景，镜镜不同。补法：缺图单加「<地点>·空场·<朝向>」行，走资产工作台出图、IC 审图；
// 审过后绑到这个地点（绑了同一个场景资产）的每一镜，出片时作为普通场景图送。
import { Assets, Shots, withWriteContext } from './index.js';
import { mergeGapList } from './asset-gaps.js';

const arr = (v) => (Array.isArray(v) ? v : (() => { try { return JSON.parse(v || '[]'); } catch { return []; } })());
const live = (s) => s && !/obsolete|deleted/.test(String(s.status || ''));

/** rows: [{ name（要含「空场」）, requirement, location_id? }]。已有同名场景资产就复用。返回 [{ asset_id, name, created }]。 */
export function addScenePlateRows(projectId, rows, { jobId = 'scene-plates', deps = {} } = {}) {
  const A = deps.Assets || Assets; const merge = deps.mergeGapList || mergeGapList;
  const out = []; const items = [];
  for (const r of arr(rows)) {
    const name = String((r && r.name) || '').trim(); const requirement = String((r && r.requirement) || '').trim();
    if (!name || !/空场/.test(name)) throw new Error('空场图行的名字要含「空场」：' + name);
    if (requirement.length < 20) throw new Error('「' + name + '」要写清出图要求');
    let a = A.list(projectId).find((x) => x.category === 'scene' && x.name === name && x.status !== 'archived');
    const created = !a;
    if (!a) a = A.create(projectId, { category: 'scene', name, description: requirement });
    items.push({ kind: 'scene', name, location_id: String(r.location_id || ''), requirement, asset_id: a.id, reason: '场景图送不进出片，补空场图（总导 12-15）' });
    out.push({ asset_id: a.id, name, created });
  }
  if (items.length) merge(projectId, { items }, { job_id: jobId });
  return out;
}

/**
 * 把审过的空场图绑到「绑了 scene_asset_id 的每一镜」（只加不删）。chapters 给了只绑这些章。
 * 空场图还没图（没审过）不绑。dry=true 只返回会改哪些镜。
 */
export function bindScenePlates(projectId, { plate_ids = [], scene_asset_id = '', chapters = null, dry = false } = {}, deps = {}) {
  const A = deps.Assets || Assets; const S = deps.Shots || Shots;
  if (!scene_asset_id) throw new Error('缺 scene_asset_id');
  const plates = arr(plate_ids).map((id) => A.get(id)).filter(Boolean);
  const notReady = plates.filter((p) => !p.image_path || (p.status && p.status !== 'done'));
  if (notReady.length) throw new Error('空场图还没审过入库：' + notReady.map((p) => p.name).join('、'));
  if (!plates.length) throw new Error('缺 plate_ids');
  const chs = Array.isArray(chapters) && chapters.length ? new Set(chapters) : null;
  const changed = [];
  for (const s of S.list(projectId).filter((x) => live(x) && arr(x.scene_ids).includes(scene_asset_id) && (!chs || chs.has(x.chapter)))) {
    const ids = arr(s.scene_ids); const add = plates.map((p) => p.id).filter((id) => !ids.includes(id));
    if (!add.length) continue;
    changed.push({ chapter: s.chapter, idx: s.idx, shot_id: s.id });
    if (!dry) withWriteContext('asset-images:bind-scene-plates', () => S.update(s.id, { scene_ids: [...ids, ...add] }));
  }
  return { changed };
}
