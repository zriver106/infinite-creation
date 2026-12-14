// 状态图跨阶段检查（总导 12-13 定：做，优先；J-015 第 6 条「一张状态图只管一个阶段」的自动检查）。
// 泥膜、伤妆、湿衣这类状态图：同一张图绑在写着不同阶段（苗头 / 满身 / 洗掉）的镜上，H3 只能照一张图画，
// 阶段就前后对不上（12-13 第24章脏污每镜多少不一；浴巾薄泥层那张在卫生间戏里靠文字「层更厚」跨阶段用）。
// 只报写得明确的：镜头画面写了阶段词才算；一镜里从苗头写到满身（正在变化，FX-015）不算某个阶段。
import { Assets, Shots } from './db.js';
import { archivedIdSet, isArchivedAsset } from './asset-archive.js';
import { mergeGapList, createAssetSlots } from './asset-gaps.js';
import { withWriteContext } from './changelog.js';

export const STATE_ASSET_RE = /污|泥|垢|血|伤|湿|浓妆|面具|汗|灰褐/;
const STAGE_RE = {
  clean: /洗掉|洗净|洗干净|冲掉|冲干净|洗完|擦干净|干干净净|恢复干净/,
  full: /满身|全身|浑身|厚厚|糊满|盖满|一身/,
  start: /苗头|刚冒|开始冒|渗出|冒出|隐约|一点点|薄薄一层|零星/,
};
export const STAGE_LABEL = { start: '苗头', full: '满身', clean: '洗掉' };

/** 一段文字写的是哪个阶段：洗掉优先（结果）；同时写了苗头和满身是变化中，返回 null */
export function stageOf(text) {
  const t = String(text || '');
  if (STAGE_RE.clean.test(t)) return 'clean';
  const f = STAGE_RE.full.test(t); const s = STAGE_RE.start.test(t);
  if (f && s) return null;
  return f ? 'full' : s ? 'start' : null;
}

