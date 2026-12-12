// 自动绑场景（12-12 审片类 5：同地点陈设跳，85+ 镜 scene_ids 为空——拆镜时场景名和资产名对不上就留空，规则书 J-004 的门禁代码里一直没有）。
// 没绑场景的镜（屏幕插入镜除外）按场头地点找场景母本，顺序：
//   ① 本章同一场头（scene_name 一字不差）已绑的镜，取 idx 最近那镜的绑定；
//   ② 地点表（locations.json）里名字或别名对上的那一行，取它的变体里本项目绑得最多的；
//   ③ 别章同一地点已绑的镜，取绑得最多的那套；
//   ④ 都没有：缺图单加一行场景母本（kind=scene），建资产槽，绑上这个槽——资产线按缺图单出图、审图（不手工出图）。
// 只加不改：已绑场景的镜不动。写入走 Shots.update，带来源，变更记录可查。
import { Assets, Shots } from './db.js';
import { archivedIdSet, isArchivedAsset } from './asset-archive.js';
import { getLocations } from './locations.js';
import { mergeGapList, createAssetSlots } from './asset-gaps.js';
import { withWriteContext } from './changelog.js';

const arr = (v) => (Array.isArray(v) ? v : (() => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } })());
const norm = (s) => String(s || '').replace(/[\s·・\-—_（）()【】\[\]]/g, '');
/** 场头「【第3场｜夜｜乐安街出租屋·六楼楼道门口】」→「乐安街出租屋·六楼楼道门口」 */
export function placeOf(sceneName) {
  return String(sceneName || '').replace(/^【|】$/g, '').split(/[｜|]/).pop().trim();
}
const chNo = (t) => Number((String(t || '').match(/\d+/) || [0])[0]);

// 括号里的「·」不算分段（「鹭城城市道路（A6行车过场·通用）」是一个地点名）
export const segsOf = (place) => String(place || '').replace(/（[^）]*）|\([^)]*\)/g, (m) => m.replace(/[·・]/g, '')).split(/[·・]/).map((x) => x.trim()).filter(Boolean);
const base = (n) => norm(String(n || '').replace(/（[^）]*）|\([^)]*\)/g, ''));

/** 地点表里对上的那一行：全名、别名一字不差最优先；其次第一段等于行名或别名（去括号）；再次地点以行名开头。多行对上取名字最长的。 */
export function locationRowOf(place, rows) {
  const p = norm(place); if (!p) return null;
  const s0 = base(segsOf(place)[0] || '');
  let best = null; let bestLen = 0;
  for (const r of rows || []) {
    for (const n of [r.name, ...(r.aliases || [])].filter(Boolean)) {
      const k = norm(n); const kb = base(n); if (!k) continue;
      const len = k === p ? 2000 + k.length : (kb && kb === s0 ? 1000 + kb.length : (n === r.name && kb.length >= 2 && p.startsWith(kb) ? kb.length : 0));
      if (len > bestLen) { best = r; bestLen = len; }
    }
  }
  return best;
}

/**
 * 算出每个没绑场景的镜该绑什么（不写）。返回 { plan:[{shot, ids, how}], missing:[{place, shots}] }。
 * deps 给测试用：{ shots, assets, locations }。
 */
