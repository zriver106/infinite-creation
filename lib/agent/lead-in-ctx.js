// 承接上一镜 22 帧的上下文（lib/core/lead-in.js 的纯函数 + 本项目数据）：上一镜（含跨集）、要不要接、本镜已出的片承接是否过期。
// 「同一地点」按 binding-check 的地点匹配：_MV 和它的普通场景图算同一地点（主会话 / 总导 11-26）。
import { Shots, ShotVideos, Assets, loadConfig } from '../core/index.js';
import { leadInDecision, leadInPrevOf, leadInRiskWarnings } from '../core/lead-in.js';
import { placeOf } from './binding-check.js';

const isMv = (a) => a && a.category === 'scene' && /_MV|多视角定义图|多视角总图/.test(String(a.name || ''));
const SCENE_TIME_PREFIX_RE = /^(?:白天|傍晚|下午|上午|清晨|中午|夜|夜晚|晚上|午后|凌晨|深夜)/;
const SCENE_STATE_SEG_RE = /^(?:白天|傍晚|下午|上午|清晨|中午|夜|夜晚|晚上|午后|凌晨|深夜|开灯|关灯|空场.*|上班满员|午休人少|满客|满员|满座|人少|人多|营业|围观.*|零星.*|家具覆膜|已清理|杂草|菜园|入席|开席满座|散席.*|朝.*|A6.*|临牌|第\d+章.*|机位场景图|多视角定义图|多视角总图|借用锚点.*)$/;
const isSceneStateSeg = (seg) => {
  const t = String(seg || '').trim();
  if (!t || SCENE_STATE_SEG_RE.test(t)) return true;
  const rest = t.replace(SCENE_TIME_PREFIX_RE, '').trim();
  return !rest || SCENE_STATE_SEG_RE.test(rest);
};

/** 提取场景子区域键：去掉建筑主名、编号与时间/人数/状态/机位修饰，保留区分房间或内外空间的词（如 人事部门 / 前院 / 一楼客厅 / 六楼楼道门口 / 门前广场）。 */
export function subZoneOf(name) {
  let s = String(name || '').trim();
  s = s.replace(/[·・]?(?:多视角定义图|多视角总图)$/, '');
  s = s.replace(/^[LS]\d+(?:_MV)?[·・_ ]*/i, '');
  s = s.replace(/_MV$/i, '');
  s = s.replace(/[（(][^）)]*[）)]/g, '');
  const parts = s.split(/[·・]/).map((x) => x.trim()).filter(Boolean);
  if (parts.length <= 1) return '';
  return parts.slice(1).filter((seg) => !isSceneStateSeg(seg)).join('·');
}

/** 建筑级键：去掉编号、多视角后缀和子区域，保留主地点名；或资产号（S095）。 */
function buildingMatch(sa, sb, byId, mvs) {
  const pa = placeOf({ scene_ids: [sa.id] }, byId, mvs);
  const pb = placeOf({ scene_ids: [sb.id] }, byId, mvs);
  if (pa && pb && pa === pb) return true;
  const k = (n) => {
    let s = String(n || '').trim().replace(/[·・]?(?:多视角定义图|多视角总图)$/, '').replace(/^[LS]\d+(?:_MV)?[·・_ ]*/i, '').replace(/_MV$/i, '');
    return s.split(/[·・＋+]/)[0].trim();
  };
  const ka = k(sa.name); const kb = k(sb.name);
  if (ka && kb && ka === kb) return true;
  const code = (a) => {
    const m = /我方资产ID[：:]\s*(S\d+)/i.exec(String((a && a.description) || '')) || /^(S\d+)(?:_MV)?[·・_ ]/i.exec(String((a && a.name) || ''));
    return m ? m[1].toUpperCase() : '';
  };
  const ca = code(sa); const cb = code(sb);
  return !!(ca && cb && ca === cb);
}

/** 承接 22 帧专用的同地点判定：同建筑之外，进一步拦截同建筑下不同子房间/内外空间（如 人事部门 vs 上班满员、前院 vs 一楼客厅、楼道门口 vs 小屋）；多视角资产（_MV）按子区域对齐，避免多子区 _MV 误判。 */
export function sameLeadInPlace(x, y, byId, mvs) {
  const xIds = (x && x.scene_ids) || [];
  const yIds = (y && y.scene_ids) || [];
  if (xIds.some((id) => yIds.includes(id))) return true;
  const xa = xIds.map((id) => byId.get(id)).filter(Boolean);
  const ya = yIds.map((id) => byId.get(id)).filter(Boolean);
  if (!xa.length || !ya.length) {
    const a = placeOf(x, byId, mvs);
    const b = placeOf(y, byId, mvs);
    return !!a && a === b;
  }
  for (const sa of xa) {
    for (const sb of ya) {
      if (!buildingMatch(sa, sb, byId, mvs)) continue;
      const na = String(sa.name || '');
      const nb = String(sb.name || '');
      const za = subZoneOf(na);
      const zb = subZoneOf(nb);
      if (za === zb) return true;
      // 多视角总图（「展厅＋门外前场·多视角总图」）覆盖的子区域放行
      if (/多视角总图/.test(na) && (!zb || zb.split('·').every((seg) => na.includes(seg)))) return true;
      if (/多视角总图/.test(nb) && (!za || za.split('·').every((seg) => nb.includes(seg)))) return true;
      // _MV / 多视角定义图 与同建筑无独立子区域的主场景资产（如 S095 ↔ S095_MV）放行；若双方都有非空不同子区域（如 工位区 vs 人事部门）仍拒绝
      if ((isMv(sa) && !zb) || (isMv(sb) && !za)) return true;
    }
  }
  return false;
}

