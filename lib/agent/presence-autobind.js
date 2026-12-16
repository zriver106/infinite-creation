// 在场的人自动补绑（总导 12-12：23-2 同一辆车连续两镜漏了代驾、21-5 漏了顾闻山，承接首帧里的人本镜没绑）。
// 写提示词前跑，和自动绑场景、补道具同一时机。同一场（场头「第N场」相同）的前面镜头绑过的人：
//   ① 本镜画面、台词里写到他 → 补绑人物和他在本场最近一次绑的服装；
//   ② 行驶中的车内镜：前面绑过的司机（代驾 / 司机）本镜没绑 → 补绑（方向盘一入画驾驶座就空了）；
//   ③ 站位表里站着的人 → 补绑。
// 承接首帧（衔接首帧）但上一镜最后一拍的主语本镜既没写到也没补绑：改硬切（无需衔接），不让错人带进开头。
// 只改这次要写提示词的镜（shotIds），已出片的旧镜不动。
import { Shots, Assets, logger } from '../core/index.js';
import { withWriteContext, changesOfEntityBySource } from '../core/changelog.js';
import { linkOf, cutsIn, isInsert } from '../core/cut-type.js';
import { tailStrangers } from './continuity.js';
import { archivedIdSet, isArchivedAsset } from '../core/asset-archive.js';

