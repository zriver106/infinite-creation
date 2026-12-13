// 状态图跨阶段检查（总导 12-13 定：做，优先；J-015 第 6 条「一张状态图只管一个阶段」的自动检查）。
// 泥膜、伤妆、湿衣这类状态图：同一张图绑在写着不同阶段（苗头 / 满身 / 洗掉）的镜上，H3 只能照一张图画，
// 阶段就前后对不上（12-13 第24章脏污每镜多少不一；浴巾薄泥层那张在卫生间戏里靠文字「层更厚」跨阶段用）。
// 只报写得明确的：镜头画面写了阶段词才算；一镜里从苗头写到满身（正在变化，FX-015）不算某个阶段。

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