const idsOf = (v) => { try { const a = Array.isArray(v) ? v : JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };

/**
 * shots：本章镜（idx、visual、costume_ids）；byId：资产 id → 资产。
 * 返回 [{ asset_id, name, stages: { full: [idx…], clean: [idx…] }, kind: 'clean_bound' | 'multi_stage', note }]
 */
export function stateStageProblems(shots, byId) {
  const per = new Map();
  for (const s of shots || []) {
    if (s.status === 'obsolete') continue;
    const st = stageOf(s.visual);
    if (!st) continue;
    for (const id of idsOf(s.costume_ids)) {
      const a = byId.get(id);
      if (!a || !STATE_ASSET_RE.test(String(a.name || ''))) continue;
      if (!per.has(id)) per.set(id, { asset: a, stages: {} });
      (per.get(id).stages[st] = per.get(id).stages[st] || []).push(s.idx);
    }
  }
  const out = [];
  for (const [id, { asset, stages }] of per) {
    const keys = Object.keys(stages);
    const label = keys.map((k) => STAGE_LABEL[k] + '（镜 ' + stages[k].join('、') + '）').join('、');
    if (stages.clean) out.push({ asset_id: id, name: asset.name, stages, kind: 'clean_bound', note: '画面写已经洗掉，却还绑着状态图「' + asset.name + '」：' + label + '；洗掉以后换绑干净的服装图' });
    else if (keys.length > 1) out.push({ asset_id: id, name: asset.name, stages, kind: 'multi_stage', note: '一张状态图「' + asset.name + '」跨了不同阶段：' + label + '；每个阶段出一张状态图分别绑（J-015 第 6 条）' });
  }
  return out;
}

// ── 出片口按阶段换绑（同 wear-state 的做法，总导 12-13：补 24-7 苗头阶段图）──
// 镜头画面写的是苗头，绑的状态图是满身那张（名字没标阶段的状态图按满身算）：换绑到「<状态图>（苗头阶段）」；
// 没有就进缺图单建槽（以满身那张为底，只画刚出现的程度），本镜停在缺图，不拿满身图硬出。写满身却绑着苗头图的换回去。洗掉的只报（换绑干净服装要看剧情）。

const TAG_RE = /（(苗头|满身|洗掉)阶段）$/;
const norm = (s) => String(s || '').replace(/\s+/g, '');
export function assetStage(a) {
  const m = String((a && a.name) || '').match(TAG_RE);
  if (m) return Object.keys(STAGE_LABEL).find((k) => STAGE_LABEL[k] === m[1]);
  return stageOf(a && a.name) || 'full';
}
const baseNameOf = (name) => String(name || '').replace(TAG_RE, '');

/** 纯函数：这一镜要换的状态图 [{ from, target, have }]（have＝目标名已有的资产，没有为 null）。 */
export function stageSwaps(shot, assets) {
  const st = stageOf(shot && shot.visual);
  if (!st || st === 'clean') return [];
  const byName = new Map((assets || []).map((a) => [norm(a.name), a]));
  const swaps = [];
  for (const id of idsOf(shot.costume_ids)) {
    const a = (assets || []).find((x) => x.id === id);
    if (!a || !STATE_ASSET_RE.test(String(a.name || ''))) continue;
    const have = assetStage(a);
    if (have === st) continue;
    let target = '';
    if (st === 'start' && have === 'full') target = baseNameOf(a.name) + '（苗头阶段）';
    else if (st === 'full' && have === 'start') target = baseNameOf(a.name);
    if (target) swaps.push({ from: a, target, have: byName.get(norm(target)) || null });
  }
  return swaps;
}

/** 满身状态图的描述里写的「以「X」定稿为底」：X 是没沾上这个状态的干净那身，苗头阶段图从它往上加（12-13 24-7：从满身那张往回擦，三轮都擦不干净）。 */
export function cleanBaseOf(full, assets = []) {
  const m = /以「([^」]+)」(?:定稿)?为底/.exec(String((full && full.description) || ''));
  if (!m) return null;
  const want = norm(m[1]);
  return assets.find((a) => a && a.id !== full.id && a.image_path && !isArchivedAsset(a) && norm(a.name) === want) || null;
}

/** 缺图单一行：苗头阶段图。有干净那身就以它为底往上加一两处，满身那张只作颜色质地参照；没有才以满身那张为底。出片口换绑和章节资产检查共用。 */
export function startSlotRow(projectId, base, visual, where, clean = null) {
  if (clean) return {
    kind: base.category === 'costume' ? 'costume' : base.category, name: baseNameOf(base.name) + '（苗头阶段）',
    requirement: '以「' + clean.name + '」为底：同一个人、同一身衣服、同一张脸、同样干净；只在一两处小范围加上很淡的「' + baseNameOf(base.name).split('·').pop() + '」，颜色和质地照「' + base.name + '」，其余皮肤和衣服保持干净不变' + (visual ? '（剧情：' + String(visual).slice(0, 160) + '）' : ''),
    reason: where + '画面写的是苗头阶段，绑的「' + base.name + '」是满身那张，一张状态图跨阶段（J-015 第 6 条）',
    base_ref: { project_id: projectId, asset_id: clean.id, name: clean.name },
  };
  return {
    kind: base.category === 'costume' ? 'costume' : base.category, name: baseNameOf(base.name) + '（苗头阶段）',
    requirement: '以「' + base.name + '」为底：同一个人、同一身衣服、同一张脸，只画这个状态刚出现的程度——只在一两处小范围、很淡，其余皮肤和衣服都还是正常的' + (visual ? '（剧情：' + String(visual).replace(/\s+/g, ' ').slice(0, 120) + '）' : '') + '。',
    reason: where + '画面写的是苗头阶段，绑的「' + base.name + '」是满身那张，一张状态图跨阶段（J-015 第 6 条）',
    base_ref: { project_id: projectId, asset_id: base.id, name: base.name },
  };
}

export function applyStageStates(projectId, shot, { jobId = '' } = {}) {
  const res = { rebound: [], missing: [] };
  const assets = Assets.list(projectId).filter((a) => !isArchivedAsset(a));
  const swaps = stageSwaps(shot, assets);
  if (!swaps.length) return res;
  const byName = new Map(assets.map((a) => [norm(a.name), a]));
  const staleBefore = String(shot.plan_stale || '');
  withWriteContext('job:state-stage', () => {
    const need = swaps.filter((s) => !byName.has(norm(s.target)) && /（苗头阶段）$/.test(s.target));
    if (need.length) {
      mergeGapList(projectId, { items: need.map((s) => startSlotRow(projectId, s.from, shot.visual, '第' + shot.chapter + '第' + shot.idx + '镜', cleanBaseOf(s.from, assets))) }, { job_id: jobId || 'state-stage' });
      const made = createAssetSlots(projectId, { archivedIds: [...archivedIdSet(projectId)], jobId: jobId || 'state-stage' });
      for (const x of (made.doc.items || [])) if (x.asset_id && x.status !== 'void') { const a = Assets.get(x.asset_id); if (a) byName.set(norm(a.name), a); }
    }
    let cur = idsOf((Shots.get(shot.id) || shot).costume_ids);
    for (const s of swaps) {
      const to = byName.get(norm(s.target));
      if (!to) { res.missing.push(s.target); continue; }
      if (!to.image_path) res.missing.push(s.target);
      if (cur.includes(s.from.id)) { cur = cur.map((x) => (x === s.from.id ? to.id : x)); res.rebound.push({ from: s.from.name, to: to.name }); }
    }
    if (res.rebound.length) Shots.update(shot.id, { costume_ids: [...new Set(cur)] });
  });
  // 换绑跟着画面阶段走，不算「绑定改过」，不标提示词过期（同 wear-state）
  const now = Shots.get(shot.id);
  if (now && String(now.plan_stale || '') !== staleBefore && typeof Shots.setPlanFields === 'function') Shots.setPlanFields(shot.id, { plan_stale: staleBefore });
  return res;
}