const arr = (v) => { if (Array.isArray(v)) return v; try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
// 同一场：场头「第N场」相同；老章节场头没写场号（「用餐区·午后满客」）就按场头全文算（12-13 5-24）
const sceneNo = (s) => { const t = String((s && s.scene_name) || '').trim(); const m = t.match(/第\s*(\d+)\s*场/); return m ? 'n' + m[1] : (t ? 't' + t : null); };
const baseName = (n) => String(n || '').split('·')[0].trim();
const textOf = (s) => [s.visual, s.dialogue, s.narration, typeof s.sub_shots === 'string' ? s.sub_shots : JSON.stringify(s.sub_shots || '')].join('\n');
const DRIVER_RE = /代驾|司机/;
// 简称也算写到：「拿手机支架的青年」画面里写「支架青年」（12-13 5-24）。去掉「的」后取名字末尾 4 字起的后缀去找
export function mentions(text, name) {
  const t = String(text || ''); const n = String(name || '');
  if (!n) return false;
  if (t.includes(n)) return true;
  const n2 = n.replace(/的/g, ''); const t2 = t.replace(/的/g, '');
  if (n2.length < 4) return false;
  for (let k = 4; k <= n2.length; k++) if (t2.includes(n2.slice(-k))) return true;
  return false;
}
// 写到但写明不入画的不算（12-14 10-11：「赵景程和女友……在画框左侧外，这一镜不入画」被当成在场补绑，参考图凑到 10 张，写手拿不到 brief，这一镜悄悄没写）。和存稿 S-029 同一口径
const OFF_FRAME_RE = /不入画|画框[左右上下]?[侧边]?外|出画|在画外|不在画[面里内]|不出现在画/;
export function inFrameText(text, name) {
  const kept = String(text || '').split(/(?<=[。；！？\n])/).filter((x) => !(mentions(x, name) && OFF_FRAME_RE.test(x))).join('');
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return kept.replace(new RegExp(esc + '(?:发来|发的|的(?:聊天|消息|对话|头像|名字|来电|电话|微信|短信|号码|语音))', 'g'), '');
}
// 固定座位的人用统称写（总导 12-15 第 1 章：「左右两侧邻座各有一名同事」「左边的同事」，名字不是主语，补绑漏了，邻座随机长相）。
// 统称 → 本场前面绑过、名字里带这个身份的人；「邻座」「两边的人」算本场前面绑过的所有同座身份（同事 / 同桌 / 同学 / 室友 / 乘客）。
// 先把本场已知名字从文本里去掉再找统称，免得「女同事」里的「同事」把男同事也带进来。
const ROLE_WORDS = ['同事', '同桌', '同学', '室友', '乘客', '队友', '舍友'];
const NEIGHBOR_RE = /(左右两[侧边]|两[侧边]|左右|左边|右边|左侧|右侧)(的|各有一名|各一名|各坐着)?(邻座|同座)/;   // 不带方位的「邻座」「邻桌」多是宴席上的陌生人，不算（12-15 空跑 16–19 章 15 条误补）
export function collectiveMentions(text, names) {
  let t = String(text || '');
  for (const n of [...names].sort((a, b) => b.length - a.length)) if (n) t = t.split(n).join('');
  // 写明不入画、裁出画的句子不算；但固定座位的邻座例外（总导 12-15 第 1 章：近景写「左右邻座裁在画外」，画边照样露出邻座工位，
  // 没绑就画成别人）：带方位的邻座写了裁出画，仍按邻座补绑，提示词写成「画边可能露出的是她」
  const parts = t.split(/(?<=[。；！？\n｜，,])/);
  const cutSeat = parts.some((x) => (OFF_FRAME_RE.test(x) || /裁出|裁掉|裁在|不露/.test(x)) && NEIGHBOR_RE.test(x));
  t = parts.filter((x) => !OFF_FRAME_RE.test(x) && !/裁出|裁掉|裁在|不露/.test(x)).join('');
  // 只认带座位方位的统称（「左边的同事」「身旁的同学」「同桌」），光写「同学们」「其他同事」是背景人，不补
  const roles = new Set(ROLE_WORDS.filter((r) => r === '同桌' ? t.includes(r) : new RegExp('(左边|右边|左侧|右侧|左手边?|右手边?|身旁|身边|旁边|隔壁|两侧|两边|左右)(紧挨着?|隔着[^，。]{0,4})?(的)?[男女]?' + r).test(t)));
  if (NEIGHBOR_RE.test(t) || cutSeat) roles.add('*邻座');
  return roles;
}
const MOVING_CAR_RE = /车内|车里|副驾|驾驶/;
const MOVING_RE = /行车|行驶|开车|车在|往前开|路上|一路/;
function blockingNames(s) {
  let b = null; try { b = s && s.blocking ? JSON.parse(s.blocking) : null; } catch { b = null; }
  return [...new Set([...(arr(b && b.start)), ...(arr(b && b.end))].map((p) => p && p.who).filter(Boolean).map(String))];
}

/** 纯计算：返回 [{ shot, add:[{charId, costumeIds, name, why}], hardCut:{why}|null }]。 */
/** 自动补绑加进来的人和服装：change_logs 里 job:presence-autobind 那几笔 before→after 多出来的 id。返回 { chars:Set, costumes:Set } */
export function autoAddedOf(logs) {
  const chars = new Set(); const costumes = new Set(); const removed = new Set();
  for (const l of logs || []) {
    const b = (l && l.before) || {}; const a = (l && l.after) || {};
    for (const id of arr(a.character_ids)) if (!arr(b.character_ids).includes(id)) chars.add(id);
    for (const id of arr(a.costume_ids)) if (!arr(b.costume_ids).includes(id)) costumes.add(id);
    for (const id of arr(b.character_ids)) if (!arr(a.character_ids).includes(id)) removed.add(id);
  }
  return { chars, costumes, removed };
}

export function presencePlan(chapterShots, assets, targetIds, autoAdded = null, archived = null) {
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  // 作废的人物、服装不从前面的镜补绑过来（总导 12-15）
  const dead = (id) => { const a = byId.get(id); return !!a && isArchivedAsset(a, archived); };
  const nameOf = (id) => (byId.get(id) || {}).name || '';
  const list = (chapterShots || []).filter((s) => s && s.status !== 'obsolete' && s.status !== 'deleted');
  const want = targetIds && targetIds.length ? new Set(targetIds) : null;
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (want && !want.has(s.id)) continue;
    if (s.mode === 'ui_insert' || isInsert(s)) continue;
    const no = sceneNo(s); if (no == null) continue;
    const mine = new Set(arr(s.character_ids));
    // 本场前面镜头绑过的人：最近一次的人物和服装
    const seen = new Map();
    for (let j = 0; j < i; j++) {
      const p = list[j]; if (sceneNo(p) !== no || p.mode === 'ui_insert') continue;
      for (const cid of arr(p.character_ids)) if (!dead(cid)) seen.set(cid, { from: p, costumes: arr(p.costume_ids).filter((x) => (byId.get(x) || {}).parent_id === cid && !dead(x)) });
    }
    const text = textOf(s);
    const blk = blockingNames(s);
    // 行驶中的车：本场到本镜为止任何一镜写了行驶，或场景资产名带行车
    const sceneText = list.slice(0, i + 1).filter((p) => sceneNo(p) === no).map((p) => textOf(p) + (byId.get(arr(p.scene_ids)[0]) || {}).name).join('\n');
    const car = MOVING_CAR_RE.test(String(s.scene_name || '') + text) && MOVING_RE.test(String(s.scene_name || '') + sceneText);
    const add = [];
    const roles = collectiveMentions(text + '\n' + String(s.camera || ''), [...seen.keys(), ...mine].map((c) => baseName(nameOf(c))));
    for (const [cid, v] of seen) {
      if (mine.has(cid)) continue;
      const n = baseName(nameOf(cid)); if (!n) continue;
      let why = '';
      // 「两侧邻座」：本场前面绑过的同座身份的人，最多两个（多了分不清是哪两个，不补）
      const seatMates = roles.has('*邻座') ? [...seen.keys()].filter((c) => !mine.has(c) && ROLE_WORDS.some((r) => baseName(nameOf(c)).includes(r))) : [];
      const role = [...roles].find((r) => r !== '*邻座' && n.includes(r)) || (seatMates.length <= 2 && seatMates.includes(cid) ? '邻座' : '');
      if (mentions(inFrameText(text, n), n)) why = '本镜画面 / 台词写到' + n;
      else if (role) why = '本镜画面写到' + role + '（统称），' + n + (role === '邻座' ? '是本场同座的人' : '是本场的' + role);
      else if (blk.includes(n)) why = '站位表里有' + n;
      else if (car && DRIVER_RE.test(n)) why = '行驶中的车内镜，' + n + '在驾驶位';
      if (why) add.push({ charId: cid, costumeIds: v.costumes, name: n, why: why + '（第' + v.from.idx + '镜绑过）' });
    }
    // 承接首帧：上一镜最后一拍的主语既没写到也没补绑 → 改硬切
    let hardCut = null;
    const prev = i > 0 ? list[i - 1] : null;
    const lk = linkOf(s);
    if (prev && lk && lk.state === 'head' && !cutsIn(s)) {
      const after = { ...s, character_ids: [...mine, ...add.map((a) => a.charId)] };
      const who = tailStrangers(after, prev, nameOf);
      if (who.length) hardCut = { why: '上一镜（第' + prev.idx + '镜）最后一拍是' + who.join('、') + '，本镜没有这个人：不承接、改硬切' };
    }
    // 以前自动补绑进来、现在画面只写他不入画（也不在站位表、不说话）的人：摘掉，连同一起补进来的他的服装（总导 12-14 选 a：10-11、10-12、26-12）
    const drop = [];
    const aa = autoAdded && autoAdded.get(s.id);
    if (aa) {
      const speakers = String(s.dialogue || '').split('\n').map((l) => baseName(l.split(/[：:]/)[0]));
      for (const cid of mine) {
        if (!aa.chars.has(cid)) continue;
        const n = baseName(nameOf(cid)); if (!n) continue;
        if (!mentions(text, n) || mentions(inFrameText(text, n), n) || blk.includes(n) || speakers.includes(n)) continue;
        // 他的服装一起撤，不管是谁绑的（人撤了、服装还挂着，参考图照样多一张：12-14 10-11 撤了赵景程仍 10 张）
        drop.push({ charId: cid, name: n, costumeIds: arr(s.costume_ids).filter((x) => (byId.get(x) || {}).parent_id === cid), why: '画面写明' + n + '不入画，撤掉自动补绑' });
      }
      // 以前已经撤了人、服装还挂着的（上一版只撤补进来的服装）：一并撤
      for (const x of arr(s.costume_ids)) {
        const pid = (byId.get(x) || {}).parent_id;
        if (!pid || mine.has(pid) || !(aa.removed && aa.removed.has(pid))) continue;
        const d = drop.find((y) => y.charId === pid);
        if (d) { if (!d.costumeIds.includes(x)) d.costumeIds.push(x); } else drop.push({ charId: pid, name: baseName(nameOf(pid)), costumeIds: [x], why: baseName(nameOf(pid)) + '已撤，撤掉他留下的服装' });
      }
    }
    if (add.length || hardCut || drop.length) out.push({ shot: s, add, hardCut, drop });
  }
  return out;
}

