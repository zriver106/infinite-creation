// 剧情里穿戴变化（摘口罩、脱外套、摘帽子）的镜，换绑到对应的服装状态（总导 12-12）。
// 起因：12-28、12-29 提示词照剧情写了「口罩已摘下放兜里」，绑的服装资产却是「戴鸭舌帽和口罩」那版；
// 参考图和提示词打架，模型听参考图，把口罩画到了腿上（和否定句写警号同一类）。
// 出片前：提示词写明此刻不戴的东西，绑的服装资产里还有它 → 换绑到「<原服装>·<东西>已摘下」状态；
// 没有这个状态就进缺图单建一个（以原服装图为底只去掉这一样），本镜停在缺图等资产线出图，不拿旧图硬出。
import { Assets, Shots } from './db.js';
import { archivedIdSet, isArchivedAsset } from './asset-archive.js';
import { mergeGapList, createAssetSlots } from './asset-gaps.js';
import { withWriteContext } from './changelog.js';

const arr = (v) => (Array.isArray(v) ? v : (() => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } })());
const norm = (s) => String(s || '').replace(/[\s·・\-—_（）()【】\[\]]/g, '');

export const WEAR_ITEMS = [
  { en: /\b(?:face\s+)?mask\b/i, zh: '口罩', verb: '摘下' },
  { en: /\b(?:baseball\s+)?(?:cap|hat)\b/i, zh: '帽', label: '帽子', verb: '摘下' },
  { en: /\b(?:jacket|coat|blazer|suit jacket)\b/i, zh: '外套', verb: '脱下', alt: /外套|夹克|西装外套|大衣/ },
  { en: /\bglasses\b/i, zh: '眼镜', verb: '摘下' },
  { en: /\bscarf\b/i, zh: '围巾', verb: '摘下' },
  { en: /\btie\b/i, zh: '领带', verb: '摘下' },
  { en: /\bapron\b/i, zh: '围裙', verb: '摘下' },
  { en: /\bgloves?\b/i, zh: '手套', verb: '摘下' },
  { en: /\bhelmet\b/i, zh: '头盔', verb: '摘下' },
];
const OFF_RE = /\b(?:is|are|now|already|has been|have been)?\s*(?:off|removed|taken off|pulled off)\b|\bin (?:his|her|their) (?:pocket|hand|lap|bag)\b|\bno longer wears?\b|\bnot wearing\b|\bwithout (?:his|her|their|a|the)\b/i;

/** 提示词里写明此刻不戴的东西：[{ zh, label, verb }]。 */
export function itemsOffIn(prompt) {
  const out = new Map();
  for (const sent of String(prompt || '').split(/[.;\n]/)) {
    if (!OFF_RE.test(sent)) continue;
    for (const it of WEAR_ITEMS) {
      if (!it.en.test(sent)) continue;
      // 「without a cap」这类要紧挨着这件东西才算
      if (/\bwithout\b/i.test(sent) && !new RegExp('without (?:his|her|their|a|the)\\s+(?:\\w+\\s+)?' + it.en.source.replace(/\\b/g, ''), 'i').test(sent) && !/\boff\b|\bremoved\b|\bpocket\b|\bno longer\b|\bnot wearing\b/i.test(sent)) continue;
      out.set(it.zh, it);
    }
  }
  return [...out.values()];
}

const wears = (a, it) => {
  const t = String(a.name || '') + ' ' + String(a.description || '');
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

/**
 * 出片前跑：有图的目标状态直接换绑；没有的进缺图单建槽（以原服装图为底），返回 missing 列表由调用方让本镜停在缺图。
 * 返回 { rebound:[{from,to}], missing:[name] }。
 */
export function applyWearStates(projectId, shot, { jobId = '' } = {}) {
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
          requirement: '同「' + c.from.name + '」那一身（同一张脸、同样的衣服和颜色），只是' + (c.item.label || c.item.zh) + '已' + c.item.verb + '（剧情里' + c.item.verb + '之后的镜用）；其余全部照原资产，不加别的东西。',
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
