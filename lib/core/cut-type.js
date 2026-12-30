// 衔接状态（Andy 12-05：「开关改为衔接状态：衔接首帧／衔接尾帧／无需衔接」「取上一段最后 22 帧连同声音钉在下一段的开头」
// 「2 个镜头或者上下集是否要衔接主要看剧情，是不是同一个场景，有没有切别的场景，如果没有还是需要衔接上去的」）。
// 存在 shots.cut_in（JSON 原文）：{ state: 'head' | 'none', reason, auto? }。
//   衔接首帧 head：本镜开头接上一镜（含上一集末镜）最后 22 帧连同声音（lib/core/lead-in.js），导出时剪掉重叠。
//   无需衔接 none：剧情切到别的场景（换场、跳时、闪回、插入镜）。
//   衔接尾帧：不单独存——下一镜标了衔接首帧，本镜就是被接段，结尾按被接段规则写（最后 22 帧不开新动作、最后一句台词在结尾 1 秒前说完）。
//   写手给某镜标「衔接尾帧」＝要求下一镜衔接首帧。
// 判断依据（连续、同场跳切、转场）只写进 reason。没有任何全局开关。
export const LINK = { head: '衔接首帧', tail: '衔接尾帧', none: '无需衔接' };
const ALIAS = { 衔接首帧: 'head', head: 'head', 衔接尾帧: 'tail', tail: 'tail', 无需衔接: 'none', none: 'none' };
const parse = (t) => { if (!t) return null; if (typeof t === 'object') return t; try { return JSON.parse(t); } catch { return null; } };

