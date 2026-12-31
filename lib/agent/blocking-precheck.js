// 出片前站位预检（总导 11-28 ⑤，不占 GPU）：机位对站位表、母本、时间线；提示词左右和朝向对机位。
// 能自动修的就修（按站位表重填 camera_rig.people；提示词缺空间段就在本次出片的提示词里补上），修不了的列出来报给出片方（跟进2），不拦。
// 结果追加到 <项目>/blocking/precheck.jsonl，并在任务进度里报一行。
// 12-04（V2 EP16/17 一致性复盘）：没落机位、没站位表的镜以前直接跳过、什么都不报；现在先跑通用检查 genericChecks（所有镜都跑）。
import { liveAssets, archivedIdSet, isArchivedAsset } from '../core/asset-archive.js';
import fs from 'node:fs';
import path from 'node:path';
import { Shots, Assets, projectDir, logger } from '../core/index.js';
import { shotProvenance, chapterScriptProvenance, stalePromptAssets } from '../core/shot-provenance.js';
import { sceneStandIns, sceneStandInText } from '../core/scene-standin.js';
import { newerUnselected, newerUnselectedText } from '../core/newer-candidate.js';
import { linkOf, isInsert, linkTimingProblems, linkContradictions, prevShotRefs } from '../core/cut-type.js';
import { leadInPrevOf } from '../core/lead-in.js';
import { checkAdjacentDialogueDuplicates } from '../core/dialogue-d-gate.js';
const SCRIPT_WARNED = new Set();
import { rigOf, validateRig, yawDelta, splitInsertOffscreen, mergeInsertOffscreen } from '../core/camera-rig.js';
import { getSceneMaster, sceneMasterForAsset } from '../core/scene-master.js';
import { blockingForShot, rigPeopleFromBlocking } from '../core/blocking.js';
import { ensureSpaceParagraph, facingMismatches, attributeToPeople, backTalkMismatches } from '../core/scene-mv.js';
import { spaceOfShot } from './prompt-write-mcp.js';
import { uiMasterGaps, SPEAK_CROWD_MAX } from './stage-guards.js';
import { parseDialogue } from '../core/offscreen-lines.js';
import { heldPropGaps } from '../core/prop-autoslot.js';

const arr = (x) => (Array.isArray(x) ? x : []);
const key = (p) => p.role + '|' + (p.only || '');

/** 按角色和首尾帧逐项核对。坐标容差只适用于距离。 */
export function peopleDiff(rigPeople, want) {
  const out = [];
  const have = new Map();
  for (const person of arr(rigPeople)) {
    if (!person.role || person.role === 'bg') continue;
    if (have.has(key(person))) out.push('机位人物条目重复：' + person.role);
    have.set(key(person), person);
  }
  const need = new Map(arr(want).map((p) => [key(p), p]));
  for (const [k, p] of need) {
    const h = have.get(k);
    if (!h) out.push('机位里少了 ' + p.role + (p.only ? '（' + (p.only === 'last' ? '尾帧' : '首帧') + '）' : '') + '（站位表：' + (p.seat || '(' + p.x + ',' + p.y + ')') + '）');
    else {
      const distance = Math.hypot(h.x - p.x, h.y - p.y);
      if (!Number.isFinite(distance) || distance > 0.5) out.push(p.role + ' 位置不对：机位里在 (' + h.x + ',' + h.y + ')，站位表是 ' + (p.seat || '(' + p.x + ',' + p.y + ')'));
      if ((h.seat || '') !== (p.seat || '')) out.push(p.role + ' 座位不对：应为 ' + (p.seat || '站位点'));
      if (h.pose !== p.pose) out.push(p.role + ' 姿态不对：应为 ' + p.pose);
      if (p.yaw != null && (h.yaw == null || yawDelta(h.yaw, p.yaw) !== 0)) out.push(p.role + ' 朝向不对：应为 ' + p.yaw + '°');
    }
  }
  for (const [k, h] of have) if (!need.has(k)) out.push('机位里多了 ' + h.role + '（站位表这一镜不在这个位置 / 不在画里）');
  return out;
}

