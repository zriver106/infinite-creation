// 全屏插入镜转人物镜（Andy 12-13「类似的镜头都要不得」；总导 12-13 方案：不撤，改拍成人物镜）。
// 插入镜（mode=ui_insert 或画面以「插入：」开头）原镜号、原时长不动：标成普通镜、清掉旧提示词，画面交 IC 按改编规则书 S-030 重写成实拍，
// 再按 H3 规则书写提示词、出片、验收选用（review-fix 一条链）。转折金额也转（实拍推近特写，S-030 第 4 条）；keep_ids 只留作例外开关，默认不传。
import { Shots, Assets } from './db.js';
import { isUiInsert } from './ui-insert.js';

const INSERT_RE = /^\s*插入[：:]/;
// 画面中段、或「插入」后面没紧跟冒号的整屏插入（总导 12-14：10-14「插入交车单特写：」、9-14「插入报价单特写」、5-10「插入手机付款记录页」漏在第一批转镜之外）：
// 只认带字的纸面、单据、屏幕（单、页、记录、结果、合同、名片、手机、屏幕、母版、计算器、「…」），拍人身上细节的（手、脸、眼）和不带字的物件（牙、锅）不算
const TEXT_INSERT_SEG_RE = /插入[^。；;]{0,24}/g;
const TEXT_CUE_RE = /单|页|记录|结果|合同|名片|手机|屏幕|母版|计算器|界面|短信|消息|来电|收据|发票|账单|通知|「/;
const BODY_CUE_RE = /手|指|脸|眼|嘴|肩|身/;
/** 画面里带字的插入段（「插入：」开头的整镜不在这里算）。返回命中的片段。 */
export function textInsertSegments(visual) {
  const v = String(visual || '');
  return [...v.matchAll(TEXT_INSERT_SEG_RE)].map((m) => m[0]).filter((seg) => TEXT_CUE_RE.test(seg) && !BODY_CUE_RE.test(seg.replace(/手机/g, '')));
}
const hasInsert = (v) => INSERT_RE.test(String(v || '')) || textInsertSegments(v).length > 0;
export const isInsertShot = (s) => !!s && s.status !== 'obsolete' && (isUiInsert(s) || hasInsert(s.visual));
/** 已标成普通镜、画面还有「插入：…」或带字的插入段：等画面重写 */
export const isConvertPending = (s) => !!s && s.status !== 'obsolete' && !isUiInsert(s) && hasInsert(s.visual);

