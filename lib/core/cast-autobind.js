// 写提示词前自动补绑画面写到的有名人物（总导 12-14 ③④：第1章男同事、女同事在画面里写了、座位在画里，却没绑，
// 提示词只好用文字描述长相，每镜长得不一样；4-30 插入转人物镜写了江澈没绑）。和道具自动补绑（prop-autobind）同一时机。
// 判法和出片预检 ②（blocking-precheck）一致：画面句里写到名字、附近没写画外/声音/电话/回忆，且资产有图；
// 服装、年龄取同场最近一镜给这个人绑的那套。补不上的（没有出过图的资产）照旧由预检报出来。
import { Shots, Assets, Projects, withWriteContext } from './index.js';
import { rigOf, screenSide, hfovOf } from './camera-rig.js';
import { sameScene } from './insert-convert.js';
import { parseDialogue } from './offscreen-lines.js';

const arr = (x) => (Array.isArray(x) ? x : []);
const chNum = (c) => { const m = String(c == null ? '' : c).match(/\d+/); return m ? Number(m[0]) : NaN; };
const inBaseExempt = (ranges, cid, shot) => {
  if (!Array.isArray(ranges) || !ranges.length) return false;
  const id = String(cid || '').toLowerCase();
  const ch = chNum(shot && shot.chapter);
  const idx = Number(shot && shot.idx);
  return ranges.some((r) => r && id.startsWith(String(r.character_id || '').toLowerCase())
    && chNum(r.chapter) === ch
    && (r.from == null || idx >= r.from) && (r.to == null || idx <= r.to));
};

// 自动补绑只认「这个人在画里做事」：名字是句子主语、紧跟着在场动作（坐、站、对着、转头……）。
// 空跑（12-14，第1–30章）：只按「写到名字」会把「和程晓棠的聊天框」「考勤表江澈那一栏」「护士站」「看着江澈」也算进去，误判过半。
const ACT = /^(?:正|还|也|就|又|已经?|仍|都|一直|慢慢|悄悄|赶紧|连忙|微微|猛地|忽然|突然)?(?:坐|挽着|挎着|剥|站在|站着|站到|站起|蹲|躺|靠|趴|对着|盯着|看着|看见|望着|瞄|抬|低头|垂|转|侧|伸手|把|拿|端|攥|握|推|拉|走|跑|起身|笑|冷笑|挑眉|点头|颔首|摇头|皱|张嘴|开口|说|嚷|喊|叫|捂|往|朝|冲|凑|被|一愣|愣|回头|转身|举起|递|接过|放下|翻|刷|敲|拍|指着|挥手|摆手|抱着|抱臂|插兜|嘴角|眉头|目光|眼神|神色|表情|脸色|面色|手|脸|眼|身子|肩)/;
const OFF_CLAUSE = /画外|画面外|画框外|不在画|不入画|离场|已离开|声音|电话|心声|回忆|视频里|照片|聊天|屏幕上|发来|那一栏|三个字|空着|像跟|像和|好像/;
const POS_BEFORE = /(?:画面?[左右中](?:侧|边|后方?|前方?|角)?(?:的|是|站着的|坐着的)?|(?:身边|旁边|身旁|身后|前景|中景|镜头里|镜头中|画面中)的?|(?:给到|切到|切回|对准|拍到|露出|牵着|搂着|扶着|挽着|拉着))$/;
const POS_AFTER = /^(?:就|也|还|一直|仍)?(?:在|站在|坐在)(?:(?:他|她|两人|它)?(?:身边|旁边|身旁|身后|对面)|(?:他|她|两人|它)?(?:画面?|镜头的?)?(?:[左右前后]侧|[左右前后]边|[左右前后]方|正中|中间|画中|左前|右前|左后|右后|左上|右上|左下|右下|前景|中景|后景)(?:方|角)?)/;
export function inFrame(visual, name) {
  for (const cl of String(visual || '').split(/[。；;！？\n]/)) {
    let i = cl.indexOf(name);
    while (i >= 0) {
      const before = cl.slice(Math.max(0, i - 2), i);
      const subject = i === 0 || /[，,、：:\s和与跟边侧旁后前里道）)]$/.test(before) || /(?:切|续|头)[。.]?\s*$/.test(before);
      if (subject && ACT.test(cl.slice(i + name.length)) && !OFF_CLAUSE.test(cl)) return true;
      // 写了画面位置或贴身关系的也在画里（总导 12-16 空跑：「目光转向画面右边的韩子骁」「何启航在他身边」「牵着程晓棠」都没绑）
      if (!OFF_CLAUSE.test(cl) && (POS_BEFORE.test(cl.slice(Math.max(0, i - 8), i)) || POS_AFTER.test(cl.slice(i + name.length)))) return true;
      i = cl.indexOf(name, i + name.length);
    }
  }
  return false;
}