/** 提示词里人物左右和空间段对不上（空间段说在画左，提示词提到他的句子写了 screen-right / on the right）。 */
export function sideMismatches(text, facings, names = {}) {
  const out = [];
  const own = attributeToPeople(String(text || '').replace(/[^\n]*is the multi-view overview[^\n]*|[^\n]*empty set exactly[^\n]*/g, ''), facings, names);
  // 「toward / to / at / over screen-left」是视线方向，不是站位
  const GAZE = /\b(toward|towards|to|at|over|into|across)\s+(the\s+)?(screen[- ](left|right)|frame[- ](left|right)|(left|right) of the frame)/i;
  const L = /screen[- ]left|on the left of the frame|frame left|画面左/i; const Rr = /screen[- ]right|on the right of the frame|frame right|画面右/i;
  for (const f of arr(facings)) {
    if (!f || !f.whereEn) continue;
    const wantL = /left/.test(f.whereEn); const wantR = /right/.test(f.whereEn);
    if (!wantL && !wantR) continue;
    const hits = (own[f.role] || []).filter((t) => !GAZE.test(t));
    if (wantL && hits.some((t) => Rr.test(t) && !L.test(t))) out.push(f.role + '：机位算出来在画面左侧，提示词写成了右侧');
    if (wantR && hits.some((t) => L.test(t) && !Rr.test(t))) out.push(f.role + '：机位算出来在画面右侧，提示词写成了左侧');
  }
  return out;
}

// —— 通用检查（不依赖机位、站位表，所有镜都跑）——
const OFF_RE = /\b(?:just\s+)?off[- ]screen(?:[- ](?:left|right))?\b|\boutside (?:the|this) fram(?:e|ing)\b/i;
const SELF_SIDE_RE = /\bon (?:his|her|their) (?:right|left)\b(?![- ](?:cheek|cheekbone|hand|arm|shoulder|ear|eye|eyebrow|brow|wrist|leg|knee|foot|temple|jaw|side of))|\b(?:right|left)-hand side\b|\b(?:at|on|to) [A-Z][a-z]+(?: [A-Z][a-z]+)?'s (?:right|left)\b(?![- ](?:cheek|cheekbone|hand|arm|shoulder|ear|eye|brow|wrist|leg|knee|foot|temple|jaw))/;
const BADGE_NEG_RE = /([A-Z][^.]*?\bwears? exactly (?:this|his|her|their|his or her own) outfit for the whole shot): no added jacket, tie, name badge or work badge\./g;
const INJURY_ZH = /伤|淤青|擦痕|抓痕|血痕|结痂|红肿|injur/i;
const INJURY_EN = /scrape|scratch|wound|bruis|injur|graze|\bcut\b|scab|swollen/i;
const sentencesOf = (t) => String(t || '').split(/(?<=[.!?。！？\n])/);

/**
 * 通用检查。返回 { fixed, open, text }。
 * ① 提示词按旧规则书写的（落后现行版本）：报出来，应先按现行规则书重写再出片（V2 重出直接用了 11-25 的提示词）。
 * ② 分镜画面写到某个有名人物在画里（含只露肩、背影、虚焦、坐在旁边），本镜却没绑他：模型会拿已绑的人顶上（EP16#2、EP17#19 同脸复制）。
 * ③ 提示词把没绑定的有名人物写成「就在画外 / off screen」紧挨主体：这一侧会被画出一个人，通常是已绑人物的复制。
 * ④ 人物自身的左右（on his right、X's left、right-hand side）：模型按画面左右理解，座次会反（EP17#15）。
 * ⑤ 「no added …name badge…」否定列举会把胸牌画出来（EP17#6、EP16#12）：本次出片自动换成正面写法。
 * ⑥ 绑定的服装 / 状态资产带伤，提示词这一镜没写伤（EP17#11）：持续特征每镜都要写。
 */
/**
 * 用画面左右定位人物自己的道具（12-06 Andy 第1章镜6「主角去拿同事桌上的手机」：提示词写 picks up his phone from the left side of the desk，
 * 旁边男同事桌上正好也有手机，模型拿错了人的）：返回命中的原句。改写成「他自己的手机，放在他面前键盘旁、伸手就能拿到」，物主和位置写死。
 */
export function propSideRefs(text) {
  const t = String(text || ''); const out = [];
  for (const m of t.matchAll(/\b(?:picks?|picking|grabs?|grabbing|takes?|taking|reaches?|reaching|lifts?|lifting)\b[^.;]{0,80}?\b(?:on|from|at)\s+the\s+(?:far\s+)?(?:left|right)(?:\s+side|\s+edge|-hand side)?\b[^.;]{0,30}/gi)) out.push(m[0].trim().slice(0, 100));
  for (const m of t.matchAll(/(拿起|拿过|伸手去?拿|抓起)[^。；]{0,12}(左边|右边|左侧|右侧)的?[^。；]{0,8}/g)) out.push(m[0]);
  return out;
}

