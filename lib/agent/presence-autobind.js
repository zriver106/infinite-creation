// 在场的人自动补绑（总导 12-12：23-2 同一辆车连续两镜漏了代驾、21-5 漏了顾闻山，承接首帧里的人本镜没绑）。
// 写提示词前跑，和自动绑场景、补道具同一时机。同一场（场头「第N场」相同）的前面镜头绑过的人：
//   ① 本镜画面、台词里写到他 → 补绑人物和他在本场最近一次绑的服装；
//   ② 行驶中的车内镜：前面绑过的司机（代驾 / 司机）本镜没绑 → 补绑（方向盘一入画驾驶座就空了）；
//   ③ 站位表里站着的人 → 补绑。
// 承接首帧（衔接首帧）但上一镜最后一拍的主语本镜既没写到也没补绑：改硬切（无需衔接），不让错人带进开头。
// 只改这次要写提示词的镜（shotIds），已出片的旧镜不动。
import { Shots, Assets, logger } from '../core/index.js';
import { withWriteContext } from '../core/changelog.js';
import { linkOf, cutsIn, isInsert } from '../core/cut-type.js';
import { tailStrangers } from './continuity.js';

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
const MOVING_CAR_RE = /车内|车里|副驾|驾驶/;
const MOVING_RE = /行车|行驶|开车|车在|往前开|路上|一路/;
function blockingNames(s) {
  let b = null; try { b = s && s.blocking ? JSON.parse(s.blocking) : null; } catch { b = null; }
  return [...new Set([...(arr(b && b.start)), ...(arr(b && b.end))].map((p) => p && p.who).filter(Boolean).map(String))];
}

/** 纯计算：返回 [{ shot, add:[{charId, costumeIds, name, why}], hardCut:{why}|null }]。 */
export function presencePlan(chapterShots, assets, targetIds) {
  const byId = new Map((assets || []).map((a) => [a.id, a]));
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
      for (const cid of arr(p.character_ids)) seen.set(cid, { from: p, costumes: arr(p.costume_ids).filter((x) => (byId.get(x) || {}).parent_id === cid) });
    }
    const text = textOf(s);
    const blk = blockingNames(s);
    // 行驶中的车：本场到本镜为止任何一镜写了行驶，或场景资产名带行车
    const sceneText = list.slice(0, i + 1).filter((p) => sceneNo(p) === no).map((p) => textOf(p) + (byId.get(arr(p.scene_ids)[0]) || {}).name).join('\n');
    const car = MOVING_CAR_RE.test(String(s.scene_name || '') + text) && MOVING_RE.test(String(s.scene_name || '') + sceneText);
    const add = [];
    for (const [cid, v] of seen) {
      if (mine.has(cid)) continue;
      const n = baseName(nameOf(cid)); if (!n) continue;
      let why = '';
      if (mentions(inFrameText(text, n), n)) why = '本镜画面 / 台词写到' + n;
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
    if (add.length || hardCut) out.push({ shot: s, add, hardCut });
  }
  return out;
}

/** 写提示词前调用。dryRun 只返回计划。 */
export function autoBindPresent(projectId, { chapter, shotIds = null, jobId = '', dryRun = false } = {}) {
  const shots = Shots.listInNarrativeOrder(projectId).filter((s) => s.chapter === chapter);
  // 没点名的整章写：只动还没出片的镜
  const targets = shotIds && shotIds.length ? shotIds : shots.filter((s) => !String(s.video_path || '').trim()).map((s) => s.id);
  const plan = presencePlan(shots, Assets.list(projectId), targets);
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
      if (p.hardCut) Shots.setCutIn(p.shot.id, { state: 'none', reason: p.hardCut.why, at: Date.now() });
    }
  });
  logger.info('在场的人自动补绑 ' + chapter + '：' + plan.map((p) => p.shot.idx + (p.add.length ? ' 补' + p.add.map((a) => a.name).join('、') : '') + (p.hardCut ? ' 改硬切' : '')).join('；'));
  return plan;
}
