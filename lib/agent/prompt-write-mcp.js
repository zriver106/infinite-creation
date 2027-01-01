// 「提示词撰写」走外部 Agent（Claude CLI + skill）时的专用工具集与校验（2026-11-17 第二轮）。
// - 只在 MCP 子进程环境 IC_MCP_TOOLSET=prompt-write 时启用：此时 MCP 只暴露「读」工具 + 本文件的三个工具，
//   写入只能经 save_shot_video_prompt，且只写本章、没有提示词、还没出视频的镜的 video_prompt。
// - 不碰渲染：不暴露任何出图/出视频/音频工具，也不暴露 update_shot / set_storyboard / set_chapter_script。
// - 依赖只有 core / shared（不引 job-runner，MCP 子进程里不拉起任务系统）。
import { ownerBinding } from '../core/insert-convert.js';
import { framingModeOf, FRAMING_RULES } from '../core/framing-trial.js';
import { sceneMasterForAsset, sceneMasterAnchors, getSceneMaster } from '../core/scene-master.js';
import { spaceParagraph, ensureSpaceParagraph, facingMismatches, backTalkMismatches, sideMismatches, loadNamesEn, ensureNamesEn, toEnglishNames } from '../core/scene-mv.js';
import { propSideRefs } from './blocking-precheck.js';
import { blockingForShot } from '../core/blocking.js';
import { rigOf, angleOf } from '../core/camera-rig.js';
import { plateOfShot, sceneApprovedPlatesForShot, isPlatePath } from '../core/camera-plate.js';
import { extractPropScaleLock, extractInjuryStateLock, extractMotionPathLock } from '../core/prop-scale.js';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { Shots, Assets, Projects, Chapters, Jobs, assembleShotReferences, withWriteContext, logger, prevShotOf, validateSubShots } from '../core/index.js';
import { mentions as mentionsName, inFrameText } from './presence-autobind.js';
export { inFrameText };
import { isConvertPending, insertQuotes, classifyInsert, isNonPersonName, textInsertSegments, VOICE_LINE_RE, voiceNeedSec, isVoiceOverrun, voiceFit, stretchSubShots, VOICE_MAX_SEC } from '../core/insert-convert.js';
import { applyPropAutobind } from '../core/prop-autobind.js';
import { applyCastAutobind, outOfFraming, missingCostumesOf } from '../core/cast-autobind.js';
import { heldPropsOf, HELD_NOUNS } from '../core/prop-autoslot.js';
import { archivedIdSet, isArchivedAsset } from '../core/asset-archive.js';
import { LEAD_IN_FRAMES, LEAD_IN_SECONDS, leadInRenderPlan, leadInPrevOf } from '../core/lead-in.js';
import { getLocations, locationForName, locationOfAsset, locationAssetIds } from '../core/locations.js';
import { leadInContext } from './lead-in-ctx.js';

function locationBriefFields(ctx, shot, assets) {
  try {
    const table = getLocations(ctx.projectId);
    if (!(table.rows || []).length) return {};
    const loc = locationForName(table, shot.scene_name) || (shot.scene_ids || []).map((id) => locationOfAsset(table, id)).find(Boolean);
    if (!loc) return { location: null, location_note: '本镜场景名「' + (shot.scene_name || '') + '」在地点表里找不到对应地点' };
    const byId = new Map((assets || []).map((a) => [a.id, a]));
    return { location: { id: loc.id, name: loc.name, first_chapter: loc.first_chapter, last_chapter: loc.last_chapter, kind: loc.kind, assets: locationAssetIds(loc).map((id) => ({ id, name: (byId.get(id) || {}).name || '' })), variants: loc.variants } };
  } catch { return {}; }
}

// 已有指定首帧 / 尾帧 / 机位底图（12-19：write-prompts 感知首帧底图，避免从零重写全构图与首帧打架）
// Rule 26D：返修重撰时若仍挂着 frames/plates/ 旧静态首帧底图，高亮警告会锁死原机位/站位/空桌
export function stalePlateWarningOf(shot, { isRewrite = false } = {}) {
  const ffp = String((shot && shot.first_frame_path) || '').trim();
  if (!isRewrite || !isPlatePath(ffp)) return '';
  return '高优先警告（Rule 26D）：本镜是返修重撰但仍挂着旧静态首帧底图「' + ffp + '」。旧静态首帧底图会锁死原机位/站位/空桌，返修改机位/改视线/改台面时必须先清除该首帧再出片（否则 0° 正面或旧状态会把新提示词铐死）。';
}

export function frameAnchorBrief(ctx, shot, narrative = null) {
  const firstPath = String((shot && shot.first_frame_path) || '').trim();
  const lastPath = String((shot && shot.last_frame_path) || '').trim();
  if (!firstPath && !lastPath) return {};
  const plate = firstPath ? plateOfShot(ctx.projectId, shot) : null;
  const out = {};
  if (firstPath) {
    out.first_frame = {
      path: firstPath,
      source: String(shot.first_frame_source || 'upload'),
      is_camera_plate: !!plate,
      ...(plate ? { plate_id: plate.id, plate_name: plate.name, plate_camera: plate.camera, plate_background: plate.background } : {}),
    };
  }
  if (lastPath) {
    out.last_frame = { path: lastPath, source: String(shot.last_frame_source || 'upload') };
  }
  // 检查上一镜是否同机位连续接续但本镜硬挂了静态母底图：提醒优先承接上镜尾帧防接头复位跳变
  let sameCamPrevNote = '';
  let prevFrameConflictNote = '';
  if (Array.isArray(narrative)) {
    const prev = prevShotOf(shot, narrative);
    if (plate) {
      const prevPlate = prev ? plateOfShot(ctx.projectId, prev) : null;
      if (prev && prevPlate && prevPlate.id === plate.id && !/^\s*(?:直接切|快切|切回)/.test(String(shot.visual || ''))) {
        sameCamPrevNote = '注意：上一镜（第' + prev.idx + '镜）共用同一张机位底图且非硬切，若本镜在时间上紧接上一镜动作，建议优先在承接链中走「承接上镜尾帧（衔接首帧）」而不是复位回静态母底图，并在 0s 姿态与表情上严对齐首帧，避免接头处低头抬头或表情跳变。';
      }
    }
    if (shot.first_frame_source === 'prev_shot' && prev) {
      const fc = framingConflictWithPrev(shot, prev);
      if (fc) prevFrameConflictNote = '警告（FX-039）：' + fc + '；必须清掉 first_frame_source=prev_shot 并关闭 lead_in，否则前 1–2s 会被强行锁死在旧构图随后突兀硬切。';
    }
  }
  const rules = [
    '本镜已绑定指定首帧（出片时通过 MiniMaxH3AddGuide 锚定在第 0 帧' + (lastPath ? '，且锚定了尾帧' : '') + '）：跳过从零生成式的 0 秒重复全构图堆砌，直接从首帧已定格的构图、景别、人物姿态与表情承接后续动作演进；0s 起始姿态、头向、眼神和表情必须严对齐首帧（防开头突兀低头抬头或表情跳变）。',
    plate
      ? '本镜首帧是已审机位底图「' + plate.name + '」（机位：' + plate.camera + '；后排固定名单：' + plate.background + '）：后排同事保持底图中的座位、长相与衣着，同时在提示词里显式写 1 句后排低幅自然微动（如轻敲键盘、看屏幕、翻页），避免静止贴图感；严禁私造底图以外的新路人或 FX-009 整群色系衣着清单（不要写 All the other colleagues wear ... 或编造底图没有的毛衣/外套路人）；若有剧情人物在镜内走入、走近或离开，必须写明沿过道绕开桌椅与隔板的实心路线，绝不穿桌。'
      : '',
    sameCamPrevNote,
    prevFrameConflictNote,
  ].filter(Boolean);
  out.first_frame_rule = rules.join(' ');
  return out;
}

// 衔接状态（Andy 12-05）：本镜和上一镜（衔接首帧 / 无需衔接）、本镜是不是被接段（下一镜衔接首帧 → 衔接尾帧规则）
function linkBrief(ctx, shot) {
  try {
    const l = linkOf(shot);
    const list = Shots.listInNarrativeOrder(ctx.projectId); const i = list.findIndex((x) => x.id === shot.id);
    const next = list.slice(i + 1).find((x) => !(/insert/.test(String(x.mode || '')) || /^\s*插入/.test(String(x.visual || ''))));
    const tail = !!(next && (linkOf(next) || {}).state === 'head');
    return { link_state: { 首帧: l ? LINK[l.state] : '未标', reason: l ? l.reason : '', 尾帧: tail ? LINK.tail : '下一镜不衔接' },
      ...(tail ? { link_tail_rule: '本镜是被接段：下一镜开头会接本镜最后 22 帧（约 0.92 秒）连同声音。最后一句台词在结尾前 1.5 秒说完（模型常把台词拖长半秒以上）；最后 22 帧里不切机位、不开新动作，动作可以延续' } : {}) };
  } catch { return {}; }
}

function leadInBriefFields(ctx, shot) {
  try {
    const lctx = leadInContext(ctx.projectId, shot);
    const dec = lctx.decision;
    if (!dec.on) return {};
    const plan = leadInRenderPlan(shot.duration || 5);
    return {
      lead_in_frames: LEAD_IN_FRAMES, lead_in_seconds: Math.round(LEAD_IN_SECONDS * 100) / 100,
      // 正文：剪掉开头 22 帧后成片里留下的部分（17 的倍数帧，和分镜 duration 最多差 ±0.35 秒），时间轴按它排
      lead_in_content_frames: plan.contentFrames, lead_in_content_seconds: Math.round(plan.contentSeconds * 100) / 100, lead_in_total_frames: plan.totalFrames,
      ...(lctx.risk_warnings && lctx.risk_warnings.length ? { lead_in_risk_warnings: lctx.risk_warnings } : {}),
      lead_in_rule: '本镜开头 ' + LEAD_IN_FRAMES + ' 帧（约 ' + LEAD_IN_SECONDS.toFixed(2) + ' 秒）会钉上一镜结尾的画面和声音（' + dec.reason + '），成片里剪掉；本镜的台词和新动作从 ' + LEAD_IN_SECONDS.toFixed(2) + ' 秒之后开始，按规则书写。本镜共出 ' + plan.totalFrames + ' 帧，剪掉后正文 ' + plan.contentFrames + ' 帧（约 ' + plan.contentSeconds.toFixed(2) + ' 秒，和分镜时长最多差 ±0.35 秒），时间轴按正文帧数排',
    };
  } catch { return {}; }
}
import { buildExpressionSwitchBlock, styleAnchor } from '../shared/index.js';
import { panelTextMissing } from '../core/panel-overlay.js';
import { LINK_QUIET_SEC, linkOf, LINK, linkTimingProblems, prevShotRefs, dialogueBefore, speechWithoutLine, framingConflictWithPrev } from '../core/cut-type.js';
import { digitsInDialogue, timeDigitsInDialogue, pitchWordsBeforeDialogue, speakerIdProblems, voiceRefProblems, crowdInAloneShot, outerwearOffVsAsset, outerwearOffInStoryboard, nearFrameNeighbor, sameUniformFaceDistinction, awkwardSmileInPrompt, plateInventedCrowd, propScaleMissing, missingBoundCharactersInPrompt, lhdGeometryContradiction, bathLowAngleRisk, pinkElephantRisks, multiViewPropOnSingleShot, charAttrDriftInPrompt, h3LipSyncTimingRisks, silentMouthOpenRisks, speakerCutLipSwapRisks, multiPersonSelfTalkRisks, osClosedLipRisks, osVisualContradictionRisks, unmentionedBoundCharacters, unboundNamedCharInDefs, cameraStareInDialogueRisks, extractSurfacePropsParagraph, surfacePropsFamiliesOf, surfacePropsContinuityRisks } from '../core/prompt-lints.js';
const LEAD_IN_CUT_SEC = LINK_QUIET_SEC;   // 导出剪 0.92 秒，模型开口常提前约半秒，留到 1.5 秒（12-16）
import { promptCraftWarnings } from '../core/prompt-craft-warn.js';
import { offscreenLines, offscreenPromptNote } from '../core/offscreen-lines.js';
import { checkDialogueInD, shotVoiceText, withNarration, checkAdjacentDialogueDuplicates } from '../core/dialogue-d-gate.js';
import { loadRuleIndex, requiredRanges, sectionsCoveredBy, baseSections, appendProjectJsonl, promptExtraIndexes, PROMPT_EXTRA_SKILLS } from '../core/rule-book.js';
import { projectDir, loadConfig } from '../core/config.js';
import { screenInsertOn } from '../core/screen-insert-switch.js';
import { promptEditDiff } from '../core/prompt-edit.js';
import { prevStates, sceneCast, speakerVoices } from './brief-context.js';
import { expressionSwitchValues } from '../shared/index.js';

import { beginScene, endScene, PLAN_SHIFT } from './plan-run.js';
import { splitTooDenseShot } from '../core/shot-split.js';
import { writeSceneSegments } from './tools.js';

export const PROMPT_WRITE_TOOLSET = 'prompt-write';
// 「提示词撰写」（含「只生成分镜」收尾补提示词）固定用的外部 CLI 模型：显式传 --model，不吃 CLI 默认值。
// 'opus' 是 Claude CLI 的别名（2026-11-17 解析为 claude-opus-5-5，见第三轮报告 jsonl 核对）。
export const PROMPT_WRITE_MODEL = 'opus';
export const H3_SKILL = 'h3-prompt-writing';
// 服装规则会话（2026-11-24 03:09 总导）：分镜 visual 指定镜重写也走本工具集；写 visual 前必须先读改编规则书。
export const ADAPT_SKILL = 'adapt-rules';

// 允许外部 Agent 使用的现有工具（全部只读，report 只写进度）。
export const PROMPT_WRITE_READ_TOOLS = new Set([
  'skill', 'skill_lines', 'report_rule_gap', 'skill_reference', 'get_project', 'get_chapter', 'list_assets', 'view_asset', 'view_shot_references', 'report',
]);