/**
 * 否定句写文字：「不出清晰警号字」「没有字样」「no readable badge number」这类。返回命中的原句片段。
 * 正面写法（only colour blocks and photos / a plain blank badge）不算；屏幕插入镜的「不出现 App 名」之类由母版管，这里只看画面里的实物。
 */
export function negativeTextRefs(text) {
  const t = String(text || ''); const out = [];
  for (const m of t.matchAll(/(?:不出现?|不要|不带|不写|没有|无)(?:清晰|清楚|可读|可辨认|可见)?的?(?:警号字?|号码|编号|字样|文字|字母|数字|字)/g)) out.push(m[0]);
  for (const m of t.matchAll(/\bno\s+(?:readable|legible|clear|visible)?\s*(?:badge\s+|police\s+|name\s+)?(?:numbers?|text|letters|writing|characters|digits)\b/gi)) {
    const sent = t.slice(Math.max(0, t.lastIndexOf('.', m.index) + 1), m.index);
    if (/\bonly\b/i.test(sent)) continue;   // 「shows only colour blocks and photos, no legible text」是 F-010 的正面主句，后半句只是补充
    out.push(m[0]);
  }
  return [...new Set(out)];
}

export function genericChecks(projectId, shot, prompt, deps = {}) {
  const fixed = []; const open = []; let text = String(prompt || '');
  // ①
  try {
    const prov = (deps.provenance || ((pid, o) => shotProvenance(pid, o)))(projectId, { chapter: shot.chapter });
    const row = ((prov.chapters || [])[0] || { shots: [] }).shots.find((r) => r.shot_id === shot.id);
    const vp = row && row.video_prompt;
    if (vp && vp.behind) open.push('提示词是按旧规则书写的（' + (vp.rules_version || '旧版') + (vp.versions_behind ? '，落后 ' + vp.versions_behind + ' 版' : '') + '），先按现行规则书重写再出片');
    else if (vp && (vp.kind === 'legacy_agent' || vp.kind === 'external_patch' || vp.kind === 'no_record')) open.push('提示词不是 IC 按现行规则书写的（' + vp.kind + '），先按现行规则书重写再出片');
  } catch { /* 查不到来源不挡 */ }
  // 衔接（Andy 12-05，22 帧版接链）：被接段最后 1 秒还有台词、接链段 0.92 秒内开口 → 退回重写；状态和事实矛盾只提示
  try {
    const list = (deps.narrative || ((pid) => Shots.listInNarrativeOrder(pid)))(projectId);
    const i = list.findIndex((x) => x.id === shot.id);
    const next = list.slice(i + 1).find((x) => !isInsert(x));
    const isHead = (linkOf(shot) || {}).state === 'head';
    const isTail = !!(next && (linkOf(next) || {}).state === 'head');
    for (const m of linkTimingProblems(text, { duration: shot.duration, isTail, isHead })) open.push('衔接：' + m);
    { const pr = prevShotRefs(text, { isHead }); if (pr.length) open.push('衔接：本镜不接上一镜尾帧（' + ((linkOf(shot) || {}).reason || '未标衔接') + '），提示词却写了「' + pr.join('」「') + '」，开头画面要自己交代机位、在场的人和状态，按现行衔接状态重写'); }
    if (!linkOf(shot)) logger.warn('预检：' + shot.chapter + '第' + shot.idx + '镜没标衔接状态，不承接（用 set_link_states 补）');
    const prevShot = leadInPrevOf(shot, list);
    for (const m of linkContradictions(shot, prevShot)) logger.warn('预检衔接：' + shot.chapter + '第' + shot.idx + '镜 ' + m);
    for (const d of checkAdjacentDialogueDuplicates(prevShot, shot)) logger.warn('预检相邻重复台词：' + shot.chapter + ' ' + d.msg);
  } catch { /* 不挡 */ }
  // 本镜有更新的候选没选用（只记 WARN，不挡；总导 12-05）
  try { const nu = (deps.newerUnselected || newerUnselected)([shot]); if (nu.length) logger.warn('预检：' + newerUnselectedText(nu)); } catch { /* 不挡 */ }
  // 章节剧本来源（只记 WARN，不挡）：同一章同一次写入只报一次
  try {
    const sp = (deps.scriptProvenance || ((pid, o) => chapterScriptProvenance(pid, o)))(projectId, { chapter: shot.chapter })[0];
    const key = projectId + '|' + shot.chapter + '|' + (sp && sp.ts);
    if (sp && sp.warn && !SCRIPT_WARNED.has(key)) { SCRIPT_WARNED.add(key); logger.warn('来源检查：' + shot.chapter + ' ' + sp.warn); }
  } catch { /* 查不到不挡 */ }
  const assets = (deps.listAssets || ((pid) => liveAssets(pid)))(projectId) || [];
  // 提示词过期：绑定人物、服装的描述在提示词写好之后改过 → 退回重写（总导 12-05：支架青年按主图改了描述，提示词还是旧外貌）
  try {
    const st = (deps.stalePrompt || ((s, o) => stalePromptAssets(s, o)))(shot, { assets });
    if (st.length) open.push('提示词过期：' + st.map((x) => '「' + x.name + '」描述已改').join('、') + '（描述改在提示词写入之后），按现行描述重写提示词再出片');
  } catch { /* 查不到不挡 */ }
  // 道具用画面左右定位（12-06）：退回改写成物主＋位置写死
  { const ps = propSideRefs(text); if (ps.length) open.push('道具用画面左右定位（「' + ps[0] + '」）：改写成「他自己的手机，放在他面前键盘旁、伸手就能拿到」，物主和位置写死；同一画面别人桌上有同类道具的，写明别人的留在自己桌上、他不碰'); }
  // 场景替身（总导 12-05）：场头地点在绑定场景里找不到 → 不出，退回改绑或补资产
  try { const miss = sceneStandIns(shot, assets); if (miss.length) open.push(sceneStandInText(shot, miss, assets)); } catch { /* 查不到不挡 */ }
  const chars = assets.filter((a) => a && a.category === 'character' && a.name && String(a.name).length >= 2);
  const bound = new Set(arr(shot.character_ids));
  // ②
  // 只看本镜画面句：【站位锁定】是整场座次（不等于在本镜画里），【返修…】【锁定…】是审稿批注，都不算
  const visual = String(shot.visual || '').replace(/【[^】]*】[^【]*/g, (m) => (/^【表现】/.test(m) ? m : ''));
  // 同名人物资产可能有好几个（新旧两版「江澈」）：绑了其中一个就算绑了（12-04 跟进2 报第17章第1镜误报）
  const boundNames = new Set(chars.filter((c) => bound.has(c.id)).map((c) => c.name));
  for (const c of chars) {
    if (bound.has(c.id) || boundNames.has(c.name)) continue;
    const i = visual.indexOf(c.name); if (i < 0) continue;
    const near = visual.slice(Math.max(0, i - 6), i + c.name.length + 14);
    if (/画外|画面外|不在画|不入画|离场|已离开|声音|电话里|心声|回忆/.test(near)) continue;
    // 【表现】里「触发：某某出现」是特效触发点，不是这人在画里（跟进2 12-05：第1章镜1「触发：系统首次出现」误报）
    if (/触发[:：]\s*$/.test(visual.slice(Math.max(0, i - 6), i))) continue;
    // 机位里已改标背景的人（S-026 有台词的镜超过 3 个有名人物时，12-06）：不要求绑
    if (arr((rigOf(shot) || {}).people).some((p) => p && p.bg_name === c.name)) continue;
    open.push('分镜画面写到「' + c.name + '」在画里（' + near.replace(/\s+/g, '') + '），本镜没绑他：要么绑上（人物＋服装），要么改分镜让他确实不在画里');
  }
  // ③ 本镜绑定的人在提示词里的英文名（定义句 __MINIMAX_H3_REF_k__ is <Name>, …），这些人不算「没绑定」
  const defined = new Set([...text.matchAll(/__MINIMAX_H3_REF_\d+__ is ([A-Z][a-z]+(?: [A-Z][a-z]+)?)/g)].map((m) => m[1]));
  for (const t of sentencesOf(text)) {
    if (!OFF_RE.test(t) || /__MINIMAX_H3_REF_\d+__ is /.test(t)) continue;
    for (const m of t.matchAll(/\b([A-Z][a-z]+(?: [A-Z][a-z]+)?) (?:sits|stands|is|waits|stays|remains)\b/g)) {
      if (/^(The|He|She|They|It|Nobody|No|Everyone|This|That|There|Each|Only)$/.test(m[1]) || defined.has(m[1])) continue;
      open.push('提示词把没绑定的「' + m[1] + '」写成在画外紧挨着（' + t.trim().slice(0, 90) + '）：这一侧会被画出一个复制人。绑上他，或删掉这句、写清那一侧画面里实际是什么');
      break;
    }
  }
  // ④ 只认位置用法；脸颊、手、肩这类身体部位的左右不算
  const selfSide = [...text.matchAll(new RegExp(SELF_SIDE_RE.source, 'g'))].map((m) => m[0]);
  if (selfSide.length) open.push('提示词写了人物自身的左右（「' + [...new Set(selfSide)].slice(0, 3).join('」「') + '」），模型按画面左右理解，座次会反：换成 screen-left / screen-right');
  // ⑤
  if (BADGE_NEG_RE.test(text)) {
    BADGE_NEG_RE.lastIndex = 0;
    text = text.replace(BADGE_NEG_RE, '$1, exactly as in the reference, with nothing added.');
    fixed.push('「no added jacket, tie, name badge」否定列举会把胸牌画出来，本次出片换成正面写法（exactly as in the reference, with nothing added）');
  }
  // ⑦ 否定写文字：否定句里的号码、字样会被画出来（12-12 4-4 民警甲资产写「不出清晰警号字」→ no readable badge number → 胸前乱码警号）。
  //    提示词和本镜绑定资产的描述都查；资产描述不归写稿改，报出来交资产线按正面写法改
  { const hits = negativeTextRefs(text); if (hits.length) open.push('提示词用否定句写文字（「' + hits.slice(0, 3).join('」「') + '」），号码、字样会被画出来：改成正面写法，如 a plain badge with no markings 换成 a plain blank metal badge，近景胸前景深虚掉；要看清的字走插入镜母版'); }
  for (const id of [...arr(shot.character_ids), ...arr(shot.costume_ids), ...arr(shot.prop_ids)]) {
    const a = assets.find((x) => x && x.id === id); if (!a) continue;
    const hits = negativeTextRefs(a.description || ''); if (hits.length) open.push('资产「' + a.name + '」描述用否定句写文字（「' + hits.slice(0, 2).join('」「') + '」），写进提示词会把号码、字样画出来：资产描述改成正面写法（无字的样式、景深虚掉）');
  }
  // ⑥
  for (const id of arr(shot.costume_ids)) {
    const a = assets.find((x) => x && x.id === id); if (!a) continue;
    if ((INJURY_ZH.test(a.name || '') || INJURY_ZH.test(a.description || '')) && !INJURY_EN.test(text)) open.push('绑定的「' + a.name + '」带伤，提示词这一镜没写伤（持续特征每镜都写，远景也写）');
  }
  return { fixed, open, text };
}