/** 写提示词前调用。dryRun 只返回计划。 */
export function autoBindPresent(projectId, { chapter, shotIds = null, jobId = '', dryRun = false } = {}) {
  const shots = Shots.listInNarrativeOrder(projectId).filter((s) => s.chapter === chapter);
  // 没点名的整章写：只动还没出片的镜
  const targets = shotIds && shotIds.length ? shotIds : shots.filter((s) => !String(s.video_path || '').trim()).map((s) => s.id);
  const autoAdded = new Map();
  for (const id of targets) { try { const logs = changesOfEntityBySource(projectId, id, 'job:presence-autobind'); if (logs.length) autoAdded.set(id, autoAddedOf(logs)); } catch { /* 读不到就不摘 */ } }
  const plan = presencePlan(shots, Assets.list(projectId), targets, autoAdded, archivedIdSet(projectId));
  if (dryRun || !plan.length) return plan;
  withWriteContext('job:presence-autobind' + (jobId ? ':' + jobId : ''), () => {
    for (const p of plan) {
      if (p.add.length) {
        const cur = Shots.get(p.shot.id) || p.shot;
        Shots.update(p.shot.id, {
          character_ids: [...new Set([...arr(cur.character_ids), ...p.add.map((a) => a.charId)])],
          costume_ids: [...new Set([...arr(cur.costume_ids), ...p.add.flatMap((a) => a.costumeIds)])],
        });
      }
      if (p.drop && p.drop.length) {
        const cur = Shots.get(p.shot.id) || p.shot;
        const dc = new Set(p.drop.map((d) => d.charId)); const dk = new Set(p.drop.flatMap((d) => d.costumeIds));
        Shots.update(p.shot.id, { character_ids: arr(cur.character_ids).filter((x) => !dc.has(x)), costume_ids: arr(cur.costume_ids).filter((x) => !dk.has(x)) });
      }
      if (p.hardCut) Shots.setCutIn(p.shot.id, { state: 'none', reason: p.hardCut.why, at: Date.now() });
    }
  });
  logger.info('在场的人自动补绑 ' + chapter + '：' + plan.map((p) => p.shot.idx + (p.add.length ? ' 补' + p.add.map((a) => a.name).join('、') : '') + (p.drop && p.drop.length ? ' 撤' + p.drop.map((d) => d.name).join('、') : '') + (p.hardCut ? ' 改硬切' : '')).join('；'));
  return plan;
}