/** 本镜存的衔接状态：{ state:'head'|'none', reason, auto? } 或 null（没标）。 */
export function linkOf(shot) {
  const c = parse(shot && shot.cut_in);
  const st = c && ALIAS[c.state];
  if (!st || st === 'tail') return null;
  // 同一分镜里拆出来的段默认接上一段，但本段画面以「直接切」开头就是换了机位或换了人：不钉上一镜尾帧
  // （钉了，开头会残留上一镜的画面，同背景时人会在原地变成另一个人）。写手、人工标的衔接不改。
  if (st === 'head' && cutsIn(shot) && SAME_SEGMENT.test(String(c.reason || ''))) return { ...c, state: 'none', reason: CUT_IN_REASON };
  return { ...c, state: st };
}
const SAME_SEGMENT = /同一分镜内连续/;
export const CUT_IN_REASON = '本镜以「直接切」开头，不接上一镜尾帧';
const parseIdList = (v) => {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (!v) return [];
  try { const a = JSON.parse(v); return Array.isArray(a) ? a.map(String).filter(Boolean) : []; } catch { return []; }
};
/** 判断两镜角色集合是否有交集：任一镜未标角色返回 null（不拦空镜/转场/未绑定镜），有共同角色返回 true，双方都有角色但交集为空返回 false。 */
export function hasCharOverlap(shot, prev) {
  const a = parseIdList(shot && shot.character_ids);
  const b = parseIdList(prev && prev.character_ids);
  if (!a.length || !b.length) return null;
  const setB = new Set(b);
  return a.some((id) => setB.has(id));
}
/** 判断一条衔接状态是否属于系统自动判定（auto:true、理由以「自动：」开头、或「同一分镜内连续」系统装段）；人工显式标的不在此列。 */
export function isAutoLink(link) {
  if (!link) return false;
  if (link.auto === true) return true;
  const r = String(link.reason || '');
  return /^自动：/.test(r) || SAME_SEGMENT.test(r);
}
const INDOOR_ZONE_RE = /(?:店内|室内|屋内|店里|大厅|大堂|办公室|工位|人事|车内|隔间|房内|房间|客厅|卧室|厨房|浴室|包厢|收银台|会议室)/;
const OUTDOOR_ZONE_RE = /(?:门外|店外|屋外|外面|门口|广场|人行道|街边|街道|路面|路边|马路|车外|楼外|院外|庭院|公园|操场)/;
const DOOR_CROSS_ACTION_RE = /(?:隔门|隔着门|隔着玻璃门|门内外|推门进|推门出|跨过门槛|走出大门|走进大门|走出店门|走进店门)/;
const zoneSide = (text) => {
  const t = String(text || '');
  const i = INDOOR_ZONE_RE.test(t);
  const o = OUTDOOR_ZONE_RE.test(t);
  return i && !o ? 'in' : (o && !i ? 'out' : '');
};
/** 判断两镜之间是否发生跨门内外/阈值切换（EP08 #34：上镜门外、本镜门内强行承接会污染开头）。 */
export function leadInDoorCross(shot, prev) {
  if (!shot || !prev) return false;
  const curTxt = [shot.scene_name, shot.visual].join(' ');
  const prevTxt = [prev.scene_name, prev.visual].join(' ');
  const curSide = zoneSide(shot.scene_name) || zoneSide(shot.visual);
  const prevSide = zoneSide(prev.scene_name) || zoneSide(prev.visual);
  if (curSide && prevSide && curSide !== prevSide) return true;
  return DOOR_CROSS_ACTION_RE.test(String(shot.visual || '').slice(0, 60)) && !!(curSide || prevSide);
}
/** 判断上一镜末尾（最后 LINK_QUIET_SEC=1.5s）是否仍有活跃人声/台词（EP14 #14：尾音未歇会污染下镜开头）。 */
export function prevTailVoiceActive(prev, { quietSec = LINK_QUIET_SEC } = {}) {
  if (!prev) return false;
  const dur = Number(prev.duration) || 0;
  if (dur <= 0) return false;
  const vp = String(prev.video_prompt || '');
  if (vp) {
    const sw = speechWindows(vp);
    if (sw.some((w) => w.end > dur - quietSec)) return true;
  }
  const sub = typeof prev.sub_shots === 'string' ? prev.sub_shots : '';
  if (sub && String(prev.dialogue || '').trim()) {
    const lines = sub.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const last = lines[lines.length - 1] || '';
    const m = last.match(/^(\d+(?:\.\d+)?)\s*[-–~]\s*(\d+(?:\.\d+)?)\s*s\s*[:：](.*)$/);
    if (m && Number(m[2]) > dur - quietSec) {
      const cols = m[3].split('｜');
      if (cols.length >= 3 && cols[2].trim()) return true;
    }
  }
  return false;
}
/** 本镜画面是不是一开头就切（直接切、快切、视线切、动作匹配切、切回；前面可带【表现】标注，或「声音先行，直接切。」「手落下直接切。」这种半句）。 */
// 开头的【表现】等标注可以带一整句说明（「【表现】谐音｜配音替换：「卧c」读作「我去」。直接切。」，12-12 20-23 漏判、接了上一镜韩子骁的尾帧）：先去掉标注再判
const stripNotes = (v) => String(v || '').replace(/^\s*(?:【[^】]*】[^。【]{0,60}?(?:。|\s+|(?=直接切|快切|视线切|硬切|动作匹配切|切回)))+/, '');
const CUT_HEAD = /^\s*(?:(?:【[^】]*】[^。，\s]{0,6}\s*)?(?:直接切|快切|视线切|硬切|动作匹配切|切回)|(?!同一)[^。]{1,24}(?:直接切|快切|硬切)\s*。)/;
export const cutsIn = (shot) => { const v = String((shot && shot.visual) || ''); return CUT_HEAD.test(v) || CUT_HEAD.test(stripNotes(v)); };
/** 以「直接切」开头、又是系统自动接上的镜（不含人工或写手明确标的）。 */
export function autoCutIn(shot) { const l = linkOf(shot); return !!(cutsIn(shot) && (!l || String(l.reason || '').includes(CUT_IN_REASON))); }
/** 本镜是不是被接段（下一镜标了衔接首帧）。 */
export { isInsert };
export const isTailOf = (next) => !!(next && (linkOf(next) || {}).state === 'head');

/** 写手给的衔接状态规范化：{ state, reason }；理由必填。返回 { state:'head'|'none'|'tail', reason }。 */
export function normalizeLink(raw) {
  const c = typeof raw === 'string' ? { state: raw } : (raw || {});
  const state = ALIAS[String(c.state || c.type || '').trim()];
  if (!state) throw new Error('衔接状态只能是 衔接首帧 / 衔接尾帧 / 无需衔接：' + String(c.state || c.type || ''));
  const reason = String(c.reason || '').trim();
  if (!reason) throw new Error('衔接状态要写一句理由（连续、同场跳切还是转场，为什么）');
  return { state, reason: reason.slice(0, 200), at: Date.now() };
}

