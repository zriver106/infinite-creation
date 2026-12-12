// 手持道具没绑资产（12-12 审片类 7：第22章 15、17 画面写许曼宁摸出手机、拇指停在暗屏上，只绑了小包，
// 模型只认有参考图的小包，手机一次没画出来）。
// 画面行里有人「拿／握／摸出／递…」一件常见手持物，绑的道具（UI 母版不算）名字里却没有这件东西：
//   预检只报；写提示词前，本章剧本里写到了这件东西就进缺图单建道具槽并绑上，资产线出图、审图（不手工出图）。
import { Assets, Shots, Chapters } from './db.js';
import { archivedIdSet, isArchivedAsset } from './asset-archive.js';
import { mergeGapList, createAssetSlots } from './asset-gaps.js';
import { withWriteContext } from './changelog.js';

const arr = (v) => (Array.isArray(v) ? v : (() => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } })());
const norm = (s) => String(s || '').replace(/[\s·・\-—_（）()【】\[\]]/g, '');

export const HELD_NOUNS = ['车钥匙', '钥匙', '手机', '文件夹', '合同', '银行卡', '钱包', '平板', '信封', '酒杯', '打火机', '房卡', '遥控器', '名片', '支票'];
const VERB = '(?:拿着|拿出|拿起|握着|握住|攥着|攥紧|捏着|举着|举起|掏出|摸出|递过|递给|接过|翻开|划开|按亮|攥|握|拿|捏|举|递)';
const isUi = (a) => /UI母版|UI 母版/.test(String((a && a.name) || ''));

/** 画面里有人拿着的常见手持物：[{ owner, noun, name }]；owner 取同一句里离动作最近的、本镜在画人物的名字。 */
export function heldPropsOf(visual, names = []) {
  const out = new Map();
  const nouns = HELD_NOUNS.join('|');
  for (const sent of String(visual || '').split(/[。！？\n]/)) {
    const re = new RegExp(VERB + '[^。，；！？]{0,10}?(' + nouns + ')', 'g');
    let m;
    while ((m = re.exec(sent))) {
      const noun = m[1];
      const before = sent.slice(0, m.index);
      let owner = names.find((n) => sent.includes(n + '的' + noun)) || '';
      if (!owner) { let best = -1; for (const n of names) { const i = before.lastIndexOf(n); if (i > best) { best = i; owner = n; } } }
      if (!owner) continue;
      out.set(owner + '的' + noun, { owner, noun, name: owner + '的' + noun });
    }
  }
  return [...out.values()];
}

/** 本镜手持道具缺口：画面点名、绑的道具里没有这件（UI 母版不算）。 */
export function heldPropGaps(shot, byId) {
  if (!shot || shot.mode === 'ui_insert') return [];
  const names = arr(shot.character_ids).map((id) => byId.get(id)).filter(Boolean).map((a) => String(a.name).split('·')[0]);
  const props = arr(shot.prop_ids).map((id) => byId.get(id)).filter((a) => a && !isUi(a)).map((a) => norm(a.name));
  return heldPropsOf(shot.visual, names).filter((h) => !props.some((n) => n.includes(norm(h.noun))));
}

/**
 * 写提示词前跑：本章在用镜的手持道具缺口，剧本里写到这件东西的，进缺图单建道具槽并绑上（只加不改）。
 * 返回 { bound:[{shot_id,idx,name}], slots:[name], skipped:[{idx,name,why}] }。dryRun 只算不写。
 */
export function autoPropSlots(projectId, { chapter, jobId = '', dryRun = false } = {}) {
  const assets = Assets.list(projectId).filter((a) => !isArchivedAsset(a));
  const byId = new Map(assets.map((a) => [a.id, a]));
  const ch = Chapters.list(projectId).find((c) => c.title === chapter);
  const script = String((ch && ch.script) || '');
  const shots = Shots.list(projectId).filter((s) => s.chapter === chapter && !['deleted', 'obsolete'].includes(s.status));
  const want = new Map(); const skipped = [];
  for (const s of shots) {
    for (const g of heldPropGaps(s, byId)) {
      if (!script.includes(g.noun)) { skipped.push({ idx: s.idx, name: g.name, why: '剧本没写到' }); continue; }
      const have = assets.find((a) => !isUi(a) && norm(a.name) === norm(g.name));
      const row = want.get(g.name) || { ...g, asset: have || null, shots: [] };
      row.shots.push(s); want.set(g.name, row);
    }
  }
  const res = { bound: [], slots: [], skipped };
  if (!want.size || dryRun) { for (const r of want.values()) for (const s of r.shots) res.bound.push({ shot_id: s.id, idx: s.idx, name: r.name, dry: true }); return res; }
  withWriteContext('job:prop-autoslot', () => {
    const missing = [...want.values()].filter((r) => !r.asset);
    if (missing.length) {
      mergeGapList(projectId, {
        items: missing.map((r) => ({
          kind: 'prop', name: r.name,
          requirement: '道具「' + r.name + '」：按剧本和原著写外观（款式、颜色、大小），' + r.owner + '手里拿着时用；屏幕内容另有 UI 母版，不画在这张里。',
          reason: '画面写了' + r.owner + '拿着' + r.noun + '，没绑道具（' + r.shots.map((s) => '第' + s.idx + '镜').join('、') + '）',
        })),
      }, { job_id: jobId || 'prop-autoslot' });
      const made = createAssetSlots(projectId, { archivedIds: [...archivedIdSet(projectId)], jobId: jobId || 'prop-autoslot' });
      const rows = new Map((made.doc.items || []).filter((x) => x.asset_id && x.status !== 'void').map((x) => [norm(x.name), x.asset_id]));
      for (const r of missing) { const aid = rows.get(norm(r.name)); if (aid) { r.asset = { id: aid }; res.slots.push(r.name); } }
    }
    for (const r of want.values()) {
      if (!r.asset) continue;
      for (const s of r.shots) {
        const cur = Shots.get(s.id); if (!cur) continue;
        const ids = arr(cur.prop_ids); if (ids.includes(r.asset.id)) continue;
        Shots.update(s.id, { prop_ids: [...ids, r.asset.id] });
        res.bound.push({ shot_id: s.id, idx: s.idx, name: r.name });
      }
    }
  });
  return res;
}
