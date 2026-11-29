import { scopedSpatialChecks } from '../core/shot-transition.js';
import { ensureActorStateSpace, actorStateChecks, actorPoseMismatches } from '../core/actor-end-state.js';
// 出片前站位预检（总导 11-28 ⑤，不占 GPU）：机位对站位表、母本、时间线；提示词左右和朝向对机位。
// 能自动修的就修（按站位表重填 camera_rig.people；提示词缺空间段就在本次出片的提示词里补上），修不了的列出来报给出片方（跟进2），不拦。
// 结果追加到 <项目>/blocking/precheck.jsonl，并在任务进度里报一行。
import fs from 'node:fs';
import path from 'node:path';
import { Shots, projectDir, logger } from '../core/index.js';
import { rigOf, validateRig, yawDelta } from '../core/camera-rig.js';
import { getSceneMaster } from '../core/scene-master.js';
import { blockingForShot, rigPeopleFromBlocking, completeFixedActorRig } from '../core/blocking.js';
import { ensureSpaceParagraph, facingMismatches } from '../core/scene-mv.js';
import { spaceOfShot } from './prompt-write-mcp.js';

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
  const sentences = String(text || '').split(/(?<=[.!?。！？\n])/);
  const L = /screen[- ]left|on the left of the frame|frame left|画面左/i; const Rr = /screen[- ]right|on the right of the frame|frame right|画面右/i;
  for (const f of arr(facings)) {
    if (!f || !f.whereEn) continue;
    const wantL = /left/.test(f.whereEn); const wantR = /right/.test(f.whereEn);
    if (!wantL && !wantR) continue;
    const alias = [f.role, ...((names && names[f.role]) || [])].filter(Boolean);
    const hits = sentences.filter((t) => alias.some((n) => t.includes(n)) && !/is the multi-view overview|empty set exactly/.test(t));
    if (wantL && hits.some((t) => Rr.test(t) && !L.test(t))) out.push(f.role + '：机位算出来在画面左侧，提示词写成了右侧');
    if (wantR && hits.some((t) => L.test(t) && !Rr.test(t))) out.push(f.role + '：机位算出来在画面右侧，提示词写成了左侧');
  }
  return out;
}

/**
 * 预检一镜。返回 { fixed:[], open:[], prompt }（prompt 是本次出片用的，补过空间段的话不同于库里的）。
 */
export function precheckShot(projectId, shot, prompt, references) {
  const fixed = []; const open = [];
  let rig = rigOf(shot);
  let text = String(prompt || '');
  if (!rig || !rig.first || !rig.scene_id) return { fixed, open, prompt: text, skipped: '没落机位' };
  const sm = getSceneMaster(projectId, rig.scene_id);
  if (!sm) return { fixed, open: ['场景母本不存在：' + rig.scene_id], prompt: text };
  // ① 机位对站位表（含时间线：站位表按镜号区间取，换座、走位都在里面）
  const bk = blockingForShot(projectId, shot, { sceneId: rig.scene_id });
  if (bk) {
    const completed = completeFixedActorRig(shot, rig, bk);
    const want = rigPeopleFromBlocking(bk, completed);
    const diff = peopleDiff(rig.people, want);
    if (JSON.stringify(completed.last) !== JSON.stringify(rig.last)) diff.push('固定相机缺少或未对齐人物末态端点');
    if (rig.blocking && (rig.blocking.scene !== bk.scene)) diff.push('机位按第' + rig.blocking.scene + '场落的，站位表这一镜是第' + bk.scene + '场');
    if (diff.length) {
      const nr = { ...completed, people: want, blocking: { chapter: shot.chapter, scene: bk.scene, shots: bk.shots }, precheck_fixed_at: Date.now() };
      const v = validateRig(sm.master, nr, { shot });
      if (v.ok) { Shots.setRigFields(shot.id, { camera_rig: { ...nr, validation: v } }); rig = nr; fixed.push('按站位表重填机位人物：' + diff.join('；')); open.push('站位改了，本镜提示词里的空间段是旧的，要重写提示词'); }
      else open.push('机位人物和站位表不一致，按表重填后机位校验没过（要重落机位）：' + diff.join('；') + ' ｜ ' + v.errors.join('；'));
    }
  } else open.push('这一镜没有站位表（第' + (shot.chapter || '') + '，镜 ' + shot.idx + '），人物位置没法核');
  // ② 提示词：空间段在不在、左右和朝向对不对
  const sp = spaceOfShot(projectId, { ...shot, camera_rig: JSON.stringify(rig) }, references || []);
  if (sp) {
    const fix = ensureActorStateSpace(text, sp.core_en, sp.en) || ensureSpaceParagraph(text, sp.core_en);
    if (fix.added) { text = fix.text; fixed.push('提示词缺空间段，本次出片已补到 detailed_description 开头'); }
    const names = {};
    arr(references).forEach((r, i) => {
      const f = arr(sp.facings).find((x) => String(r.label || '').startsWith(x.role)); if (!f) return;
      const m = new RegExp('__MINIMAX_H3_REF_' + (i + 1) + '__ is ([^,.;]+)').exec(text); if (m) (names[f.role] = names[f.role] || []).push(m[1].trim());
      if (sp.names && sp.names[f.role]) (names[f.role] = names[f.role] || []).push(sp.names[f.role]);
    });
    for (const checker of [facingMismatches, sideMismatches]) for (const m of (actorStateChecks(text, sp, checker, names) || scopedSpatialChecks(text, sp, checker, names))) open.push('提示词：' + m + '（要重写提示词）');
    for (const m of actorStateChecks(text, sp, actorPoseMismatches, names) || []) open.push('提示词：' + m + '（要重写提示词）');
  }
  return { fixed, open, prompt: text };
}

export function recordPrecheck(projectId, shot, r) {
  try {
    const f = path.join(projectDir(projectId), 'blocking', 'precheck.jsonl');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify({ ts: Date.now(), shot_id: shot.id, chapter: shot.chapter, idx: shot.idx, fixed: r.fixed, open: r.open }) + '\n');
  } catch (e) { logger.warn('站位预检记录写不进去：' + e.message); }
}