// 剧情切场的字样（只用来查矛盾和给默认值，不替写手判）
const BREAK = /换场|转场|切场|跳时|次日|翌日|第二天|几天后|数日后|几个月后|多年后|半年后|一周后|与此同时|另一边|闪回|回忆|梦境|梦里|黑场/;
const sceneNo = (s) => { const m = /【\s*第\s*(\d+)\s*场/.exec(String((s && s.scene_name) || '')); return m ? Number(m[1]) : null; };
const textOf = (s) => [s.camera, s.visual, typeof s.sub_shots === 'string' ? s.sub_shots : JSON.stringify(s.sub_shots || '')].join('\n');
const isInsert = (s) => /insert/.test(String((s && s.mode) || '')) || /^\s*插入/.test(String((s && s.visual) || ''));

/**
 * 默认衔接状态（Andy 口径：同一场戏、中间没切到别的场景的相邻镜，以及上一集末镜到下一集首镜，都衔接）。
 * 「同一场戏」看剧本场次（分镜 scene_name 的【第N场】），不看物理地点。插入镜本身无需衔接；插入镜后一镜照常衔接首帧，
 * 接的是插入镜前一镜的最后 22 帧（跳过插入镜，总导 12-05：插入镜前后是同一个动作被切开）——调用方传的 prev 已跳过插入镜。
 * crossOk：跨集时上一章末【衔接→下一章】没写转场类方式（调用方从剧本判断）。返回 { state, reason }。
 */
/**
 * 跨集首镜要不要衔接（问题修复&&推进 12-05：旧判法整行搜「硬切」，章末写条件句「接着电话就承接……跳了时间就硬切」也被判成转场；
 * 第 2、7、8、9 章首镜分镜明写「接第N章末帧」却标了无需衔接）。
 * 只看上一章最后一个【衔接→下一章】的「方式」一段：明写承接 / 衔接首帧 → 衔接；只写跳时、闪回、转场、换场、硬切、无需衔接 → 不衔接；
 * 两样都写（条件句）或没写 → 看本章首镜分镜有没有「接第N章末帧 / 接上一章末」，有就衔接；都说不清按默认衔接（跨集默认衔接）。
 * 返回 { ok:boolean, reason }。
 */
/** 剧本第 n 场末尾【衔接→…】后面写的方式（承接 / 跳时 / 换地 / 闪回），没写返回 ''。 */
export function sceneTransitionWay(script, n) {
  const parts = String(script || '').split(/(?=【\s*第\s*\d+\s*场)/);
  const sc = parts.find((p) => { const m = /^【\s*第\s*(\d+)\s*场/.exec(p); return m && Number(m[1]) === Number(n); });
  if (!sc) return '';
  const ls = sc.split(/\r?\n/).filter((l) => /【\s*衔接\s*[→\->]/.test(l));
  return ls.length ? ls[ls.length - 1].replace(/^.*?】/, '').trim() : '';
}