export const PROMPT_WRITE_EXTRA_TOOLS = [
  { type: 'function', function: { name: 'plan_scene', description: '（提示词任务按场做时用）规划本章一场：交这一场的时刻列表，系统按技术上限装成生成段并落库，返回各段 shot_id；接着逐段 get_shot_prompt_brief → save_shot_video_prompt。一场一场按剧本顺序做；重做第 k 场会作废本任务里第 k 场及之后已写的段。写法见规则 G 段和 G9 样例。', parameters: { type: 'object', properties: { scene_no: { type: 'number', description: '剧本场号' }, scene_name: { type: 'string', description: '照剧本场头逐字' }, scene: { type: 'string', description: '场景资产名' }, link_state: { type: 'object', properties: { state: { type: 'string' }, reason: { type: 'string' } } }, moments: { type: 'array', items: { type: 'object' } } }, required: ['scene_no', 'scene_name', 'scene', 'moments'] } } },
  { type: 'function', function: { name: 'list_prompt_todo', description: '列出本任务目标章里需要补写视频提示词的分镜（没有 video_prompt 且还没出视频），按 idx 升序；也返回本章总镜数和剩余数。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'get_shot_prompt_brief', description: '读取某分镜写 H3 视频提示词所需的全部材料：时长/场景/镜头/画面/台词/旁白/子镜头时间轴、角色与场景一致性描述、本镜地点的站位表（scene_blocking）、表现开关，以及参考素材的固定顺序（__MINIMAX_H3_REF_N__ 编号与对应图片/音色）。', parameters: { type: 'object', properties: { shot_id: { type: 'string' } }, required: ['shot_id'] } } },
  { type: 'function', function: { name: 'save_shot_visual', description: '（只在「分镜 visual 指定镜重写」任务里可用）保存一镜改好的分镜字段：只能写 visual、sub_shots、camera 三个（至少传一个，不改的不要传）。全屏插入镜转人物镜（画面以「插入：」开头的普通镜）可另传 voice_lines：消息由发信人声音念的台词行（S-030），只许用原插入镜「」里的原文。台词、旁白、人物、场景、道具、服装绑定、年龄变体、音色、时长一律锁定：参数里带了就拒存，存盘前核这些字段的 md5 与提交时一致才写。会校验：本任务名单里的镜、已先读 skill(adapt-rules)；写前三个字段的旧值存档。其他任务调用会被拒。', parameters: { type: 'object', properties: { shot_id: { type: 'string' }, voice_lines: { type: 'string', description: '只给全屏插入镜转人物镜用，加在台词末尾；原插入镜「」里的原文每句都要有：别人发来的「发信人（短信）：原文」，自己打字发的「打字的人（打字）：原文」，纸面屏幕字「人物（念）：原文」，原文一字不差；金额、时间可写一句「系统：…」或画里人物出声「人物：…」把数字念出来，实在没有才用「人物（心声）：…」（汉字写数字，≤24 字）' }, visual: { type: 'string', description: '改好的完整分镜画面描述（不改就不传）' }, sub_shots: { type: 'string', description: '改好的完整子镜头时间轴（不改就不传）' }, camera: { type: 'string', description: '改好的完整镜头/运镜描述（不改就不传）' } }, required: ['shot_id'] } } },
  { type: 'function', function: { name: 'save_shot_video_prompt', description: '保存一镜按 h3-prompt-writing 写好的完整视频提示词（只写 video_prompt）。会校验：本章、该镜没有提示词且未出视频；参考占位符必须与 get_shot_prompt_brief 给出的编号一一对应（全部引用、不得新造）；<d></d> 必须成对；不得出现台词账目词。校验不过会返回原因，按原因修改后重新保存。', parameters: { type: 'object', properties: { shot_id: { type: 'string' }, video_prompt: { type: 'string' }, ranges_ack: { type: 'array', items: { type: 'string' }, description: '读过的各规则段末尾「本段校验码：XXXXXXXX」的校验码：地图、全部基础段、brief.required_ranges 里的每一段都要有（规则书布局时必填）' } }, required: ['shot_id', 'video_prompt'] } } },
];
const EXTRA_NAMES = new Set(PROMPT_WRITE_EXTRA_TOOLS.map((t) => t.function.name));

export function isPromptWriteToolAllowed(name) {
  return PROMPT_WRITE_READ_TOOLS.has(name) || EXTRA_NAMES.has(name);
}
export function isPromptWriteExtraTool(name) { return EXTRA_NAMES.has(name); }

/** 从完整工具定义里挑出本工具集（读工具 + 三个专用工具）。 */
export function promptWriteToolDefinitions(allDefs) {
  return [...(allDefs || []).filter((t) => PROMPT_WRITE_READ_TOOLS.has(t.function.name)), ...PROMPT_WRITE_EXTRA_TOOLS];
}

const hasPrompt = (s) => !!String((s && s.video_prompt) || '').trim();
const hasVideo = (s) => !!(s && s.status === 'done' && s.video_path);
/** 该分镜是否需要「提示词撰写」补写：没有提示词，且还没出视频。 */
export function shotNeedsPrompt(s) { return !!s && s.mode !== 'ui_insert' && !hasPrompt(s) && !hasVideo(s); }   // 屏幕插入镜不写提示词

// 续轮12快：「指定镜重写」模式（Andy 11-24 00:14「保留现有分镜，只让 IC 重写提示词」）。
// 提交时显式给 shot_ids → 存进 job.checkpoint.rewriteShotIds；只有这些镜可写，已有提示词/已出视频也照写（视频文件不动、不出片），
// 写前旧提示词存档到 prompt_history.jsonl（action=rewrite，带 job_id）；同一任务里每镜只重写一次（以存档为准，跨轮也认）。
export const PROMPT_HISTORY_FILE = 'prompt_history.jsonl';
const BUSY_STATUS = new Set(['generating', 'queued', 'obsolete']);
export function rewriteIdsOfJob(jobId) {
  if (!jobId) return null;
  try {
    const j = Jobs.get(jobId);
    const ids = j && j.checkpoint && Array.isArray(j.checkpoint.rewriteShotIds) ? j.checkpoint.rewriteShotIds.map(String).filter(Boolean) : [];
    return ids.length ? new Set(ids) : null;
  } catch { return null; }
}
// 续轮13 R：提交时带的每镜修改要求（job.checkpoint.rewriteRequirements = { shot_id: 文本 }）。没有就返回 ''。
export function requirementOfJob(jobId, shotId) {
  if (!jobId || !shotId) return '';
  try {
    const j = Jobs.get(jobId);
    const m = j && j.checkpoint && j.checkpoint.rewriteRequirements;
    const v = m && typeof m === 'object' ? m[String(shotId)] : '';
    return typeof v === 'string' ? v : '';
  } catch { return ''; }
}
// 服装规则会话：重写目标（job.checkpoint.rewriteTarget）。'visual' = 分镜 visual 指定镜重写；其余 = 视频提示词。
export function targetOfJob(jobId) {
  if (!jobId) return 'video_prompt';
  try {
    const j = Jobs.get(jobId);
    return j && j.checkpoint && j.checkpoint.rewriteTarget === 'visual' ? 'visual' : 'video_prompt';
  } catch { return 'video_prompt'; }
}
const actionOfTarget = (target) => (target === 'visual' ? 'rewrite_visual' : 'rewrite');
export function rewrittenIdsOfJob(projectDirAbs, jobId) {
  const out = new Set();
  const want = actionOfTarget(targetOfJob(jobId));
  if (!jobId) return out;
  try {
    const f = path.join(projectDirAbs, PROMPT_HISTORY_FILE);
    if (!fs.existsSync(f)) return out;
    for (const line of fs.readFileSync(f, 'utf8').split(String.fromCharCode(10))) {
      if (!line.trim()) continue;
      try { const r = JSON.parse(line); if (r.job_id === jobId && r.action === want && r.shot_id) out.add(String(r.shot_id)); } catch {}
    }
  } catch {}
  return out;
}
/** 本任务里这一镜要不要写：重写模式 = 在名单里、没在生成/排队/作废、本任务还没重写过；否则 = 原口径（无提示词且未出视频）。 */
export function shotNeedsPromptForJob(s, rewriteIds, rewritten) {
  if (!s) return false;
  if (rewriteIds) return rewriteIds.has(String(s.id)) && !BUSY_STATUS.has(String(s.status || '')) && !(rewritten && rewritten.has(String(s.id)));
  return shotNeedsPrompt(s);
}
function needsOf(ctx) {
  const rw = rewriteIdsOfJob(ctx.jobId);
  const done = rw ? rewrittenIdsOfJob(projectDir(ctx.projectId), ctx.jobId) : null;
  return (s) => shotNeedsPromptForJob(s, rw, done);
}

const REF_RE_G = /__MINIMAX_H3_REF_(\d+)__/g;
// H3 会把这些账目词念出来（h3-prompt-writing「No ledger words」）：只允许出现在 <d> 之外为零次。
const LEDGER_WORDS = ['台词：无', '无对白', '（无对白）', '（沉默）', '（内心）', '心声'];

/**
 * 纯函数校验：refCount = 本镜参考素材数（占位符 1..refCount 必须全部出现、不得超出）。
 * @returns {{ ok: boolean, text: string, errors: string[] }}
 */
export function checkVideoPrompt(raw, refCount, dialogue = '', voiceText = '') {
  const errors = [];
  const text = String(raw == null ? '' : raw).trim().replace(/^```[a-zA-Z]*\s*\n?/, '').replace(/\n?```\s*$/, '').trim();
  if (!text) return { ok: false, text, errors: ['提示词为空'] };
  if (text.length > 12000) errors.push('提示词过长（' + text.length + ' 字符，上限 12000）');
  const n = Math.max(0, Number(refCount) || 0);
  const got = new Set();
  for (const m of text.matchAll(REF_RE_G)) got.add(Number(m[1]));
  if (n === 0) {
    if (got.size) errors.push('本镜没有参考素材（纯文生视频），不得写任何 __MINIMAX_H3_REF_N__ 占位符');
  } else {
    const missing = [];
    for (let i = 1; i <= n; i++) if (!got.has(i)) missing.push('__MINIMAX_H3_REF_' + i + '__');
    if (missing.length) errors.push('漏引用参考占位符：' + missing.join('、'));
    const extra = [...got].filter((i) => i < 1 || i > n).sort((a, b) => a - b);
    if (extra.length) errors.push('新造了不存在的占位符编号：' + extra.map((i) => '__MINIMAX_H3_REF_' + i + '__').join('、') + '（本镜只有 1..' + n + '）');
  }
  // <d></d> 成对且不嵌套
  let depth = 0;
  let bad = false;
  for (const m of text.matchAll(/<\/?d>/g)) {
    if (m[0] === '<d>') { if (depth) bad = true; depth++; } else { if (!depth) bad = true; depth = Math.max(0, depth - 1); }
  }
  if (bad || depth) errors.push('<d></d> 不成对或嵌套');
  const outside = text.replace(/<d>[\s\S]*?<\/d>/g, ' ');
  const ledger = LEDGER_WORDS.filter((w) => outside.includes(w));
  if (ledger.length) errors.push('<d> 之外出现了会被念出来的账目词：' + ledger.join('、'));
  // 画外台词（心声/OS、电话那头、广播、系统音、旁白）2026-11-22 起也写 <d> 由 H3 直出：旧口径「画外台词进了 <d> 就拒存」已去掉。
  // 〔合并版 v2，Andy 11-23 16:04：系统声、旁白照现行手册后期配，不写 <d>，台词门不查它们〕
  // T2 第3批（TR-V15/TR-E05 台词硬拦，草案）：第三个参数 dialogue 重新启用——
  // 每句对白/心声/电话声都要写进 <d>（系统声、旁白后期配，不查），一条 <d> 不得装不同说话人的几句；不过就拒存（hSave 已经在传 shot.dialogue）。
  const gate = checkDialogueInD(dialogue, text, voiceText);   // voiceText：该镜 visual + sub_shots，读谐音配音替换
  for (const e of gate.errors) errors.push(e.code + '：' + e.msg);
  return { ok: errors.length === 0, text, errors, warnings: gate.warnings.map((w) => w.code + '：' + w.msg) };
}

function chapterTitleOf(ctx) {
  const want = String(ctx.chapter || '').trim();
  if (!want) return '';
  const c = Chapters.list(ctx.projectId).find((x) => x.title === want || x.id === want);
  return c ? c.title : want;
}

// 2026-11-26（Andy「写提示词的时候不光要看剧本，还要看原著，都要理解才行」）：本章剧本和原著原文随 brief 交给写稿 Agent。
// 每章只在本任务第一次 brief 里给全文（一章约 1–4 千字），之后的镜只给提示，需要时 get_chapter 再读。
/** 本镜站位（shots.blocking，拆镜时定）转成一段中文；旧镜没有就空（_MV 资产描述里的旧站位停用，需求定稿第四节 10）。 */
export function shotBlockingText(shot) {
  let b = null;
  try { b = typeof shot.blocking === 'string' ? (shot.blocking ? JSON.parse(shot.blocking) : null) : shot.blocking; } catch { b = null; }
  if (!b) return '';
  const start = (b.start || []).map((p) => p.who + (p.at ? '在' + p.at : '') + (p.facing ? '，朝' + p.facing : '') + (p.pose ? '，' + p.pose : '')).join('；');
  const moves = (b.moves || []).map((m) => '第' + m.t + '秒' + m.who + m.move).join('；');
  return (start ? '开场：' + start + '。' : '') + (moves ? '移动：' + moves + '。' : '');
}

export const SOURCE_RULE = '这一镜演什么以剧本和分镜为准；原著只用来理解人物、补剧本没写的细节（长相、天气），不按原著改剧情。台词以剧本为准，不要把原著原文抄进提示词。';
// 2026-11-26（Andy「写稿时按江澈当时所处的阶段来演」）：主角主线地图按章号取本章所在阶段与节点。
// 数据由 M\工具\arc_notes_build.py 从项目「原著索引/主角主线」生成到 IC 项目目录 protagonist_arc.json；IC 第N章 = 原著第N章。
export const ARC_RULE = 'protagonist_stage 是主角在本章所处的人生阶段（钱、能力、地位、身边人、心态、待人处事、表演提示，来自主角主线地图）：主角的神情、语气、站姿、花钱时的反应、对人的距离感，按这一阶段演，不要演成别的阶段的他。它只管表演基调，不改剧情事实和镜头设计。';
export function protagonistStageOf(arc, chapterTitle) {
  const m = String(chapterTitle || '').match(/第\s*(\d+)\s*章/);
  if (!arc || !m) return null;
  const n = Number(m[1]);
  const inR = (x) => Number(x.from) <= n && n <= Number(x.to);
  const stage = (arc.stages || []).find(inR) || null;
  const nodes = (arc.nodes || []).filter(inR).map((x) => ({ title: x.title, text: x.text }));
  if (!stage && !nodes.length) return null;
  return { chapter_no: n, stage, nodes };
}
function arcOf(ctx) {
  try { return JSON.parse(fs.readFileSync(path.join(projectDir(ctx.projectId), 'protagonist_arc.json'), 'utf8')); } catch { return null; }
}

function chapterSourceOf(ctx, shot) {
  const title = shot.chapter || '';
  if (session.sourceGiven.has(title)) {
    return { chapter_source: '本章剧本、原著原文和主角所处阶段（protagonist_stage）已在本任务第一次 get_shot_prompt_brief 里给过；剧本和原著记不清时用 get_chapter(chapter="' + title + '") 再读', source_rule: SOURCE_RULE };
  }
  const stage = protagonistStageOf(arcOf(ctx), title);
  // Rule 23C：返修镜默认不再整篇内联 chapter_script / chapter_novel（易与 previous_prompt 叠加突破 MCP 50KB 上限致死锁），按需调 get_chapter 拉取
  if (rewriteIdsOfJob(ctx.jobId) && requirementOfJob(ctx.jobId, shot.id)) {
    return { chapter_source: '返修镜默认不内联整章剧本与原著（防超出 MCP 单次返回上限）；如需核对上下文，请调用 get_chapter(chapter="' + title + '")', ...(stage ? { protagonist_stage: stage, arc_rule: ARC_RULE } : {}), source_rule: SOURCE_RULE };
  }
  let c = null;
  try { c = (Chapters.list(ctx.projectId) || []).find((x) => x.title === title) || null; if (c && Chapters.get) c = Chapters.get(c.id) || c; } catch { c = null; }
  if (!c) return { chapter_source: '读不到本章剧本和原著，请用 get_chapter(chapter="' + title + '") 读', source_rule: SOURCE_RULE };
  session.sourceGiven.add(title);
  return { chapter_script: String(c.script || ''), chapter_novel: String(c.novel || ''), ...(stage ? { protagonist_stage: stage, arc_rule: ARC_RULE } : {}), source_rule: SOURCE_RULE };
}

// Rule 23C：get_shot_prompt_brief 总字节预算守卫（默认 32KB，严格低于 Claude Code MCP ~50KB 落盘阈值）。
// 绝对保留核心字段：revision_requirement/revision_rule、previous_prompt、sub_shots、visual/dialogue/camera/duration、
// references、scene_blocking、bound_costumes、space_paragraph、surface_props_paragraph、unmentioned_bound_characters、stale_plate_warning、speaker_voices 等；仅渐进裁剪非核心冗余字段。
export const PROMPT_BRIEF_MAX_BYTES = 32768;
const jsonBytes = (v) => Buffer.byteLength(JSON.stringify(v), 'utf8');
const clipText = (s, n, tail = '…（已裁剪，完整正文请用 get_chapter 拉取）') => {
  const str = String(s || '');
  return str.length > n ? str.slice(0, n) + tail : str;
};
export function compactPromptBrief(brief, { maxBytes = PROMPT_BRIEF_MAX_BYTES } = {}) {
  const out = { ...(brief || {}) };
  const origBytes = jsonBytes(out);
  if (origBytes <= maxBytes) return out;
  const trimmed = [];
  const over = () => jsonBytes(out) > maxBytes;
  const note = (k) => { if (!trimmed.includes(k)) trimmed.push(k); };
  const title = out.chapter || '';
  const chHint = '（已裁剪，完整正文请用 get_chapter(chapter="' + title + '") 拉取）';

  // 1) 邻镜冗余（保留站位/服装/核心 visual 摘要，压掉大段 prompt_end / sub_shots_tail）
  for (const pk of ['prev_shot', 'prev_chapter_last_shot']) {
    if (!over()) break;
    if (out[pk] && typeof out[pk] === 'object') {
      const p = { ...out[pk] };
      if (p.prompt_end) { p.prompt_end = clipText(p.prompt_end, 450, '…（已裁剪）'); }
      if (p.sub_shots_tail) { delete p.sub_shots_tail; }
      if (p.visual) { p.visual = clipText(p.visual, 240, '…'); }
      if (Array.isArray(p.people)) p.people = p.people.map((x) => ({ ...x, ...(x.costume_desc ? { costume_desc: clipText(x.costume_desc, 90, '…') } : {}) }));
      out[pk] = p;
      note(pk);
    }
  }
  // 2) 同地点历史背景人群
  if (over() && Array.isArray(out.scene_background_people)) {
    out.scene_background_people = out.scene_background_people.slice(0, 2).map((x) => ({ ...x, text: clipText(x.text, 240, '…') }));
    note('scene_background_people');
  }
  if (over() && out.scene_background_people) {
    delete out.scene_background_people;
    delete out.scene_background_rule;
    note('scene_background_people:dropped');
  }
  // 3) 整章原著 / 剧本（返修时已不内联；普通首写超大章时按预算裁剪并提示 get_chapter）
  if (over() && out.chapter_novel) {
    out.chapter_novel = clipText(out.chapter_novel, 1600, '\n…' + chHint);
    note('chapter_novel');
  }
  if (over() && out.chapter_novel) {
    out.chapter_novel = '…' + chHint;
    note('chapter_novel:pointer');
  }
  if (over() && out.chapter_script) {
    out.chapter_script = clipText(out.chapter_script, 2000, '\n…' + chHint);
    note('chapter_script');
  }
  if (over() && out.chapter_script) {
    out.chapter_script = '…' + chHint;
    note('chapter_script:pointer');
  }
  // 4) 邻镜进一步瘦身
  for (const pk of ['prev_shot', 'prev_chapter_last_shot']) {
    if (!over()) break;
    if (out[pk] && typeof out[pk] === 'object') {
      const p = out[pk];
      out[pk] = { idx: p.idx, chapter: p.chapter, scene_name: p.scene_name, people: (p.people || []).map((x) => ({ name: x.name, costume: x.costume })), visual: clipText(p.visual, 120, '…') };
      note(pk + ':compact');
    }
  }
  // 5) 非核心大字段（scene_master / location / protagonist_stage / scene_plate_anchor / consistency 冗余说明）
  if (over() && out.scene_master && Array.isArray(out.scene_master) && out.scene_master.length) {
    out.scene_master = out.scene_master.map((m) => ({ scene_id: m.scene_id, name: m.name, summary: clipText(JSON.stringify(m), 600, '…（已裁剪）') }));
    note('scene_master');
  }
  if (over() && out.location && typeof out.location === 'object') {
    out.location = { id: out.location.id, name: out.location.name, kind: out.location.kind, assets: Array.isArray(out.location.assets) ? out.location.assets.slice(0, 6) : [] };
    note('location');
  }
  if (over() && out.protagonist_stage && typeof out.protagonist_stage === 'object') {
    out.protagonist_stage = { chapter_no: out.protagonist_stage.chapter_no, stage: out.protagonist_stage.stage };
    note('protagonist_stage');
  }
  if (over() && out.scene_plate_anchor && Array.isArray(out.scene_plate_anchor.plates)) {
    out.scene_plate_anchor = { ...out.scene_plate_anchor, plates: out.scene_plate_anchor.plates.slice(0, 2).map((p) => ({ id: p.id, name: p.name, camera: clipText(p.camera, 120, '…'), background: clipText(p.background, 160, '…') })) };
    note('scene_plate_anchor');
  }
  if (over() && out.scene_consistency) {
    out.scene_consistency = clipText(out.scene_consistency, 1200, '…（已裁剪）');
    note('scene_consistency');
  }
  if (over() && out.character_consistency) {
    out.character_consistency = clipText(out.character_consistency, 1500, '…（已裁剪）');
    note('character_consistency');
  }
  if (over()) {
    for (const dropK of ['scene_master_rule', 'continuity_rule', 'costume_rule', 'arc_rule', 'scene_plate_anchor', 'scene_master']) {
      if (!over()) break;
      if (out[dropK] !== undefined) { delete out[dropK]; note(dropK + ':dropped'); }
    }
  }
  if (trimmed.length) {
    out._brief_compacted = { max_bytes: maxBytes, orig_bytes: origBytes, final_bytes: 0, trimmed };
    out._brief_compacted.final_bytes = jsonBytes(out);
  }
  return out;
}

function shotOfChapter(ctx, shotId) {
  const shot = Shots.get(shotId);
  if (!shot || shot.project_id !== ctx.projectId) throw new Error('分镜不存在：' + shotId);
  const title = chapterTitleOf(ctx);
  if (!title || shot.chapter !== title) throw new Error('该分镜不属于本任务的章节「' + title + '」');
  return shot;
}

// 场景多视角（手册 13 号第八节；总导 11-28）：参考里有过审的「多视角总图」时，空间说明段由系统按 camera_rig + 母本算好，
// 写稿原样抄进 detailed_description 开头（人名可按 subject_definitions 的写法换），不靠模型猜左右。
// 返回 { en, zh, core_en }：core_en 是去掉人物句的部分，保存时硬检查它原样在提示词里。
export function spaceOfShot(projectId, shot, references) {
  const ovI = references.findIndex((r) => r && r.sceneMv === 'overview');
  if (ovI < 0) return null;
  const shI = references.findIndex((r) => r && r.sceneMv === 'shot');
  const ph = (i) => '__MINIMAX_H3_REF_' + (i + 1) + '__';
  const refs = { overview: ph(ovI), shot: shI >= 0 ? ph(shI) : '' };
  const rig = rigOf(shot);
  const sm = rig && rig.scene_id ? getSceneMaster(projectId, rig.scene_id) : null;
  if (!sm || !rig.first) {
    const one = spaceParagraph({ name: '', exterior: true, room: {} }, { pos: [0, 0], yaw: 0, lens_mm: 28 }, { refs });
    const en = one.en.split(' The camera stands')[0]; const zh = one.zh.split('镜头位于')[0];
    return { en, zh, core_en: en };
  }
  const angle = angleOf((shot.camera || '') + ' ' + (shot.visual || ''));
  const people = (Array.isArray(rig.people) ? rig.people : []).filter((p) => p && p.role && p.role !== 'bg' && (!p.only || p.only === 'first'));
  // 站位表（空座、每桌人数）和英文译名表（地点、家具、人名不留中文）：总导 11-28
  const blocking = blockingForShot(projectId, shot, { sceneId: rig.scene_id });
  const names = loadNamesEn(projectId, rig.scene_id);
  const full = spaceParagraph(sm.master, rig.first, { refs, people, angle, blocking, names });
  const core = spaceParagraph(sm.master, rig.first, { refs, people: [], angle, blocking, names });
  return { en: full.en, zh: full.zh, core_en: core.en, facings: full.facings || [], names };
}

/** 去掉「subtle stylization like high-end Chinese 3D drama」这类风格句（和照片级写实口径冲突）。 */
export const stripStyleDrama = (t) => String(t || '').replace(/,?\s*(?:with\s+)?subtle stylization like high-end Chinese 3D drama/gi, '').replace(/\s*like high-end Chinese 3D drama/gi, '');
/** 只改 <d>…</d> 以外的文字（台词原样）。 */
export function replaceOutsideD(text, fn) {
  return String(text || '').split(/(<d>[\s\S]*?<\/d>)/).map((seg) => (seg.startsWith('<d>') ? seg : fn(seg))).join('');
}

async function referencesOf(ctx, shot) {
  if (shot.mode === 'text') return { references: [], characterDesc: '', sceneDesc: '', unmatchedSpeakers: [], skippedOffscreenChars: [] };
  const assets = Assets.list(ctx.projectId);
  // 只解析不上传：编号与渲染时真正绑定的媒体顺序一致（与 write_shot_video_prompt 同一口径）；画外/裁出画角色跳过图片参考。
  return assembleShotReferences({ cfg: ctx.cfg, project: ctx.project, shot, assets, upload: false, skipOffscreenImages: true });
}

function sceneBackgroundBrief(ctx, shot) {
  if (targetOfJob(ctx.jobId) === 'visual') return {};
  const list = sceneBackgroundPeople(shot, Shots.listInNarrativeOrder(ctx.projectId));
  return list.length ? { scene_background_people: list, scene_background_rule: '同一个地点别的镜已经写定的没名字的人。时间连着的同一场（含上一章接着演的），本镜拍到这些人就照抄他们的衣着，谁扶着谁、谁坐哪也照旧；没写过的人才新写，写清坐哪或站哪、在做什么、朝哪边。隔天或换了时段的不用照抄' } : {};
}

/** 一稿提示词过不过得了本镜的存盘检查（恢复旧稿用，和 save_shot_video_prompt 同一套）。 */
export async function checkPromptForShot(projectId, shot, text) {
  const { references } = await referencesOf({ projectId, project: Projects.get(projectId), cfg: loadConfig() }, shot);
  return checkVideoPrompt(text, references.length, withNarration(shot.dialogue, shot.narration), shotVoiceText(shot));
}

// 会话内状态：保存前必须先加载过 h3 技能（每个 MCP 子进程 = 一次任务）。
const session = { skillLoaded: false, adaptLoaded: false, saved: 0, rejected: 0, served: new Set(), sourceGiven: new Set(), editAsked: new Set(), offAsked: new Set(), sideAsked: new Set(), crowdAsked: new Set(), paletteAsked: new Set(), plateCrowdAsked: new Set(), smileAsked: new Set(), propScaleAsked: new Set(), surfacePropsAsked: new Set(), vanishAsked: new Set(), headAsked: new Set(), glassAsked: new Set(), flushAsked: new Set(), castAsked: new Set(), uniformAsked: new Set(), pinkAsked: new Set(), attrDriftAsked: new Set(), multiPropAsked: new Set(), lipSyncAsked: new Set() };
export function notePromptWriteToolCall(name, args) {
  if (name === 'skill' && args && String(args.name || '').trim() === H3_SKILL) session.skillLoaded = true;
  if (name === 'skill' && args && String(args.name || '').trim() === ADAPT_SKILL) session.adaptLoaded = true;
}
// 续轮6：工具成功返回后记「本任务真实返回过的规则段」：skill(h3) → 地图+全部基础段；skill_lines → 完整覆盖的段。
export function notePromptWriteToolResult(name, args, dir) {
  const a = args || {};
  const sk = String(a.name || '').trim();
  // 第2件：其他技能里写提示词要读的段（prompt_when）用 skill_lines 读到全段，记成「技能:段号」
  if (sk !== H3_SKILL && PROMPT_EXTRA_SKILLS.includes(sk) && name === 'skill_lines') {
    const ex = loadRuleIndex(sk, dir);
    if (ex) for (const s of sectionsCoveredBy(ex, Number(a.from), Number(a.to))) session.served.add(sk + ':' + s.id);
    return;
  }
  if (sk !== H3_SKILL) return;
  const idx = loadRuleIndex(H3_SKILL, dir);
  if (!idx) return;
  if (name === 'skill') for (const s of baseSections(idx)) session.served.add(s.id);
  if (name === 'skill_lines') for (const s of sectionsCoveredBy(idx, Number(a.from), Number(a.to))) session.served.add(s.id);
}
export function promptWriteServedSections() { return [...session.served]; }
export function _resetPromptWriteSession() { session.skillLoaded = false; session.adaptLoaded = false; session.saved = 0; session.rejected = 0; session.served = new Set(); session.sideAsked = new Set(); session.offAsked = new Set(); session.paletteAsked = new Set(); session.plateCrowdAsked = new Set(); session.smileAsked = new Set(); session.propScaleAsked = new Set(); session.surfacePropsAsked = new Set(); session.vanishAsked = new Set(); session.headAsked = new Set(); session.glassAsked = new Set(); session.crowdAsked = new Set(); session.flushAsked = new Set(); session.castAsked = new Set(); session.uniformAsked = new Set(); session.pinkAsked = new Set(); session.attrDriftAsked = new Set(); session.multiPropAsked = new Set(); session.lipSyncAsked = new Set(); session.editAsked = new Set(); session.sourceGiven = new Set(); }

function rangesOf(ctx, shot) {
  const idx = loadRuleIndex(H3_SKILL);
  if (!idx) return null;
  return { idx, rr: requiredRanges(idx, shot, ctx.project, { switches: expressionSwitchValues(ctx.project), extraIndexes: promptExtraIndexes() }) };
}

async function hListTodo(ctx) {
  const title = chapterTitleOf(ctx);
  const all = Shots.list(ctx.projectId).filter((s) => s.chapter === title);
  const todo = all.filter(needsOf(ctx)).sort((a, b) => (Number(a.idx) || 0) - (Number(b.idx) || 0));
  return JSON.stringify({
    chapter: title,
    total: all.length,
    remaining: todo.length,
    skill_loaded: { loaded: session.skillLoaded, sections: [...session.served] },
    shots: todo.map((s) => ({ shot_id: s.id, idx: s.idx, scene_name: s.scene_name || '', duration: s.duration, dialogue: String(s.dialogue || '').slice(0, 80), has_revision_requirement: !!requirementOfJob(ctx.jobId, s.id) })),
  });
}

function boundCostumesOf(ctx, shot) {
  try {
    const assets = Assets.list(ctx.projectId);
    const byId = new Map(assets.map((a) => [String(a.id), a]));
    const chars = new Set((shot.character_ids || []).map(String));
    return (shot.costume_ids || []).map((id) => byId.get(String(id))).filter((a) => a && a.category === 'costume' && chars.has(String(a.parent_id)))
      .map((a) => ({ character: (byId.get(String(a.parent_id)) || {}).name || '', costume_id: a.id, costume_name: a.name || '', description: String(a.description || '') }));
  } catch { return []; }
}

async function hBrief(ctx, args) {
  let shot = shotOfChapter(ctx, args.shot_id);
  // too_dense 自动拆段（总导 12-06）：这一段要读的规则超预算、还没出片 → 在段内时刻之间拆成两段（后一段新 shot、衔接首帧），接着写
  let autoSplit = null;
  {
    const rb0 = rangesOf(ctx, shot);
    if (rb0 && rb0.rr.too_dense && !shot.video_path) {
      const cost = (x) => !!requiredRanges(rb0.idx, x, ctx.project, { switches: expressionSwitchValues(ctx.project), extraIndexes: promptExtraIndexes() }).too_dense;
      const r = splitTooDenseShot(ctx.projectId, shot, cost);
      if (r) { shot = r.first; autoSplit = { second_shot_id: r.second.id, second_idx: r.second.idx, note: '这一段规则超预算，系统已在第 ' + r.first.duration + ' 秒处拆成两段：先写这一段，再写新的第 ' + r.second.idx + ' 段（list_prompt_todo 里也有）' }; }
    }
  }
  // 写稿漏绑库里已有的道具（总导 12-12 第22章：上车、车门写了却没绑白色奥迪A6，韩子骁扣在腿上的手机没绑）：读材料前先补绑，参考图里就有它
  let propAutobind = [];
  // 分镜 visual 重写任务不补绑：道具是锁定字段，读材料时补绑会让存稿的锁定 md5 对不上、一直退回（12-13 6-16）；写提示词时再补
  if (targetOfJob(ctx.jobId) !== 'visual') try { propAutobind = applyPropAutobind(ctx.projectId, shot); if (propAutobind.length) shot = Shots.get(shot.id) || shot; } catch (e) { logger.warn('prompt-write: 道具自动补绑没跑成：' + e.message); }
  // 画面写到、在画里的有名人物没绑：先补绑再写提示词，别用文字描述长相（总导 12-14 ③④）
  if (targetOfJob(ctx.jobId) !== 'visual') try { const ca = applyCastAutobind(ctx.projectId, shot, { unbind: true, extraText: requirementOfJob(ctx.jobId, shot.id) || '' }); if (ca.length) { shot = Shots.get(shot.id) || shot; logger.info('prompt-write: 自动补绑 / 解绑人物 ' + ca.map((x) => x.name).join('、'), { shot: shot.id }); } } catch (e) { logger.warn('prompt-write: 人物自动补绑没跑成：' + e.message); }
  // 空间段英文版的译名表：第一次用到这个地点时补齐（缓存在 mv/names_en.json），之后直接读
  try {
    const rg = rigOf(shot); const smx = rg && rg.scene_id ? getSceneMaster(ctx.projectId, rg.scene_id) : null;
    if (smx) { const { brainChat } = await import('./brain.js'); await ensureNamesEn(ctx.projectId, rg.scene_id, smx.master, (rg.people || []).map((p) => p.role), (m) => brainChat(ctx.cfg, m, { json: true, temperature: 0.1, maxTokens: 2000 })); }
  } catch (e) { logger.warn('prompt-write: 译名表没补上（空间段里会留中文名）：' + e.message); }
  const { references, characterDesc, sceneDesc, unmatchedSpeakers, skippedOffscreenChars = [] } = await referencesOf(ctx, shot);
  const allAssets = Assets.list(ctx.projectId);
  const narrative = Shots.listInNarrativeOrder(ctx.projectId);
  const rb = rangesOf(ctx, shot);
  const ruleFields = rb ? {
    rules_version: rb.rr.rules_version,
    required_ranges: rb.rr.required_ranges,
    required_chars: rb.rr.required_chars,
    too_dense: rb.rr.too_dense,
    ...(autoSplit ? { auto_split: autoSplit } : {}),
    ...(propAutobind.length ? { prop_autobind: propAutobind.map((x) => x.name + '（' + x.why + '）') } : {}),
    ranges_rule: rb.rr.too_dense
      ? '本镜需要的规则合计 ' + rb.rr.required_chars + ' 字，超过预算 ' + (rb.idx.budget_chars || 40000) + ' 字：不要写，报回「需在分镜层拆成两个 7–8 秒的镜头」'
      : '地图+基础规则已在 skill(' + H3_SKILL + ') 里；required_ranges 每段用 skill_lines(name="' + H3_SKILL + '", from=start, to=end) 读；保存时 ranges_ack 交地图、全部基础段和这些段末尾的校验码'
        + (rb.rr.extra_ranges.length ? '；extra_ranges 是其他技能里写提示词也要守的段，每段用 skill_lines(name=该段的 skill, from=start, to=end) 读，校验码一并交进 ranges_ack' : ''),
    ...(rb.rr.extra_ranges.length ? { extra_ranges: rb.rr.extra_ranges } : {}),
  } : {};
  return JSON.stringify(compactPromptBrief({
    ...ruleFields,
    shot_id: shot.id,
    idx: shot.idx,
    chapter: shot.chapter,
    needs_prompt: needsOf(ctx)(shot),
    rewrite: !!rewriteIdsOfJob(ctx.jobId),
    rewrite_target: targetOfJob(ctx.jobId),
    // 服装规则（Andy 2026-11-24）：本镜每个人绑定的服装资产描述；visual 和提示词里的衣物必须与它一致
    bound_costumes: boundCostumesOf(ctx, shot),
    ...(() => {
      const cb = (ctx.project && ctx.project.context && Array.isArray(ctx.project.context.costume_base)) ? ctx.project.context.costume_base : [];
      const mc = missingCostumesOf(shot, allAssets, { costumeBase: cb });
      return mc.length ? { missing_costumes: mc, missing_costumes_note: '以下已绑有名角色库里有多套服装但本镜未绑，请核对剧情日应穿哪套并补绑（切勿凭空编衣着）：' + mc.map((x) => x.name + '（可选：' + x.available.slice(0, 4).join('、') + '）').join('；') } : {};
    })(),
    costume_rule: '服装照抄 bound_costumes 里该人物绑定服装资产的描述（上衣、下装、外套、鞋的种类和主色一致，不写资产没有的衣物）；同时必须从 character_consistency 保留该角色的脸型、发型、刘海与体型特征，尤其多人穿同款工装时逐人写清脸发区别；visual 与资产不一致时以资产为准，并在总结里写明',
    ...(requirementOfJob(ctx.jobId, shot.id) ? {
      revision_requirement: requirementOfJob(ctx.jobId, shot.id),
      // 返修在旧稿上局部改：没有旧稿，写手只能整条重写，没点名的地方也会跟着变
      ...(targetOfJob(ctx.jobId) !== 'visual' && String(shot.video_prompt || '').trim() ? { previous_prompt: String(shot.video_prompt), previous_prompt_rule: '在 previous_prompt 上改：只改 revision_requirement 点到的句子，其余句子逐字照抄，台词、站位、左右朝向、道具、服装锁定一条不少；修改要求明写整条重写时才重写' } : {}),
      revision_rule: '这一镜是返修，revision_requirement 是导演给这一镜的修改要求：逐条照做；它与分镜字段冲突时以修改要求为准，与规则书冲突时以规则书为准、并调用 report_rule_gap 登记；不要把修改要求原文抄进提示词，写成提示词能直接执行的画面和声音描述',
    } : {}),
    ...(() => {
      const spw = stalePlateWarningOf(shot, { isRewrite: !!(requirementOfJob(ctx.jobId, shot.id) || rewriteIdsOfJob(ctx.jobId)) });
      return spw ? { stale_plate_warning: spw } : {};
    })(),
    ...sceneBackgroundBrief(ctx, shot),
    project_style: ctx.project.style || '未指定',
    // 有英文锚点的风格（如「写实偏动漫3D」）另给一句英文描述，提示词里的画风按它写
    ...(styleAnchor(ctx.project.style) ? { project_style_anchor: stripStyleDrama(styleAnchor(ctx.project.style)) } : {}),
    duration: shot.duration || 5,
    // 承接上一镜 22 帧（lead-in.js）：本镜开头 22 帧（约 0.92 秒）钉的是上一镜结尾的画面和声音，导出时剪掉
    ...leadInBriefFields(ctx, shot),
    ...linkBrief(ctx, shot),
    ...frameAnchorBrief(ctx, shot, narrative),
    ...(() => {
      const byId = new Map(allAssets.map((a) => [a.id, a]));
      const propLocks = (shot.prop_ids || []).map((id) => byId.get(id)).filter(Boolean).map(extractPropScaleLock).filter(Boolean);
      const scenePlates = !String(shot.first_frame_path || '').trim() ? sceneApprovedPlatesForShot(ctx.projectId, shot) : [];
      const injuryLock = extractInjuryStateLock(shot, narrative, byId);
      const motionPathLock = extractMotionPathLock(shot);
      const surfaceAnchor = surfacePropsAnchorOf(shot, narrative, (id) => byId.get(id));
      return {
        ...(propLocks.length ? { prop_scale_locks: propLocks } : {}),
        ...(surfaceAnchor ? {
          surface_props_paragraph: surfaceAnchor.paragraph,
          surface_props_from_idx: surfaceAnchor.from_idx,
          surface_props_rule: '同场台面陈设锁（Rule 25 / FX-004）：本段取自本章同场前镜（#' + surfaceAnchor.from_idx + '）。凡本镜拍到该桌/台面的中/全景/双人镜，须原样延续上述台面固定物件与位置（仅叠加剧本明确新增或撤走的物件，严禁私自删减致盘杯文件蒸发；纯特写不拍台面豁免）。',
        } : {}),
        ...(scenePlates.length ? {
          scene_plate_anchor: {
            plates: scenePlates.map((p) => ({ id: p.id, name: p.name, camera: p.camera, background: p.background })),
            rule: '本镜未直接挂首帧底图，但所属场景已有已审机位底图：固定家具款式、隔板、门窗位置、墙色与 180° 方位必须严格沿用上述已审底图设定（见 FX-034），严禁把原有工位/桌型画成不同样式的家具或无故左右镜像翻转。',
          },
        } : {}),
        ...(injuryLock ? { injury_state_lock: injuryLock } : {}),
        ...(motionPathLock ? { motion_path_rule: motionPathLock } : {}),
      };
    })(),
    mode: shot.mode || 'auto',
    scene_name: shot.scene_name || '',
    camera: shot.camera || '',
    visual: shot.visual || '',
    // 一镜一机位试验（总导 12-13）：本镜在试验名单里，按这条机位规则写（是规则，不是返修意见）
    ...(framingModeOf(ctx.projectId, shot.id) ? { framing_rule: FRAMING_RULES[framingModeOf(ctx.projectId, shot.id)][targetOfJob(ctx.jobId) === 'visual' ? 'zh' : 'en'] } : {}),
    // 全部台词（含心声/电话声）都要写进 <d>，由 H3 直出（2026-11-22）；offscreen_lines 标明哪些是画外
    dialogue: shot.dialogue || '',
    ...(() => {
      const ov = osVisualContradictionRisks(shot.dialogue, shot.visual);
      return ov.length ? { os_visual_warning: '本镜 dialogue 为纯 OS/心声，但 visual 含开口自语描写（' + ov.join('、') + '）；写提示词须严格按闭口心声（inner-monologue voice + narrates + 全员闭唇）处理，勿跟写张嘴/嘀咕（Rule 20B / C-001）' } : {};
    })(),
    offscreen_lines: offscreenLines(shot.dialogue).map((l) => ({ kind: l.kind, speaker: l.speaker, text: l.text })),
    offscreen_rule: offscreenPromptNote(shot.dialogue),
    narration: shot.narration || '',
    sub_shots: shot.sub_shots || '',
    ...chapterSourceOf(ctx, shot),
    character_consistency: characterDesc || '',
    scene_consistency: sceneDesc || '',
    // 站位表：本镜地点 _MV 的说明（D 平面站位、门窗家具方位、A/B/C 机位方向）；同地点跨镜、跨章按它写（主会话 seq2215）
    scene_blocking: shotBlockingText(shot),
    // 地点表（J-004 / J-010 第 2a 条）：本镜地点 ID、地点名、生命周期和该地点已登记的场景资产
    ...locationBriefFields(ctx, shot, allAssets),
    // 第4件（主会话 seq2227）：同场在场人物名单，和站位表一起用
    scene_cast: sceneCast(ctx.projectId, shot, allAssets, narrative),
    // 场景结构资产（总导 11-28，A/B 测试定 D 组）：本镜地点的母本锚点；四视图已作为参考图绑在 references 里（标「场景结构图」）
    scene_master: sceneMastersOfShot(ctx.projectId, shot),
    ...(() => { const sp = spaceOfShot(ctx.projectId, shot, references); return sp ? {
      space_paragraph: sp.en, space_paragraph_zh: sp.zh,
      space_rule: '本镜参考里有过审的「场景多视角总图」' + (references.some((r) => r.sceneMv === 'shot') ? '和「本镜机位场景图」' : '') + '：space_paragraph 是系统按机位和母本算好的空间说明段，原样放在 detailed_description 开头，一个字不改（人名可以换成 subject_definitions 里的写法）；subject_definitions 里写明总图只用来确定空间布局、视频里不出现拼图分格文字，机位场景图是本镜机位看到的空场景。不另写空间布局、不写坐标数字、站位点编号、罗盘角度数，不写背景人朝向的长描述，不写分镜没写的平视之类机位词；只写画面里看得到的门窗，镜头背后的墙按 space_paragraph 写「不出现」。scene_master / scene_blocking 里与它冲突的以它为准。',
    } : {}; })(),
    scene_master_rule: 'scene_master 是本镜地点的场景母本（坐标、门窗、每件固定物编号、成组家具的排法和坐法）。references 里标「场景结构图」的是同一房间的平面 / 正 / 左 / 右正交视图。写提示词：subject_definitions 写明这几张是同一个房间的正交视图，只作空间布局参考，视频里不出现；detailed_description 开头加一段空间约束（英文）：先写房间布局（几排几列、过道、门窗在哪面墙、人坐哪侧面朝哪），再写本镜机位站在哪、朝哪、画面左右对应东南西北，再写每个人在哪件家具旁（用「第三排、小过道东侧紧挨过道那张」这类锚点，不写坐标数字）、面朝哪；整段保持全镜不变，不准把桌椅调转方向。坐标只用来推理，不进提示词。',
    scene_blocking_rule: 'scene_blocking 是本镜站位（拆镜时定，跟着这一镜存）：开场每人在哪、朝哪、站还是坐，第几秒谁怎么移动。提示词的空间段照它写；为空表示这一镜没写站位，按画面和机位写。scene_cast 是同场在场人物：present 是这一场连续几镜（shots）里出现过的全部人物，in_this_shot 是本镜绑定的，not_in_this_shot 是同场在但本镜没绑的（他们在画面外的哪个位置照站位表）',
    unmatched_speakers: unmatchedSpeakers || [],
    // 第4件：本镜说话人音色资产的性别和音高（写 <d> 的声线描述要和它一致）
    speaker_voices: speakerVoices(shot, allAssets),
    // 第4件：上一镜 / 上一集末镜的状态（服装、伤妆、姿态），接续时照它写
    ...prevStates(ctx.projectId, shot, allAssets, narrative),
    continuity_rule: 'prev_shot 是本章上一镜、prev_chapter_last_shot 是上一集末镜（本镜是本章第一镜或和它同一地点时才给）：同一人物的服装、伤妆、脏污、姿态、手里的东西，没有原著依据的变化就照上一镜接着写；给了 prev_shot.prompt_end 的，本镜开头的机位、背景、客人、座椅照它写，不另写一套；speaker_voices 是说话人音色资产的性别和音高，写说话人声线时与它一致',
    expression_switches: buildExpressionSwitchBlock(ctx.project) || '',
    ...(skippedOffscreenChars.length ? { skipped_offscreen_image_refs: skippedOffscreenChars, skipped_offscreen_note: '以下角色在本镜画外/裁出画，已跳过其图片参考（防 H3 强行把画外人画进画面或翻轴；若画外开口其音色仍已按序挂在下方 references 中），提示词正文不要为他们编造图片 REF 占位符、不要把他们画进画面，且严禁把画外角色的外貌衣着写进 subject_definitions 或正文否定句（反粉红大象）：' + skippedOffscreenChars.join('、') } : {}),
    ...(() => {
      const byId = new Map(allAssets.map((a) => [a.id, a]));
      const boundChars = (shot.character_ids || []).map((id) => byId.get(id)).filter((a) => a && a.category === 'character' && !isNonPersonName(a.name));
      const um = unmentionedBoundCharacters({ ...shot, scene_blocking: shotBlockingText(shot) }, boundChars);
      return um.length ? { unmentioned_bound_characters: um, unmentioned_bound_characters_note: '以下绑定角色未在本镜画面/台词中出现，切勿为凑数硬塞进画面或参考图，优先核对解绑或标为画外不入画（Rule 26C）：' + um.join('、') } : {};
    })(),
    references: references.map((r, i) => ({ placeholder: '__MINIMAX_H3_REF_' + (i + 1) + '__', type: r.type === 'audio' ? 'audio(音色)' : 'image(图片)', label: r.label || '参考素材' })),
    rule: references.length
      ? '参考素材按此顺序编号：必须逐个引用全部 ' + references.length + ' 个占位符，不得新造编号'
      : '本镜没有参考素材（纯文生视频）：不要写任何 __MINIMAX_H3_REF_N__ 占位符',
  }));
}

async function hSave(ctx, args) {
  { const s0 = Shots.get(String((args && args.shot_id) || '')); if (s0 && s0.mode === 'ui_insert') { session.rejected++; throw new Error('保存被拒：第' + s0.idx + '镜是屏幕字插入镜（ui_insert），本机合成出片，不写视频提示词'); } }
  if (targetOfJob(ctx.jobId) === 'visual') {
    session.rejected++;
    throw new Error('保存被拒：本任务是「分镜 visual 指定镜重写」，只能用 save_shot_visual 写 visual，不写视频提示词');
  }
  if (!session.skillLoaded) {
    session.rejected++;
    throw new Error('保存被拒：请先调用 skill(name="' + H3_SKILL + '") 读完 H3 提示词规范，再按规范写');
  }
  const shot = shotOfChapter(ctx, args.shot_id);
  const rewriteMode = !!rewriteIdsOfJob(ctx.jobId);
  if (!needsOf(ctx)(shot)) {
    session.rejected++;
    throw new Error(rewriteMode
      ? '保存被拒：分镜 ' + shot.idx + ' 不在本任务的重写名单里、正在生成/排队/已作废，或本任务已重写过'
      : '保存被拒：分镜 ' + shot.idx + ' 已有提示词或已出视频，本任务只补缺、不覆盖');
  }
  const rb = rangesOf(ctx, shot);
  let ackIds = null;
  if (rb) {
    if (rb.rr.too_dense) {
      session.rejected++;
      throw new Error('保存被拒（分镜 ' + shot.idx + '）：too_dense，本镜需要的规则合计 ' + rb.rr.required_chars + ' 字超过预算 ' + (rb.idx.budget_chars || 40000) + ' 字。不要写这一镜，报回：需在分镜层把它拆成两个 7–8 秒的镜头');
    }
    const rawAck = Array.isArray(args.ranges_ack) ? args.ranges_ack : String(args.ranges_ack || '').split(/[,，\s]+/);
    const ack = new Set(rawAck.map((x) => String(x || '').trim().toUpperCase()).filter(Boolean));
    const need = [...baseSections(rb.idx), ...rb.idx.sections.filter((s) => rb.rr.required_ranges.some((r) => r.id === s.id))];
    const extraNeed = rb.rr._extra_sections || [];
    const missing = [...need, ...extraNeed].filter((s) => !ack.has(String(s.checksum || '').toUpperCase()));
    if (missing.length) {
      session.rejected++;
      throw new Error('保存被拒（分镜 ' + shot.idx + '）：ranges_ack 缺少或校验码不对：' + missing.map((s) => (s.skill ? s.skill + ':' : '') + s.id + '（' + s.title + '，第 ' + s.start + '–' + s.end + ' 行）').join('、') + '。请交读过的各段末尾「本段校验码」');
    }
    const unserved = [...need.filter((s) => !session.served.has(s.id)), ...extraNeed.filter((s) => !session.served.has(s.skill + ':' + s.id))];
    if (unserved.length) {
      session.rejected++;
      throw new Error('保存被拒（分镜 ' + shot.idx + '）：这些规则段本任务还没真正读过：' + unserved.map((s) => (s.skill ? s.skill + ':' : '') + s.id + '（第 ' + s.start + '–' + s.end + ' 行）').join('、') + '。地图+基础段用 skill(' + H3_SKILL + ') 读，分册段用 skill_lines 读');
    }
    ackIds = [...need.map((s) => s.id), ...extraNeed.map((s) => s.skill + ':' + s.id)];
  }
  // 返修：和旧稿逐句比。要求之外丢了台词、站位、服装、时间段，先退一次让写手补回；确实是要求改的，原样再存一次就过
  const editReq = rewriteMode ? requirementOfJob(ctx.jobId, shot.id) : '';
  const edit = editReq && String(shot.video_prompt || '').trim() && !/整条重写|整镜重写/.test(editReq) ? promptEditDiff(shot.video_prompt, args.video_prompt, editReq) : null;
  if (edit && edit.lost.length && !session.editAsked.has(ctx.jobId + shot.id)) {
    session.editAsked.add(ctx.jobId + shot.id);
    throw new Error('先没存（分镜 ' + shot.idx + '）：和 previous_prompt 比，少了：' + edit.lost.slice(0, 12).join('、') + '。修改要求没点到的就照旧稿补回再存；是修改要求点名要改的，原样再存一次');
  }
  const { references } = await referencesOf(ctx, shot);
  const chk = checkVideoPrompt(args.video_prompt, references.length, withNarration(shot.dialogue, shot.narration), shotVoiceText(shot));
  // D-001：非插入镜的提示词不写光幕（全息面板、浮动界面、发光框），视频模型照写就画出空框、乱码（总导 12-13 12-21 两轮都画了光幕；空跑 903 条里 35 镜这样写）
  { const ew = echoLineWords(args.video_prompt); if (ew.length) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：一句台词写成两处或两遍出来：' + ew.slice(0, 3).map((x) => '「' + x + '」').join('、') + '。照 E 第 91 条：一句 <d> 只写一个声源，不写 echo、same words；电话那头的人走近了也只从一处说一遍'); } }
  { const pw = panelWords(args.video_prompt); if (pw.length) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：提示词写了光幕：' + pw.slice(0, 3).map((x) => '「' + x + '」').join('') + '。照 D-001：光幕不写进提示词（参考图说明里也不写），只写人物看向身边、那一侧上方留空背景；系统声照写 <d>'); } }
  // 承接镜开头 0.92 秒（上一镜最后 22 帧）导出剪掉，这里排的台词一起没了（12-14 10-17「我得问他。」）：每次都退，台词挪到剪切点之后（H3 规则书时间轴条）
  { const hl = (linkOf(shot) || {}).state === 'head' ? dialogueBefore(args.video_prompt, LEAD_IN_CUT_SEC) : [];
    if (hl.length) { session.rejected++; throw Object.assign(new Error('保存被拒（分镜 ' + shot.idx + '）：本镜承接上一镜尾帧，开头 0.92 秒是上一镜最后 22 帧，导出时剪掉，模型开口还常提前约半秒，' + hl.map((x) => x.start + '-' + x.end + 's').join('、') + ' 排的台词会被剪掉一截。时间轴第一段（0–1.5s）只写接上一镜的动作、不开口，第一句 <d> 从 ' + LEAD_IN_CUT_SEC + 's 之后开始。'), { code: 'LEAD_IN_DIALOGUE' }); } }
  // E-013：没台词的时段写人在说话（chatter、lectures、mutters…），H3 会配出一串胡话，导出音轨核对按「分镜外的人声」拦（12-14 8-2、8-30）
  { const sw = speechWithoutLine(args.video_prompt);
    if (sw.length) { session.rejected++; throw Object.assign(new Error('保存被拒（分镜 ' + shot.idx + '）：没有台词的时段写了人在说话（' + sw.join('、') + '），H3 会配出听不懂的胡话。E-013：没台词的人写成闭着嘴的动作（比划、点头、看着对方），不写 chatter／lecture／mutter／murmur／whisper 之类；要他出声就请分镜给一句台词。'), { code: 'SPEECH_WITHOUT_LINE' }); } }
  // 存稿检查第一批（总导 12-14「规则有了但没落到检查」）：E-012 数字、E-014 音色词、B-002 说话人编号、E-008 音色参考编号
  { const bad = [];
    const td = timeDigitsInDialogue(args.video_prompt); if (td.length) bad.push('E-012：<d> 里写了阿拉伯时间数字（' + td.slice(0, 3).map((x) => '「' + x + '」').join('') + '），TTS 会逐位误读（如 16:52 读成「四六五二」）；请改成中文口语读法（如「四点五十二」），画面描述保留原数字，dialogue、<d>、sub_shots 三处同改');
    const dg = digitsInDialogue(args.video_prompt).filter((x) => !/\d{1,2}\s*[:：]\s*\d{2}/.test(x)); if (dg.length) bad.push('E-012：<d> 里写了阿拉伯数字或符号（' + dg.slice(0, 3).map((x) => '「' + x + '」').join('') + '），改成口语汉字读法（三千二、一三零一），dialogue、<d>、sub_shots 三处同改，只改读法不改数值');
    const allAssetsForLint = Assets.list(ctx.projectId);
    let namesMap = null;
    try { namesMap = loadNamesEn(ctx.projectId); } catch { namesMap = null; }
    const pw = pitchWordsBeforeDialogue(args.video_prompt, { speakerVoices: speakerVoices(shot, allAssetsForLint), namesEn: namesMap }); if (pw.length) bad.push('E-014：台词前写了音高、音色或压低嗓音词（' + pw.join('、') + '），只写情绪、语速、音量和 in his/her usual voice，嗓音由音色参考定（防明亮声线塌陷到低音男主声区）');
    const smOpen = silentMouthOpenRisks(args.video_prompt, { dialogue: shot.dialogue }); if (smOpen.length) bad.push('E-015：无台词镜或无 <d> 静音窗口内写了张嘴/欲言又止（「' + smOpen.slice(0, 3).join(' / ') + '」），H3 会演成 1.4–2.9s 连续无声说话口型。请改用闭唇替代写法（jaw clenched, lips pressed tightly shut / bites lower lip tightly / throat tightens, swallows hard, lips sealed / cheek twitches, lips sealed）；若剧情确需气结开口，请补真实 <d> 气音/断字（如「你——！」）');
    const humanBoundCount = new Set((shot.character_ids || []).filter((id) => { const a = allAssetsForLint.find((x) => x.id === id); return !(a && /^(系统|旁白|广播|画外音)/.test(String(a.name || ''))); })).size;
    const mpSelf = multiPersonSelfTalkRisks(args.video_prompt, { dialogue: shot.dialogue, boundCharCount: humanBoundCount });
    if (mpSelf.length) bad.push('E-017：多人镜（' + humanBoundCount + ' 人在画）严禁写「' + mpSelf.slice(0, 3).join(' / ') + '」让角色当众出声自言自语；如属私密想法/吐槽/系统秘密，请先将分镜台词标为 角色（OS）：并按 C-001 写闭口心声（An off-screen ... inner-monologue voice (S1) ... narrates <d>）；如属真正对旁人低声说话，请明确写出听者对象（如 speaking quietly to <Name>）');
    const osLip = osClosedLipRisks(args.video_prompt, { dialogue: shot.dialogue, boundCharCount: humanBoundCount });
    if (osLip.length) bad.push('C-006：' + osLip.join('；'));
    const cs = cameraStareInDialogueRisks(args.video_prompt, { dialogue: shot.dialogue, visual: shot.visual, subShots: shot.sub_shots });
    if (cs.length) bad.push('FX-027：对人说话的对白镜禁止把脸/视线引向镜头（「' + cs.slice(0, 3).join(' / ') + '」），否则模型会让角色打破第四面墙直视观众。请改为对手锚定写法：同框双/多人转向画内听者（turns head and eyes directly onto <Addressee> at screen-left/right in three-quarter profile, eyes locked on <Addressee>—never toward the camera lens）；画外对手写 three-quarter view aimed toward screen-left/right, eyes locked past the frame edge on <Addressee>（仅直播/自拍视角/视频通话/监控门铃例外）');
    const sid = speakerIdProblems(args.video_prompt, { dialogue: shot.dialogue }); if (sid.length) bad.push('B-002：' + sid.join('；') + '。本镜第一个开口的声音（心声、画外声也算）是 (S1)，之后新出现的依次 (S2)、(S3)，音色句用同一个编号');
    const vr = voiceRefProblems(args.video_prompt, references); if (vr.length) bad.push('E-008：' + vr.join('；') + '。占位符编号按 brief 里 references 的顺序数');
    // 第二批（总导 12-14 人数／服装抽样）：A 分镜「没有别人」却写了路人；C 服装资产穿着外衣、提示词写成搭着拿着
    const sb = [shot.visual, shot.sub_shots].join('\n');
    const cr = crowdInAloneShot(sb, args.video_prompt); if (cr.length) bad.push('分镜写了画面里没有别人，提示词却写了背景人（' + cr.join('、') + '）：删掉这些人，背景只写空的街景、店面');
    const nf = nearFrameNeighbor(sb, args.video_prompt); if (nf.length) bad.push('分镜有「画里一人」的时段，提示词却把旁人写在紧挨画框的位置（' + nf.slice(0, 3).join('、') + '），模型会照这个位置把人画到画边：不在画里的人写成在机位后面（behind the camera），或干脆不写他在哪；视线方向照写（eyes toward screen-right），不要写成「看向画框边上的某人」');
    const ow = outerwearOffVsAsset(args.video_prompt, (shot.costume_ids || []).map((id) => Assets.get(id)).filter(Boolean), sb);
    if (ow.length) bad.push('服装资产写的是外衣穿在身上，提示词写成了脱下、搭着或拿着（' + ow.slice(0, 2).map((x) => '「' + x + '」').join('') + '）：照服装资产写穿着。分镜本镜没有脱、穿的动作，同场前面镜写的搭着也不沿用；剧情确实要脱外衣，用 report_rule_gap 报回，先建服装状态');
    // Fix 4 + Fix 5A/5B（12-27）：已绑入画人物缺描述/REF、国内左舵几何自相矛盾、浴室浴巾低机位走光风险
    const lhd = lhdGeometryContradiction(args.video_prompt);
    if (lhd.length) bad.push(lhd.join('；'));
    const bath = bathLowAngleRisk(sb, args.video_prompt);
    if (bath.length) bad.push(bath.join('；'));
    const mb = missingBoundCharactersInPrompt(args.video_prompt, shot, allAssetsForLint, references, namesMap);
    if (mb.length) bad.push(mb.slice(0, 3).join('；'));
    const ub = unboundNamedCharInDefs(args.video_prompt, shot, allAssetsForLint, references, namesMap);
    if (ub.length) bad.push(ub.slice(0, 3).join('；'));
    if (bad.length) { session.rejected++; throw Object.assign(new Error('保存被拒（分镜 ' + shot.idx + '）：' + bad.join(' ')), { code: 'SAVE_LINT' }); } }
  // Batch 2：同工装多人镜检查 subject_definitions 脸发/体型区分词（退一次提醒补写，防同工装撞脸）
  if (chk.ok && !session.uniformAsked.has(ctx.jobId + shot.id)) {
    const su = sameUniformFaceDistinction(args.video_prompt, boundCostumesOf(ctx, shot), references);
    if (su.length) {
      session.uniformAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：本镜有多位穿同类工装/制服的角色，但 subject_definitions 里缺少脸型/发型/体型区分词（' + su.slice(0, 2).join('；') + '）。照 character_consistency 补清各人的发型（长短、刘海、扎法）、脸型与年龄/体型区别，避免同工装撞脸；改完再存。');
    }
  }
  const sp = spaceOfShot(ctx.projectId, shot, references);
  // 场景多视角空间段（总导 11-28：不拦截）：不在提示词里就由系统补到 detailed_description 开头，记一条 WARN
  if (chk.ok && sp) { const fix = ensureSpaceParagraph(chk.text, sp.core_en); if (fix.added) { chk.text = fix.text; logger.warn('prompt-write: 第' + shot.idx + '镜提示词没带空间段，已由系统补到 detailed_description 开头', { shot: shot.id }); } }
  // 风格句和中文名（总导 11-28）：去掉「high-end Chinese 3D drama」这类风格句；<d> 台词以外的中文名按译名表换成英文，换不掉的记 WARN
  if (chk.ok) {
    const before = chk.text;
    chk.text = stripStyleDrama(chk.text);
    if (sp && sp.names) chk.text = replaceOutsideD(chk.text, (t) => toEnglishNames(t, sp.names));
    const leftHan = replaceOutsideD(chk.text, (t) => t).split(/<d>[\s\S]*?<\/d>/).join('').match(/[一-鿿]+/g);
    if (chk.text !== before) logger.info('prompt-write: 第' + shot.idx + '镜提示词去了风格句 / 中文名已换英文', { shot: shot.id });
    if (leftHan && leftHan.length) logger.warn('prompt-write: 第' + shot.idx + '镜提示词 <d> 以外还有中文：' + [...new Set(leftHan)].slice(0, 8).join('、'), { shot: shot.id });
  }
  // 人物朝向（总导 11-28：不一致只记 WARN）：中文角色名按参考编号对到提示词里的写法（「__MINIMAX_H3_REF_n__ is Jiang Che, …」）
  if (chk.ok && sp && sp.facings && sp.facings.length) {
    const names = {};
    references.forEach((r, i) => {
      const role = (sp.facings.find((f) => String(r.label || '').startsWith(f.role)) || {}).role; if (!role) return;
      const m = new RegExp('__MINIMAX_H3_REF_' + (i + 1) + '__ is ([^,.;]+)').exec(chk.text); if (m) (names[role] = names[role] || []).push(m[1].trim(), '__MINIMAX_H3_REF_' + (i + 1) + '__');
    });
    const bad = facingMismatches(chk.text, sp.facings, names);
    if (bad.length) logger.warn('prompt-write: 第' + shot.idx + '镜人物朝向和空间段不一致（不拦截）：' + bad.join('；'), { shot: shot.id });
    try {
      const list = Shots.listInNarrativeOrder(ctx.projectId); const i = list.findIndex((x) => x.id === shot.id);
      const next = list.slice(i + 1).find((x) => !(/insert/.test(String(x.mode || '')) || /^\s*插入/.test(String(x.visual || ''))));
      const lt = linkTimingProblems(chk.text, { duration: shot.duration, isHead: (linkOf(shot) || {}).state === 'head', isTail: !!(next && (linkOf(next) || {}).state === 'head') });
      if (lt.length) logger.warn('prompt-write: 第' + shot.idx + '镜 衔接时间（出片前预检会退回）：' + lt.join('；'), { shot: shot.id });
      const pr = prevShotRefs(chk.text, { isHead: (linkOf(shot) || {}).state === 'head' }); if (pr.length) logger.warn('prompt-write: 第' + shot.idx + '镜不衔接首帧却写了接上一镜（出片前预检会退回）：' + pr.join('、'), { shot: shot.id });
    } catch { /* 不挡 */ }
    try { const ps = propSideRefs(chk.text); if (ps.length) logger.warn('prompt-write: 第' + shot.idx + '镜 道具用画面左右定位（出片前预检会退回）：' + ps.join('；'), { shot: shot.id }); } catch { /* 不挡 */ }
    // 第一个机位里人写到了画面另一边（12-16 第5章第13镜：站位表江澈画右，提示词写唐知夏坐画右、江澈在画外左边；本镜又接上一镜 22 帧，唐知夏坐进了江澈的椅子）：退一次
    if (!session.sideAsked.has(ctx.jobId + shot.id)) {
      const sd = sideMismatches(chk.text, sp.facings, names);
      if (sd.length) {
        session.sideAsked.add(ctx.jobId + shot.id);
        throw new Error('先没存（分镜 ' + shot.idx + '）：提示词的画面左右和本镜站位表（站位图）相反——' + sd.join('；') + '。按 space_paragraph 和站位图写每个人在画面哪边；'
          + (((linkOf(shot) || {}).state === 'head') ? '本镜接上一镜 22 帧，左右反了模型会让别人坐进上一镜那个人的位置。' : '')
          + '确认是站位表错了（和分镜画面矛盾）就照原稿再存一次，并用 report_rule_gap 报站位表');
      }
    }
    const bt = backTalkMismatches(chk.text, sp.facings, names);
    if (bt.length) logger.warn('prompt-write: 第' + shot.idx + '镜 BACK_TALK（不拦截，出片前预检会退回）：' + bt.join('；'), { shot: shot.id });
  }
  // 分镜写在画外的人，提示词把他摆进了画里（12-13 7-19：程晓棠、邵廷岳「在画外两侧」，提示词写成三人同框，成片开头邵廷岳独占）：退一次让写手改
  if (chk.ok && !session.offAsked.has(ctx.jobId + shot.id)) {
    const bad = offscreenPlacedInFrame([shot.visual, shot.sub_shots].join('\n'), chk.text, references, (shot.character_ids || []).map((id) => (Assets.get(id) || {}).name || '').filter(Boolean));
    if (bad.length) {
      session.offAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：分镜写' + bad.map((b) => b.zh).join('、') + '在画外，提示词却把他摆在画里（' + bad.map((b) => b.en).join('、') + '）。照分镜写成画外：`<Name> stands off screen-left, never in frame`，台词按画外音写；画里只留分镜写在画里的人。改完再存。');
    }
  }
  const shotPlate = plateOfShot(ctx.projectId, shot);
  // 背景人只写泛称或「none of them wears …」（12-13 19-24）：退一次让写手逐人写正面衣着。
  // 已绑机位底图（shotPlate）的镜由底图直接锚定后排人物，豁免旧路人/整群定色门禁，改为拦截私造底图以外路人（Batch 3）。
  if (chk.ok && !shotPlate && !session.crowdAsked.has(ctx.jobId + shot.id)) {
    const cw = unlockedCrowdSentences(chk.text);
    if (cw.length) {
      session.crowdAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：背景里没名字的人只写了泛称或「不穿什么」：' + cw.map((x) => '「' + x.slice(0, 100) + '」').join(' ') + '。否定句会把被点名的衣服（主角的）招进画面。改成正面逐人写 3–5 个：位置＋衣服款式＋颜色（`a middle-aged man in a pale yellow polo shirt at the next table`），颜色款式都和本场有名字的人不同；主要人物同桌的其他座位也要写：坐的是谁、穿什么，或写 `the other chairs at this table are empty`。改完再存。');
    }
  }
  // FX-009 整群定色：群演比逐人写了的多，要一句整群色系，且避开有名人物的上衣颜色（12-13 第22章撞衫）：退一次（底图镜豁免）
  // 整群色系撞上有名人物上衣颜色（clash）每次都退（总导 12-13：验收侧撞衫降成提醒，防撞衫靠这里硬拦；空跑 905 条现役提示词 0 条命中）；只是没写全群色系的仍退一次
  if (chk.ok && !shotPlate) {
    const pp0 = crowdPaletteProblems(chk.text);
    const pp = pp0.some((x) => x.kind === 'clash') ? pp0.filter((x) => x.kind === 'clash') : (session.paletteAsked.has(ctx.jobId + shot.id) ? [] : pp0);
    if (pp.length) {
      session.paletteAsked.add(ctx.jobId + shot.id);
      const named = namedMainColours(chk.text).map((x) => x.name + ' ' + x.colour).join('、');
      throw new Error('先没存（分镜 ' + shot.idx + '）：' + (pp[0].kind === 'clash' ? '整群色系里有有名人物的上衣颜色（' + pp[0].colours.join('、') + '）：「' + pp[0].text + '」' : '背景群演只给几个人写了衣着，其余没定色：「' + pp[0].text + '」') + '。照 FX-009 整群定色，加一句 `All the other guests wear <三到五种颜色>: …`，颜色避开有名人物的上衣（' + (named || '本镜有名人物') + '），只写正面颜色，不写 none of them wears。');
    }
  }
  // Batch 3：已绑机位底图的镜，禁止私造底图以外的新路人或 FX-009 整群衣着清单（会破坏底图背景一致性）
  if (chk.ok && shotPlate && !session.plateCrowdAsked.has(ctx.jobId + shot.id)) {
    const pc = plateInventedCrowd(chk.text, shotPlate);
    if (pc.length) {
      session.plateCrowdAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：本镜已绑定机位底图「' + shotPlate.name + '」，提示词却私造了底图以外的路人/整群衣着清单：' + pc.map((x) => '「' + String(x).slice(0, 100) + '」').join(' ') + '。删掉这些新增路人衣着和 `All the other colleagues wear ...`，只保留底图既有后排人物（' + (shotPlate.background || '按底图') + '）并写 1 句低幅自然微动即可。改完再存。');
    }
  }
  // Batch 3：FX-027 克制/苦笑/笑意泄掉表情禁止写未否定的 smile/grin/beam（防止 H3 演成灿烂大笑）：退一次
  if (chk.ok && !session.smileAsked.has(ctx.jobId + shot.id)) {
    const sm = awkwardSmileInPrompt([shot.visual, shot.sub_shots].join('\n'), chk.text);
    if (sm.length) {
      session.smileAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：分镜要求克制/苦笑/笑容泄掉，提示词却写了未否定的 `' + sm.join(' / ') + '`（视频模型容易演成欢快大笑，见 FX-027）。改成克制神态描写（如 `lip corners pull tightly for a brief half-second then drop flat, eyes tense and downcast, mouth closed without smiling`）。改完再存。');
    }
  }
  // 2026-12-30 反“粉红大象”、资产属性防漂移、多物特写道具误绑、H3 口型节拍物理律（各退一次提醒改掉）
  if (chk.ok && !session.pinkAsked.has(ctx.jobId + shot.id)) {
    const pk = pinkElephantRisks(chk.text);
    if (pk.length) {
      session.pinkAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：' + pk.join('；') + '。改完再存。');
    }
  }
  if (chk.ok && !session.attrDriftAsked.has(ctx.jobId + shot.id)) {
    const ad = charAttrDriftInPrompt(chk.text, shot, Assets.list(ctx.projectId), references);
    if (ad.length) {
      session.attrDriftAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：' + ad.join('；') + '。请严格对齐参考图既定的年龄/发型/帽子属性，改完再存。');
    }
  }
  if (chk.ok && !session.multiPropAsked.has(ctx.jobId + shot.id)) {
    const mp = multiViewPropOnSingleShot([shot.visual, shot.sub_shots].join('\n'), (shot.prop_ids || []).map((id) => Assets.get(id)).filter(Boolean));
    if (mp.length) {
      session.multiPropAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：' + mp.join('；') + '。确认无误再存。');
    }
  }
  if (chk.ok && !session.lipSyncAsked.has(ctx.jobId + shot.id)) {
    let namesForCut = null;
    try { namesForCut = loadNamesEn(ctx.projectId); } catch { namesForCut = null; }
    const ls = [
      ...h3LipSyncTimingRisks(chk.text, { duration: shot.duration, dialogue: shot.dialogue }),
      ...speakerCutLipSwapRisks(chk.text, { dialogue: shot.dialogue, duration: shot.duration, namesEn: namesForCut }),
    ];
    if (ls.length) {
      session.lipSyncAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：' + ls.join('；') + '。改完再存。');
    }
  }
  // FX-010：人「藏在深色车窗后看不见」，模型照样在窗里画人（12-13 22-14）：退一次
  if (chk.ok && !session.glassAsked.has(ctx.jobId + shot.id)) {
    const gg = hiddenBehindGlass(chk.text);
    if (gg.length) {
      session.glassAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：「' + gg[0] + '」——机位看得见那扇窗，模型会在窗里画人，没写衣着就借画里别人的。照 FX-010：要么写他穿什么并进人数，要么换机位让那扇窗不在画里，要么写那个位子空着；再存一次。');
    }
  }
  // F5V-002 第 2 条：有背景人群时人数句只管前景（12-13 22-10 大堂被清空）：退一次
  if (chk.ok && !session.headAsked.has(ctx.jobId + shot.id)) {
    const hh = headcountEmptiesCrowd(chk.text);
    if (hh.length) {
      session.headAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：前面写了背景人群，这句人数句却没说只数前景：「' + hh[0] + '」，模型会把背景清空。照 F5V-002 第 2 条改成 `Exactly <N> named people are in the foreground`，同一段接着写背景人群还在原处；再存一次。');
    }
  }
  // Batch 4：FX-033 带硬尺寸锁的关键道具（如金砖/金条或设定含明确厘米/厚度），提示词完全没写尺寸/手掌相对比例时退一次
  if (chk.ok && !session.propScaleAsked.has(ctx.jobId + shot.id)) {
    const propLocks = (shot.prop_ids || []).map((id) => Assets.get(id)).filter(Boolean).map(extractPropScaleLock).filter(Boolean);
    const missScale = propScaleMissing(chk.text, propLocks);
    if (missScale.length) {
      session.propScaleAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：本镜绑定了带物理尺度硬锁的关键道具「' + missScale.join('、') + '」，但提示词里未写尺寸/手掌相对比例词（FX-033）。请在 subject_definitions 和动作句里按成人手掌/手指相对比例写死其长宽厚与颜色材质（如 `about 11.6 cm long, 5.3 cm wide, 0.9 cm thick, fitting lengthwise across his palm, heavy solid gold bar`），防跨镜忽大忽小。改完再存。');
    }
  }
  // Rule 25C（FX-004 #3）：同场台面陈设连续性防漏检（盘子/碗筷/杯具/文件蒸发提醒）：退一次
  if (chk.ok && !session.surfacePropsAsked.has(ctx.jobId + shot.id)) {
    const surfRisks = (() => {
      try {
        const narrative = Shots.listInNarrativeOrder(ctx.projectId);
        const anchor = surfacePropsAnchorOf(shot, narrative, (id) => Assets.get(id));
        return anchor ? surfacePropsContinuityRisks(chk.text, anchor) : [];
      } catch { return []; }
    })();
    if (surfRisks.length) {
      session.surfacePropsAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：' + surfRisks[0] + '。再存一次。');
    }
  }
  // FX-024 / FX-035 / F5V-002：同场前 1–3 镜画里且未离场的有名人物，这一镜一句没提（防中景/全景主角蒸发或被陌生人顶替）：退一次
  if (chk.ok && !session.vanishAsked.has(ctx.jobId + shot.id)) {
    try {
      const narrative = Shots.listInNarrativeOrder(ctx.projectId);
      const prev = prevSameScene(narrative, shot);
      // 分镜景别优先（总导 12-16）：站位表算出在本机位取景外的人不要求出现，也不写（FX-001）；站位表里没有的照旧要交代
      const gonePrev = prev ? vanishedFromPrev(prev.video_prompt, chk.text).filter((en) => !outOfFraming(shot, zhOfPrevRef(prev, en))) : [];
      const goneRecent = vanishedFromRecentScene(narrative, shot, chk.text);
      const merged = [...new Set([...gonePrev, ...goneRecent.map((x) => x.en)])];
      if (merged.length) {
        session.vanishAsked.add(ctx.jobId + shot.id);
        const fromIdx = (goneRecent[0] && goneRecent[0].fromIdx) || (prev && prev.idx) || '?';
        throw Object.assign(new Error('先没存（分镜 ' + shot.idx + '）：同场前镜（第 ' + fromIdx + ' 镜）画里未离场的 ' + merged.join('、') + '，这一镜一句没提，看着像凭空消失（或被陌生人顶替）。照 FX-024 / FX-035 逐人写他现在在哪：中景/全景看得见原位置就把他留在原座并计入前景人数，绝不用陌生路人顶替；单人近景/特写看不到他原来位置才写在机位后方或画外；确实已离开就在分镜里写明离场。'), { vanish: true });
      }
    } catch (e) { if (e && e.vanish) throw e; }
  }
  // 脸红、眼眶红只写在分镜写了的那一段，不写 throughout、不写进开场帧（12-13 19-26～29：分镜没写，提示词写「cheeks flushed red throughout」，和 25 接不上）
  if (chk.ok && !session.flushAsked.has(ctx.jobId + shot.id)) {
    const fl = flushProblems([shot.visual, shot.sub_shots].join('\n'), chk.text);
    if (fl.length) {
      session.flushAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：脸红 / 眼眶红写法不对：' + fl.map((x) => '「' + x.slice(0, 90) + '」').join(' ') + '。分镜没写脸红的就不写；写了的只放进分镜写的那一段，写成一时的变化（`a faint flush rises in her cheeks at 7s`），不写 throughout，不写进开场帧。改完再存。');
    }
  }
  // 分镜里在画里开口的人，提示词的「Exactly N named people」名单却没有他（12-13 22-13：方芸坐进车里说话，名单只有江澈，车里出来一个陌生老头）
  if (chk.ok && !session.castAsked.has(ctx.jobId + shot.id)) {
    const miss = speakerMissingFromCast([shot.visual, shot.sub_shots].join('\n'), shot.dialogue, chk.text, references, (shot.character_ids || []).map((id) => (Assets.get(id) || {}).name || '').filter(Boolean));
    if (miss.length) {
      session.castAsked.add(ctx.jobId + shot.id);
      throw new Error('先没存（分镜 ' + shot.idx + '）：分镜里' + miss.map((m) => m.zh).join('、') + '在画里说话，提示词的人物名单（Exactly … named …）却没有' + miss.map((m) => m.en).join('、') + '。把他写进名单和对应时间段：在哪、什么姿势、开口时嘴看得见。确实只出声不出人的，分镜里写了画外 / OS 才行。改完再存。');
    }
  }
  if (!chk.ok) {
    session.rejected++;
    throw new Error('保存被拒（分镜 ' + shot.idx + '）：' + chk.errors.join('；'));
  }
  // 写入前再读一次，防并发：别的任务刚好写上了就不覆盖
  const fresh = Shots.get(shot.id);
  if (!needsOf(ctx)(fresh)) throw new Error('保存被拒：分镜 ' + shot.idx + ' 刚被其他任务写上了提示词或改了状态，不覆盖');
  if (rewriteMode) {
    // 先存档旧提示词；存档写不进就不覆盖
    const okArc = appendProjectJsonl(projectDir(ctx.projectId), PROMPT_HISTORY_FILE, { ts: Date.now(), job_id: ctx.jobId || '', shot_id: shot.id, chapter: shot.chapter, idx: shot.idx, action: 'rewrite', status: fresh.status || '', video_path: fresh.video_path || '', video_prompt: String(fresh.video_prompt || ''), ...(requirementOfJob(ctx.jobId, shot.id) ? { requirement: requirementOfJob(ctx.jobId, shot.id) } : {}) });
    if (!okArc) throw new Error('保存被拒：旧提示词存档失败（' + PROMPT_HISTORY_FILE + '），不覆盖');
  }
  if (String(shot.plan_stale || '')) Shots.setPlanFields(shot.id, { plan_stale: '' });
  withWriteContext('agent:save_shot_video_prompt', () => Shots.update(shot.id, { video_prompt: chk.text, error: '' }), { job_id: ctx.jobId || '', skill: H3_SKILL, rules_version: (rb && rb.idx.version) || '' });
  session.saved++;
  if (rb && ackIds) appendProjectJsonl(projectDir(ctx.projectId), 'rule_usage.jsonl', { ts: Date.now(), job_id: ctx.jobId || '', tool: 'save_ack', skill: H3_SKILL, version: rb.idx.version || '', sections: ackIds, shot_id: shot.id });
  if (ctx.report) ctx.report({ phase: '分镜提示词', detail: '已写分镜 ' + shot.idx + ' 的视频提示词' });
  const title = chapterTitleOf(ctx);
  const needsAfter = needsOf(ctx);
  const remaining = Shots.list(ctx.projectId).filter((s) => s.chapter === title && needsAfter(s)).length;
  // 背景人要逐人写具体衣着（F-001 第 6 条）：只有泛称或否定句时，模型会让背景人穿成主要人物的样子。只提醒，不拦（已绑机位底图镜豁免）
  const crowdWarn = shotPlate ? [] : unlockedCrowdSentences(chk.text);
  // 比喻被当特效（总导 12-04：剧本「眼睛一点点亮起来」被写成瞳孔泛青光）：眼睛＋发光类词、本镜又没标特效，只提醒
  const glowWarn = figurativeGlowSentences(chk.text, (shot.visual || '') + ' ' + (shot.sub_shots || ''));
  if (glowWarn.length) logger.warn('prompt-write: 第' + shot.idx + '镜把比喻写成了发光：' + glowWarn.map((x) => x.slice(0, 80)).join(' | '), { shot: shot.id });
  if (crowdWarn.length) logger.warn('prompt-write: 第' + shot.idx + '镜背景人没写清具体衣着：' + crowdWarn.map((x) => x.slice(0, 80)).join(' | '), { shot: shot.id });
  const frameWarn = frameMissing(chk.text);
  const linkWarn = prevShotRefs(chk.text, { isHead: (linkOf(shot) || {}).state === 'head' });
  const craftWarn = promptCraftWarnings(chk.text, { duration: shot.duration, dialogue: shot.dialogue, storyboard: [shot.visual, shot.sub_shots].join('\n') });
  try {
    const prevAdj = leadInPrevOf(shot, Shots.listInNarrativeOrder(ctx.projectId));
    for (const d of checkAdjacentDialogueDuplicates(prevAdj, shot)) craftWarn.push(d.msg);
  } catch { /* 不挡存盘 */ }
  if (craftWarn.length) logger.warn('save_shot_video_prompt: ' + craftWarn.join('；'), { shotId: shot.id });
  if (edit && (edit.lost.length || edit.changed.length)) logger[edit.lost.length ? 'warn' : 'info']('prompt-write: 第' + shot.idx + '镜返修，旧稿 ' + edit.total + ' 句改了 ' + edit.changed.length + ' 句' + (edit.lost.length ? '，少了 ' + edit.lost.join('、') : ''), { shot: shot.id });
  return JSON.stringify({ saved: true, shot_id: shot.id, idx: shot.idx, refs: references.length, chars: chk.text.length, remaining, ...(edit ? { edit: { old_sentences: edit.total, changed: edit.changed.length, lost: edit.lost } } : {}), ...(craftWarn.length ? { warn_craft: craftWarn.join('；') + '。改好后重存' } : {}), ...(linkWarn.length ? { warn_link: '本镜不接上一镜尾帧（' + ((linkOf(shot) || {}).reason || '未标衔接') + '），开头画面没有上一镜可接：删掉「' + linkWarn.join('」「') + '」这类话，开头自己写清机位、在场的人、各自状态，然后重存' } : {}), ...(frameWarn.length ? { warn_frames: '这一段没写到' + frameWarn.join('、') + '（每个人在画面哪边、什么姿势）：补上后重存，不补也已存（只提示）' } : {}), ...(glowWarn.length ? { warn_glow: '这些句子把眼睛写成发光/闪光（原文多半是比喻「眼睛发亮」），本镜没标特效：改成具体表演（瞳孔放大、眉毛上扬、身体前倾），删掉 light/glow/shine/gleam：' + glowWarn.map((x) => x.slice(0, 120)).join(' | ') } : {}), ...(crowdWarn.length ? { warn: '这些句子里背景人的衣着只有泛称或否定句，模型容易让背景人穿成主要人物的样子（F-001 第 6 条）：逐人写 3–5 种具体衣着，颜色款式避开本场主要人物：' + crowdWarn.map((x) => '「' + x.slice(0, 100) + '」').join('') + '。改好后可以重存。' } : {}) });
}

// 服装规则会话：分镜 visual 指定镜重写的保存。只写 visual；名单内、未在生成/排队/作废、本任务未写过；旧 visual 先存档。
// 续轮15（主会话 seq344）：可写字段扩成 visual、sub_shots、camera 三个；其余分镜字段锁定——
// 台词、旁白、人物、场景、道具、服装绑定、年龄变体、音色、时长。提交时记下锁定字段的 md5（checkpoint.lockedFieldsMd5），
// 存盘前、写入后各核一次，变了就拒存/报错；参数里带了锁定字段也拒存。
export const VISUAL_MAX_CHARS = 8000;
export const VISUAL_WRITABLE_FIELDS = ['visual', 'sub_shots', 'camera'];
export const VISUAL_LOCKED_FIELDS = ['dialogue', 'narration', 'character_ids', 'scene_name', 'scene_ids', 'prop_ids', 'costume_ids', 'age_ids', 'audio_ids', 'duration'];
const LOCKED_ARG_NAMES = ['dialogue', 'narration', 'characters', 'character_ids', 'scene_name', 'scenes', 'scene_ids', 'props', 'prop_ids', 'costumes', 'costume_ids', 'ages', 'age_ids', 'audios', 'audio_ids', 'duration', 'video_prompt'];
/** 锁定字段的 md5（数组字段排序后比较，空值统一成 ''）。 */
export function lockedFieldsMd5(shot) {
  const norm = {};
  for (const f of VISUAL_LOCKED_FIELDS) {
    const v = shot ? shot[f] : undefined;
    if (Array.isArray(v)) norm[f] = [...v].map(String).sort();
    else if (f === 'duration') norm[f] = v == null || v === '' ? '' : Number(v);
    else norm[f] = v == null ? '' : String(v);
  }
  return createHash('md5').update(JSON.stringify(norm), 'utf8').digest('hex').toUpperCase();
}
function lockedMd5OfJob(jobId, shotId) {
  try {
    const j = Jobs.get(jobId);
    const m = j && j.checkpoint && j.checkpoint.lockedFieldsMd5;
    return m && typeof m === 'object' ? String(m[String(shotId)] || '') : '';
  } catch { return ''; }
}
async function hSaveVisual(ctx, args) {
  if (targetOfJob(ctx.jobId) !== 'visual') {
    session.rejected++;
    throw new Error('保存被拒：save_shot_visual 只在「分镜 visual 指定镜重写」任务里可用');
  }
  if (!session.adaptLoaded) {
    session.rejected++;
    throw new Error('保存被拒：请先调用 skill(name="' + ADAPT_SKILL + '") 读改编规则书（分镜规则），再改 visual');
  }
  const shot = shotOfChapter(ctx, args.shot_id);
  if (!needsOf(ctx)(shot)) {
    session.rejected++;
    throw new Error('保存被拒：分镜 ' + shot.idx + ' 不在本任务的重写名单里、正在生成/排队/已作废，或本任务已改过');
  }
  // 续轮15：参数里带了锁定字段（台词、人物、场景、服装、时长等）→ 拒存
  const lockedArgs = LOCKED_ARG_NAMES.filter((k) => args[k] !== undefined);
  if (lockedArgs.length) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：本工具只写 visual、sub_shots、camera，不准写 ' + lockedArgs.join('、')); }
  const patch = {};
  for (const f of VISUAL_WRITABLE_FIELDS) {
    if (args[f] === undefined || args[f] === null) continue;
    const v = String(args[f]).trim();
    if (!v) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：' + f + ' 为空（不改的字段不要传）'); }
    if (v.length > VISUAL_MAX_CHARS) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：' + f + ' 超过 ' + VISUAL_MAX_CHARS + ' 字'); }
    patch[f] = v;
  }
  if (!Object.keys(patch).length) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：visual、sub_shots、camera 至少要传一个'); }
  // S-030 全屏插入镜转人物镜：画面不许再写成「插入：」；消息原文可加念白行
  const converting = isConvertPending(shot);
  // 转过镜、念白念不完（S-030 念白要排得下）：重给 voice_lines（替换原念白行），画面和 sub_shots 排到念完的时长
  const overrun = !converting && isVoiceOverrun(shot);
  const srcVisual = converting ? String(shot.visual || '') : overrun ? String((originVisuals(ctx.projectId).get(String(shot.id)) || {}).visual || '') : '';
  if (converting && patch.visual && /^\s*插入[：:]/.test(patch.visual)) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：这一镜要从全屏插入镜改成人物镜（S-030），画面不能再以「插入：」开头，写成人物拿着手机或道具的实拍镜'); }
  if (converting && patch.visual) {
    const v = String(patch.visual);
    const bound = Assets.list(ctx.projectId).filter((a) => a.category === 'character' && (shot.character_ids || []).includes(a.id) && !isNonPersonName(a.name));
    const err = convertVisualError(v, bound.map((a) => String(a.name || '').split('·')[0].trim()).filter(Boolean), patch.sub_shots !== undefined ? patch.sub_shots : shot.sub_shots);
    if (err) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：' + err + '（S-030）'); }
  }
  if (converting && !patch.visual) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：全屏插入镜转人物镜（S-030）要重写 visual'); }
  let voiceLines = [];
  if (args.voice_lines !== undefined && args.voice_lines !== null && String(args.voice_lines).trim()) {
    if (!converting && !overrun) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：voice_lines 只给全屏插入镜转人物镜用'); }
    const chars = Assets.list(ctx.projectId).filter((a) => a.category === 'character' && a.status !== 'archived').map((a) => a.name);
    const kind = classifyInsert(srcVisual);
    const vl = checkVoiceLines(args.voice_lines, insertQuotes(srcVisual), chars, { numberOk: kind !== 'message' && kind !== 'call' });
    if (vl.error) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：' + vl.error + '（S-030）'); }
    voiceLines = vl.lines;
    const mv = moneyVoiceError(kind, voiceLines);
    if (mv) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：' + mv + '（S-030 第 4 条）'); }
  }
  if (overrun && !voiceLines.length) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：这一镜念白 ' + voiceNeedSec(shot.dialogue) + ' 秒才念得完，本镜只有 ' + shot.duration + ' 秒。重给 voice_lines（会替换原来的念白行）：系统面板只念推进剧情的一两行，其余面板字后期叠加；sub_shots 排到念完为止（S-030）'); }
  // 系统面板的字由后期叠加（D-001），念白只挑推进剧情的行，不要求逐行念（12-14 29-33：3 秒念 6 行）
  if ((converting || overrun) && classifyInsert(srcVisual) !== 'panel') {
    const chars0 = Assets.list(ctx.projectId).filter((a) => a.category === 'character' && a.status !== 'archived').map((a) => a.name);
    const need = requiredQuotes(srcVisual, classifyInsert(srcVisual), chars0);
    const miss = missingQuotes(need, voiceLines);
    if (miss.length) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：原插入镜「」里的原文没保住：' + miss.map((q) => '「' + q + '」').join('') + '。用 voice_lines 一字不差念出来：别人发来的写「发信人（短信）：原文」，自己打字发出去的写「打字的人（打字）：原文」（边打边低声念），纸面、屏幕字写「人物（念）：原文」，带数字的用念数字那一句（S-030）'); }
  }
  // 念白排得下（S-030，总导 12-14 分两档）：念完要的秒数（4.5 字/秒＋1）超过本镜时长就自动放长，念字镜最长 8 秒，sub_shots 最后一段跟着拉到新时长；
  // 放到 8 秒还超过 5.5 字/秒（排不下）才退回：只念关键行（数字、结论），其余后期上屏，或拆两镜
  const baseDialogue = (d) => (overrun ? String(d || '').split(/\r?\n/).filter((l) => !VOICE_LINE_RE.test(l.trim())).join('\n') : String(d || '')).trim();
  const nextDialogue = (d) => [baseDialogue(d), ...voiceLines].filter(Boolean).join('\n');
  let durNow = Number(shot.duration) || 0;
  if (voiceLines.length) {
    const fit = voiceFit(nextDialogue(shot.dialogue), durNow);
    if (fit.reject) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：念白 ' + fit.chars + ' 字，念字镜最长 ' + VOICE_MAX_SEC + ' 秒也排不下。只念关键的一两行（数字、结论），系统面板、纸面其余的字后期上屏；消息原文要全念就交分镜拆成两镜（S-030）'); }
    if (fit.sec > durNow) {
      const ss = patch.sub_shots !== undefined ? patch.sub_shots : shot.sub_shots;
      const st = stretchSubShots(ss, fit.sec);
      if (st == null) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：念白要 ' + fit.sec + ' 秒才念得完，本镜会拉长到 ' + fit.sec + ' 秒；sub_shots 写成「起-止s：…」逐段排到 ' + fit.sec + ' 秒（S-030）'); }
      patch.sub_shots = st;
      durNow = fit.sec;
    }
  }
  if (patch.sub_shots) {
    const terr = validateSubShots(durNow, patch.sub_shots);
    if (terr) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：' + terr + '。时长锁定不能改，请把 sub_shots 每段起止秒数排进 0–' + durNow + ' 秒'); }
  }
  const fresh = Shots.get(shot.id);
  if (!needsOf(ctx)(fresh)) throw new Error('保存被拒：分镜 ' + shot.idx + ' 状态刚变了（生成/排队/作废），不覆盖');
  // 续轮15：锁定字段 md5 硬检（与提交时记下的一致才写）
  const want = lockedMd5OfJob(ctx.jobId, shot.id);
  const before = lockedFieldsMd5(fresh);
  if (!want) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：任务里没有锁定字段 md5 记录，不写'); }
  if (want !== before) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：锁定字段（台词/人物/场景/服装/时长等）自提交后已变（' + want + ' → ' + before + '），不覆盖'); }
  { const ow = (patch.visual || patch.sub_shots) ? outerwearOffInStoryboard([patch.visual || fresh.visual, patch.sub_shots || fresh.sub_shots].map((x) => (typeof x === 'string' ? x : JSON.stringify(x || ''))).join('\n'), (fresh.costume_ids || []).map((id) => Assets.get(id)).filter(Boolean)) : [];
    if (ow.length) { session.rejected++; throw Object.assign(new Error('保存被拒（分镜 ' + shot.idx + '）：' + OUTERWEAR_MSG + ow.slice(0, 2).map((x) => '「' + x + '」').join('')), { code: 'SAVE_LINT' }); } }
  { const d = patch.visual ? visualDualSource(patch.visual) : []; if (d.length) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：画面把一句台词写成两处听到：「' + d[0] + '」。一句台词只从一处出一遍：电话那头的人走近了，就只写电话里这一遍（或挂了电话当面说），不写「同一句也从走廊传来」'); } }
  // S-029：拆镜、改写分镜只重排机位和时间，不往画里加原分镜没绑的有名人物、手持道具（对照的是最早的原稿，见 s029Check）
  let ownerlessBind = false;
  {
    const c = s029Check(ctx.projectId, fresh, [patch.visual || fresh.visual, patch.sub_shots || fresh.sub_shots].join('\n'), { voiceLines, converting });
    const { chars, sceneIds, ownerless } = c; ownerlessBind = !!ownerless; const added = c.people; const np = c.props; const closedProps = c.closedProps;
    if (ownerless && !added.length) {
      // 原镜没绑人：新稿要写到一个本场在场的人（拿手机、看屏幕的那个），系统按画面补绑
      const named = chars.filter((a) => sceneIds.includes(a.id) && !isNonPersonName(a.name) && mentionsName(String(patch.visual || ''), String(a.name || '').split('·')[0].trim()));
      if (!named.length) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：这一镜原来没绑人，新稿要写明是本场哪个人拿着手机或道具、在哪（读本场剧本和原著定），写他的名字（S-030）'); }
    }
    if (added.length) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：新稿写进了原分镜没有的人：' + added.join('、') + '。照 S-029：拆镜、改写分镜只重排机位和时间，不加人；要背景人气，用本场已有的群演泛写（「工位上几个同事低头敲键盘」），不写有名角色名（NEW_PEOPLE_IN_SPLIT）'); }
    if (np.length) { session.rejected++; throw new Error('保存被拒（分镜 ' + shot.idx + '）：新稿写进了原镜和本场都没有的手持道具：' + np.map((x) => '「' + x.name + '」' + (x.existing.length ? '（本场已有' + x.existing.filter((n) => !closedProps.includes(n)).map((n) => '「' + n + '」').join('') + '，改用它，写清在谁手里或放在哪）' : '')).join('、') + '。照 S-029：拆镜、改写、转镜加的反应镜，人和手持道具都用本场现成的；本场没有就别写拿着什么'); }
  }
  const req = requirementOfJob(ctx.jobId, shot.id);
  const old = {}; for (const f of VISUAL_WRITABLE_FIELDS) old[f] = String(fresh[f] || '');
  const okArc = appendProjectJsonl(projectDir(ctx.projectId), PROMPT_HISTORY_FILE, { ts: Date.now(), job_id: ctx.jobId || '', shot_id: shot.id, chapter: shot.chapter, idx: shot.idx, action: 'rewrite_visual', status: fresh.status || '', visual: old.visual, sub_shots: old.sub_shots, camera: old.camera, fields: Object.keys(patch), new_values: patch, ...(patch.visual ? { new_visual: patch.visual } : {}), locked_md5: before, ...(req ? { requirement: req } : {}) });
  if (!okArc) throw new Error('保存被拒：旧 visual/sub_shots/camera 存档失败（' + PROMPT_HISTORY_FILE + '），不覆盖');
  if (voiceLines.length) patch.dialogue = nextDialogue(fresh.dialogue);
  if (durNow > (Number(fresh.duration) || 0)) patch.duration = durNow;
  withWriteContext('agent:save_shot_visual', () => Shots.update(shot.id, patch), { job_id: ctx.jobId || '', skill: ADAPT_SKILL, rules_version: (loadRuleIndex(ADAPT_SKILL) || {}).version || '' });
  // 画面改成「插入：<屏幕字>。」的就是屏幕字插入镜（12-12 第10章镜3：屏幕特写没标插入镜，H3 照着第3章 398 元的母版画）：标 ui_insert，出片时本机合成母版
  if (screenInsertOn() && patch.visual && /^\s*插入：/.test(patch.visual) && fresh.mode !== 'ui_insert') { Shots.update(shot.id, { mode: 'ui_insert', video_prompt: '' }); appendProjectJsonl(projectDir(ctx.projectId), PROMPT_HISTORY_FILE, { ts: Date.now(), job_id: ctx.jobId || '', shot_id: shot.id, action: 'mode_ui_insert', from: fresh.mode || '' }); }
  const after = lockedFieldsMd5(Shots.get(shot.id));
  const expectAfter = voiceLines.length ? lockedFieldsMd5({ ...fresh, dialogue: patch.dialogue }) : before;
  if (after !== expectAfter) {
    logger.warn('save_shot_visual: 写入后锁定字段 md5 变了', { shotId: shot.id, before, after });
    appendProjectJsonl(projectDir(ctx.projectId), PROMPT_HISTORY_FILE, { ts: Date.now(), job_id: ctx.jobId || '', shot_id: shot.id, action: 'rewrite_visual_locked_changed', before, after });
    throw new Error('保存后核对失败（分镜 ' + shot.idx + '）：锁定字段 md5 变了（' + before + ' → ' + after + '），旧值在 ' + PROMPT_HISTORY_FILE);
  }
  // 原镜没绑人（全屏插入镜转人物镜）：按新画面写到的人补绑人物、服装、年龄（12-14 4-30：价目牌插入转人物镜后画面写了江澈却没绑，模型照文字画了个圆脸替身）
  if (ownerlessBind) {
    try {
      const allA = Assets.list(ctx.projectId); const byId = new Map(allA.map((a) => [a.id, a]));
      const charsAll = allA.filter((a) => a.category === 'character' && a.status !== 'archived');
      const nowShot = Shots.get(shot.id);
      const own = ownerBinding(nowShot, null, charsAll, Shots.list(ctx.projectId).filter((x) => x.chapter === nowShot.chapter && x.status !== 'obsolete'), byId);
      if (own) {
        const u = (a, b) => [...new Set([...(a || []), ...(b || [])])];
        withWriteContext('agent:save_shot_visual:bind_owner', () => Shots.update(shot.id, { character_ids: u(nowShot.character_ids, own.character_ids), costume_ids: u(nowShot.costume_ids, own.costume_ids), age_ids: u(nowShot.age_ids, own.age_ids) }), { job_id: ctx.jobId || '' });
        logger.info('save_shot_visual: 原镜没绑人，按新画面补绑 ' + own.character_ids.map((id) => (byId.get(id) || {}).name || id).join('、'), { shot: shot.id });
      } else logger.warn('save_shot_visual: 原镜没绑人，新画面写到的人找不到出过图的定妆，没补绑', { shot: shot.id });
    } catch (e) { logger.warn('save_shot_visual: 补绑失败：' + e.message, { shot: shot.id }); }
  }
  session.saved++;
  if (ctx.report) ctx.report({ phase: '分镜 visual 重写', detail: '已改分镜 ' + shot.idx + ' 的 ' + Object.keys(patch).join('、') });
  const title = chapterTitleOf(ctx);
  const needsAfter = needsOf(ctx);
  const remaining = Shots.list(ctx.projectId).filter((s) => s.chapter === title && needsAfter(s)).length;
  const ov = osVisualContradictionRisks(fresh.dialogue, patch.visual || fresh.visual);
  const warnings = ov.length ? ['OS/心声镜 visual 含开口自语描写（' + ov.join('、') + '），应改为闭唇反应（Rule 20B / C-001）'] : [];
  return JSON.stringify({ saved: true, shot_id: shot.id, idx: shot.idx, fields: Object.keys(patch), field: Object.keys(patch).join(','), chars: patch.visual ? patch.visual.length : 0, locked_md5: before, remaining, ...(warnings.length ? { warnings } : {}) });
}

const HANDLERS = { plan_scene: hPlanScene, list_prompt_todo: hListTodo, get_shot_prompt_brief: hBrief, save_shot_video_prompt: hSave, save_shot_visual: hSaveVisual };

async function hPlanScene(ctx, args) {
  if (!ctx.planMode) throw new Error('本任务不是按场重做提示词，不能 plan_scene（只补写缺的提示词时用 list_prompt_todo）');
  if (!session.skillLoaded) throw new Error('先 skill(name="' + H3_SKILL + '") 读提示词规则，再规划');
  const chapter = chapterTitleOf(ctx);
  const sceneNo = Math.trunc(Number(args.scene_no));
  if (!Number.isFinite(sceneNo) || sceneNo < 1) throw new Error('scene_no 要是剧本场号（≥1 的整数）');
  const segment = { no: sceneNo, scene_name: String(args.scene_name || ''), scene: String(args.scene || ''), ...(args.link_state ? { link_state: args.link_state } : {}), moments: Array.isArray(args.moments) ? args.moments : [] };
  const { idxBase } = beginScene(ctx.projectId, ctx.jobId, chapter, sceneNo);
  const text = await writeSceneSegments(ctx, { chapter, segment, idxBase });
  const mine = Shots.list(ctx.projectId).filter((s) => s.chapter === chapter && Number(s.segment_no) === sceneNo && Number(s.idx) > idxBase && Number(s.idx) < PLAN_SHIFT).sort((a, b) => a.idx - b.idx);
  endScene(ctx.projectId, ctx.jobId, sceneNo, mine.map((s) => s.id));
  const linkOfS = (s) => { try { return (JSON.parse(s.cut_in || '{}') || {}).state || ''; } catch { return ''; } };
  return JSON.stringify({ scene_no: sceneNo, segments: mine.map((s) => ({ shot_id: s.id, idx: s.idx, duration: s.duration, link: linkOfS(s), insert: s.mode === 'ui_insert', summary: String(s.visual || '').slice(0, 80) })), note: text, next: '屏幕字插入镜（insert:true）不用写提示词；其余逐段 get_shot_prompt_brief → 照规则写 → save_shot_video_prompt，写完这一场再规划下一场' });
}

export async function runPromptWriteExtraTool(ctx, name, args) {
  const h = HANDLERS[name];
  if (!h) throw new Error('未知工具：' + name);
  try {
    return await h(ctx, args || {});
  } catch (e) {
    logger.warn('prompt-write mcp: ' + name + ' 失败', { error: e && e.message });
    throw e;
  }
}

/** 外部 Agent 的完整任务提示词（系统要求 + 任务）。 */
export function buildPromptWriteAgentPrompt({ project, chapter, missing, jobId, planMode }) {
  const title = String(chapter || '');
  if (planMode) return buildPlanAgentPrompt({ project, title, scenes: missing });
  if (jobId && targetOfJob(jobId) === 'visual') return buildVisualRewriteAgentPrompt({ project, title, missing });
  if (loadRuleIndex(H3_SKILL)) return buildRuleBookAgentPrompt({ project, title, missing });
  return [
    '【IC「提示词撰写」任务】你只做一件事：给项目「' + ((project && project.name) || '') + '」的「' + title + '」里缺视频提示词的分镜，逐镜写 MiniMax H3 视频提示词并保存。预计 ' + (missing || 0) + ' 镜。',
    '【外部 Agent 运行时】你的领域工具由本地 MCP 服务 ic 提供，工具名可能带 mcp__ic__ / ic__ / mcp_ic_ 等前缀，按同名工具调用即可。禁止使用你自身的 shell / 文件读写 / 联网 / 子代理工具。',
    '步骤：',
    '1. 先调用 skill(name="' + H3_SKILL + '")，完整读完 H3 提示词规范（这是本项目的 H3 手册）；需要示例时用 skill_reference(name="' + H3_SKILL + '", ref="ref-en.txt")。没加载技能前保存会被拒。',
    '2. 调用 list_prompt_todo 拿到待写分镜。',
    '2b. 第一镜的 brief 里会带本章剧本 chapter_script 和原著原文 chapter_novel：先通读理解；之后每镜按 source_rule 对照本镜在剧本和原著里的段落：演什么以剧本和分镜为准，原著只用来理解人物、补剧本没写的细节。主角的表演基调按 brief 里的 protagonist_stage（他在本章所处的阶段）来演。',
    '3. 对每一镜：get_shot_prompt_brief(shot_id) 读材料 → 严格按规范写完整提示词 → save_shot_video_prompt(shot_id, video_prompt)。保存被拒时按返回原因修改后重存，不要跳过。',
    '4. 全部写完后再调用一次 list_prompt_todo，确认 remaining 为 0，然后用一两句话总结（写了几镜、有无问题）并结束。',
    '硬性要求：',
    '- 参考素材占位符必须按 brief 给出的顺序逐个引用全部 __MINIMAX_H3_REF_N__，不得新造编号；没有参考素材的镜不写占位符。',
    '- 台词放进成对的 <d>[Chinese] 原台词</d>，<d> 内只放语言标签和原话，其余描述写在 <d> 外（英文）；说话人编号按本镜内开口顺序 (S1)(S2)；心声/OS、谐音配音替换、表现开关等全部按技能规范执行。',
    '- 不写任何字幕/水印/logo 要求；不要输出解释或 Markdown 围栏，video_prompt 只放提示词正文。',
    '- 只允许写视频提示词：不要改分镜、剧本、资产，不出图、不出视频（这些工具本任务也不提供）。',
    '- 不要中途停下来提问，一直做到本章写完。',
  ].join('\n');
}

// 分镜并进提示词（总导 12-06）：按剧本一场一场规划时刻、系统装段、逐段写提示词
function buildPlanAgentPrompt({ project, title, scenes }) {
  return [
    '【IC「生成提示词」任务】给项目「' + ((project && project.name) || '') + '」的「' + title + '」按剧本一场一场写视频提示词（共 ' + (scenes || 0) + ' 场）。不出图、不出片。',
    '【外部 Agent 运行时】领域工具由本地 MCP 服务 ic 提供，工具名可能带 mcp__ic__ / ic__ / mcp_ic_ 等前缀，按同名工具调用即可。禁止使用你自身的 shell / 文件读写 / 联网 / 子代理工具。',
    '1. skill(name="' + H3_SKILL + '") 读地图和基础规则；按地图用 skill_lines 读 G9 样例。',
    '2. get_chapter(chapter="' + title + '") 读本章剧本、原著和 prev_chapter_end（上一章结尾，判断第一场接不接）。',
    '3. 按剧本场号从第 1 场起，每一场：照 G 段把这一场写成时刻 → plan_scene(scene_no, scene_name, scene, link_state, moments) → 对返回的每一段（insert:true 的屏幕字插入镜跳过）get_shot_prompt_brief 读材料、按 required_ranges 读规则段 → 写提示词 → save_shot_video_prompt(shot_id, video_prompt, ranges_ack)。写完这一场再做下一场。',
    '4. 全部场写完后 list_prompt_todo 确认没有缺的，一两句话总结。',
    '要求：演什么以剧本为准，原著只用来理解人物、补细节；台词逐字照剧本；不要中途提问。',
  ].join('\n');
}

// 续轮6：规则书布局（skills/h3-prompt-writing/规则全文.index.json 存在）时的任务提示词。
function buildRuleBookAgentPrompt({ project, title, missing }) {
  return [
    '【IC「提示词撰写」任务】你只做一件事：给项目「' + ((project && project.name) || '') + '」的「' + title + '」里缺视频提示词的分镜，逐镜写 MiniMax H3 视频提示词并保存。预计 ' + (missing || 0) + ' 镜。',
    '【外部 Agent 运行时】你的领域工具由本地 MCP 服务 ic 提供，工具名可能带 mcp__ic__ / ic__ / mcp_ic_ 等前缀，按同名工具调用即可。禁止使用你自身的 shell / 文件读写 / 联网 / 子代理工具。',
    '步骤：',
    '1. 先调用 skill(name="' + H3_SKILL + '")，读地图和基础规则。没读之前保存会被拒。',
    '2. 调用 list_prompt_todo 拿到待写分镜。',
    '2b. 第一镜的 brief 里会带本章剧本 chapter_script 和原著原文 chapter_novel：先通读，理解本章剧情、人物关系和情绪走向。之后每镜写之前，按 brief 里的 source_rule 找到本镜在剧本和原著里对应的段落：演什么以剧本和分镜为准，原著只用来理解人物、补剧本没写的细节（长相、天气），台词照剧本。主角的表演基调按 brief 里的 protagonist_stage（他在本章所处的阶段）来演。',
    '3. 每一镜：get_shot_prompt_brief(shot_id) 读材料；brief 里 required_ranges 列出的每一段，用 skill_lines(name="' + H3_SKILL + '", from=start, to=end) 读对应行段（本任务已读过的段不用重读）。',
    '4. 拿不准时先查地图，找到对应的段去读；有规则就以规则为准；规则里确实没有，才自己判断，并调用 report_rule_gap(shot_id, situation, what_i_did, why) 登记。',
    '5. 写好后调用 save_shot_video_prompt(shot_id, video_prompt, ranges_ack)：ranges_ack 交你读过的各段末尾「本段校验码：」后面的校验码（地图、全部基础段、本镜 required_ranges 的每一段）。保存被拒时按返回原因修改后重存，不要跳过。',
    '5c. brief 里有 framing_rule 的镜：按它写镜头（一个机位从头到尾，不写 [Shot 2] 和硬切），它与 sub_shots 的切镜冲突时以 framing_rule 为准。',
    '5b. brief 里有 revision_requirement 的镜是返修：按 revision_rule 逐条落实这一镜的修改要求，有 previous_prompt 就在它上面局部改、其余逐字照抄（以规则书为准，冲突就 report_rule_gap 登记），不要把要求原文抄进提示词。',
    '6. brief 里有 auto_split 的，是系统把超预算的一段自动拆成了两段：两段都照常写。too_dense 还是 true（拆不开）的才不写，在总结里报回。',
    '7. 全部写完后再调用一次 list_prompt_todo，确认除 too_dense 的镜以外都已写完，然后用一两句话总结（写了几镜、哪些镜要拆、登记了几条规则缺口）并结束。',
    '硬性要求：',
    '- 参考素材占位符必须按 brief 给出的顺序逐个引用全部 __MINIMAX_H3_REF_N__，不得新造编号；没有参考素材的镜不写占位符。',
    '- 台词放进成对的 <d>[Chinese] 原台词</d>，<d> 内只放语言标签和原话，其余描述写在 <d> 外（英文）。',
    '- 不写任何字幕/水印/logo 要求；不要输出解释或 Markdown 围栏，video_prompt 只放提示词正文。',
    '- 只允许写视频提示词：不要改分镜、剧本、资产，不出图、不出视频。',
    '- 不要中途停下来提问，一直做到本章写完。',
  ].join('\n');
}

// 服装规则会话（总导 2026-11-24 03:09「分镜 visual 指定镜重写入口」）：只改名单里各镜的 visual，按修改要求只动相关字。
function buildVisualRewriteAgentPrompt({ project, title, missing }) {
  return [
    '【IC「分镜 visual 指定镜重写」任务】你只做一件事：按导演给每镜的修改要求，改项目「' + ((project && project.name) || '') + '」的「' + title + '」里指定分镜的 visual（分镜画面描述）、sub_shots（子镜头时间轴）、camera（镜头/运镜）并保存。预计 ' + (missing || 0) + ' 镜。',
    '【外部 Agent 运行时】你的领域工具由本地 MCP 服务 ic 提供，工具名可能带 mcp__ic__ / ic__ / mcp_ic_ 等前缀，按同名工具调用即可。禁止使用你自身的 shell / 文件读写 / 联网 / 子代理工具。',
    '步骤：',
    '1. 先调用 skill(name="' + ADAPT_SKILL + '")，读改编规则书（分镜规则，含〔S-015〕服装描述照抄绑定的服装资产）。没读之前保存会被拒。',
    '2. 调用 list_prompt_todo 拿到本任务要改的分镜。',
    '3. 每一镜：get_shot_prompt_brief(shot_id) 读材料（visual、sub_shots、camera、revision_requirement、bound_costumes、scene_blocking）。',
    '4. 在原 visual / sub_shots / camera 上只改修改要求点名的内容（例如服装、镜头分段、运镜），其余文字逐字保留：修改要求没点名的站位、动作、场景、道具不改，台词一字不改；服装照抄 bound_costumes 里该人物绑定服装资产的描述；修改要求涉及站位或机位方向时，按 scene_blocking 站位表写。',
    '5. 调用 save_shot_visual(shot_id, visual?, sub_shots?, camera?) 保存：改了哪个字段就传哪个字段的完整新文本，没改的不传。台词、人物、场景、服装绑定、时长是锁定的，传了会被拒。保存被拒时按返回原因修改后重存，不要跳过。',
    '5b. visual 以「插入：」开头、模式不是 ui_insert 的镜：全屏插入镜要转人物镜。先读改编规则书分册 S3（〔S-030〕），按「插入：」后面的内容整段改写 visual 和 sub_shots（原文里的动作照留，不再以「插入：」开头）；原插入镜「」里的原文一句不许丢，用 voice_lines 一字不差念出来：别人发来的「发信人（短信）：原文」，自己打的「打字的人（打字）：原文」，纸面屏幕字「人物（念）：原文」，念的人在画里像说话一样念（指着合同念一句、签字时嘀咕一声），画面里写出这个动作，不写成画外朗读。系统面板的字后期叠加，只念推进剧情的一两行；念白按约 4.5 字/秒排，念不完时长会自动拉长（念字镜最长 8 秒），8 秒还念不完就只念关键的一两行（数字、结论），其余后期上屏。台词栏念白已经超出本镜时长的转过的镜（存稿会提示），同样重给 voice_lines（替换原念白行）并重排 sub_shots。原镜没绑人的，读本场剧本和原著定下谁拿着，写他的名字。没有 revision_requirement 也要改。',
    '5a. brief 里有 framing_rule 的镜：这是机位规则，不是返修意见。按它重排 sub_shots 和 camera（台词、时长、在场的人不变），没有 revision_requirement 也要改。',
    '6. 全部改完后再调用一次 list_prompt_todo，确认 remaining 为 0，然后用一两句话总结（改了几镜、每镜改了哪几处字、visual 与绑定服装还有没有对不上的）并结束。',
    '硬性要求：',
    '- 只写 visual、sub_shots、camera：不写视频提示词，不改其他分镜字段（台词、人物、场景、服装绑定、时长）、剧本、资产，不出图、不出视频（save_shot_video_prompt 在本任务里会被拒）。',
    '- 修改要求与规则书冲突时以规则书为准，并调用 report_rule_gap 登记；不要把修改要求原文抄进 visual。',
    '- 不要中途停下来提问，一直做到本任务的镜改完。',
  ].join('\n');
}

/** 本镜绑定的场景资产对应的场景母本锚点（去重）。 */
function sceneMastersOfShot(projectId, shot) {
  const out = []; const seen = new Set();
  for (const id of (shot.scene_ids || [])) {
    const m = sceneMasterForAsset(projectId, id);
    if (!m || seen.has(m.scene_id)) continue;
    seen.add(m.scene_id); out.push(sceneMasterAnchors(m));
  }
  return out;
}

/** 眼睛＋发光类词的句子（比喻被当成特效）。本镜 visual/sub_shots 写了【表现】特效、发光、金光之类就不查。 */
/** 每段提示词要写开头画面和最后一帧（总导 12-06，只报不拦）。 */
export function frameMissing(text) {
  const t = String(text || '');
  const out = [];
  if (!/opening frame|first frame|\b0s\s*:|at 0s|opens on|开头画面|开场/i.test(t)) out.push('开头画面');
  if (!/final frame|last frame|ending frame|closing frame|ends on|holds still|最后一帧/i.test(t)) out.push('最后一帧');
  return out;
}

export function figurativeGlowSentences(text, shotText = '') {
  if (/特效|发光|光效|金光|VFX/i.test(String(shotText || ''))) return [];
  const sents = String(text || '').split(/(?<=[.!?。])\s+/);
  // 眼睛在前、发光词在后且中间没有分号句号（his eyes … slowly light up / eyes shining），或「光在眼里」（a gleam growing in his eyes）
  const a1 = /\b(eyes?|pupils?|irises?)\b[^;.]{0,70}?\b(light(s|ing)? up|lit up|glow\w*|shin(e|es|ing)|gleam\w*|sparkl\w*|twinkl\w*|luminous|radiant|beam\w*)\b/i;
  const a2 = /\b(light(s|ing)? up|lit up|glow\w*|shin(e|es|ing)|gleam\w*|sparkl\w*|twinkl\w*|luminous|radiant|beam\w*)\b[^;.]{0,60}?\b(in|from|of) (his|her|their|its) (eyes|pupils)\b/i;
  return sents.filter((s) => a1.test(s) || a2.test(s));
}

const CLOTH_COLOUR = /\b(white|black|gr[ae]y|beige|cream|navy|blue|green|olive|brown|khaki|red|burgundy|wine|maroon|pink|rose|yellow|mustard|orange|purple|lilac|lavender|teal|turquoise|striped|plaid|checked|floral)\b/gi;
const UNIQUE_PERSON = /\b(man|woman|person|guest|resident|visitor|student|diner|villager|lady|girl|boy|worker|patient|relative|nurse|one|another)\b[^,;.]{0,40}\bin (an? )?[^,;.]{0,40}/gi;
/** 一句话里逐个写了衣着颜色的人有几个（a man in a pale yellow shirt, a woman in …）。 */
const dressedPeople = (x) => (String(x || '').match(UNIQUE_PERSON) || []).filter((m) => !/\b(he|she)\b/i.test(m) && (m.match(CLOTH_COLOUR) || []).length).length;
/** 同一场里别的镜已经写定的背景人衣着（含上一章接着的同一场），最近的在前：新稿照用，不另编一组。 */
export function sceneBackgroundPeople(shot, list, { max = 4 } = {}) {
  const ids = new Set((shot.scene_ids || []).map(String)); if (!ids.size) return [];
  const i = list.findIndex((s) => s.id === shot.id); if (i < 0) return [];
  const same = (s) => (s.scene_ids || []).some((x) => ids.has(String(x)));
  const near = list.map((s, k) => ({ s, d: Math.abs(k - i) })).filter((x) => x.d > 0 && x.d <= 60 && x.s.status !== 'obsolete' && same(x.s)).sort((a, b) => a.d - b.d);
  const out = []; const seen = new Set();
  for (const { s } of near) {
    for (const raw of String(s.video_prompt || '').replace(/<d>[\s\S]*?<\/d>/g, '').split(/(?<=[.!?])\s+|\n+/)) {
      const t = raw.trim(); if (/__MINIMAX_H3_REF_/.test(t) || dressedPeople(t) < 1) continue;
      const k = t.toLowerCase(); if (seen.has(k)) continue; seen.add(k);
      out.push({ shot: s.chapter + '第' + s.idx + '镜', scene_name: s.scene_name || '', text: t.slice(0, 500) }); if (out.length >= max) return out;
    }
  }
  return out;
}
/** 背景里没名字的人（other guests / several people / passers-by…）没写清各自衣着的句子：只有泛称（casual clothes）或只有「none of them wears …」。写出两种以上具体颜色或花纹才算写清。 */
export function unlockedCrowdSentences(text) {
  const sents = String(text || '').split(/(?<=[.!?。])\s+/);
  const positive = (x) => new Set((String(x || '').replace(/\b(none|no one|nobody)( among| of)? ?(them|these)?\b[^;.]*\bwears?\b[^;.]*/gi, '').match(CLOTH_COLOUR) || []).map((c) => c.toLowerCase())).size;
  // 同一镜前面已经逐人写过衣着的，后面再提到不重复要求
  const written = sents.some((x) => dressedPeople(x) >= 2);
  return sents.filter((s, i) => (/\b(other|several|a few|some|more|two or three|three or four|two|three|four|five|six|ten|fifteen|dozen)\b[^.]{0,50}\b(guests|people|diners|classmates|colleagues|customers|strangers|extras|adults|students|visitors|residents|passers-by|pedestrians|shoppers)\b/i.test(s) || /\b(guests|people|diners|classmates|colleagues|customers|strangers|extras|adults|students|visitors|passers-by|pedestrians|shoppers)\b[^.]{0,30}\b(at|around|in|on|behind) the (other|nearby|surrounding|background|neighbouring) /i.test(s))
    && !/\bexactly\b|only once|pass(es)? through|walk(s)? through/i.test(s) && !/\bno (other )?(guests|people)\b|\bempty\b(?! (?:workstation|desk|chair|seat|table|cup|glass|bottle|spot|cubicle|bench|stool))/i.test(s)
    && !/\b(all|these|the|those) (two|three|four|five|six|seven|eight|\d+) ([a-z]+ )?(people|guests|adults)\b|\bnamed\b/i.test(s)
    // 机位和画幅描述里的人数、回指前面写过的人、概述行不算背景人的衣着句
    && !/\b(eye level|low angle|high angle|in frame|head to toe)\b|\bthe (other )?(two|three|four|five|six) |summary:/i.test(s)
    && !written && positive(s) < 2 && positive(sents[i + 1]) < 2);
}

// ── FX-009 整群定色（12-13 第22章 4/7/8/14 镜：「about fifteen other young guests in summer casual clothes」只给 4 个人写了颜色，
// 其余十来个默认白 T、香槟裙，和江澈、许曼宁撞衫；规则写了整群定色，存稿没查）──
const CROWD_NUM = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, dozen: 12, dozens: 24, several: 5, 'a few': 3, some: 4, many: 10 };
const CROWD_LOOSE_RE = /\b(?:the |all the |any )?other(?: [a-z-]+){0,3} (?:guests|people|diners|classmates|colleagues|customers|passers-by|pedestrians|shoppers|students|visitors|onlookers|extras|partygoers|attendees|office workers|staff)\b/i;
const CROWD_NOT_RE = /\b(nobody|no one|no other|no people|no guests|none|pass(?:es)? through|walk(?:s)? through|only other|not|never|do not appear)\b/i;
const CROWD_RE = /\b(\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|dozens?|several|a few|some|many)\b(?: of)?(?: [a-z-]+){0,3} (?:guests|people|diners|classmates|colleagues|customers|passers-by|pedestrians|shoppers|students|visitors|onlookers|extras|partygoers|attendees)\b/i;
const PALETTE_RE = /\b(?:all|each|every one) of the (?:other|rest|remaining)\b[^.]*\bwear|\ball (?:the )?(?:other|remaining) [a-z -]{0,30}\bwear|\beveryone else\b[^.]*\bwear|\bthe rest(?: of [a-z ]+)?\b[^.]*\bwear/i;
const COLOUR_PLUS = new RegExp(CLOTH_COLOUR.source.replace('|floral)', '|floral|champagne|ivory|camel|tan|gold|silver|apricot|peach|coral|mint|nude)'), 'gi');
const positiveColours = (x) => new Set((String(x || '').replace(/\b(?:none|no one|nobody|not|never|no|avoid\w*)\b[^;.]*/gi, '').match(COLOUR_PLUS) || []).map((c) => c.toLowerCase()));
/** 有名人物上衣（定义里冒号后第一个颜色）：[{ name, colour }]；只认人（a man / a woman…），地点、车不算。 */
export function namedMainColours(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/__MINIMAX_H3_REF_\d+__ is ([^,:;.\n]+)([^:\n]{0,160}):\s*([^\n]{0,120})/g)) {
    if (!/\b(a|an|the) (man|woman|boy|girl|teenager|young man|young woman|old man|old woman)\b/i.test(m[1] + m[2])) continue;
    const c = (m[3].match(COLOUR_PLUS) || [])[0]; if (c) out.push({ name: m[1].trim(), colour: c.toLowerCase() });
  }
  return out;
}
/**
 * 背景人群比逐人写了衣着的多出 3 人以上，却没有整群色系句（`All the other guests wear …` 至少三种颜色），或色系里有有名人物的上衣颜色。
 * 返回 [{ kind: 'no_palette' | 'clash', text, colours? }]。
 */
/**
 * F5V-002 第 2 条：有背景人群的镜，人数句不带 named / foreground（`Exactly 4 people are in these seconds`），模型会把背景清空（12-13 22-10）。
 * 返回出问题的人数句。
 */
/**
 * FX-010：有人「藏在深色车窗 / 玻璃后看不见」——机位看得见那扇窗，模型就会画人，没给衣着就借画里别人的（12-13 22-14 同学甲出现两处）。
 * 返回出问题的句子。
 */
/**
 * S-029 拆镜、改写分镜不加人（总导 12-13 1-17：按 B 重写写进「男同事」「女同事」，自动补绑后没服装图卡缺绑）：
 * 新稿里写到的有名人物，旧稿和原分镜（拆镜前的母镜）都没写、也没绑的，返回名字。
 */
/** 每镜最早的原稿（第一次改写前存档的 visual / sub_shots；没改写过就没有）。一次读完 prompt_history，按镜给。 */
export function originVisuals(projectId) {
  const out = new Map();
  try {
    const f = path.join(projectDir(projectId), PROMPT_HISTORY_FILE);
    if (!fs.existsSync(f)) return out;
    for (const line of fs.readFileSync(f, 'utf8').split(String.fromCharCode(10))) {
      if (!line.includes('"rewrite_visual"')) continue;
      try { const r = JSON.parse(line); if (r.action === 'rewrite_visual' && r.shot_id && !out.has(r.shot_id)) out.set(String(r.shot_id), { visual: String(r.visual || ''), sub_shots: String(r.sub_shots || '') }); } catch { /* 坏行跳过 */ }
    }
  } catch { /* 读不到按没改写过 */ }
  return out;
}
const historyText = (x) => [x.visual, x.dialogue, x.narration, typeof x.sub_shots === 'string' ? x.sub_shots : JSON.stringify(x.sub_shots || '')].join('\n');
/**
 * S-029 人和手持道具（存稿和无意见重写前的画面预检共用）：新画面对照「原镜」——拆镜母镜链＋最早的原稿（改写前存档）。
 * 转过的镜（原稿是「插入：」或正在转）可以写本场在场的人。返回 { people, props, closedProps, chars, sceneIds, ownerless, converted }。
 */
export function s029Check(projectId, fresh, newText, { voiceLines = [], converting = false, origins = null } = {}) {
  const chain = []; let p = fresh; const seen = new Set();
  while (p && !seen.has(p.id)) { seen.add(p.id); chain.push(p); p = p.parent_shot_id ? Shots.get(p.parent_shot_id) : null; }
  const ori = origins || originVisuals(projectId);
  const first = chain.map((x) => ori.get(String(x.id))).filter(Boolean);
  // 有原稿就只对照原稿（当前稿可能就是上次多加了人或道具的那版）；没改写过就对照当前链
  const oldText = first.length ? [...first.map((o) => o.visual + '\n' + o.sub_shots), ...chain.slice(1).map(historyText)].join('\n') : chain.map(historyText).join('\n');
  const dial = chain.map((x) => [x.dialogue, x.narration].join('\n')).join('\n');
  const converted = converting || first.some((o) => /^\s*插入[：:]/.test(o.visual));
  const chars = Assets.list(projectId).filter((a) => a.category === 'character' && a.status !== 'archived');
  const speakers = new Set(voiceLines.map((l) => l.split('（')[0]));
  const allowedIds = [...chain.flatMap((x) => x.character_ids || []), ...chars.filter((a) => speakers.has(String(a.name || '').split('·')[0].trim())).map((a) => a.id)];
  const ownerless = converting && !(fresh.character_ids || []).some((id) => { const a = chars.find((x) => x.id === id); return a && !isNonPersonName(a.name); });
  const sceneShots = Shots.list(projectId).filter((x) => x.chapter === fresh.chapter && x.status !== 'obsolete' && String(x.scene_name || '') === String(fresh.scene_name || ''));
  const sceneIds = (ownerless || converted) ? sceneShots.flatMap((x) => x.character_ids || []) : [];
  const people = newPeopleInVisual(oldText + '\n' + dial, newText, [...allowedIds, ...sceneIds], chars);
  const propIds = new Set([...chain, ...sceneShots].flatMap((x) => x.prop_ids || []));
  const propArch = archivedIdSet(projectId);
  const all = Assets.list(projectId);
  const sceneProps = all.filter((a) => propIds.has(a.id) && a.category === 'prop' && !isArchivedAsset(a, propArch) && !/UI\s*母版/.test(String(a.name || ''))).map((a) => String(a.name || ''));
  const closedProps = all.filter((a) => a.category === 'prop' && isArchivedAsset(a, propArch) && !/UI\s*母版/.test(String(a.name || ''))).map((a) => String(a.name || ''));
  const names = [...new Set(chars.map((a) => String(a.name || '').split('·')[0].trim()).filter((n) => n.length >= 2))];
  const uiNames = all.filter((a) => chain.some((x) => (x.prop_ids || []).includes(a.id)) && /UI\s*母版/.test(String(a.name || ''))).map((a) => String(a.name || ''));
  const deviceNouns = HELD_NOUNS.filter((n) => uiNames.some((u) => u.split('·屏幕')[0].includes(n)));
  const props = newPropsInVisual(oldText, newText, names, sceneProps, deviceNouns, closedProps);
  return { people, props, closedProps, chars, sceneIds, ownerless, converted };
}
/**
 * 无意见重写前的画面预检（总导 12-13：rule_only 只重写提示词，画面层的规则永远修不到）：拿现行画面存稿检查过一遍现有画面。
 * 返回不过的原因（空 = 过）：S-029 人 / 道具、转过的镜的 S-030 画面检查、sub_shots 时间轴。
 */
// C 往前一步（总导 12-14 第 14 章）：画面写外衣搭着拿着、本镜没有脱穿动作、服装资产是穿着
const OUTERWEAR_MSG = '画面把外衣写成搭着、拿着或脱下，本镜没有脱、穿的动作，服装资产写的是穿着：照服装资产写成穿在身上（同场前面镜写的搭着也不沿用）；剧情确实要脱，用 report_rule_gap 报回先建服装状态：';
export function visualPrecheck(projectId, shot, { origins = null } = {}) {
  const out = [];
  if (!shot || !String(shot.visual || '').trim() || shot.mode === 'ui_insert' || /^\s*插入[：:]/.test(String(shot.visual || ''))) return out;
  const c = s029Check(projectId, shot, [shot.visual, typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots || '')].join('\n'), { origins });
  { const d = visualDualSource(shot.visual); if (d.length) out.push('一句台词写成两处听到：「' + d[0] + '」'); }
  if (c.people.length) out.push('S-029 多了原镜没有的人：' + c.people.join('、'));
  if (c.props.length) out.push('S-029 多了原镜和本场都没有的手持道具：' + c.props.map((x) => x.name).join('、'));
  if (c.converted) {
    const bound = c.chars.filter((a) => (shot.character_ids || []).includes(a.id) && !isNonPersonName(a.name)).map((a) => String(a.name || '').split('·')[0].trim()).filter(Boolean);
    const err = convertVisualError(String(shot.visual || ''), bound, shot.sub_shots);
    if (err) out.push('S-030 ' + err);
  }
  if (shot.sub_shots) { const t = validateSubShots(shot.duration, shot.sub_shots); if (t) out.push('sub_shots ' + t); }
  if (panelTextMissing(shot)) out.push('S-013 画面有光幕、后期要叠字，却没写光幕上的字：照原著把这一刻光幕上的字写进【…】（一行一个，最多 3 个）');
  { const ow = outerwearOffInStoryboard([shot.visual, typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots || '')].join('\n'), (shot.costume_ids || []).map((id) => Assets.get(id)).filter(Boolean)); if (ow.length) out.push(OUTERWEAR_MSG + ow.slice(0, 2).map((x) => '「' + x + '」').join('')); }
  return out;
}
/**
 * S-029 扩到道具（总导 12-13 14-27：转镜加的反应镜里「小孟手里捏着合同」，自动建了没图的新道具，出片挂在缺资产）：
 * 新稿里写到的手持道具（谁＋拿着什么），原镜（含拆镜前的母镜）没写、本场也没绑过同一个人的这件东西的，返回 [{ name, noun, owner, existing:[本场同类道具名] }]。
 */
