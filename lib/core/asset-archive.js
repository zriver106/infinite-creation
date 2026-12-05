// 已归档 / 作废资产的统一认定（站位 12-04：asset-check 按名字查同名时没排除已归档的资产，11-26 自动建的无图空槽被算成重复；
// 预检、绑定、自动绑定这些按名字找资产的地方都要排除）。认定三条，任一即算：
//   ① 项目 context.archived_asset_ids 里有它（归档的正式做法）；② 名字带「〔作废」标记（站位、资产线手工改名作废的）；③ status='archived'。
import { Projects, Assets, Shots } from './db.js';

export const ARCHIVED_ASSETS_KEY = 'archived_asset_ids';

export function archivedIdSet(projectId, project = null) {
  const p = project || Projects.get(projectId) || {};
  return new Set((((p && p.context) || {})[ARCHIVED_ASSETS_KEY]) || []);
}
export function isArchivedAsset(a, set) {
  return !!a && ((set && set.has(a.id)) || /〔\s*作废/.test(String(a.name || '')) || a.status === 'archived');
}
/** 没归档、没作废的资产（按名字找资产、查重名、自动绑定都用这一份）。 */
export function liveAssets(projectId, category = undefined) {
  const set = archivedIdSet(projectId);
  const list = (category ? Assets.list(projectId, category) : Assets.list(projectId)).filter((a) => !isArchivedAsset(a, set));
  // 机位场景图（多视角 shot_scene）名字按「第N章第M镜」起，整章重写后新旧两镜同名：分镜已作废或已删的那张不算（12-04 V3 有 35 对）
  if (!list.some((a) => a.params && a.params.kind === 'shot_scene')) return list;
  const liveShots = new Set(Shots.list(projectId).map((s) => s.id));   // Shots.list 默认不含作废镜
  return list.filter((a) => !(a.params && a.params.kind === 'shot_scene' && a.params.shot_id && !liveShots.has(a.params.shot_id)));
}