/**
 * 预检一镜。返回 { fixed:[], open:[], prompt }（prompt 是本次出片用的，补过空间段的话不同于库里的）。
 */
export function precheckShot(projectId, shot, prompt, references, deps = {}) {
  const fixed = []; const open = [];
  let rig = rigOf(shot);
  const g = genericChecks(projectId, shot, prompt, deps);
  fixed.push(...g.fixed); open.push(...g.open);
  let text = g.text;
  { const rm = remapForInsertedMvRefs(text, references); if (rm.fixed) { text = rm.text; fixed.push(rm.note); } }
  // 绑了场景、实发参考里却没有一张场景图（12-04 V3 第16、17章 45 镜：只绑多视角总图、总图没验收，场景图一张没送）
  if (references && arr(shot.scene_ids).length && !arr(references).some((r) => r && r.type === 'image' && (r.sceneMv || r.sceneView || /场景/.test(String(r.label || ''))))) {
    open.push('本镜绑了场景，但实发参考里没有一张场景图（多视角总图、本镜机位场景图都没过审，或场景图缺文件），空间只靠文字');
  }
  // 12-12 审片类 5、7：规则书写的门禁 SCENE_UNBOUND / 有名人物没绑服装，代码里一直没有——同地点陈设跳、换衣都出在这类镜（只报不拦）
  if (shot.mode !== 'ui_insert' && !arr(shot.scene_ids).length) open.push('没绑场景（SCENE_UNBOUND，J-004：scene_ids 不得为空）：同一地点每镜绑同一套场景资产，陈设、外观才不跳');
  try { const all = (deps.listAssets || ((pid) => liveAssets(pid)))(projectId) || []; for (const g of heldPropGaps(shot, new Map(all.map((a) => [a.id, a])))) open.push('画面行点名的手持道具没绑资产：「' + g.name + '」——没有参考图模型常常不画，或画成绑了图的别的东西（写提示词时剧本写到的会自动建道具槽）'); } catch { /* 只报 */ }
  if (shot.mode !== 'ui_insert' && arr(shot.character_ids).length && !arr(shot.costume_ids).length) open.push('有名人物没绑服装（J-007）：每个在画的有名人物绑本场服装，不然衣服按文字临时生成、镜镜不同');
  // 屏幕字没绑 UI 母版（总导 12-04：跟进2 见到这条不出、退回站位）
  try { for (const gp of uiMasterGaps([shot], (deps.listAssets || ((pid) => liveAssets(pid)))(projectId) || [])) open.push((gp.mismatch ? '绑的 UI 母版「' + gp.mismatch.name + '」和本镜对不上（' + gp.mismatch.why + '）：' : '屏幕字没绑 UI 母版：') + gp.wants.map((w) => w.existing ? '绑上「' + w.existing + '」' : '缺「' + (w.full || w.name + '·UI 母版') + '」').join('；') + '（不出这一镜，退回站位）'); } catch { /* 不影响其余检查 */ }
  if (!rig || !rig.first || !rig.scene_id) {
    // 地点有场景母本却没落机位：站位、朝向、桌面都没核，也没有本镜机位场景图（12-04 测试项目第1章三镜：只送了一张正对北窗的场景图，北窗跑到人身后）
    const sid = arr(shot.scene_ids).map((id) => (sceneMasterForAsset(projectId, id) || {}).scene_id).find(Boolean);
    if (sid) open.push('没落机位：地点「' + sid + '」有场景母本，但本镜没机位、没有本镜机位场景图，站位和朝向没核（先落机位、跑场景多视角再出片）');
    return { fixed, open, prompt: text, skipped: '没落机位（站位、地标没核；通用检查照跑）' };
  }
  const sm = getSceneMaster(projectId, rig.scene_id);
  if (!sm) return { fixed, open: ['场景母本不存在：' + rig.scene_id], prompt: text };
  // ① 机位对站位表（含时间线：站位表按镜号区间取，换座、走位都在里面）
  const bk = blockingForShot(projectId, shot, { sceneId: rig.scene_id });
  if (bk) {
    const want = rigPeopleFromBlocking(bk, rig);
    // 「首帧在画里＋尾帧插入出画」这一对在站位表里只是一个位置：比对前还原成一条，重填后再按插入镜拆回去
    // 改标背景的人（bg_name）按原名比，重填时保留背景标记，不来回打转
    const bgNames = new Set(arr(rig.people).filter((p) => p && p.bg_name).map((p) => p.bg_name));
    const diff = peopleDiff(mergeInsertOffscreen(arr(rig.people).map((p) => (p && p.bg_name ? { ...p, role: p.bg_name } : p))), want);
    if (bgNames.size) for (let i = 0; i < want.length; i++) if (want[i] && bgNames.has(want[i].role)) want[i] = { ...want[i], role: 'bg', bg_name: want[i].role };
    if (rig.blocking && (rig.blocking.scene !== bk.scene)) diff.push('机位按第' + rig.blocking.scene + '场落的，站位表这一镜是第' + bk.scene + '场');
    // 需求定稿第四节 13：系统不再按站位表重填机位人物，只报回拆镜
    if (diff.length) open.push('机位人物和站位不一致，退回拆镜改：' + diff.join('；'));
  } else open.push('这一镜没有站位表（第' + (shot.chapter || '') + '，镜 ' + shot.idx + '），人物位置没法核');
  // ①b 在场名单整场继承（总导 12-04，EP1–30 审查 P6：多人戏每镜只绑说话的人，同桌其他人轮流消失，或被画成复制人）：
  //   按站位表在本镜画里（不是画外）的有名人物，都要绑上；没绑的列出来（服装也要一起绑，所以不自动改绑定）
  {
    const assets = (deps.listAssets || ((pid) => liveAssets(pid)))(projectId) || [];
    const byName = new Map(assets.filter((a) => a && a.category === 'character' && a.name).map((a) => [a.name, a]));
    const bound = new Set(arr(shot.character_ids));
    const inFrame = [...new Set(arr(rig.people).filter((p) => p && p.role && !p.offscreen).map((p) => p.role))];
    const boundNm = new Set(assets.filter((a) => a && a.category === 'character' && bound.has(a.id)).map((a) => a.name));
    const miss = inFrame.filter((n) => byName.has(n) && !boundNm.has(n));
    // 需求定稿第四节 13：不再自动补绑人物服装、不再改标背景，只报回拆镜
    if (miss.length) open.push('画里有这些人没绑，退回拆镜补：' + miss.join('、'));
  }
  // ② 提示词：空间段在不在、左右和朝向对不对
  const sp = spaceOfShot(projectId, { ...shot, camera_rig: JSON.stringify(rig) }, references || []);
  if (sp) {
    const fix = ensureSpaceParagraph(text, sp.core_en);
    if (fix.added) { text = fix.text; fixed.push('提示词缺空间段，本次出片已补到 detailed_description 开头'); }
    const names = {};
    arr(references).forEach((r, i) => {
      const f = arr(sp.facings).find((x) => String(r.label || '').startsWith(x.role)); if (!f) return;
      const m = new RegExp('__MINIMAX_H3_REF_' + (i + 1) + '__ is ([^,.;]+)').exec(text); if (m) (names[f.role] = names[f.role] || []).push(m[1].trim());
      if (sp.names && sp.names[f.role]) (names[f.role] = names[f.role] || []).push(sp.names[f.role]);
    });
    for (const m of [...facingMismatches(text, sp.facings, names), ...sideMismatches(text, sp.facings, names)]) open.push('提示词：' + m + '（要重写提示词）');
    for (const m of backTalkMismatches(text, sp.facings, names)) open.push('提示词：' + m);
  }
  return { fixed, open, prompt: text };
}