/** 本镜要补绑的人：[{ id, name, costume_ids, age_ids }]。纯函数。 */
export function castToBind(shot, chapterShots = [], assets = [], extraText = '') {
  if (!shot || shot.status === 'obsolete') return [];
  const chars = assets.filter((a) => a && a.category === 'character' && a.status !== 'archived' && a.name && String(a.name).length >= 2 && !String(a.name).includes('·'));
  const byId = new Map(assets.map((a) => [a.id, a]));
  const bound = new Set(arr(shot.character_ids));
  const boundNames = new Set(chars.filter((c) => bound.has(c.id)).map((c) => c.name));
  // 审片意见要求入画的人、sub_shots 描写、站位表(rig)拍到的人与画内开口说话人均纳入识别（防止 EP16 #19/#22 何启航、EP17 #34 江澈漏绑）
  const stripBrackets = (s) => String(s || '').replace(/【[^】]*】[^【]*/g, (m) => (/^【表现】/.test(m) ? m : ''));
  const subTxt = typeof shot.sub_shots === 'string' ? shot.sub_shots : (shot.sub_shots ? JSON.stringify(shot.sub_shots) : '');
  const visual = [stripBrackets(shot.visual), stripBrackets(subTxt), extraText ? String(extraText) : ''].filter(Boolean).join('\n');
  const onScreenSpeakers = new Set(
    parseDialogue(shot.dialogue || '')
      .filter((l) => l && l.speaker && !l.kind)
      .map((l) => String(l.speaker).replace(/[（(][^）)]*[）)]/g, '').trim())
      .filter(Boolean),
  );
  const explicitlyOff = (nm) => {
    for (const cl of visual.split(/[。；;！？\n]/)) {
      if (cl.includes(nm) && /画外|画面外|画框外|不在画|不入画|镜头后|机位后|离场|已离开/.test(cl)) return true;
    }
    return false;
  };
  const bg = new Set(arr((rigOf(shot) || {}).people).map((p) => p && p.bg_name).filter(Boolean));
  const near = chapterShots.filter((s) => s && s.id !== shot.id && s.status !== 'obsolete' && sameScene(s, shot))
    .sort((a, b) => Math.abs(Number(a.idx) - Number(shot.idx)) - Math.abs(Number(b.idx) - Number(shot.idx)));
  const out = []; const seen = new Set();
  for (const c of chars) {
    if (boundNames.has(c.name) || seen.has(c.name) || bg.has(c.name) || c.name === '系统') continue;
    const hitVisual = inFrame(visual, c.name);
    const hitRig = !hitVisual && rigView(shot, c.name) === 'in' && !explicitlyOff(c.name);
    const hitDialogue = !hitVisual && !hitRig && onScreenSpeakers.has(c.name) && !explicitlyOff(c.name);
    if (!hitVisual && !hitRig && !hitDialogue) continue;
    // 同名资产可能有好几个（有图的、没图的）：先用同场近镜绑过的那个，否则用有图的
    const same = chars.filter((x) => x.name === c.name && String(x.image_path || '').trim());
    if (!same.length) continue;
    let hit = null;
    for (const s of near) { const id = arr(s.character_ids).find((x) => same.some((y) => y.id === x)); if (id) { hit = { id, s }; break; } }
    const id = hit ? hit.id : same[0].id;
    seen.add(c.name);
    out.push({
      id, name: c.name,
      costume_ids: hit ? arr(hit.s.costume_ids).filter((x) => (byId.get(x) || {}).parent_id === id) : [],
      age_ids: hit ? arr(hit.s.age_ids).filter((x) => (byId.get(x) || {}).parent_id === id) : [],
    });
  }
  return out;
}

