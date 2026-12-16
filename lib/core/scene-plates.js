// 场景空场图（总导 12-15）：一个地点的场景图送不进出片（旧 _MV 标了不送、总图没过审、机位图挂在作废镜上），
// 这个地点的镜就只能靠文字搭场景，镜镜不同。补法：缺图单加「<地点>·空场·<朝向>」行，走资产工作台出图、IC 审图；
// 审过后绑到这个地点（绑了同一个场景资产）的每一镜，出片时作为普通场景图送。
import { Assets, Shots, Projects, loadConfig, withWriteContext } from './index.js';
import { mergeGapList } from './asset-gaps.js';
import { sceneMasterForAsset } from './scene-master.js';
import { assembleShotReferences, hasSceneImage } from './refs.js';
import { isUiInsert } from './ui-insert.js';
import { archivedIdSet, isArchivedAsset } from './asset-archive.js';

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
    const archived = deps.archived || archivedIdSet(projectId);
    let a = A.list(projectId).find((x) => x.category === 'scene' && x.name === name && !isArchivedAsset(x, archived));
    const created = !a;
    if (!a) a = A.create(projectId, { category: 'scene', name, description: requirement });
    // 同名空场图改了要求：描述跟着改，不然出图拿旧描述画回旧样子（12-15 金店客人侧：要求改成 1 把客人椅，描述还写两把黑椅）
    else if (a.description !== requirement && A.update) a = A.update(a.id, { description: requirement }) || a;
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
export function bindScenePlates(projectId, { plate_ids = [], scene_asset_id = '', chapters = null, dry = false, allowPending = false } = {}, deps = {}) {
  const A = deps.Assets || Assets; const S = deps.Shots || Shots;
  if (!scene_asset_id) throw new Error('缺 scene_asset_id');
  // 作废的空场图不绑（总导 12-15：金店三张和 _MV 冲突的空场图作废后，自动补不能再绑回去）
  const archived = deps.archived || archivedIdSet(projectId);
  const plates = arr(plate_ids).map((id) => A.get(id)).filter((p) => p && !isArchivedAsset(p, archived));
  const notReady = plates.filter((p) => !p.image_path || (p.status && p.status !== 'done'));
  if (notReady.length && !allowPending) throw new Error('空场图还没审过入库：' + notReady.map((p) => p.name).join('、'));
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

// ── 自动补（总导 12-15：不做成硬拦；缺场景图就自动起出图，图审过入库后这一场再出片，期间 GPU 先跑别的）──
const PLATE_RE = /·空场(·|$)/;
/** 地点名：去掉「L02_MV·」前缀和「·多视角定义图 / ·多视角总图 / ·空场·…」后缀。 */
export function placeNameOf(name) {
  return String(name || '').replace(/^L\d+[A-Za-z]*_MV·/, '').replace(/·(多视角(定义图|总图)|空场)(·.*)?$/, '').trim();
}
export function platesOfPlace(assets, place, archived = null) {
  return (assets || []).filter((a) => a && a.category === 'scene' && !isArchivedAsset(a, archived) && PLATE_RE.test(String(a.name || '')) && placeNameOf(a.name) === place);
}
const ORIENT = [['正向', '机位在入口一侧，朝房间里面'], ['反向', '机位在房间里面，朝入口']];
/** 自动出图要求：照场景母本（墙地顶、风格、固定陈设、门窗、灯）写；没有母本用场景资产描述。 */
export function autoPlateRequirement(place, master, base, orient) {
  const M = (master && master.master) || master || null;
  const lines = ['「' + place + '」空场图，横版16:9，照片级写实，画面里不出现任何人。' + orient[1] + '，约1.5米高。'];
  if (M) {
    const f = M.finish || {};
    if (f.wall || f.floor || f.ceiling) lines.push('墙面：' + (f.wall || '') + '；地面：' + (f.floor || '') + '；天花：' + (f.ceiling || '') + '。');
    const items = arr(M.items).map((x) => x && x.name).filter(Boolean).slice(0, 14);
    if (items.length) lines.push('固定陈设：' + items.join('、') + '。');
    const ops = arr(M.openings).map((x) => x && x.name).filter(Boolean).slice(0, 6);
    if (ops.length) lines.push('门窗：' + ops.join('、') + '。');
    const lights = arr(M.lights).map((x) => x && [x.name, x.color].filter(Boolean).join('，')).filter(Boolean).slice(0, 3);
    if (lights.length) lines.push('光线：' + lights.join('；') + '。');
    if (f.style) lines.push(String(f.style) + '。');
  } else {
    const d = String((base && base.description) || '').replace(/^[^。]*(设定板|拼板|多视角|四格|2×2)[^。]*。/, '').replace(/\s+/g, ' ').trim().slice(0, 700);
    if (d) lines.push(d);
  }
  lines.push('和同地点另一张空场图是同一个地方：墙面、地面、灯、家具完全一致。招牌、价目、屏幕上的字都模糊，不能有乱码或假字。');
  return lines.join('');
}

/**
 * 出片前调：这一镜绑了场景、实发参考里却没有一张场景图 → 这个地点还没有空场图就在缺图单建两张（正向、反向），
 * 并把空场图（没出图也绑）绑到这个地点的每一镜。绑上没图的资产，出片口按「缺图」停这一镜、记停因，图审过写回后自动续出；
 * 绑定改了会标提示词过期，续出前先按新绑定重写。返回 null（不用补）或 { place, created, bound }。
 */
export async function ensureScenePlates(projectId, shot, { cfg = null, deps = {} } = {}) {
  if (!shot || shot.status === 'obsolete' || isUiInsert(shot) || !arr(shot.scene_ids).length) return null;
  if (String(shot.first_frame_path || '').trim() && shot.first_frame_source !== 'prev_shot') return null;
  const A = deps.Assets || Assets;
  const assets = A.list(projectId);
  const refsOf = deps.refsOf || (async () => { const r = await assembleShotReferences({ cfg: cfg || loadConfig(), project: Projects.get(projectId), shot, assets, upload: false, preview: true }); return r.references || r || []; });
  let refs = []; try { refs = await refsOf(); } catch { refs = []; }
  if (hasSceneImage(refs)) return null;
  const byId = new Map(assets.map((a) => [a.id, a]));
  const base = arr(shot.scene_ids).map((id) => byId.get(id)).find((a) => a && !PLATE_RE.test(String(a.name || '')) && !isArchivedAsset(a, deps.archived || archivedIdSet(projectId)));
  if (!base) return null;
  const place = placeNameOf(base.name); if (!place) return null;
  const archived = deps.archived || archivedIdSet(projectId);
  let plates = platesOfPlace(assets, place, archived); let created = [];
  if (!plates.length) {
    const master = (deps.masterOf || sceneMasterForAsset)(projectId, base.id);
    created = addScenePlateRows(projectId, ORIENT.map((o) => ({ name: place + '·空场·' + o[0], requirement: autoPlateRequirement(place, master, base, o), location_id: String((master && master.location_id) || '') })), { jobId: 'scene-plates-auto', deps });
    plates = created.map((c) => A.get(c.asset_id)).filter(Boolean);
  }
  const r = bindScenePlates(projectId, { plate_ids: plates.map((p) => p.id), scene_asset_id: base.id, allowPending: true, dry: deps.dry === true }, deps);
  return { place, created, bound: r.changed };
}