export function planSceneBinds(projectId, { chapter = '' } = {}, deps = {}) {
  const archived = deps.assets ? new Set() : archivedIdSet(projectId);
  const assets = (deps.assets || Assets.list(projectId)).filter((a) => a.category === 'scene' && !isArchivedAsset(a, archived) && a.status !== 'dropped');
  const live = new Set(assets.map((a) => a.id));
  const shots = (deps.shots || Shots.list(projectId)).filter((s) => s.status !== 'deleted' && s.status !== 'obsolete');
  const rows = (deps.locations || getLocations(projectId)).rows || [];
  const liveIds = (s) => arr(s.scene_ids).filter((id) => live.has(id));
  const bound = shots.filter((s) => liveIds(s).length);
  const useCount = new Map();
  for (const s of bound) for (const id of liveIds(s)) useCount.set(id, (useCount.get(id) || 0) + 1);
  const mostCommon = (list) => {
    const c = new Map();
    for (const s of list) { const k = JSON.stringify(liveIds(s)); c.set(k, (c.get(k) || 0) + 1); }
    let best = null; let n = 0; for (const [k, v] of c) if (v > n) { best = k; n = v; }
    return best ? JSON.parse(best) : null;
  };
  const plan = []; const missing = new Map();
  for (const s of shots) {
    if (chapter && s.chapter !== chapter) continue;
    if (liveIds(s).length) continue;
    // 屏幕插入镜的场景只当虚化垫底（12-12 13-35、37 没绑场景，垫成纯黑、深蓝底，和前后实拍脱节）：只照本章同场已绑的镜绑，不进缺图单
    const insert = s.mode === 'ui_insert';
    const place = placeOf(s.scene_name);
    if (!place) continue;
    // ①
    const same = bound.filter((b) => b.chapter === s.chapter && b.scene_name === s.scene_name);
    if (same.length) {
      const near = same.slice().sort((a, b) => Math.abs(a.idx - s.idx) - Math.abs(b.idx - s.idx))[0];
      plan.push({ shot: s, ids: liveIds(near), how: '本章同场第' + near.idx + '镜' }); continue;
    }
    if (insert) continue;
    // ② 变体要含场头里地点名之后的每一段（「后院·杂草」只认带「后院」「杂草」的变体，不拿客厅凑）；时段（夜、白天…）对上优先，再看绑得多
    const row = locationRowOf(place, rows);
    let gapName = place;
    if (row) {
      const rowKeys = [row.name, ...(row.aliases || [])].flatMap((n) => [norm(n), base(n)]).filter(Boolean);
      // 地点名之后的各段（别名只用来认第一段：别名里有「门岗」「前院」，不能拿它把子地点吃掉）
      const segs = segsOf(place).map(norm).filter(Boolean);
      const sub = segs.length > 1 && rowKeys.some((k) => k === segs[0] || segs[0].includes(k) || k.includes(segs[0])) ? segs.slice(1) : segs.filter((x) => !rowKeys.includes(x));
      const time = (String(s.scene_name || '').match(/白天|夜|傍晚|清晨|早上|上午|中午|下午|黄昏|深夜|凌晨/g) || []);
      const fits = (row.variants || []).filter((v) => sub.every((x) => norm(v.name).includes(x)));
      const score = (v) => time.filter((t) => String(v.name).includes(t)).length * 1000 + (useCount.get(v.asset_id) || 0) - (/空场|多视角/.test(v.name) ? 0.5 : 0);
      const liveFits = fits.filter((v) => v.asset_id && live.has(v.asset_id)).sort((a, b) => score(b) - score(a));
      if (liveFits.length) { plan.push({ shot: s, ids: [liveFits[0].asset_id], how: '地点表 ' + (row.id || row.name) + '「' + liveFits[0].name + '」' }); continue; }
      if (fits.length) gapName = fits.sort((a, b) => score(b) - score(a))[0].name;   // 地点表写了这个变体、还没出图：缺图单用它的名字，建槽后地点表自动回填
    }
    // ③
    const sameLoc = bound.filter((b) => norm(placeOf(b.scene_name)) === norm(place));
    const pick = mostCommon(sameLoc.slice().sort((a, b) => Math.abs(chNo(a.chapter) - chNo(s.chapter)) - Math.abs(chNo(b.chapter) - chNo(s.chapter))));
    if (pick && pick.length) { plan.push({ shot: s, ids: pick, how: '同地点' }); continue; }
    // ④
    const m = missing.get(norm(gapName)) || { place: gapName, shots: [] };
    m.shots.push(s); missing.set(norm(gapName), m);
  }
  return { plan, missing: [...missing.values()] };
}

/**
 * 写入：按 planSceneBinds 绑上；缺母本的地点进缺图单、建资产槽并绑槽。
 * 返回 { bound:[{shot, how}], slots:[{place, asset_id, shots}] }。
 */
export function autoBindScenes(projectId, { chapter = '', jobId = '', dryRun = false } = {}) {
  const { plan, missing } = planSceneBinds(projectId, { chapter });
  const label = (s) => s.chapter + '第' + s.idx + '镜';
  if (dryRun) return { bound: plan.map((p) => ({ shot: label(p.shot), how: p.how, ids: p.ids })), slots: missing.map((m) => ({ place: m.place, shots: m.shots.map(label) })), dry_run: true };
  const bound = []; const slots = [];
  withWriteContext('scene-autobind', () => {
    for (const p of plan) { Shots.update(p.shot.id, { scene_ids: p.ids }); bound.push({ shot: label(p.shot), how: p.how }); }
    if (missing.length) {
      mergeGapList(projectId, {
        items: missing.map((m) => ({
          kind: 'scene', name: m.place,
          requirement: '场景母本「' + m.place + '」：空场，按剧本场头和原著写陈设、门窗朝向、光线；同地点各镜共用这一套。',
          reason: '自动绑场景时没找到母本（' + m.shots.slice(0, 4).map(label).join('、') + (m.shots.length > 4 ? ' 等 ' + m.shots.length + ' 镜' : '') + '）',
        })),
      }, { job_id: jobId || 'scene-autobind' });
      const res = createAssetSlots(projectId, { archivedIds: [...archivedIdSet(projectId)], jobId: jobId || 'scene-autobind' });
      const rowsByName = new Map((res.doc.items || []).filter((x) => x.asset_id && x.status !== 'void').map((x) => [norm(x.name), x.asset_id]));
      for (const m of missing) {
        const aid = rowsByName.get(norm(m.place));
        if (!aid) continue;
        for (const s of m.shots) Shots.update(s.id, { scene_ids: [aid] });
        slots.push({ place: m.place, asset_id: aid, shots: m.shots.map(label) });
      }
    }
  }, { chapter, job_id: jobId });
  return { bound, slots };
}