/** 已绑的人没绑服装：① 同场近镜给他绑过某套就补同一套；② 同场未命中时，若该角色不在 costume_base 豁免段且库里仅有 1 套未归档服装，自动补绑该唯一服装（Batch 2）。返回 [{ name, costume_ids }]。纯函数。 */
export function costumeToFill(shot, chapterShots = [], assets = [], { costumeBase = [] } = {}) {
  if (!shot || shot.status === 'obsolete') return [];
  const byId = new Map(assets.map((a) => [a.id, a]));
  const near = chapterShots.filter((s) => s && s.id !== shot.id && s.status !== 'obsolete' && sameScene(s, shot))
    .sort((a, b) => Math.abs(Number(a.idx) - Number(shot.idx)) - Math.abs(Number(b.idx) - Number(shot.idx)));
  const out = [];
  for (const cid of arr(shot.character_ids)) {
    const c = byId.get(cid); if (!c || c.category !== 'character' || c.name === '系统') continue;
    if (inBaseExempt(costumeBase, cid, shot)) continue;
    const kids = assets.filter((a) => a.category === 'costume' && a.parent_id === cid && a.status !== 'archived');
    const kidIds = new Set(kids.map((a) => a.id));
    if (!kidIds.size || arr(shot.costume_ids).some((x) => kidIds.has(x))) continue;
    const src = near.find((s) => arr(s.costume_ids).some((x) => kidIds.has(x)));
    if (src) {
      out.push({ name: c.name, costume_ids: arr(src.costume_ids).filter((x) => kidIds.has(x)) });
    } else if (kids.length === 1) {
      out.push({ name: c.name, costume_ids: [kids[0].id], single_fallback: true });
    }
  }
  return out;
}

/** 已绑有名角色缺服装且库里有多套未归档服装（自动补绑不能乱猜）：返回 [{ name, available }] 供写稿/分镜提醒。 */
export function missingCostumesOf(shot, assets = [], { costumeBase = [] } = {}) {
  if (!shot || shot.status === 'obsolete') return [];
  const byId = new Map(assets.map((a) => [a.id, a]));
  const out = [];
  for (const cid of arr(shot.character_ids)) {
    const c = byId.get(cid); if (!c || c.category !== 'character' || c.name === '系统') continue;
    if (inBaseExempt(costumeBase, cid, shot)) continue;
    const kids = assets.filter((a) => a.category === 'costume' && a.parent_id === cid && a.status !== 'archived');
    if (kids.length <= 1) continue;
    const kidIds = new Set(kids.map((a) => a.id));
    if (!arr(shot.costume_ids).some((x) => kidIds.has(x))) out.push({ name: c.name, available: kids.map((a) => a.name) });
  }
  return out;
}

// 分镜景别优先（总导 12-16 裁决 FX-001 / FX-024 冲突）：站位表里这个人在不在本机位取景里。
// 横向视场半角再放宽 EDGE_DEG：近景画边露肩、露手的邻座仍算拍得到（J-016）。返回 'in' / 'out'；站位表里没有这个人、没落机位返回 null（判断不了）。
export const EDGE_DEG = 10;
export function rigView(shot, name) {
  const rig = rigOf(shot); if (!rig || !rig.first || !Array.isArray(rig.first.pos)) return null;
  const ps = arr(rig.people).filter((p) => p && typeof p.x === 'number' && (p.role === name || p.role === '背景·' + name || p.bg_name === name));
  if (!ps.length) return null;
  const cams = [['first', rig.first], ['last', rig.last]].filter(([, c]) => c && Array.isArray(c.pos));
  for (const [k, c] of cams) for (const p of ps) {
    if (p.only && p.only !== k) continue;
    const lens = Number(c.lens_mm || 28);
    const sd = screenSide({ pos: c.pos, yaw: Number(c.yaw) || 0, lens_mm: lens }, [p.x, p.y]);
    if (sd.side !== 'behind' && Math.abs(sd.delta) <= hfovOf(lens) / 2 + EDGE_DEG) return 'in';
  }
  return 'out';
}
/** 分镜景别装不下这个人（存稿「上一镜的人不能凭空消失」只管取景里的人）：站位表算出在取景外；没落机位时看分镜——
 * 镜头写的是近景 / 特写 / 画里一人 / 只拍某人，分镜（画面、镜头、子镜头、台词）又一字没提他。 */