// 转镜后的念白行（S-030 voice_lines 写进台词栏的格式）：「人物（短信|消息|微信|语音消息|打字|念）：原文」
export const VOICE_LINE_RE = /^[^（(：:]{1,12}[（(](短信|消息|微信|语音消息|打字|念)[）)][：:]/;
export const VOICE_RATE = 4.5;   // 念白字/秒（同 convertDuration 短信口径）
export const OVERRUN_RATE = 5.5;   // 超过就排不下（同分镜台词速度上限）
/** 台词栏实念字数：去掉说话人前缀和标点 */
export function spokenChars(dialogue) {
  return String(dialogue || '').split(/\r?\n/).map((l) => l.trim().replace(/^[^：:]{1,20}[：:]/, '')).join('').replace(/[\s，。！？、；：,.!?;:…「」『』"“”—\-~～]/g, '').length;
}
/** 念完台词栏要几秒（念白口径＋1 秒反应）；没台词是 0 */
export function voiceNeedSec(dialogue) { const n = spokenChars(dialogue); return n ? Math.ceil(n / VOICE_RATE) + 1 : 0; }
export const VOICE_MAX_SEC = 8;   // 念字镜（念、短信、打字、面板）最长 8 秒；正常对白镜仍最长 15 秒（总导 12-14）
/** 念白放不放得下：need ≤ 时长就不动；否则放长到 min(need, 8)；放到 8 秒还超过 5.5 字/秒才退回。返回 { chars, sec, reject } */
export function voiceFit(dialogue, dur) {
  const chars = spokenChars(dialogue); const d = Number(dur) || 0;
  const need = chars ? Math.ceil(chars / VOICE_RATE) + 1 : 0;
  if (need <= d) return { chars, sec: d, reject: false };
  const sec = Math.max(d, Math.min(need, VOICE_MAX_SEC));
  return { chars, sec, reject: chars / sec > OVERRUN_RATE };
}
/** sub_shots 最后一段的止秒拉到 sec（只拉长不缩短）；认不出「起-止s」返回 null */
export function stretchSubShots(ss, sec) {
  const t = typeof ss === 'string' ? ss : null; if (t == null) return null;
  const re = /(\d+(?:\.\d+)?)\s*([-–~～至到])\s*(\d+(?:\.\d+)?)\s*s/g;
  const all = [...t.matchAll(re)]; if (!all.length) return null;
  const last = all.reduce((a, m) => (Number(m[3]) >= Number(a[3]) ? m : a));
  if (Number(last[3]) >= sec) return t;
  return t.slice(0, last.index) + last[1] + last[2] + sec + 's' + t.slice(last.index + last[0].length);
}
/** 已出过片的稿只管排不下的：放到 8 秒还超过 5.5 字/秒（总导 12-14：5.5 字/秒的口径误判 4/5，那 4 镜导出核对都过了）。转过镜、台词栏有念白行、念不完（12-14 29-33：3 秒念 6 行面板字，念了一行两遍、漏 5 行）：要重写画面、重给念白 */
export const isVoiceOverrun = (s) => !!s && s.status !== 'obsolete' && String(s.dialogue || '').split(/\r?\n/).some((l) => VOICE_LINE_RE.test(l.trim())) && spokenChars(s.dialogue) > Math.max(Number(s.duration || 0), VOICE_MAX_SEC) * OVERRUN_RATE;

export const KEEP_SEC = 1.5;

/** 粗分类：call / panel / message / money / time / paper / phone */
export function classifyInsert(visual) {
  const v = String(visual || '');
  if (/来电/.test(v)) return 'call';
  if (/【交易系统|光幕|系统面板|交易冷却|累计交易|交易所需/.test(v)) return 'panel';
  if (/(之后|以后|后)」|分钟后|小时后|^\s*插入[：:]\s*「?\d{1,2}[:：]\d{2}」?|锁屏/.test(v)) return 'time';
  if (/合同|名片|价目牌|调解记录|考勤|纸页|显示器|收银电脑|报价单|交车单|单据|收据|发票/.test(v) && !/余额|到账|入账|转账|扣款/.test(v)) return 'paper';
  if (/聊天|短信|消息|群聊|发来|对话框|微信|发出去|打了一行字|99\+|加好友|添加到通讯录/.test(v)) return /余额|到账|入账|转账金额/.test(v) ? 'money' : 'message';
  if (/余额|到账|入账|转账|扣款|金额|结清|¥|元|万|付款|均价|合计/.test(v)) return 'money';
  return 'phone';
}

/** 插入镜里要交代的原文：「」里的字；没有就取「插入：」到第一个句号 */
export function insertQuotes(visual) {
  const v = String(visual || '');
  const q = [...v.matchAll(/「([^」]{1,120})」/g)].map((m) => m[1].trim()).filter(Boolean);
  if (q.length) return q;
  const m = v.match(/^\s*插入[：:]\s*([^。]{1,120})/);
  return m ? [m[1].trim()] : [];
}

/** 转人物镜后的时长（秒，只加不减） */
export function convertDuration(shot, kind) {
  const cur = Number(shot && shot.duration) || 0;
  if (kind === 'message') { const n = insertQuotes(shot.visual).join('').replace(/[\s，。！？、；：,.!?;:…「」]/g, '').length; return Math.max(cur, 3, Math.min(8, Math.ceil(n / 4.5) + 1)); }
  // 每类都要拍到人再带到屏幕或道具，2 秒放不下：至少 3 秒
  return Math.max(cur, 3);
}

/** { convert:[{shot, kind}], keep:[shot] }；shotIds 不传就是本章全部插入镜 */
export function planConvertInserts(chapterShots, { shotIds = null, keepIds = [] } = {}) {
  const want = shotIds && shotIds.length ? new Set(shotIds) : null;
  const keepSet = new Set(keepIds || []);
  const list = (chapterShots || []).filter(isInsertShot).filter((s) => !want || want.has(s.id) || keepSet.has(s.id)).sort((a, b) => Number(a.idx) - Number(b.idx));
  return { convert: list.filter((s) => !keepSet.has(s.id)).map((s) => ({ shot: s, kind: classifyInsert(s.visual) })), keep: list.filter((s) => keepSet.has(s.id)) };
}

/** 落库：转的镜标普通镜、清旧提示词、改硬切，下一镜原来接插入镜前一镜尾帧的也改硬切；保留的镜改 1.5 秒 */
/** 系统、旁白这类绑成人物资产却不入画的 */
export const isNonPersonName = (n) => /^(系统|旁白|交易系统)$/.test(String(n || '').split('·')[0].trim());

/** 同一场同一地点：场景绑定有交集、场景名一致（两边都有的才比，至少比得上一样） */
export function sameScene(a, b) {
  if (!a || !b) return false;
  const ia = a.scene_ids || [], ib = b.scene_ids || [];
  const na = String(a.scene_name || '').trim(), nb = String(b.scene_name || '').trim();
  const idOk = ia.length && ib.length ? ia.some((x) => ib.includes(x)) : null;
  const nameOk = na && nb ? na === nb : null;
  if (idOk === null && nameOk === null) return false;
  return idOk !== false && nameOk !== false;
}

/** 没绑人的插入镜该拍谁：同场同地点的上一镜接它的人物、服装、年龄；跨场就按插入镜原文里写到的人物；都没有返回 null（总导 12-13） */
// 补人只绑本场已经出过图的定妆（总导 12-13 13-3：按名字补绑上了没出图的笼统「江澈·角色」，出片连挂三次缺资产）：
//   ① 上一镜同场景、绑了人：照搬它的人物、服装、年龄；
//   ② 画面点名的人：同场景最近一镜怎么绑这个人就怎么绑（连服装、年龄）；本场没出现过的，取本章绑得最多、出过图的那个；
//   ③ 都没有出过图的：不绑，交给分镜改写。
export function ownerBinding(shot, prev, chars, chapterShots = [], byId = new Map()) {
  const charOf = (id) => chars.find((x) => x.id === id);
  const isPerson = (id) => { const a = charOf(id); return !a || !isNonPersonName(a.name); };
  const prevPersons = prev ? (prev.character_ids || []).filter(isPerson) : [];
  if (prev && prevPersons.length && sameScene(prev, shot)) return { character_ids: prev.character_ids, costume_ids: prev.costume_ids || [], age_ids: prev.age_ids || [] };
  const v = String(shot.visual || '');
  const base = (a) => String((a && a.name) || '').split('·')[0].trim();
  const hasImg = (a) => !!(a && String(a.image_path || '').trim());
  const names = [...new Set(chars.filter((a) => { const n = base(a); return n.length >= 2 && !isNonPersonName(n) && v.includes(n); }).map(base))];
  const out = { character_ids: [], costume_ids: [], age_ids: [] };
  const others = chapterShots.filter((s) => s && s.id !== shot.id);
  const near = others.filter((s) => sameScene(s, shot)).sort((a, b) => Math.abs(Number(a.idx) - Number(shot.idx)) - Math.abs(Number(b.idx) - Number(shot.idx)));
  for (const n of names) {
    let hit = null;
    for (const s of near) { const id = (s.character_ids || []).find((x) => base(charOf(x)) === n && hasImg(charOf(x))); if (id) { hit = { id, s }; break; } }
    if (hit) {
      out.character_ids.push(hit.id);
      out.costume_ids.push(...(hit.s.costume_ids || []).filter((x) => (byId.get(x) || {}).parent_id === hit.id));
      out.age_ids.push(...(hit.s.age_ids || []).filter((x) => (byId.get(x) || {}).parent_id === hit.id));
      continue;
    }
    const cands = chars.filter((a) => base(a) === n && hasImg(a));
    if (!cands.length) continue;
    const used = (id) => others.filter((s) => (s.character_ids || []).includes(id)).length;
    out.character_ids.push(cands.sort((a, b) => used(b.id) - used(a.id))[0].id);
  }
  return out.character_ids.length ? out : null;
}

export function applyConvertInserts(projectId, chapter, plan) {
  const live = Shots.list(projectId).filter((s) => s.chapter === chapter && s.status !== 'obsolete').sort((a, b) => Number(a.idx) - Number(b.idx));
  const at = Date.now();
  const all = Assets.list(projectId); const byId = new Map(all.map((a) => [a.id, a]));
  const chars = all.filter((a) => a.category === 'character' && a.status !== 'archived');
  // 同一批里前面刚补过人的镜，后面的镜按补过的看（13-2、13-3 一起转：13-3 看到的 13-2 还是没人的旧样子）
  const applied = new Map(); const cur = (s) => (s && applied.has(s.id) ? { ...s, ...applied.get(s.id) } : s);
  const unresolved = [];
  for (const { shot, kind } of plan.convert) {
    // 时长：短信要留够发信人念完（4.5 字/秒＋1 秒反应，最多 8 秒）；金额、数字给 3 秒保住转折分量（总导 12-13）
    const need = convertDuration(shot, kind);
    // 原插入镜没绑人的（「视线切」只拍手机）：要拍到拿手机、看屏幕的人（S-030；12-13 26-6、26-20 只拍了手）
    let inherit = {};
    const persons = (shot.character_ids || []).filter((id) => { const a = chars.find((x) => x.id === id); return !a || !isNonPersonName(a.name); });
    if (!persons.length) {
      const k0 = live.findIndex((s) => s.id === shot.id);
      const own = ownerBinding(shot, k0 > 0 ? cur(live[k0 - 1]) : null, chars, live.map(cur), byId);
      // 查不出是谁的：照样转，交给分镜改写读本场剧本和原著定下谁拿着，存稿时按画面补绑（总导 12-13：不停在返回值里等人看）
      if (!own) unresolved.push({ id: shot.id, idx: shot.idx, kind, reason: '没绑人、跨场、原文没写人：分镜改写时读本场剧本和原著定下谁拿着' });
      else inherit = { ...own, character_ids: [...new Set([...(shot.character_ids || []), ...own.character_ids])] };  // 系统这类不入画的照留
      if (own) applied.set(shot.id, inherit);
    }
    Shots.update(shot.id, { mode: '', video_prompt: '', ...inherit, ...(need > Number(shot.duration || 0) ? { duration: need } : {}) });
    Shots.setCutIn(shot.id, { state: 'none', reason: '全屏插入镜转人物镜，硬切进来', at });
    const k = live.findIndex((s) => s.id === shot.id);
    const next = k >= 0 ? live[k + 1] : null;
    let lk = null; try { lk = next && next.cut_in ? JSON.parse(next.cut_in) : null; } catch { lk = null; }
    if (next && lk && lk.state === 'head') Shots.setCutIn(next.id, { state: 'none', reason: '上一镜是全屏插入镜转来的人物镜，不接它前一镜的尾帧', at });
  }
  for (const s of plan.keep) if (Number(s.duration) !== KEEP_SEC) Shots.update(s.id, { duration: KEEP_SEC });
  return { converted: plan.convert.map(({ shot, kind }) => ({ id: shot.id, idx: shot.idx, kind })), kept: plan.keep.map((s) => ({ id: s.id, idx: s.idx })), owner_from_rewrite: unresolved };
}
