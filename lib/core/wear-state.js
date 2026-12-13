// 剧情里穿戴变化（摘口罩、脱外套、摘帽子）的镜，换绑到对应的服装状态（总导 12-12）。
// 起因：12-28、12-29 提示词照剧情写了「口罩已摘下放兜里」，绑的服装资产却是「戴鸭舌帽和口罩」那版；
// 参考图和提示词打架，模型听参考图，把口罩画到了腿上（和否定句写警号同一类）。
// 出片前：提示词写明此刻不戴的东西，绑的服装资产里还有它 → 换绑到「<原服装>·<东西>已摘下」状态；
// 没有这个状态就进缺图单建一个（以原服装图为底只去掉这一样），本镜停在缺图等资产线出图，不拿旧图硬出。
import { Assets, Shots } from './db.js';
import { archivedIdSet, isArchivedAsset } from './asset-archive.js';
import { mergeGapList, createAssetSlots, getGapList } from './asset-gaps.js';
import { withWriteContext } from './changelog.js';

const arr = (v) => (Array.isArray(v) ? v : (() => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } })());
const norm = (s) => String(s || '').replace(/[\s·・\-—_（）()【】\[\]]/g, '');

export const WEAR_ITEMS = [
  // bare：正面写法写「此刻没戴」（规则书要求正面写法，12-12 12-28 重写后写的是 face is uncovered, nose and mouth fully visible）
  { en: /\b(?:face\s+)?mask\b/i, zh: '口罩', verb: '摘下', bare: /\b(?:(?:his|her|their)\s+)?(?:face|nose and mouth|mouth and nose)\s+(?:is\s+|are\s+)?(?:fully\s+|completely\s+|clearly\s+)?(?:uncovered|bare|exposed|visible)\b/i },
  { en: /\b(?:baseball\s+)?(?:cap|hat)\b/i, zh: '帽', label: '帽子', verb: '摘下', bare: /\bbare[- ]?headed\b/i },
  { en: /\b(?:jacket|coat|blazer|suit jacket)\b/i, zh: '外套', verb: '脱下', alt: /外套|夹克|西装外套|大衣/ },
  { en: /\bglasses\b/i, zh: '眼镜', verb: '摘下' },
  { en: /\bscarf\b/i, zh: '围巾', verb: '摘下' },
  { en: /\btie\b/i, zh: '领带', verb: '摘下' },
  { en: /\bapron\b/i, zh: '围裙', verb: '摘下' },
  { en: /\bgloves?\b/i, zh: '手套', verb: '摘下' },
  { en: /\bhelmet\b/i, zh: '头盔', verb: '摘下' },
];
// 只认明确的摘下、脱下动作或状态，且要落在这件东西上（总导 12-12 5-1：「off-white」里的 off、「no glasses」被当成眼镜已摘下）：
// 已是摘下状态：took off his cap / removed the mask / his mask is off / mask pulled down / mask stuffed in his pocket / no longer wearing the mask / 摘下口罩 / 口罩已摘下
// 「no X」「without X」「not wearing X」「不戴 X」只是说本来不戴，不算摘下。
const W = '(?:[\\w-]+\\s+){0,2}';
const OWN = '(?:(?:his|her|their|the|a|its)\\s+)?';
const offPatterns = (it) => {
  const E = it.en.source;
  return [
    new RegExp('\\b(?:took|taken|pulled|removed|slipped)\\s+(?:off\\s+|down\\s+)?' + OWN + W + E, 'i'),
    new RegExp(E + '\\s+' + W + '(?:is\\s+|are\\s+|was\\s+|were\\s+|now\\s+|already\\s+|has been\\s+|have been\\s+)*(?:off(?![\\w-])|removed\\b|taken off\\b|pulled (?:off|down)\\b|tugged down\\b|lowered\\b)', 'i'),
    new RegExp(E + '\\s+' + W + '(?:\\w+\\s+)?(?:tucked|stuffed|shoved|folded|held|hanging)?\\s*in (?:his|her|their) (?:pocket|hand|lap|bag)\\b', 'i'),
    new RegExp('\\bno longer (?:wears?|wearing)\\s+' + OWN + W + E, 'i'),
    ...(it.bare ? [it.bare] : []),
  ];
};
const ZH_OFF = (zh) => new RegExp('(?:摘下|摘掉|脱下|脱掉|取下|拿下)(?:了)?[^，。；,.;]{0,4}' + zh + '|' + zh + '(?:已|已经)?(?:摘下|摘掉|脱下|脱掉|取下|拉到下巴)');