const TIGHT = /特写|近景|画里(?:只有)?一人|画面?里只有|单人|只拍|只取/;
export function outOfFraming(shot, name) {
  if (!name) return false;
  const v = rigView(shot, name);
  if (v) return v === 'out';
  const sb = [shot.visual, shot.camera, typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots || ''), shot.dialogue].map((x) => String(x || '')).join('\n');
  const cam = String(shot.camera || '');
  // 镜头里有全景、远景或扫过全场的一段，看得见原位置，照旧要交代（空跑第16章第14镜：全景横移扫各桌）
  return TIGHT.test(cam) && !/全景|远景|扫过|环视/.test(cam) && !sb.includes(name);
}
/** 因为在场才绑、本机位又拍不到的人：分镜（画面、镜头、子镜头、台词）一字没提，站位表算出在取景外。返回 [{ id, name, costume_ids, age_ids }]。纯函数。 */
export function castToUnbind(shot, assets = [], extraText = '') {
  if (!shot || shot.status === 'obsolete' || shot.mode === 'ui_insert') return [];
  const byId = new Map(assets.map((a) => [a.id, a]));
  const sb = [shot.visual, shot.camera, typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots || ''), shot.dialogue, shot.narration, extraText].map((x) => String(x || '')).join('\n');
  const out = [];
  for (const cid of arr(shot.character_ids)) {
    const c = byId.get(cid); if (!c || c.category !== 'character' || !c.name || c.name === '系统') continue;
    const base = String(c.name).split(/[·・]/)[0];
    if (sb.includes(base)) continue;          // 分镜写到了（在画里、画外、说话都算）：照分镜，不动
    if (rigView(shot, base) !== 'out') continue;
    out.push({ id: cid, name: c.name,
      costume_ids: arr(shot.costume_ids).filter((x) => (byId.get(x) || {}).parent_id === cid),
      age_ids: arr(shot.age_ids).filter((x) => (byId.get(x) || {}).parent_id === cid) });
  }
  return out;
}
/** unbind：只在写这一镜提示词时解绑（review-fix 开工扫全章只补不解，已出片的好镜不因此重写重出）。 */
export function applyCastAutobind(projectId, shot, { unbind = false, extraText = '' } = {}) {
  if (!shot || shot.status === 'obsolete') return [];
  const ch = Shots.list(projectId).filter((s) => s.chapter === shot.chapter); const assets = Assets.list(projectId);
  let costumeBase = [];
  try { const p = Projects.get(projectId); if (p && p.context && Array.isArray(p.context.costume_base)) costumeBase = p.context.costume_base; } catch { /* 忽略 */ }
  const add = castToBind(shot, ch, assets, extraText);
  const u = (a, b) => [...new Set([...arr(a), ...b])];
  const mergedShot = add.length ? {
    ...shot,
    character_ids: u(shot.character_ids, add.map((x) => x.id)),
    costume_ids: u(shot.costume_ids, add.flatMap((x) => x.costume_ids)),
  } : shot;
  const fill = costumeToFill(mergedShot, ch, assets, { costumeBase });
  const drop = unbind ? castToUnbind(shot, assets, extraText) : [];
  if (!add.length && !fill.length && !drop.length) return [];
  const gone = new Set(drop.flatMap((x) => [x.id, ...x.costume_ids, ...x.age_ids]));
  const keep = (v) => arr(v).filter((x) => !gone.has(x));
  withWriteContext('prompt-write:cast-autobind', () => Shots.update(shot.id, {
    character_ids: keep(u(shot.character_ids, add.map((x) => x.id))),
    costume_ids: keep(u(shot.costume_ids, [...add.flatMap((x) => x.costume_ids), ...fill.flatMap((x) => x.costume_ids)])),
    age_ids: keep(u(shot.age_ids, add.flatMap((x) => x.age_ids))),
  }));
  return [...add, ...fill.map((x) => ({ name: x.name + '（服装）' })), ...drop.map((x) => ({ name: x.name + '（不在本镜取景，解绑）', unbound: true }))];
}
