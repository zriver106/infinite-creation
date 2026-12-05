// 资产增量同步（站位 12-04，总导派）：把源项目（正式项目，资产唯一源头）后补或改过的资产同步进由它复制出来的测试项目。
// - 源资产 → 目标资产的 id 映射存在目标项目 context.asset_sync.map；第一次同步、映射为空时，按「类别＋名字＋父资产名字」认已有的对应资产。
// - 新增的：在目标项目建一份（父子关系照映射；先父后子）。改过的（源 updated_at 晚于上次同步）：用源的字段覆盖目标那一份。
// - 文件：资产引用的图、音色、版本图复制到目标项目同一相对路径；地点表、戏份说明、场景母本 JSON（不含 mv 出图）、缺图单 gaps.json 整份重抄，
//   里面的源资产 id 换成目标 id。
// - 不碰：目标项目的章节、分镜、绑定。dryRun=true 只列清单不写。
import fs from 'node:fs';
import path from 'node:path';
import { Projects, Assets } from './db.js';
import { projectDir } from './config.js';
import { archivedIdSet, isArchivedAsset, ARCHIVED_ASSETS_KEY } from './asset-archive.js';
import { copyMvOverviews, MV_KIND } from './scene-mv.js';

const SYNC_KEY = 'asset_sync';
const esc = (k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const keyOf = (a, byId) => a.category + '|' + a.name + '|' + ((a.parent_id && byId.get(a.parent_id)) ? byId.get(a.parent_id).name : '');

function filesOf(a) {
  const v = Array.isArray(a.versions) ? a.versions : [];
  const refs = String(a.voice_ref || '').split(/[\n,;，；]+/);
  return [...new Set([a.image_path, a.audio_path, a.video_path, ...refs, ...v.map((x) => (typeof x === 'string' ? x : (x && (x.image_path || x.path)) || ''))].map((x) => String(x || '').trim()).filter((x) => x && !path.isAbsolute(x) && !x.includes('..')))];
}

function copyTree(src, dst, skipDir = () => false) {
  if (!fs.existsSync(src)) return 0;
  const st = fs.statSync(src);
  if (st.isFile()) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); return 1; }
  let n = 0; fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) { if (e.isDirectory() && skipDir(e.name)) continue; n += copyTree(path.join(src, e.name), path.join(dst, e.name), skipDir); }
  return n;
}
function rewriteIds(root, map) {
  if (!fs.existsSync(root) || !map.size) return 0;
  const re = new RegExp([...map.keys()].sort((a, b) => b.length - a.length).map(esc).join('|'), 'g');
  let n = 0;
  const walk = (p) => { const st = fs.statSync(p); if (st.isDirectory()) { for (const e of fs.readdirSync(p)) walk(path.join(p, e)); return; } if (!/\.(json|jsonl|md|txt)$/i.test(p) || st.size > 20 * 1024 * 1024) return; const s = fs.readFileSync(p, 'utf8'); const t = s.replace(re, (m) => map.get(m)); if (t !== s) { fs.writeFileSync(p, t); n++; } };
  walk(root); return n;
}

/**
 * @param {string} targetId 目标（测试）项目
 * @param {{ source:string, assetIds?:string[], since?:number, dryRun?:boolean }} opts
 *   assetIds：只同步这些源资产（父资产缺映射时会一并带上）；since：只看源 updated_at 晚于它的（毫秒）；都不给 = 上次同步以来改过的＋没映射的。
 */