/** 上一镜当前用于成片的视频标识：选中候选 id；老数据没有候选行时用视频路径。 */
export function currentVideoKey(prev) {
  if (!prev) return '';
  const sel = ShotVideos.selectedForShot(prev.id);
  return (sel && sel.id) || prev.video_path || '';
}

function dialogueSpeakersOf(dialogue) {
  const out = [];
  for (const line of String(dialogue || '').split(/\r?\n/)) {
    const m = line.match(/^\s*([^：:（(\n]{1,16})(?:\s*[（(][^）)]*[）)])?\s*[：:]/);
    if (m && m[1].trim()) out.push(m[1].trim());
  }
  return out;
}

/** Rule 19D：上一镜末句说话人 ≠ 本镜首句说话人时提示跨说话人承接串音风险。 */
export function crossSpeakerLeadInWarning(shot, prev) {
  if (!shot || !prev) return '';
  const prevSpks = dialogueSpeakersOf(prev.dialogue);
  const curSpks = dialogueSpeakersOf(shot.dialogue);
  if (!prevSpks.length || !curSpks.length) return '';
  const prevLast = prevSpks[prevSpks.length - 1];
  const curFirst = curSpks[0];
  if (prevLast === curFirst) return '';
  return '跨说话人承接（上一镜末句说话人与本镜首句不同），前镜尾音经 lead_in 22帧进入 H3 易致本镜音色串扰或首秒延迟切镜，高风险对话镜建议关闭 lead_in 改硬切';
}

export function leadInContext(projectId, shot, { narrative, assets } = {}) {
  const list = narrative || Shots.listInNarrativeOrder(projectId);
  const as = assets || Assets.list(projectId);
  const byId = new Map(as.map((a) => [a.id, a]));
  const mvs = as.filter(isMv);
  const prev = leadInPrevOf(shot, list);
  const samePlace = (x, y) => sameLeadInPlace(x, y, byId, mvs);
  let decision = leadInDecision(shot, prev, { samePlace });
  const info = ShotVideos.leadInInfoOfShot(shot);
  const cur = currentVideoKey(prev);
  const stale = !!(info.frames > 0 && prev && info.from && cur && info.from !== cur);
  const risk_warnings = decision.on ? leadInRiskWarnings(shot, prev) : [];
  if (decision.on) {
    const cs = crossSpeakerLeadInWarning(shot, prev);
    if (cs) risk_warnings.push(cs);
  }
  return {
    prev, decision, cross: !!(prev && (prev.chapter || '') !== (shot.chapter || '')),
    lead_in_frames: info.frames, stale, risk_warnings,
    ...(stale ? { stale_reason: '承接的上一镜（' + (prev.chapter !== shot.chapter ? prev.chapter : '') + '第' + prev.idx + '镜）换了选中片或重出了，本镜开头钉的是旧画面，需要重出本镜' } : {}),
  };
}

/** 给接口用的精简版（不带整条上一镜）。 */
export function leadInView(ctx) {
  const { prev, decision, cross, lead_in_frames, stale, stale_reason, risk_warnings = [] } = ctx;
  return { ...decision, cross, prev_idx: prev ? prev.idx : null, prev_chapter: prev ? prev.chapter : '', lead_in_frames, stale, ...(risk_warnings.length ? { risk_warnings } : {}), ...(stale_reason ? { stale_reason } : {}) };
}

/**
 * 承接过期的镜（11-28 跟进2 报：第17镜换了选中片，第18镜开头钉的还是第17镜旧片的最后 22 帧，两镜接不上，没人提醒）。
 * shots：要查的镜（按叙事顺序，通常是一章）；返回 [{ shot_id, idx, chapter, reason }]。只提醒、不拦：要不要重出由出片的人定。
 */
export function staleLeadInsOf(projectId, shots, { narrative } = {}) {
  const list = narrative || Shots.listInNarrativeOrder(projectId);
  const as = Assets.list(projectId);
  const out = [];
  for (const s of shots || []) {
    if (!s || !s.video_path) continue;
    const c = leadInContext(projectId, s, { narrative: list, assets: as });
    if (c.stale) out.push({ shot_id: s.id, idx: s.idx, chapter: s.chapter, reason: c.stale_reason });
  }
  return out;
}

/** 换了某镜的选中片之后：紧跟着承接它的下一镜是否因此过期（选片接口和出片后提醒用）。 */
export function staleAfterSelect(projectId, shot) {
  const list = Shots.listInNarrativeOrder(projectId);
  const i = list.findIndex((x) => x.id === shot.id);
  const next = i >= 0 ? list[i + 1] : null;
  return next ? staleLeadInsOf(projectId, [next], { narrative: list }) : [];
}

export const staleLeadInText = (arr) => arr.map((x) => (x.chapter || '') + '第' + x.idx + '镜').join('、') + ' 承接的上一镜换了选中片或重出了，开头钉的是旧画面，需要重出';