// 同一条提示词里又写了这件东西正戴着（mask over his nose、wearing the cap、cap pulled low）：是镜中途才摘，开场还戴着，参考图不换
const onPatterns = (it) => {
  const E = it.en.source;
  return [
    new RegExp(E + '\\s+' + W + '(?:over|covering|on)\\s+(?:(?:his|her|their)\\s+)?(?:nose|mouth|face|eyes|head)', 'i'),
    new RegExp(E + '\\s+(?:pulled|tugged)\\s+low\\b', 'i'),
    new RegExp('(?<!no longer )(?<!not )(?<!n\'t )\\bwear(?:s|ing)?\\s+' + OWN + W + E, 'i'),
    // 本镜里正在摘（pulls off / removes / takes off，现在时动作）：开场还戴着
    new RegExp('\\b(?:takes|taking|pulls|pulling|removes|removing|slips|slipping|peels|peeling|unhooks|unhooking)\\s+(?:off\\s+|down\\s+)?' + OWN + W + E, 'i'),
    new RegExp('\\b(?:still|now) (?:has|have) ' + OWN + W + E + '\\s+on\\b', 'i'),
  ];
};

/** 提示词里写明此刻已摘下、脱下的东西：[{ zh, label, verb }]。镜中途才摘的（同一提示词里又写着正戴着）不算。 */
export function itemsOffIn(prompt) {
  const out = new Map();
  const sents = String(prompt || '').split(/[.;\n]/);
  for (const it of WEAR_ITEMS) {
    if (!sents.some((t) => offPatterns(it).some((re) => re.test(t)) || ZH_OFF(it.zh).test(t))) continue;
    if (sents.some((t) => onPatterns(it).some((re) => re.test(t)))) continue;
    out.set(it.zh, it);
  }
  return [...out.values()];
}

// 原服装资产正面写了戴着这样东西才算（「不戴眼镜」「无口罩」不算）；名字里已是摘下状态的也不算
const NEG_ZH = (zh) => new RegExp('(?:不戴|没戴|未戴|不带|没带|不穿|没穿|无|没有|不系|没系)(?:着)?[^，。；、,]{0,2}' + zh, 'g');
const wears = (a, it) => {
  const strip = (x) => String(x || '').replace(NEG_ZH(it.zh), '').replace(/\bno\s+(?:\w+\s+)?(?:glasses|mask|cap|hat|jacket|coat|scarf|tie|apron|gloves?|helmet)\b/gi, '');
  const t = strip(a.name) + ' ' + strip(a.description);
  const hit = it.alt ? it.alt.test(t) : t.includes(it.zh);
  if (!hit) return false;
  return !new RegExp('(?:' + it.zh + ')(?:已)?(?:摘下|脱下|摘了|拉到下巴)|(?:摘下|脱下|不戴|没戴)(?:了)?' + it.zh).test(String(a.name || ''));
};

/**
 * 本镜要换绑的服装状态。返回 [{ from, item, target, have }]：from 原服装资产，target 目标状态名，have 已有的目标资产（可能没图）。
 */
export function wearConflicts(shot, assets) {
  if (!shot || shot.mode === 'ui_insert') return [];
  const off = itemsOffIn(shot.video_prompt);
  if (!off.length) return [];
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  const out = [];
  for (const id of arr(shot.costume_ids)) {
    const a = byId.get(id); if (!a) continue;
    for (const it of off) {
      if (!wears(a, it)) continue;
      const target = a.name + '·' + (it.label || it.zh) + '已' + it.verb.slice(0, 1) + '下';
      const have = (assets || []).find((x) => x && x.category === a.category && norm(x.name) === norm(target) && !isArchivedAsset(x)) || null;
      out.push({ from: a, item: it, target, have });
    }
  }
  return out;
}

const STATE_NAME_RE = /·[^·]+已(?:摘|脱)下$/;

/**
 * 换绑纠错（总导 12-12 5-1：「no glasses」被当成摘下，误建了「…·眼镜已摘下」并换绑）：本镜绑着的摘下状态是换绑自动建的
 * （缺图单那行有 base_ref），按现行判定本镜不该换的——换回原服装；没有别的镜还绑着它，就把缺图单那行作废、没图的槽归档，不再出图。
 * 返回 [{ from, to }]（from 摘下状态名，to 原服装名）。
 */