export function syncAssetsFrom(targetId, { source, assetIds = null, since = null, dryRun = false } = {}) {
  const tp = Projects.get(targetId); const sp = Projects.get(source);
  if (!tp || !sp) throw Object.assign(new Error('项目不存在'), { code: 'NOT_FOUND' });
  if (targetId === source) throw Object.assign(new Error('源和目标是同一个项目'), { code: 'BAD_REQUEST' });
  const ctx = tp.context || {};
  const st = (ctx[SYNC_KEY] && ctx[SYNC_KEY].source === source) ? ctx[SYNC_KEY] : { source, map: {}, last_at: 0 };
  const map = new Map(Object.entries(st.map || {}));
  const srcAll = Assets.list(source); const srcById = new Map(srcAll.map((a) => [a.id, a]));
  const tgtAll = Assets.list(targetId); const tgtById = new Map(tgtAll.map((a) => [a.id, a]));
  // 映射为空（老副本）：按类别＋名字＋父名认
  let matchedByName = 0;
  // 同名的认人只认目标里没归档的、优先有图的（12-05 站位：副本里有两个「江澈」，第一次同步挑中了归档、没图的重复槽，
  // 「江澈·第二天」挂到它下面，60 镜服装不生效）
  const tgtArch = archivedIdSet(targetId, tp);
  const usable = (t) => !!t && !isArchivedAsset(t, tgtArch);
  const tByKey = new Map();
  for (const a of tgtAll) { if (!usable(a)) continue; const k = keyOf(a, tgtById); const cur = tByKey.get(k); if (!cur || (!cur.image_path && a.image_path)) tByKey.set(k, a); }
  if (!map.size) {
    for (const a of srcAll) { const t = tByKey.get(keyOf(a, srcById)); if (t) { map.set(a.id, t.id); matchedByName++; } }
  }
  // 自愈：源里在用、映射却指向目标里已归档的，改指同名在用的那个；挂在它下面的子资产这次一并更新（parent_id 跟着改）
  const healed = []; const srcArch0 = archivedIdSet(source, sp);
  for (const [sid, tid] of [...map]) {
    const sa = srcById.get(sid); const ta = tgtById.get(tid);
    if (!sa || isArchivedAsset(sa, srcArch0) || (sa.params && sa.params.kind === MV_KIND.shot) || usable(ta)) continue;
    const alt = tByKey.get(keyOf(sa, srcById));
    if (alt && alt.id !== tid) { map.set(sid, alt.id); healed.push({ source_id: sid, name: sa.name, from: tid, to: alt.id }); }
  }
  const healedSrc = new Set(healed.map((h) => h.source_id));
  // 内容不一致的也同步：只按 updated_at 晚于上次同步挑，会漏掉第一次同步前就改过、却没被那次挑上的（5-23 支架青年描述）
  const differs = (a) => { const t = tgtById.get(map.get(a.id)); return !!t && (String(a.description || '') !== String(t.description || '') || String(a.image_path || '') !== String(t.image_path || '')); };
  const cut = since != null ? Number(since) : Number(st.last_at || 0);
  const want = assetIds && assetIds.length ? new Set(assetIds.map(String)) : null;
  // 源项目已归档、作废的不同步过去（站位 12-04 dry_run：5 个〔作废〕空槽连音色要被建进副本，在副本里会变成可用资产）；
  // 已经同步过去的、后来在源里归档了，副本里一并归档
  const srcArch = archivedIdSet(source, sp);
  // 「第N章第M镜机位场景图」按源项目镜头记的，不同步；已经同步过去的在目标归档（总导 12-04）
  const isShotScene = (a) => !!(a.params && a.params.kind === MV_KIND.shot);
  const archivedMapped = srcAll.filter((a) => (isArchivedAsset(a, srcArch) || isShotScene(a)) && map.has(a.id)).map((a) => map.get(a.id));
  let pick = srcAll.filter((a) => !isArchivedAsset(a, srcArch) && !isShotScene(a) && (want ? want.has(a.id) : (!map.has(a.id) || Number(a.updated_at) > cut || healedSrc.has(a.parent_id) || differs(a))));
  // 父资产没映射的一并带上
  const need = new Set(pick.map((a) => a.id));
  for (const a of [...pick]) { let p = a.parent_id; let d = 0; while (p && srcById.has(p) && !map.has(p) && !need.has(p) && d++ < 10) { need.add(p); pick.push(srcById.get(p)); p = srcById.get(p).parent_id; } }
  const depth = (a, d = 0) => (a.parent_id && srcById.has(a.parent_id) && d < 10 ? depth(srcById.get(a.parent_id), d + 1) + 1 : 0);
  pick = pick.sort((a, b) => depth(a) - depth(b));
  const plan = pick.map((a) => ({ source_id: a.id, category: a.category, name: a.name, action: map.has(a.id) && tgtById.has(map.get(a.id)) ? 'update' : 'create', target_id: map.get(a.id) || '', files: filesOf(a) }));
  const srcDir = projectDir(source); const dstDir = projectDir(targetId);
  const projectFiles = ['locations.json', 'scene_notes', 'scene_master（不含 mv）', 'asset_gaps/gaps.json'];
  if (dryRun) return { dry_run: true, healed, mv_overviews: copyMvOverviews(source, targetId, { dryRun: true }), skipped_archived: srcAll.filter((a) => isArchivedAsset(a, srcArch)).length, archive_in_target: archivedMapped.length, matched_by_name: matchedByName, mapped: map.size, since: cut, create: plan.filter((x) => x.action === 'create').length, update: plan.filter((x) => x.action === 'update').length, plan, project_files: projectFiles };
  // 执行
  for (const it of plan) {
    const a = srcById.get(it.source_id);
    let tid = it.target_id;
    if (it.action === 'create') { tid = Assets.create(targetId, { category: a.category, name: a.name, parent_id: a.parent_id ? (map.get(a.parent_id) || '') : '' }).id; map.set(a.id, tid); it.target_id = tid; }
  }
  const re = new RegExp([...map.keys()].sort((x, y) => y.length - x.length).map(esc).join('|') || '$^', 'g');
  const remap = (v) => JSON.parse(JSON.stringify(v ?? null).replace(re, (m) => map.get(m)));
  let files = 0;
  for (const it of plan) {
    const a = srcById.get(it.source_id);
    const { id, project_id, created_at, updated_at, ...rest } = a;
    Assets.update(it.target_id, { ...rest, parent_id: a.parent_id ? (map.get(a.parent_id) || '') : '', params: remap(a.params || {}), versions: a.versions || [] });
    for (const rel of it.files) { const s = path.join(srcDir, rel); if (fs.existsSync(s) && fs.statSync(s).isFile()) { fs.mkdirSync(path.dirname(path.join(dstDir, rel)), { recursive: true }); fs.copyFileSync(s, path.join(dstDir, rel)); files++; } }
  }
  // 项目级资产数据整份重抄（源是唯一源头），id 换成目标 id
  files += copyTree(path.join(srcDir, 'locations.json'), path.join(dstDir, 'locations.json'));
  files += copyTree(path.join(srcDir, 'scene_notes'), path.join(dstDir, 'scene_notes'));
  files += copyTree(path.join(srcDir, 'scene_master'), path.join(dstDir, 'scene_master'), (n) => n === 'mv');
  files += copyTree(path.join(srcDir, 'asset_gaps', 'gaps.json'), path.join(dstDir, 'asset_gaps', 'gaps.json'));
  const mvOverviews = copyMvOverviews(source, targetId);
  const idMap = new Map([[source, targetId], ...map]);
  let rewritten = 0;
  for (const p of ['locations.json', 'scene_notes', 'scene_master', path.join('asset_gaps', 'gaps.json')]) rewritten += rewriteIds(path.join(dstDir, p), idMap);
  if (archivedMapped.length) { const cur = new Set(((Projects.get(targetId) || {}).context || {})[ARCHIVED_ASSETS_KEY] || []); for (const id of archivedMapped) cur.add(id); Projects.setContextKey(targetId, ARCHIVED_ASSETS_KEY, [...cur]); }
  const now = Date.now();
  Projects.setContextKey ? Projects.setContextKey(targetId, SYNC_KEY, { source, map: Object.fromEntries(map), last_at: now }) : Projects.update(targetId, { context: { ...ctx, [SYNC_KEY]: { source, map: Object.fromEntries(map), last_at: now } } });
  return { dry_run: false, healed, mv_overviews: mvOverviews, archive_in_target: archivedMapped.length, matched_by_name: matchedByName, created: plan.filter((x) => x.action === 'create').length, updated: plan.filter((x) => x.action === 'update').length, files, rewritten, mapped: map.size, last_at: now, plan: plan.map(({ files: f, ...x }) => x) };
}

/** 复制项目时顺手记下映射，后面增量同步直接用（project-copy 调） */
export function recordCopyMap(targetId, source, map) {
  const m = Object.fromEntries([...map].filter(([k]) => k !== source));
  if (Projects.setContextKey) Projects.setContextKey(targetId, SYNC_KEY, { source, map: m, last_at: Date.now() });
}