export function crossChapterLink(prevScript, firstShot, prevShot = null) {
  const lines = String(prevScript || '').split(/\r?\n/).filter((l) => /【\s*衔接\s*[→\->]+\s*下一[章集]/.test(l));
  const last = lines.length ? lines[lines.length - 1] : '';
  const m = last.match(/方式\s*[:：]\s*([^｜|]*)/);
  // 定稿格式「【衔接→下一集】承接」：方式直接写在】后面
  const way = m ? m[1] : last.replace(/^.*?】/, '');
  const link = /承接|衔接首帧|接着|钉本章末|22\s*帧/.test(way);
  const cut = /跳时|跳了时间|闪回|转场|换场|硬切|无需衔接/.test(way);
  const shotText = firstShot ? String(firstShot.visual || '') + ' ' + (typeof firstShot.sub_shots === 'string' ? firstShot.sub_shots : JSON.stringify(firstShot.sub_shots || '')) : '';
  const says = /接第\s*[\d一二三四五六七八九十百]+\s*章末|接上一?章末|接上一?集末|承接上一?章/.test(shotText);
  // 条件句或没写时看场景：本镜和上一章末镜绑同一个场景（或场景名一样）才衔接，换了场景就不衔接
  const ids = (x) => { const v = x && x.scene_ids; return Array.isArray(v) ? v : (() => { try { return JSON.parse(v || '[]'); } catch { return []; } })(); };
  const place = (x) => String((x && x.scene_name) || '').replace(/^【|】$/g, '').split('｜').pop().replace(/（[^）]*）|\([^)]*\)/g, '').trim();
  const a0 = ids(firstShot); const b0 = prevShot ? ids(prevShot) : [];
  const same = !prevShot ? null : (a0.length && b0.length) ? a0.some((i) => b0.includes(i)) : (place(firstShot) && place(prevShot)) ? place(firstShot) === place(prevShot) : null;
  if (link && !cut) return { ok: true, reason: '上一章末【衔接→下一章】写了承接' };
  if (cut && !link) return says ? { ok: true, reason: '本镜分镜写了接上一章末帧（上一章末写的转场以分镜为准）' } : { ok: false, reason: '上一章末【衔接→下一章】写了转场：' + way.trim().slice(0, 40) };
  if (says) return { ok: true, reason: '本镜分镜写了接上一章末帧' };
  const why = link && cut ? '上一章末写的是条件句' : '上一章末没写方式';
  if (same === false) return { ok: false, reason: why + '，本镜和上一章末镜不是同一个场景' };
  // 需求定稿（总导 12-06）：写了承接才衔接；没写、又说不清是不是同一场景的，不衔接
  return same ? { ok: true, reason: why + '，和上一章末镜同一个场景，衔接' } : { ok: false, reason: why + '，不衔接（剧本上一集末尾写了承接才衔接）' };
}

export function autoLink(shot, prev, { crossOk = true, sceneWay = null } = {}) {
  if (!prev) return { state: 'none', reason: '自动：全书第一镜' };
  if (isInsert(shot)) return { state: 'none', reason: '自动：插入镜' };
  // 零角色交集保护（EP5 #22 / EP3 #29 / EP16 #17）：双方都有角色绑定但交集为空，自动不承接，防止原地变形与路人克隆
  if (hasCharOverlap(shot, prev) === false) return { state: 'none', reason: '自动：与上一镜无共同角色，不承接' };
  // 跨门内外/阈值切换保护（EP08 #34）：自动不承接，防止门外/门内尾帧污染本镜开头
  if (leadInDoorCross(shot, prev)) return { state: 'none', reason: '自动：与上一镜跨门内外切换，不承接' };
  // 同一分镜（segment_no 相同且 >0）的子镜头一律衔接首帧，写手不标（需求定稿第三节）
  if ((prev.chapter || '') === (shot.chapter || '') && Number(shot.segment_no) > 0 && Number(shot.segment_no) === Number(prev.segment_no)) return cutsIn(shot) ? { state: 'none', reason: '自动：' + CUT_IN_REASON } : { state: 'head', reason: '自动：同一分镜内连续' };

  if (BREAK.test(textOf(shot))) return { state: 'none', reason: '自动：本镜写了换场、跳时或闪回' };
  if ((prev.chapter || '') !== (shot.chapter || '')) return crossOk ? { state: 'head', reason: '自动：跨集，剧情接着上一集末镜' } : { state: 'none', reason: '自动：上一集末写了转场' };
  const a = sceneNo(shot); const b = sceneNo(prev);
  if (a != null && b != null && a !== b) {
    // 分镜之间：剧本上一场末尾【衔接→第N场】写了承接才衔接，换地点、跳时间不衔接
    if (sceneWay && /承接|接着|连续/.test(sceneWay) && !/跳时|换地|闪回|转场/.test(sceneWay)) return { state: 'head', reason: '自动：剧本第' + b + '场末写了承接' };
    return { state: 'none', reason: '自动：换到第' + a + '场' };
  }
  return { state: 'head', reason: '自动：同一场戏相邻镜' };
}