export function undoStaleWearStates(projectId, shot, deps = {}) {
  // 换回原服装也是跟着提示词走的，不标提示词过期（同上）；注入 deps 的测试路径不碰库
  if (deps && deps.update) return undoStaleWearStatesInner(projectId, shot, deps);
  return keepPlanStale(shot, () => undoStaleWearStatesInner(projectId, shot, deps));
}
function undoStaleWearStatesInner(projectId, shot, deps = {}) {
  const d = { assets: () => Assets.list(projectId), shots: () => Shots.list(projectId), gaps: () => getGapList(projectId),
    update: (id, patch) => Shots.update(id, patch), voidRow: (row, why) => mergeGapList(projectId, { voids: [{ name: row.name, kind: row.kind, reason: why }] }, { job_id: 'wear-state-undo' }),
    archive: (id) => Assets.update(id, { status: 'archived', error: '换绑误判，已作废（不出图）' }), ...deps };
  const cur = arr(shot && shot.costume_ids);
  if (!cur.length) return [];
  const all = d.assets();
  const byId = new Map(all.map((a) => [a.id, a]));
  const live = all.filter((a) => !isArchivedAsset(a));
  const rows = (d.gaps().items || []).filter((x) => x.asset_id && x.base_ref && x.base_ref.asset_id && x.status !== 'void');
  const out = []; let ids = cur.slice();
  for (const id of cur) {
    const a = byId.get(id);
    if (!a || !STATE_NAME_RE.test(String(a.name || ''))) continue;
    const row = rows.find((x) => x.asset_id === id);
    // 底图登记可能被换成了人物的脸（老数据）：按要求里「同「X」那一身」找回原服装
    let base = row && byId.get(row.base_ref.asset_id);
    if (base && base.category !== a.category) { const m = String(row.requirement || '').match(/同「([^」]+)」那一身/); base = m ? live.find((x) => x.name === m[1] && x.category === a.category) : null; }
    if (!base || isArchivedAsset(base)) continue;
    const want = wearConflicts({ ...shot, costume_ids: [base.id] }, live).some((c) => norm(c.target) === norm(a.name));
    if (want) continue;
    ids = ids.map((x) => (x === id ? base.id : x));
    out.push({ from: a.name, to: base.name, id, row, image: !!a.image_path });
  }
  if (!out.length) return [];
  withWriteContext('job:wear-state-undo', () => {
    d.update(shot.id, { costume_ids: [...new Set(ids)] });
    const others = d.shots().filter((s) => s.id !== shot.id && s.status !== 'obsolete');
    for (const x of out) {
      if (others.some((s) => arr(s.costume_ids).includes(x.id))) continue;
      d.voidRow(x.row, '换绑误判：提示词并没写此刻已' + (x.from.includes('脱下') ? '脱下' : '摘下') + '（否定句或镜中途才摘），换回「' + x.to + '」');
      if (!x.image) d.archive(x.id);
    }
  });
  return out.map(({ from, to }) => ({ from, to }));
}

/**
 * 出片前跑：有图的目标状态直接换绑；没有的进缺图单建槽（以原服装图为底），返回 missing 列表由调用方让本镜停在缺图。
 * 返回 { rebound:[{from,to}], missing:[name] }。
 */
export function applyWearStates(projectId, shot, { jobId = '' } = {}) {
  // 换绑 / 换回服装状态是跟着提示词走的（提示词已写明此刻摘下或戴着）：不算「绑定改过」，不标提示词过期
  // （12-12 12-28：出片口换绑后标了过期，下一次出片又被「重写提示词后才能出片」拒）
  return keepPlanStale(shot, () => applyWearStatesInner(projectId, shot, { jobId }));
}
function keepPlanStale(shot, fn) {
  const staleBefore = String(((shot && Shots.get(shot.id)) || shot || {}).plan_stale || '');
  try { return fn(); } finally {
    const now = shot && Shots.get(shot.id);
    if (now && String(now.plan_stale || '') !== staleBefore && typeof Shots.setPlanFields === 'function') Shots.setPlanFields(shot.id, { plan_stale: staleBefore });
  }
}
function applyWearStatesInner(projectId, shot, { jobId = '' } = {}) {
  const undone = undoStaleWearStates(projectId, shot);
  if (undone.length) shot = Shots.get(shot.id) || shot;
  const assets = Assets.list(projectId).filter((a) => !isArchivedAsset(a));
  const cs = wearConflicts(shot, assets);
  const res = { rebound: [], missing: [] };
  if (!cs.length) return res;
  withWriteContext('job:wear-state', () => {
    const need = cs.filter((c) => !c.have);
    if (need.length) {
      mergeGapList(projectId, {
        items: need.map((c) => ({
          kind: c.from.category === 'costume' ? 'costume' : c.from.category, name: c.target,
          requirement: '以「' + c.from.name + '」为底：同「' + c.from.name + '」那一身（同一张脸、同样的衣服和颜色），只是' + (c.item.label || c.item.zh) + '已' + c.item.verb + '（剧情里' + c.item.verb + '之后的镜用）；其余全部照原资产，不加别的东西。',
          reason: '第' + shot.chapter + '第' + shot.idx + '镜提示词写明此刻' + (c.item.label || c.item.zh) + '已' + c.item.verb + '，绑的「' + c.from.name + '」参考图还带着它，模型照参考图画',
          base_ref: { project_id: projectId, asset_id: c.from.id, name: c.from.name },
        })),
      }, { job_id: jobId || 'wear-state' });
      const made = createAssetSlots(projectId, { archivedIds: [...archivedIdSet(projectId)], jobId: jobId || 'wear-state' });
      const rows = new Map((made.doc.items || []).filter((x) => x.asset_id && x.status !== 'void').map((x) => [norm(x.name), x.asset_id]));
      for (const c of need) { const aid = rows.get(norm(c.target)); if (aid) c.have = Assets.get(aid); }
    }
    let ids = arr((Shots.get(shot.id) || shot).costume_ids);
    for (const c of cs) {
      if (!c.have) { res.missing.push(c.target); continue; }
      if (!c.have.image_path) res.missing.push(c.target);
      if (ids.includes(c.from.id)) { ids = ids.map((x) => (x === c.from.id ? c.have.id : x)); res.rebound.push({ from: c.from.name, to: c.have.name }); }
    }
    if (res.rebound.length) Shots.update(shot.id, { costume_ids: [...new Set(ids)] });
  });
  return res;
}