export function recordPrecheck(projectId, shot, r) {
  try {
    const f = path.join(projectDir(projectId), 'blocking', 'precheck.jsonl');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify({ ts: Date.now(), shot_id: shot.id, chapter: shot.chapter, idx: shot.idx, fixed: r.fixed, open: r.open, ...(r.skipped ? { skipped: r.skipped } : {}) }) + '\n');
  } catch (e) { logger.warn('站位预检记录写不进去：' + e.message); }
}

/**
 * 提示词写完后、出片前多出了参考图（12-04 V3 第16章镜3：写时没有机位场景图、出片补送，REF_3 音色变成了场景图；
 * 12-16 第5章第13镜：写稿时本镜白模站位图没渲出来，出片时渲出来插在家具参考后面，REF_7 起整体错一位，
 * 多视角图的定义落到站位图上，两条音色也错位）：找出是哪几张场景类参考（sceneMv）是后补的，按实发顺序把编号整体顺移，补上它们的定义句。
 * 判法：提示词里编号最大的是 K，实发 N 张（N > K），从场景类参考里挑 N−K 张当「后补的」，剩下的按顺序对回 1..K；
 * 每种挑法按「定义句说的种类和实发对得上」打分（音色对音色、站位图对站位图、多视角图对多视角图……），音色必须全对上，取分最高的。
 * 挑不出来（后补的不全是场景类参考、K > N）原样返回，交给重写。返回 { text, fixed: bool, note }。
 */