export function newPropsInVisual(oldText, newText, names, sceneProps, deviceNouns = [], closed = []) {
  const norm = (x) => String(x || '').replace(/\s+/g, '');
  const had = new Set(heldPropsOf(oldText, names).map((h) => h.name));
  const pool = (sceneProps || []).map(norm);
  // 本镜绑的屏幕母版那台设备（「手机·屏幕·…」）就是原插入镜里的那部，写出谁拿着它不算新道具
  // 关过单的道具（改写多加、已作废）：原稿里有也算新加，不许写回（12-13 14-27 无意见重写照抄了「小孟捏着合同」）
  const shut = new Set((closed || []).map(norm));
  return heldPropsOf(newText, names).filter((h) => shut.has(norm(h.name)) || !had.has(h.name) && !deviceNouns.includes(h.noun) && !pool.some((n) => n.includes(norm(h.owner)) && n.includes(norm(h.noun))))
    .map((h) => ({ ...h, existing: (sceneProps || []).filter((n) => norm(n).includes(norm(h.noun))) }));
}
// 写到名字但人不在画里的不算加人（12-13 空跑：「赵景程和女友在画框左侧外，这一镜不入画」「看着和程晓棠的聊天框」）：
// 去掉写明不入画的句子，和「X的聊天框 / X发来的消息 / X的来电」这类只提名字的说法
// E 第 91 条：一句台词只写一个声源（12-14 2-12：画面写「同一句话也从走廊那头传过来」，提示词写成 the same words echo from the corridor，骑手把这句念了两遍，导出音轨核对拦下）
const ECHO_LINE_RE = /\b(echo(?:es|ed|ing)?|the same words|heard twice|says it twice|repeats? (?:the|that|this) line)\b/gi;
/** 提示词里让一句台词从两处 / 两遍出来的说法（否定句不算）。返回命中的短语。 */
export function echoLineWords(text) {
  const out = [];
  for (const sent of String(text || '').split(/(?<=[.;])\s/)) {
    if (!/<d>|\b(voice|words|line)\b/i.test(sent)) continue;   // 脚步、警笛在楼道里的回声是环境声，不算（空跑 5 条全是这类）
    for (const m of sent.matchAll(ECHO_LINE_RE)) { if (/\b(no|never|not|without)\b[^.;]{0,40}$/i.test(sent.slice(0, m.index))) continue; out.push(m[0]); }
  }
  return out;
}
const VISUAL_DUAL_RE = /同一句[话台词]*[^。；]{0,16}(?:也|同时|又)[^。；]{0,16}(?:传|响|听到|出来)|(?:回声|回响)[^。；]{0,6}(?:重复|又)|(?:台词|这句|那句)[^。；]{0,8}(?:回声|回响)/g;
/** 画面里一句台词写成两处 / 两遍听到。返回命中的片段。 */
export function visualDualSource(text) { return [...String(text || '').matchAll(VISUAL_DUAL_RE)].map((m) => m[0]); }
const PANEL_WORD_RE = /\b(holographic|hologram|floating (?:screen|panel|window|interface|UI)|light[- ]screen|glowing (?:panel|frame|border|box)|HUD|UI panel|system panel|system's (?:floating )?(?:screen|panel))\b/gi;
/** 提示词里写光幕的说法（「No system panel is anywhere in the frame」这类否定句不算）。返回命中的短语。 */
export function panelWords(text) {
  const out = [];
  for (const sent of String(text || '').split(/(?<=[.;])\s/)) {
    for (const m of sent.matchAll(PANEL_WORD_RE)) { if (/\b(no|never|not|without)\b[^.;]{0,40}$/i.test(sent.slice(0, m.index))) continue; out.push(m[0]); }
  }
  return out;
}
export function newPeopleInVisual(oldText, newText, allowedIds, characters) {
  const allowed = new Set(allowedIds || []);
  const base = (a) => String((a && a.name) || '').split('·')[0].trim();
  // 按人名比：同一个人的变体资产（「江澈」「江澈·第一天装」）绑了哪一个都算在场（12-13 26-20 绑了江澈仍被当成加人）
  const allowedNames = new Set((characters || []).filter((a) => a && allowed.has(a.id)).map(base).filter(Boolean));
  const out = [];
  for (const a of characters || []) {
    if (!a || allowed.has(a.id)) continue;
    const n = base(a);
    if (!n || out.includes(n) || allowedNames.has(n)) continue;
    if (mentionsName(inFrameText(newText, n), n) && !mentionsName(oldText, n)) out.push(n);
  }
  return out;
}
/**
 * S-030 插入镜转人物镜的念白行：每行「说话人（短信|消息|微信|语音消息）：原文」，说话人是人物资产名，原文去标点后一字不差在原插入镜「」里。
 * 返回 { lines: [规范后的行], error: '' }。
 */
/** S-030 转出来的人物镜：要拍到绑定的人、不只拍手，屏幕纸面的具体字和数字不写进画面。返回错误文字或 '' */
const CONVERT_WRITTEN_MUST_SEE = /【必见[：:][^】]*(?:[0-9０-９]|「|[〇零一二三四五六七八九十百千万亿两]+多?(?:元|块|万|亿))/;
export function convertVisualError(visual, boundNames, subShots) {
  const v = String(visual || '');
  { const seg = /^\s*插入/.test(v) ? [v.slice(0, 16)] : textInsertSegments(v); if (seg.length) return '新画面里还留着整屏插入「' + seg[0] + '」：单据、纸面、屏幕改成人拿着、带角度入画，字由人念出来（S-030）'; }
  if (boundNames.length && !boundNames.some((n) => v.includes(n))) return '新画面没写到本镜的人物（' + boundNames.join('、') + '）：转出来的镜要拍到他的头肩或侧脸，不只拍手机或道具';
  if (/只(见|有|拍|露)[^，。；]{0,10}手/.test(v) || /画面里只有[^，。；]{0,6}手/.test(v)) return '新画面只拍了手：转出来的镜要拍到人物的头肩或侧脸（过肩、侧面、正面都行），只拍手和手机仍是插入镜';
  if (subShots !== undefined) {
    const ss = String(subShots || '').replace(/\d+(?:\.\d+)?\s*[-–~]\s*\d+(?:\.\d+)?\s*s/g, '');
    // 必见里写屏幕字，成片验收就会按「画面字」去找字（12-13 14-9：【必见：余额 四百七十多万】中文数字漏过，验收报画面字没出）
    if (CONVERT_WRITTEN_MUST_SEE.test(ss) || /[0-9０-９][0-9０-９,.，:：]*\s*(元|万|块|%|公里|分钟)/.test(ss)) return 'sub_shots 里还留着屏幕上的具体数字或【必见：…】字条（' + ((ss.match(/【必见[：:][^】]*】/) || ss.match(/[0-9０-９][0-9０-９,.，:：]*\s*(元|万|块|%|公里|分钟)/) || [''])[0]).slice(0, 30) + '）：转出来的镜屏幕字后期合成，删掉，要交代的数字放 voice_lines 念出来';
  }
  if (/[0-9０-９]/.test(v)) return '新画面里写了具体数字（' + (v.match(/[0-9０-９][0-9０-９:：,.，]*/) || [''])[0] + '）：屏幕、纸面上的字和数字不写进画面，写「屏幕亮着，字后期合成」，要交代的数字放 voice_lines 念出来';
  return '';
}

/** 原插入镜「」里必须保住的原文：来电显示、发信人／群名这类标签除外（由来电人、发信人的声音交代） */
export function requiredQuotes(visual, kind, characterNames = []) {
  const names = new Set((characterNames || []).map((n) => String(n || '').split('·')[0].trim()).filter(Boolean));
  const qs = [...String(visual || '').matchAll(/「([^」]{1,80})」/g)].map((x) => x[1].trim()).filter(Boolean);
  const label = (q) => /来电$/.test(q) || names.has(q) || /^(爸|妈|老爸|老妈|爸爸|妈妈|老婆|老公|哥|姐|弟|妹)$/.test(q) || /^.{1,6}(群|聚会)$/.test(q);
  const out = [];
  for (const q of qs) if (!label(q) && !out.some((x) => x.includes(q))) out.push(q);
  return out.filter((q, i) => !out.some((x, j) => j !== i && x.length > q.length && x.includes(q)));
}
/** 每句要保住的原文都在念白行里一字不差找得到；带阿拉伯数字的由念数字那一句交代。返回漏掉的原文 */
export function missingQuotes(required, lines) {
  const strip = (t) => String(t || '').replace(/[\s「」『』"“”'‘’，。！？、；：,.!?;:…—\-]/g, '');
  const bodies = (lines || []).map((l) => String(l).replace(/^[^：:]{1,20}[：:]/, ''));
  const all = strip(bodies.join(''));
  const hasNum = bodies.some((b) => /[0-9一二三四五六七八九十百千万亿零两]/.test(b));
  return (required || []).filter((q) => (/[0-9]/.test(q) ? !hasNum : !all.includes(strip(q))));
}
/** 金额转镜的念白：先用系统声或画里人物出声，只有心声就退回（总导 12-13 14-9：用了心声，心声镜又张嘴） */
export function moneyVoiceError(kind, lines) {
  if (kind !== 'money' || !lines || !lines.length) return '';
  const inner = (l) => /^[^：:]{1,12}[（(]心声[）)]\s*[：:]/.test(String(l));
  if (lines.every(inner)) return '金额只用了心声（' + String(lines[0]).slice(0, 24) + '）：金额先用系统声「系统：…」或画里人物出声「江澈：…」念出来，不用心声';
  return '';
}
export function checkVoiceLines(raw, quotes, characterNames, { numberOk = false } = {}) {
  const strip = (t) => String(t || '').replace(/[\s「」『』"“”'‘’，。！？、；：,.!?;:…—\-]/g, '');
  const pool = strip((quotes || []).join(''));
  const names = new Set((characterNames || []).map((n) => String(n || '').split('·')[0].trim()).filter(Boolean));
  const lines = String(raw || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { lines: [], error: 'voice_lines 为空' };
  const out = [];
  for (const l of lines) {
    // 金额、数字、时间（S-030 第 4、5 条）：先用「系统：…」或画里人物出声「人物：…」，实在没有才用「人物（心声）：…」；要带数字、不超过 24 字
    const num = l.match(/^([^（(：:]{1,12})(?:[（(](心声)[）)])?[：:]\s*(.+)$/);
    if (numberOk && num && (num[2] === '心声' || num[1].trim() === '系统' || names.has(num[1].trim())) && !/[（(]/.test(num[1])) {
      const body = num[3].trim();
      if (strip(body).length > 24) return { lines: [], error: '「' + l + '」太长：念数字只写一句，不超过 24 字' };
      if (!/[0-9一二三四五六七八九十百千万亿零两点]/.test(body)) return { lines: [], error: '「' + l + '」里没有数字：这一句只用来把金额、时间念出来' };
      if (num[1].trim() !== '系统' && !names.has(num[1].trim())) return { lines: [], error: '「' + num[1] + '」不是本项目的人物名' };
      out.push(num[1].trim() + (num[2] ? '（心声）' : '') + '：' + body);
      continue;
    }
    // 原文行：别人发来的「发信人（短信）：原文」；自己打字发出去的「打字的人（打字）：原文」，边打边低声念；纸面、屏幕字「人物（念）：原文」（总导 12-13 22-21 丢了「还没定。」）
    const m = l.match(/^([^（(：:]{1,12})[（(](短信|消息|微信|语音消息|打字|念)[）)][：:]\s*(.+)$/);
    if (!m) return { lines: [], error: '「' + l + '」不是「发信人（短信）：原文」「打字的人（打字）：原文」「人物（念）：原文」的格式' + (numberOk ? '，也不是「人物（心声）：…」「系统：…」' : '') };
    if (!names.has(m[1].trim()) && !(m[2] === '念' && m[1].trim() === '系统')) return { lines: [], error: '「' + m[1] + '」不是本项目的人物名（说话人要写人物资产名）' };
    const t = strip(m[3]);
    if (!t || !pool.includes(t)) return { lines: [], error: '「' + m[3] + '」不在原插入镜的「」原文里（只许一字不差用原文）' };
    out.push(m[1].trim() + '（' + m[2] + '）：' + m[3].trim());
  }
  return { lines: out, error: '' };
}
export function hiddenBehindGlass(text) {
  const t = String(text || '').replace(/<d>[\s\S]*?<\/d>/g, '');
  return t.split(/(?<=[.!?。])\s+|\n+/).filter((s) => /\b(?:hidden|out of view|unseen|invisible|not visible)\b[^.]{0,40}\bbehind (?:the )?(?:dark |tinted |closed |dark rear |rear )*(?:glass|windows?|windscreen|windshield)\b/i.test(s) && /\b(?:sits?|sitting|stands?|standing|seated)\b/i.test(s)).map((s) => s.trim().slice(0, 160));
}
export function headcountEmptiesCrowd(text) {
  const t = String(text || '').replace(/<d>[\s\S]*?<\/d>/g, '');
  const sents = t.split(/(?<=[.!?。])\s+|\n+/);
  const hasCrowd = sents.some((s) => {
    if (/__MINIMAX_H3_REF_/.test(s) && !/\bother\b/i.test(s)) return false;
    const m = CROWD_RE.exec(s); if (!m) return false;
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : (CROWD_NUM[m[1].toLowerCase()] || 3);
    return n >= 3;
  });
  if (!hasCrowd) return [];
  return sents.filter((s) => /\bExactly \w+ (?:people|persons) (?:are|is) in (?:these seconds|this shot|the frame|frame)\b/i.test(s) && !/\bnamed\b|\bforeground\b/i.test(s)).map((s) => s.trim().slice(0, 160));
}
export function crowdPaletteProblems(text) {
  const t = String(text || '').replace(/<d>[\s\S]*?<\/d>/g, '');
  const sents = t.split(/(?<=[.!?。])\s+|\n+/);
  let crowd = '';
  for (const s of sents) {
    if (/__MINIMAX_H3_REF_/.test(s) && !/\bother\b/i.test(s)) continue;
    const m = CROWD_RE.exec(s);
    // 不带人数的「the other lunch-break colleagues sit further away」也是一群人（12-13 4-23 群演穿了韩志成的浅蓝衬衫）
    const loose = !m && CROWD_LOOSE_RE.test(s) && !CROWD_NOT_RE.test(s) && !/\btones\b|\bcolou?rs\b/i.test(s);
    if (!m && !loose) continue;
    const n = loose ? 5 : /^\d+$/.test(m[1]) ? Number(m[1]) : (CROWD_NUM[m[1].toLowerCase()] || 0);
    if (n - dressedPeople(s) >= 3) { crowd = s; break; }
  }
  if (!crowd) return [];
  const pal = sents.find((s) => PALETTE_RE.test(s) && positiveColours(s).size >= 3);
  if (!pal) return [{ kind: 'no_palette', text: crowd.slice(0, 160) }];
  const pc = positiveColours(pal);
  const clash = namedMainColours(t).filter((x) => pc.has(x.colour));
  return clash.length ? [{ kind: 'clash', text: pal.slice(0, 160), colours: clash.map((x) => x.name + '：' + x.colour) }] : [];
}

// ── FX-024 / F5V-002（12-13 22-10：上一镜在台阶下的许曼宁、韩子骁，同一地点这一镜没写，人就没了）──
const peopleOf = (text) => [...String(text || '').matchAll(/__MINIMAX_H3_REF_\d+__ is ([^,:;.\n]+)([^:\n]{0,160}):/g)]
  .filter((m) => /\b(a|an|the) (man|woman|boy|girl|teenager|young man|young woman|old man|old woman)\b/i.test(m[1] + m[2])).map((m) => m[1].trim());
/** 同一地点上一镜画里的有名人物，这一镜提示词一句也没提（不在、没写去哪、没写在画外哪边）。返回英文名列表。 */
export function vanishedFromPrev(prevPrompt, text) {
  const now = String(text || '');
  return [...new Set(peopleOf(prevPrompt))].filter((n) => n && !now.includes(n));
}
/** 上一镜提示词里的英文名 → 中文名：「__MINIMAX_H3_REF_k__ is <英文名>」，人物参考排在最前、按 character_ids 顺序（refs.js）。对不上返回 ''。 */
export function zhOfPrevRef(prev, en) {
  const m = new RegExp('__MINIMAX_H3_REF_(\\d+)__ is ' + String(en).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').exec(String((prev && prev.video_prompt) || ''));
  if (!m) return '';
  let ids = prev.character_ids; try { if (typeof ids === 'string') ids = JSON.parse(ids || '[]'); } catch { ids = []; }
  const id = (Array.isArray(ids) ? ids : [])[Number(m[1]) - 1];
  const a = id ? Assets.get(id) : null;
  return a && a.category === 'character' ? String(a.name).split(/[·・]/)[0] : '';
}
export function prevSameScene(list, shot) {
  const i = list.findIndex((x) => x.id === shot.id); if (i <= 0) return null;
  const sc = (x) => { try { const a = Array.isArray(x.scene_ids) ? x.scene_ids : JSON.parse(x.scene_ids || '[]'); return new Set(a); } catch { return new Set(); } };
  const mine = sc(shot);
  for (let k = i - 1; k >= 0; k--) {
    const p = list[k];
    if (p.status === 'obsolete' || p.chapter !== shot.chapter) { if (p.chapter !== shot.chapter) return null; continue; }
    if (p.mode === 'ui_insert' || /^\s*插入/.test(String(p.visual || ''))) continue;
    const same = [...sc(p)].some((x) => mine.has(x)) || (p.scene_name && p.scene_name === shot.scene_name);
    return same && p.video_prompt ? p : null;
  }
  return null;
}

function surfaceSceneKey(s, getAsset) {
  let ids = s && s.scene_ids;
  if (typeof ids === 'string') { try { ids = JSON.parse(ids || '[]'); } catch { ids = []; } }
  const firstId = Array.isArray(ids) ? ids[0] : '';
  if (firstId && typeof getAsset === 'function') {
    const a = getAsset(firstId);
    if (a) return 'asset:' + (a.parent_id || a.id);
  }
  const rawName = String((s && s.scene_name) || '').trim();
  const stripped = rawName.replace(/^【[^】]*?\|[^】]*?\|([^】]+)】$/, '$1').replace(/^【[^】]*?｜[^】]*?｜([^】]+)】$/, '$1');
  const root = stripped.split(/[·・]/)[0].trim();
  return root ? 'name:' + root : '';
}

/** Rule 25B：抽取本章同场前镜最近的台面陈设段（优先含 >= 2 类核心台面物件），供 brief 透传与 lint 校验。 */
export function surfacePropsAnchorOf(shot, list, getAsset = null) {
  if (!shot || !Array.isArray(list)) return null;
  const i = list.findIndex((x) => x && x.id === shot.id);
  const myKey = surfaceSceneKey(shot, getAsset);
  const myIds = (() => {
    try { const a = Array.isArray(shot.scene_ids) ? shot.scene_ids : JSON.parse(shot.scene_ids || '[]'); return new Set(a.filter(Boolean)); }
    catch { return new Set(); }
  })();
  const myIdx = Number(shot.idx) || 0;
  const cands = [];
  for (let k = (i >= 0 ? i - 1 : list.length - 1); k >= 0; k--) {
    const p = list[k];
    if (!p || p.id === shot.id || p.status === 'obsolete') continue;
    if (p.chapter !== shot.chapter) { if (i >= 0) break; continue; }
    if (i < 0 && Number(p.idx) >= myIdx) continue;
    if (p.mode === 'ui_insert' || /^\s*插入/.test(String(p.visual || ''))) continue;
    if (!p.video_prompt) continue;
    const pKey = surfaceSceneKey(p, getAsset);
    const pIds = (() => {
      try { const a = Array.isArray(p.scene_ids) ? p.scene_ids : JSON.parse(p.scene_ids || '[]'); return new Set(a.filter(Boolean)); }
      catch { return new Set(); }
    })();
    const sameScene = (myKey && pKey && myKey === pKey)
      || [...pIds].some((x) => myIds.has(x))
      || (p.scene_name && shot.scene_name && p.scene_name === shot.scene_name);
    if (!sameScene) continue;
    const para = extractSurfacePropsParagraph(p.video_prompt);
    if (!para) continue;
    const fams = surfacePropsFamiliesOf(para);
    if (fams.length >= 2) return { from_idx: p.idx, paragraph: para, families: fams };
    cands.push({ from_idx: p.idx, paragraph: para, families: fams });
  }
  return cands[0] || null;
}

const SCENE_EXIT_RE = /(?:离开|走出|走远|走开|离场|推门进|推门出|关上门|出画|转身走|迈步离|走回|进了[^，。；\n]{0,6}(?:办公室|房间|电梯|门|车)|上车离|开车走|快步走|带走|被架走|拖走|拉走)/;
const TIGHT_SOLO_CAM_RE = /(?:单人|近景|中近景|特写|画里(?:只有)?(?:无|一|两)人|画里(?:没有|无)有名人物|画里有名人物一人|没有有名人物|只取|只拍|左右邻座裁在画外|裁在画外)/;
const WIDE_MULTI_CAM_RE = /(?:全景|中全景|远景|三人|多人|同框|合影)/;
const PROMPT_SOLO_OFF_RE = /\b(?:only\s+\w+(?:\s+\w+)?\s+is\s+in\s+frame|behind\s+the\s+camera|off[- ]screen|cropped\s+out|out\s+of\s+(?:the\s+)?frame|close-up\s+on\s+\w+)\b/i;
const MINOR_EXTRA_ROLE_RE = /(?:围观|路人|青年|女生|男生|店员|服务员|骑手|保安|民警|警察|司机|大叔|阿姨|大妈|同事|顾客|群众|观众|老板|经理|专员|医生|护士|同学[甲乙丙丁戊己庚辛]?|女友|家属)/;
const cleanEnName = (s) => String(s || '').replace(/\s*\([^)]*\)/g, '').trim();

function exitedInShotText(shot, zhName, enName = '') {
  const txt = String((shot && shot.visual) || '') + '\n' + (typeof (shot && shot.sub_shots) === 'string' ? shot.sub_shots : '');
  if (zhName) {
    const esc = String(zhName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(esc + '[^。；\\n]{0,18}' + SCENE_EXIT_RE.source).test(txt)) return true;
    if (new RegExp(SCENE_EXIT_RE.source + '[^。；\\n]{0,12}' + esc).test(txt)) return true;
  }
  const pr = String((shot && shot.video_prompt) || '');
  if (enName && pr) {
    const escEn = String(enName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(escEn + '[^.\\n]{0,40}\\b(?:walks? away|walks? out|leaves?|exits?|steps? out|gone|has left)\\b', 'i').test(pr)) return true;
  }
  return false;
}

function inFramePeopleOfPrompt(promptText) {
  const out = [];
  for (const m of String(promptText || '').matchAll(/__MINIMAX_H3_REF_(\d+)__ is ([^,:;.\n]+)([^:\n]{0,160}):/g)) {
    const rawEn = m[2].trim();
    const rest = m[3] || '';
    if (/'s voice\b|\bvoice\b|\bon the phone\b|\boff[- ]screen\b|\bbehind the camera\b|\bvideo call\b/i.test(rawEn + rest)) continue;
    if (!/\b(a|an|the) (man|woman|boy|girl|teenager|young man|young woman|old man|old woman)\b/i.test(rawEn + rest)) continue;
    const en = cleanEnName(rawEn);
    if (en) out.push({ refNum: Number(m[1]), en });
  }
  return out;
}

/**
 * 向上回看同场最多 windowSize 镜（跳过插入镜与作废镜），收集在画内且未在同场写明离场的有名主要人物。
 * 返回 [{ en, zh, charId, fromIdx }]（按最近出现去重）。
 */
export function recentSameScenePresent(list, shot, windowSize = 3, { assetLookup = null } = {}) {
  const arr = Array.isArray(list) ? list : [];
  const i = arr.findIndex((x) => x && x.id === (shot && shot.id));
  if (i <= 0) return [];
  const sc = (x) => { try { const a = Array.isArray(x.scene_ids) ? x.scene_ids : JSON.parse(x.scene_ids || '[]'); return new Set(a); } catch { return new Set(); } };
  const mine = sc(shot);
  const prior = [];
  for (let k = i - 1; k >= 0 && prior.length < windowSize; k--) {
    const p = arr[k];
    if (!p || p.status === 'obsolete') continue;
    if (p.chapter !== shot.chapter) break;
    if (p.mode === 'ui_insert' || /^\s*插入/.test(String(p.visual || ''))) continue;
    const same = [...sc(p)].some((x) => mine.has(x)) || (p.scene_name && p.scene_name === shot.scene_name);
    if (!same) break;
    prior.unshift(p);
  }
  if (!prior.length) return [];
  const resolveChar = (p, refNum) => {
    let ids = p.character_ids; try { if (typeof ids === 'string') ids = JSON.parse(ids || '[]'); } catch { ids = []; }
    const id = (Array.isArray(ids) ? ids : [])[refNum - 1] || '';
    if (!id) return { charId: '', zh: '' };
    const a = typeof assetLookup === 'function' ? assetLookup(id) : Assets.get(id);
    if (!a || a.category !== 'character') return { charId: '', zh: '' };
    return { charId: id, zh: String(a.name).split(/[·・]/)[0].trim() };
  };
  // 按时间先后维护在场有名人物名单：明确离场或仅画外通话则不计入
  const present = new Map();
  for (const p of prior) {
    const pTxt = String(p.visual || '') + '\n' + (typeof p.sub_shots === 'string' ? p.sub_shots : '');
    if (p.video_prompt) {
      for (const { refNum, en } of inFramePeopleOfPrompt(p.video_prompt)) {
        const { charId, zh } = resolveChar(p, refNum);
        if (zh && MINOR_EXTRA_ROLE_RE.test(zh)) continue;
        // 仅在电话/视频里出现的人不算实体在场
        if (zh && new RegExp(zh.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^。；\\n]{0,10}(?:电话|手机里|视频里|画外|听筒)').test(pTxt)) continue;
        const key = charId || en.toLowerCase();
        if (!exitedInShotText(p, zh, en)) {
          present.set(key, { en, zh, charId, fromIdx: p.idx });
        } else {
          present.delete(key);
        }
      }
    }
    for (const [key, info] of [...present.entries()]) {
      if (exitedInShotText(p, info.zh, info.en)) present.delete(key);
    }
  }
  for (const [key, info] of [...present.entries()]) {
    if (exitedInShotText(shot, info.zh, info.en)) present.delete(key);
  }
  return [...present.values()];
}

/**
 * 检查当前非紧景/单人镜头的提示词是否把同场前 3 镜未离场的主要人物彻底蒸发。
 * 严格防误杀：已绑在本镜 character_ids、单人/近景/中近景/特写、站位表裁出画、画外标注或提示词已提及其名（含 behind the camera / off-screen）一律不误报。
 */
export function vanishedFromRecentScene(list, shot, promptText, { windowSize = 3, assetLookup = null } = {}) {
  const cam = String((shot && shot.camera) || '');
  const now = String(promptText || '');
  const nowLow = now.toLowerCase();
  // 若 camera 明确限定画内人数（画里一人/两人/无人/没有有名人物/画里有名人物一人），或全部有效机位段都是紧景/单人/限人数，不误报
  const camSegs = cam.split(/[；;]+/).map((x) => x.trim()).filter(Boolean);
  if (camSegs.length && camSegs.every((seg) => TIGHT_SOLO_CAM_RE.test(seg))) return [];
  if (/(?:画里(?:只有)?(?:无|一|两)人|画里(?:没有|无)有名人物|画里有名人物一人|没有有名人物)/.test(cam)) return [];
  if (TIGHT_SOLO_CAM_RE.test(cam) && !WIDE_MULTI_CAM_RE.test(cam)) return [];
  if (!WIDE_MULTI_CAM_RE.test(cam) && PROMPT_SOLO_OFF_RE.test(now)) return [];
  const present = recentSameScenePresent(list, shot, windowSize, { assetLookup });
  if (!present.length) return [];
  let boundIds = shot && shot.character_ids;
  if (typeof boundIds === 'string') { try { boundIds = JSON.parse(boundIds || '[]'); } catch { boundIds = []; } }
  const boundSet = new Set(Array.isArray(boundIds) ? boundIds : []);
  const sb = String((shot && shot.visual) || '') + '\n' + (typeof (shot && shot.sub_shots) === 'string' ? shot.sub_shots : '');
  // 若本镜明确写双人同框且已绑 2 名角色，则其余人属于取景外不误报
  if (/双人/.test(cam) && !WIDE_MULTI_CAM_RE.test(cam) && boundSet.size >= 2) return [];
  return present.filter((p) => {
    if (!p.zh) return false;
    if (p.charId && boundSet.has(p.charId)) return false;
    if (nowLow.includes(p.en.toLowerCase())) return false;
    if (outOfFraming(shot, p.zh)) return false;
    if (new RegExp(String(p.zh).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^。；\\n]{0,12}(?:画外|裁出画|不入画|不在画面|离开|已走)').test(sb)) return false;
    return true;
  });
}

/**
 * 分镜写在画外的人（「程晓棠、邵廷岳在画外两侧」「画外的邵廷岳」），提示词里却有把他摆进画面的句子、又没有一句写他在画外。
 * 返回 [{ zh, en }]。references[i].label 以中文名开头，对应 __MINIMAX_H3_REF_{i+1}__ 的英文名。
 */
export function offscreenPlacedInFrame(storyboard, text, references, boundNames) {
  const sb = String(storyboard || ''); const t = String(text || '');
  const off = new Set();
  for (const cl of sb.split(/[。；;\n]/)) {
    const m = cl.match(/^(.*?)在画外/);
    if (m && !/看|望|盯|朝|对着|向/.test(m[1])) for (const n of boundNames) if (m[1].includes(n)) off.add(n);
    for (const n of boundNames) if (new RegExp('画外的?' + n).test(cl)) off.add(n);
  }
  if (!off.size) return [];
  const body = t.slice(Math.max(0, t.indexOf('summary:')));
  const sents = body.split(/(?<=[.;!?])\s+|\n/);
  const OFF = /off[ -]screen|out of (?:the )?frame|outside the frame|behind the camera|never in frame|not in frame/i;
  const IN = /stands? (?:on |at )?screen-(?:left|right)|on screen-(?:left|right)|right of centre|left of centre|in the centre|in frame|in the frame/i;
  const out = [];
  for (const zh of off) {
    const i = (references || []).findIndex((r) => String((r && r.label) || '').startsWith(zh));
    if (i < 0) continue;
    const tag = '__MINIMAX_H3_REF_' + (i + 1) + '__';
    const m = new RegExp(tag + ' is ([^,.;:]+)').exec(t); const en = m ? m[1].trim() : '';
    const hits = (x) => (en && x.includes(en)) || x.includes(tag);
    const mentioned = sents.filter(hits);
    if (mentioned.some((x) => OFF.test(x))) continue;
    if (mentioned.some((x) => IN.test(x))) out.push({ zh, en: en || tag });
  }
  return out;
}

/** 提示词里的脸红 / 眼眶红：分镜没写就不该有；写了也不许 throughout 或进开场帧。返回有问题的句子 */
export function flushProblems(storyboard, text) {
  const FL = /\b(flush(?:ed|es|ing)?|blush(?:ed|es|ing)?|red-rimmed|eyes redden|rims of (?:his|her) eyes (?:are|turn) red|red in the face|reddened (?:face|cheeks))\b/i;
  const asked = /(?:脸|耳|眼|颊|皮肤|脖子|面|胸)[^，。；]{0,10}红|红[^，。；]{0,4}(?:脸|耳|眼)|涨红|通红|泛红|醉/.test(String(storyboard || ''));
  const t = String(text || ''); const body = t.slice(Math.max(0, t.indexOf('summary:')));
  return body.split(/(?<=[.;!?])\s+|\n/).filter((x) => FL.test(x) && !/\b(no|never|not|without)\b[^.;]{0,20}\b(flush|blush|red)/i.test(x)
    && (!asked || /\bthroughout\b|the whole (?:shot|time)|opening frame/i.test(x)));
}

/** 分镜里开口、又没写在画外 / OS / 电话 / 心声的绑定人物，提示词「Exactly N named …」名单句里却没有他。返回 [{ zh, en }] */
export function speakerMissingFromCast(storyboard, dialogue, text, references, boundNames) {
  const t = String(text || '');
  const lists = t.split(/\n|(?<=\.)\s+/).filter((x) => /\bExactly (?:\d+|one|two|three|four|five) named (?:people|person)\b/i.test(x));
  if (!lists.length) return [];
  // 只看分时段机位里「动作｜机位｜说话人：台词」这种行：说话人自己的动作写在这一段画面里，且不是手机里 / 电话里 / 画外 / OS
  const speakers = new Set();
  for (const line of String(storyboard || '').split(/\n/)) {
    const parts = line.split('｜'); if (parts.length < 2) continue;
    const act = parts[0];
    for (const p of parts.slice(1)) {
      const m = p.match(/^\s*([^：:（(]{1,12})\s*[：:]/); if (!m) continue;
      const zh = m[1].trim();
      if (act.includes(zh) && !/手机里|电话里|视频里|屏幕里|画外|OS|心声|听筒|声音|声响|传出|传来/.test(act)) speakers.add(zh);
    }
  }
  const out = [];
  for (const zh of speakers) {
    if (!boundNames.includes(zh)) continue;
    const i = (references || []).findIndex((r) => String((r && r.label) || '').startsWith(zh)); if (i < 0) continue;
    const tag = '__MINIMAX_H3_REF_' + (i + 1) + '__';
    // 只认写成人的参考（不是声音、不是界面、不是「只出声」的人）；没有定义行的旧格式稿不判
    const def = (t.split('\n').find((l) => l.startsWith(tag + ' is ')) || '');
    if (!def || !/\b(?:man|woman|boy|girl|person)\b/i.test(def) || /\bvoice\b|only a voice|on the phone|off screen|off-screen/i.test(def.slice(0, 160))) continue;
    const m = new RegExp(tag + ' is ([^,.;:]+)').exec(def); const en = m ? m[1].trim() : tag;
    const low = (x) => x.toLowerCase().replace(/^the /, '');
    if (lists.some((x) => low(x).includes(low(en)) || x.includes(tag))) continue;
    out.push({ zh, en });
  }
  return out;
}