const CLOSE_SOLO_CU_RE = /(?:^|[\s，,·（(])(?:大?特写|close[- ]?up|\bCU\b)/i;
const REVERSE_180_RE = /(?:180\s*°?\s*反打|reverse\s+(?:angle|shot))/i;
const CONFLICT_CAM_RE = /(?:双人(?:过肩|越肩|中景|全景|正反打)?|过肩|越肩|反打|over[- ]the[- ]shoulder|two[- ]shot|reverse\s+(?:angle|shot))/i;
const shotCamHead = (s) => String((s && s.camera) || '') + ' ' + String((s && s.visual) || '').slice(0, 60);
const isSoloShot = (s) => {
  const ids = parseIdList(s && s.character_ids);
  if (ids.length === 1) return true;
  if (ids.length >= 2) return false;
  return /(?:单人|独处|画里(?:只有)?一人)/.test(shotCamHead(s));
};
/** 规则 14（EP16 #2 R6 / EP26 #25）：本镜切换为双人过肩/中景或 180° 反打机位、与上镜尾帧构图（如单人特写）冲突。 */
export function framingConflictWithPrev(shot, prev) {
  if (!shot || !prev) return '';
  const curHead = shotCamHead(shot);
  if (REVERSE_180_RE.test(curHead)) return '本镜为 180° 反打机位，与上一镜尾帧构图方向冲突';
  const prevHead = String(prev.camera || '') + ' ' + String(prev.visual || '').slice(0, 40);
  if (CLOSE_SOLO_CU_RE.test(prevHead) && isSoloShot(prev) && CONFLICT_CAM_RE.test(curHead)) {
    return '上一镜为单人特写而本镜切为双人/过肩/中景或反打机位，尾帧构图冲突';
  }
  return '';
}

/** 存盘检查：标的状态和事实矛盾就报（只报不拦）。 */
export function linkContradictions(shot, prev, link = linkOf(shot)) {
  const out = [];
  const prevAnchor = prev && String((shot && shot.first_frame_source) || '') === 'prev_shot';
  const frameConflict = prev ? framingConflictWithPrev(shot, prev) : '';
  if (prevAnchor && frameConflict) {
    out.push('首帧槽位冲突（FX-039）：' + frameConflict + '，必须清掉 first_frame_source=prev_shot 并关闭承接，防前 1–2s 锁死旧构图后突兀硬切');
  }
  if (!link) return out;
  if (link.state === 'head') {
    if (!prev) { out.push('全书第一镜标了衔接首帧，但没有上一镜'); return out; }
    if (isInsert(shot)) out.push('插入镜标了衔接首帧（插入镜本身无需衔接）');
    // 衔接首帧的镜参考要和上一镜一致（Andy 12-05）：同一批人物、同一套服装、同一地点；理由写了状态切换（换装、换发、受伤）的例外
    const sw = /换装|换衣|换发|受伤|伤妆|状态切换|脱|穿上/.test(String(link.reason || ''));
    const pc = new Set(prev.character_ids || []); const both = (shot.character_ids || []).filter((x) => pc.has(x));
    if (hasCharOverlap(shot, prev) === false) out.push('衔接矛盾：和上一镜没有共同角色，易原地变形，建议改为无需衔接');
    if (leadInDoorCross(shot, prev)) out.push('衔接风险：与上一镜跨门内外切换，承接 22 帧易污染本镜开头，建议改为无需衔接');
    if (prevTailVoiceActive(prev)) out.push('衔接风险：上一镜末尾 ' + LINK_QUIET_SEC + 's 内仍有活跃人声，承接 22 帧易把尾音带进本镜开头，建议关闭承接或让上镜台词提前说完');
    if (!prevAnchor && frameConflict) out.push('衔接风险（FX-039）：' + frameConflict + '，建议关闭承接（lead_in）并清掉 first_frame_source=prev_shot，防前 1–2s 锁死旧构图后突兀硬切');
    const costumeOf = (s) => new Set(s.costume_ids || []);
    if (!sw && both.length && [...costumeOf(prev)].some((c) => !costumeOf(shot).has(c)) && [...costumeOf(shot)].some((c) => !costumeOf(prev).has(c))) out.push('衔接矛盾：和上一镜同一批人，服装绑定却不一样（状态切换要在理由里写明依据）');
    const sk = (s) => [...new Set((s.scene_ids || []).map(String))].sort().join('|');
    if (sk(shot) && sk(prev) && sk(shot) !== sk(prev) && (prev.chapter || '') === (shot.chapter || '')) out.push('衔接矛盾：和上一镜绑的场景不一样');
    const a = sceneNo(shot); const b = sceneNo(prev);
    if ((prev.chapter || '') === (shot.chapter || '') && a != null && b != null && a !== b) out.push('标了衔接首帧，但和上一镜不在同一场（第' + b + '场→第' + a + '场）');
    if (BREAK.test(textOf(shot))) out.push('标了衔接首帧，但本镜写了换场、跳时或闪回');
  } else if (link.state === 'none' && prev && !link.auto) {
    const a = sceneNo(shot); const b = sceneNo(prev);
    if ((prev.chapter || '') === (shot.chapter || '') && a != null && a === b && !isInsert(shot) && !isInsert(prev) && !BREAK.test(textOf(shot)) && !/切|跳|闪回|插入|换/.test(String(link.reason || ''))) out.push('同一场相邻镜默认衔接，标了无需衔接要在理由里写清切到了哪里');
  }
  return out;
}

/** 出片怎么承接：衔接首帧 → 22 帧加声音；其余不承接。 */
export function linkPlan(link) {
  if (!link) return { leadIn22: false, note: '没标衔接状态，不承接' };
  return link.state === 'head' ? { leadIn22: true, note: '衔接首帧：接上一镜最后 22 帧连同声音' } : { leadIn22: false, note: '无需衔接' };
}

// 提示词时间轴里的台词、人声窗口：「A-Bs: …」段里有 <d> 台词、写了 spoken line / voice / says 的算开口
const SEG_RE = /(^|\n)\s*(\d+(?:\.\d+)?)\s*[-–~]\s*(\d+(?:\.\d+)?)\s*s\s*:([^\n]*)/g;
const SPEAK_RE = /<d>|spoken line|\bvoice\b|\bsays?\b|\bsaying\b|\bspeaks?\b/i;
const SILENT_RE = /no dialogue|nobody speaks|nobody says|no one speaks|silent/i;
export function speechWindows(text) {
  const out = [];
  for (const m of String(text || '').matchAll(SEG_RE)) { const body = m[4]; if (SPEAK_RE.test(body) && !SILENT_RE.test(body.slice(0, 60))) out.push({ start: Number(m[2]), end: Number(m[3]) }); }
  return out;
}
/** 时间轴里开头 sec 秒之内起的段、段里写了 <d> 台词的（承接镜存稿检查用，12-14）：[{ start, end }] */
/**
 * 没台词的人写成在说话（E-013，12-14 8-2「she still chattering」、8-30「she lectures」：H3 照着配出一串胡话，导出音轨核对拦下）。
 * 按句查说话类动词；句里有 <d>、line、voice、否定词，或是人物定义句、Mood 句的不算。返回命中的词。
 */
const SPEECH_ACT_RE = /\b(chatter\w*|murmur\w*|lectur(?:e|es|ing)|nag(?:s|ging)|babbl\w*|mumbl\w*|mutter\w*|whisper\w*|rambl\w*|prattl\w*|(?:keeps?|still|goes on|went on) talking|talking away)\b/i;
export function speechWithoutLine(text) {
  const raw = String(text || '');
  // 整条没有 <d>：全文查；有 <d>：只查没有 <d> 的时段（概述句讲的是某句台词，不查）
  const HEAD = /(?:^|\n)[^\S\n]*(?:\[Shot \d+\][^\S\n]*)?(?:At )?\d+(?:\.\d+)?[^\S\n]*[-–~][^\S\n]*\d+(?:\.\d+)?[^\S\n]*s\b/g;
  let chunks;
  if (!/<d>/.test(raw)) chunks = [raw];
  else { const idx = [...raw.matchAll(HEAD)].map((m) => m.index); chunks = idx.map((x, i) => raw.slice(x, idx[i + 1] ?? raw.length)).filter((c) => !/<d>/.test(c)); }
  const out = [];
  for (const sen of chunks.join('\n').split(/(?<=[.;!?\n])\s+|\n/)) {
    const m = sen.match(SPEECH_ACT_RE); if (!m) continue;
    if (/\blines?\b|\bvoice\b|^\s*Mood:|\bis (?:a|an|the)\b|\b(no|not|never|nobody|without|none)\b|n't\b/i.test(sen)) continue;   // 讲某句台词、人物定义句、情绪句、否定句不算
    out.push(m[1]);
  }
  return [...new Set(out.map((w) => w.toLowerCase()))];
}
export function dialogueBefore(text, sec) {
  const out = [];
  for (const m of String(text || '').matchAll(/(^|\n)\s*(\d+(?:\.\d+)?)\s*[-–~]\s*(\d+(?:\.\d+)?)\s*s\b([^\n]*)/g)) if (Number(m[2]) < sec && /<d>/.test(m[4])) out.push({ start: Number(m[2]), end: Number(m[3]) });   // 段头可带括注「0-1s (…):」
  return out;
}
/**
 * 衔接时间检查（被接段 / 接链段，22 帧版 M55）：
 * 被接段（下一镜衔接首帧）：最后一句台词要在结尾前 1.5 秒说完（最后 22 帧≈0.92 秒会钉到下一镜开头，不能带半句话）；
 * 接链段（本镜衔接首帧）：第一句台词从 1.5 秒之后开始（开头 22 帧是上一镜的画面和声音）。
 */
// 接缝两边各留 1.5 秒不说话（总导 12-16 第1章第4/5镜：上一镜台词排到结尾前 1 秒、本镜从 1 秒开口，模型两头各漂了约 0.8 秒，导出剪掉的 22 帧里带走了「我改到十二点」）
export const LINK_QUIET_SEC = 1.5;
export function linkTimingProblems(text, { duration = 0, isTail = false, isHead = false } = {}) {
  const w = speechWindows(text); const out = [];
  const d = Number(duration) || 0;
  if (isTail && d) { const last = w.filter((x) => x.end > d - LINK_QUIET_SEC); if (last.length) out.push('本镜是被接段（下一镜衔接首帧）：' + last.map((x) => x.start + '-' + x.end + 's').join('、') + ' 有台词或人声，最后一句要在结尾前 ' + LINK_QUIET_SEC + ' 秒说完（最后 22 帧会钉到下一镜开头）'); }
  if (isHead) { const first = w.filter((x) => x.start < LINK_QUIET_SEC); if (first.length) out.push('本镜衔接首帧：开头 0.92 秒是上一镜最后 22 帧，' + first.map((x) => x.start + '-' + x.end + 's').join('、') + ' 的台词要挪到 ' + LINK_QUIET_SEC + ' 秒之后（剪掉 0.92 秒，模型开口常提前约半秒）'); }
  return out;
}

/** 不衔接首帧的镜，提示词里还写着「接上一镜」类的话（按旧衔接口径写的，开头会没有交代）。返回命中的短语。 */
const PREV_REF = /\b(?:previous|prior|last|preceding) (?:shot|clip|segment|moment)\b|\bcontinu(?:es|ing|ed) (?:from|on from) (?:the )?(?:previous|last|prior)|\bpicks? up (?:where|from) (?:the )?(?:previous|last)|\bas (?:in|at) the end of the (?:previous|last)|\b(?:lead-in|carried over from)\b|\bfrom before (?:holds?|continues|stays)\b|\bcarr(?:y|ies|ied) (?:straight )?on from (?:the )?(?:moment|shot) before\b|\bfrom the (?:moment|shot) before\b|\b(?:still )?holds? (?:over )?from the end of\b|接上一镜|承接上一镜|延续上一镜|同上一镜/gi;
export function prevShotRefs(text, { isHead = false } = {}) {
  if (isHead) return [];
  return [...new Set([...String(text || '').matchAll(PREV_REF)].map((m) => m[0]))];
}

/** 页面用：本镜两个衔接状态（首帧＝本镜和上一镜；尾帧＝下一镜是否衔接首帧）。narrative＝Shots.listInNarrativeOrder。 */
export function linkView(shot, narrative) {
  const l = linkOf(shot);
  const list = narrative || [];
  const i = list.findIndex((x) => x.id === shot.id);
  const next = i >= 0 ? list.slice(i + 1).find((x) => !isInsert(x)) : null;
  const nl = next ? linkOf(next) : null;
  return { head: l ? l.state === 'head' : null, head_label: l ? LINK[l.state] : '未标', reason: l ? l.reason : '', auto: !!(l && l.auto),
    tail: !!(nl && nl.state === 'head'), tail_label: nl && nl.state === 'head' ? LINK.tail + '（第' + next.idx + '镜接本镜）' : '下一镜不衔接', insert: isInsert(shot) };
}