const KIND_OF_DEF = [
  ['audio', /\bvoice\b/i],
  ['blocking', /position guide|dummies|白模/i],
  ['mv', /multi-view|definition sheet|top-down overview/i],
  ['furniture', /furniture/i],
  ['anchor', /empty[- ]room|\bempty (?:dining|room|hall|view|space|area|location)|empty .{0,40}\blooking (?:toward|at)/i],
];
function refKind(r) {
  if (!r) return 'other';
  if (r.type === 'audio') return 'audio';
  if (r.sceneMv === 'blocking') return 'blocking';
  if (r.sceneMv === 'overview' || /_MV|多视角/.test(String(r.label || ''))) return 'mv';
  if (r.sceneMv === 'furniture') return 'furniture';
  if (r.sceneMv === 'anchor' || r.sceneMv === 'shot') return 'anchor';
  return 'other';
}
const INSERTED_DEF = {
  overview: 'a top-down overview board of this same location, used only for the room layout and where things stand; it is never shown in the video.',
  shot: 'the empty view of this location from this shot\'s camera position, used only for the room layout, furniture and framing; it is not a frame of the video and no person comes from it.',
  blocking: 'the position guide of this shot: it only fixes where each named person is and which way each one faces; its coloured dummies, name labels and plain model room never appear in the video.',
  furniture: 'this location\'s approved furniture: copy the colour, style and materials of its tables and chairs; their positions follow the space description.',
  anchor: 'an empty-room photo of this same location, used only for space and materials; it is never shown in the video.',
};
function combos(arr, k) { const out = []; const rec = (st, acc) => { if (acc.length === k) { out.push(acc.slice()); return; } for (let i = st; i < arr.length; i++) { acc.push(arr[i]); rec(i + 1, acc); acc.pop(); } }; rec(0, []); return out; }
export function remapForInsertedMvRefs(text, references) {
  const t = String(text || '');
  const refs = Array.isArray(references) ? references : [];
  const used = [...t.matchAll(/__MINIMAX_H3_REF_(\d+)__/g)].map((m) => Number(m[1]));
  if (!used.length) return { text: t, fixed: false };
  const K = Math.max(...used);
  const extra = refs.length - K;
  if (extra <= 0) return { text: t, fixed: false };
  const cands = refs.map((r, i) => (r && r.sceneMv ? i : -1)).filter((i) => i >= 0);
  if (cands.length < extra || cands.length > 12) return { text: t, fixed: false };
  const defKind = {};
  for (const m of t.matchAll(/^\s*__MINIMAX_H3_REF_(\d+)__\s+(?:is|are)\s+([^\n]*)/gm)) { const k = KIND_OF_DEF.find(([, re]) => re.test(m[2])); defKind[Number(m[1])] = k ? k[0] : 'other'; }
  const PREF = { blocking: 0, shot: 1, overview: 1, furniture: 2, anchor: 3 };
  let best = null;
  for (const drop of combos(cands, extra)) {
    const keep = refs.map((_, i) => i).filter((i) => !drop.includes(i));
    let score = 0; let ok = true;
    for (let n = 1; n <= K; n++) {
      const rk = refKind(refs[keep[n - 1]]); const dk = defKind[n];
      if ((dk === 'audio') !== (rk === 'audio')) { if (dk) { ok = false; break; } }
      if (dk && dk === rk) score++;
    }
    if (!ok) continue;
    const pref = drop.reduce((a, i) => a + (PREF[refs[i].sceneMv] ?? 4), 0);
    if (!best || score > best.score || (score === best.score && pref < best.pref)) best = { drop, keep, score, pref };
  }
  if (!best) return { text: t, fixed: false };
  let out = t.replace(/__MINIMAX_H3_REF_(\d+)__/g, (m, n) => '__TMP_REF_' + (best.keep[Number(n) - 1] + 1) + '__').replace(/__TMP_REF_(\d+)__/g, '__MINIMAX_H3_REF_$1__');
  const defs = best.drop.map((i) => '__MINIMAX_H3_REF_' + (i + 1) + '__ is ' + (INSERTED_DEF[refs[i].sceneMv] || INSERTED_DEF.shot));
  // 定义句放在最后一条「__MINIMAX_H3_REF_n__ is」之后
  const lines = out.split('\n');
  let at = -1; lines.forEach((l, i) => { if (/^__MINIMAX_H3_REF_\d+__\s+(is|are)\b/.test(l.trim())) at = i; });
  if (at >= 0) lines.splice(at + 1, 0, ...defs); else lines.unshift(...defs);
  // 定义句按编号排好（连在一起的那一段）
  const isDef = (l) => /^__MINIMAX_H3_REF_\d+__\s+(is|are)\s/.test(String(l).trim());
  const first = lines.findIndex(isDef); let last = first; while (last + 1 < lines.length && isDef(lines[last + 1])) last++;
  if (first >= 0) { const num = (l) => Number(/REF_(\d+)/.exec(l)[1]); lines.splice(first, last - first + 1, ...lines.slice(first, last + 1).sort((x, y) => num(x) - num(y))); }
  out = lines.join('\n');
  return { text: out, fixed: true, note: '提示词写于补送参考图之前：参考编号按实发顺移（' + K + ' → ' + refs.length + '），补了 ' + defs.length + ' 条定义（' + best.drop.map((i) => refs[i].sceneMv).join('、') + '）' };
}
