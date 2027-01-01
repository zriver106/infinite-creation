import { stalePromptFields } from '../core/shot-provenance.js';
import { writeExportTimeline } from '../core/export-timeline.js';
import { probeVideoInfo } from '../core/ffmpeg.js';
import { applyPanelOverlays } from '../core/panel-overlay.js';
import { plateLockLine, sharedFirstFrameRuns, sharedFirstFrameWarnText } from '../core/camera-plate.js';
import { autoReviewUiMaster } from './ui-master-autoreview.js';
import { applyMustSeeFills } from '../core/must-see.js';
import { applyWearStates, undoStaleWearStates } from '../core/wear-state.js';
import { applyStageStates } from '../core/state-stage.js';
import { checkStaleForExport } from '../core/storyboard-stale.js';
import { writeChapterCast } from '../core/onscreen-cast.js';
import { liveAssets, archivedIdSet, isArchivedAsset } from '../core/asset-archive.js';
import { sceneStandIns, sceneStandInText } from '../core/scene-standin.js';
import { mvOverviewAssetFor } from '../core/scene-mv.js';
import { sceneMasterForAsset, getSceneMaster } from '../core/scene-master.js';
import { camCellIssues, camIssueText, layoutHint } from '../core/cam-direction.js';
import { autoChainFirstFrame, tailStrangers } from './continuity.js';
import { precheckShot, recordPrecheck } from './blocking-precheck.js';
import { loadBlocking } from '../core/blocking.js';
import { isUiInsert, makeUiInsertClip, uiInsertProblems, uiMasterOfShot } from '../core/ui-insert.js';
import { uiMasterReviewed, UI_KIND_LABEL } from '../core/ui-master-fit.js';
import { mergeGapList, getGapList, gapKey, imageOptionalCharacterIds } from '../core/asset-gaps.js';
import { qaClip, qaClipInBackground, noteQaFailures, chapterQaRetryLimit, runChapterShotQaRetry } from './clip-qa.js';
import path from 'node:path';
import { pruneOlderChapterExports } from '../core/export-prune.js';
import { pickDefaultTrack, preferredNos } from './bgm-default.js';
import { withGpuAccess, markPostRender } from '../core/render-gate.js';
import { finalizeExport, interpModeOf } from '../core/fps-finalize.js';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { checkShotSpeakers } from '../core/speaker-check.js';
import { checkDialogueInD, shotVoiceText, withNarration, assertDialogueInD, prepareEachSkippingDialogueGate, appendDialogueGateError, assertAssembleGate, assembleGateReport, assembleGateReportNeeded, assembleGateWarnText, pendingChaptersText, DIALOGUE_GATE_VERSION } from '../core/dialogue-d-gate.js';
import {
  loadConfig, Projects, Assets, Shots, ShotVideos, Chapters, Workflows, ReferenceImages,
  logger, uid, slugify, randomSeed, chapterStats, Queue, Jobs,
  ROOT, SKILLS_DIR, ensureProjectDirs, projectDir, resolveProjectPath,
  assembleShotReferences, fallbackVideoPrompt, validateSubShots, parseSubShotEndSeconds,
  dialogueSpeakerNames, MAX_SPEAKERS_PER_SHOT,
  SHOT_DIALOGUE_MAX_RATE, SHOT_DURATION_MIN, SHOT_DURATION_MAX, SHOT_DURATION_DEFAULT,
  fallbackAssetPrompt, llmChat, extractJson, CHARACTER_T2I_LAYOUT_CONSTRAINT,
  imageToDataUrl, buildVisionUserMessage,
  runWorkflow, pickOutput, downloadToFile, getSpecForKind, getR2vSpecForResolution, uploadTaskInput,
  mergeVideos, withWriteContext, resolveSubtitles, renderConcurrencyLimit, inferVideoMode, resolveShotVideoMode,
  probeImageSize, resizeImageFile,
  listNovelFiles, readNovelFile, writeNovelFile, loadNovelState, saveNovelState,
  stripUiContextKeys, deliverChapterExport, txImmediate, logSubmitRequest,
  renderLockDisabled, tryAcquireRenderLock, renderLockState, readRenderLockLast, chapterRenderLockKey, shotRenderLockKey,
  runChapterPost, readPostSettings, runFfmpeg,
} from '../core/index.js';
import { PROJECT_ASSET_SUBDIRS, ASSET_CATEGORY_IDS, imageSizeFor, IMAGE_RESOLUTIONS, RATIO_LIST, inferVoiceBaseline, filterReferenceImages, CONTEXT_KEYS, textMentions, isVariantAssetCategory, VIDEO_MODES, buildExpressionSwitchBlock, expressionSwitchValues } from '../shared/index.js';
import { uploadedImageProtected, shouldSkipAssetImage, shouldSkipDesignVoice, patchWithoutClobberingUploadedSource, resolveNameFromMap, findExistingByName, findExistingCostume, sanitizeVoiceRef } from '../shared/asset-policy.js';
import { runAssetPrecheck, precheckBrief } from './asset-precheck.js';
import { buildGroupedCatalog, buildCategoryPage, collectMissingBindingWarnings, CATALOG_PAGE_SIZE } from './asset-catalog.js';
import { bgmMapFile, loadBgmLibrary, matchLibraryTrack, pickFromCaption, libraryFileAbs, sha256File, durationSeconds, trackDescription, trackLabel, libraryCatalogLine } from '../shared/bgm-library.js';
import { checkShotMusic } from '../core/music-check.js';
import { loadSkillWithResources, renderSkillContent, icSkillAllowed } from './skill-engine.js';
import { loadRuleIndex, readSkillLines, requiredRanges, appendProjectJsonl, RULE_TEXT_LIMIT, promptExtraIndexes } from '../core/rule-book.js';
import { applyScriptPatch } from '../core/script-patch.js';
import { newerUnselected, newerUnselectedText } from '../core/newer-candidate.js';
import { normalizeLink, linkContradictions, autoLink, LINK, linkOf, autoCutIn, crossChapterLink, sceneTransitionWay } from '../core/cut-type.js';
import { withWriteContext as withWriteCtx } from '../core/changelog.js';
// ic28：文本类 LLM 调用统一按「Agent 大脑」设置走（外部 Agent 为主，按设置回落 OpenAI 兼容接口）
import { brainChat, brainReady } from './brain.js';
import { guardToolCall } from './guard.js';
import { scriptNamesOf } from '../core/name-align.js';
import { packSegments, spokenDialogueChars } from '../core/segment-pack.js';
import { ensureUiMaster } from '../core/ui-master-compose.js';
import { latinInChinese } from '../core/subtitle-text.js';
import { assertStageSkills, noteSkillServed, stageGuardsOn, checkDialogueAgainstScript, costumeBindingError, STAGE_MUSIC_TOOLS, noteSkillLinesServed, scriptReadMissing, checkScriptDraft, storyboardScriptNotes, storyboardNotInScript, storyboardContinuityNotes, storyboardSeatNotes, uiMasterGaps, uiMasterNotes, noteSkillRefServed, noteScriptSaved, checkScriptW } from './stage-guards.js';
import { gapListOn, icAutoBindOn, recordAgentAssetRequest, GAP_BLOCKED_CREATE_CATEGORIES } from './asset-check.js';
import { checkShotBindings, bindingSummary } from './binding-check.js';
import { getLocations } from '../core/locations.js';
import { devoiceSilentShots } from '../core/silent-voice.js';
import { noteSceneRefGaps } from './scene-ref-gaps.js';
import { waitComfy, isComfyGone } from '../core/comfy-ready.js';
import { leadInRenderPlan, extractTailClip, LEAD_IN_FRAMES, assemblyInputsFor, planTransitionLeadIns, LEAD_IN_SOURCE, LEAD_IN_OFF, leadInPrevOf, stripLeadInLine, leadInLineOf } from '../core/lead-in.js';
import { leadInContext, currentVideoKey, staleAfterSelect, staleLeadInText } from './lead-in-ctx.js';
import { guardShotVideo, shotRefImagePaths, detectStaticHeadFlash } from '../core/ref-leak.js';
import { guardClipQuality, resolveClipQualityOptions, isExpectedBlackShot } from '../core/clip-quality.js';
import { videoRefCropFor } from '../core/videoref-crop.js';
import { resolveShotKeyframes, firstFrameStatus, prevShotOf, clearFrame, prevShotHardQaIssues } from '../core/first-frame.js';
import { keyframeReviewOf } from '../core/camera-rig.js';
import { chapterMusicForMerge, normalizeCues, normalizeLoop, CUE_SILENCE } from '../core/bgm-cues.js';
import { checkChapterBgmReady } from '../core/chapter-music.js';
import { searchWeb, searchImages, downloadImageSafe } from './search.js';

// ================= 工具定义（OpenAI function-calling） =================
export const TOOL_DEFINITIONS = [
  { type: 'function', function: { name: 'skill', description: '加载一个可用技能的完整说明与参考文件索引，返回技能正文后严格遵循；需要某个参考文件全文时再用 skill_reference。命中以下任务前必须先调用：写视频提示词→skill(h3-prompt-writing)；拆分镜脚本→skill(story-pipeline-cn)；写图片/图生图提示词→skill(image-prompt-writing)；设计人物音色→skill(tts-voice-design)；总流水线→skill(novel-to-video)。短剧/漫剧：短剧编剧→skill(0715-scriptwriter)；剧本总控→skill(script-master)；小说改编→skill(novel-to-skitscreenplay)；转分镜→skill(novel-to-storyboard)；文字分镜JSON→skill(hf-drama-storyboard-script)；漫剧策划→skill(ai-manga-planner)；漫剧导演→skill(manju-director-agent)；漫剧全流程→skill(manga-drama-generator)；脚本转漫剧→skill(script-to-manga)；分镜解析→skill(comic-drama-generator)；镜头库/影视级→skill(cinematic-ai-comic-director)；道具年代一致→skill(era-consistency-optimizer)；全栈分镜提示词→skill(manga-full-stack)。漫剧老李套装→skill(short-drama-director)（子技能 sd-script/sd-storyboard/sd-asset/sd-combat/sd-feed/sd-qc 等按目录选择）；微短剧分集剧本→skill(short-drama-scriptwriting)。', parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } } },
  { type: 'function', function: { name: 'skill_lines', description: '按行号读规则书技能（有 规则全文.index.json 的技能，如 h3-prompt-writing）的 规则全文.md 第 from–to 行（1 起算、闭区间）。行号看 skill() 返回的地图或 get_shot_prompt_brief 的 required_ranges。单次上限 40000 字，超了或越界报错。', parameters: { type: 'object', properties: { name: { type: 'string' }, from: { type: 'integer' }, to: { type: 'integer' } }, required: ['name', 'from', 'to'] } } },
  { type: 'function', function: { name: 'report_rule_gap', description: '登记规则缺口：遇到规则书里没有规定的情况、只能自己判断时调用（先查地图确认确实没有）。', parameters: { type: 'object', properties: { shot_id: { type: 'string' }, situation: { type: 'string', description: '遇到了什么情况' }, what_i_did: { type: 'string', description: '我是怎么处理的' }, why: { type: 'string', description: '为什么这样处理' } }, required: ['situation', 'what_i_did', 'why'] } } },
  { type: 'function', function: { name: 'skill_reference', description: '加载某技能 references 目录下的单个参考文件全文（例如 skill_reference(name="script-master", ref="framework.md")；子目录文件用相对路径，如 ref="style-bible/style-lock-protocol.md"）。先用 skill() 查看该技能的参考文件索引，再按需加载单个文件。', parameters: { type: 'object', properties: { name: { type: 'string' }, ref: { type: 'string' } }, required: ['name', 'ref'] } } },
  { type: 'function', function: { name: 'get_project', description: '读取当前项目信息与上下文摘要（人物圣经/风格指南/连续性记录），含章节列表。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'list_chapters', description: '列出项目章节（每章的标题/序号/状态/该章分镜数/是否有剧本）。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'get_chapter', description: '读取某章的完整内容：小说原文 novel 与剧本 script。拆分镜前先读本章剧本；剧本为空且项目开启自动生成时，先写剧本再拆分镜。', parameters: { type: 'object', properties: { chapter: { type: 'string', description: '章节标题或 id（先用 list_chapters 查看本项目章节）' } }, required: ['chapter'] } } },
  { type: 'function', function: { name: 'set_link_states', description: '给本章分镜逐镜标衔接状态（读剧情判断，Andy 12-05）：items 每项 { idx, state: 衔接首帧 | 衔接尾帧 | 无需衔接, reason }。衔接首帧＝本镜开头接上一镜（含上一集末镜）最后 22 帧连同声音；同一场戏里没切到别的场景的相邻镜、上一集末镜到下一集首镜默认衔接首帧。无需衔接＝剧情切到别的场景（换场、跳时、闪回、插入镜）。衔接尾帧＝要求下一镜衔接首帧。插入镜本身无需衔接，插入镜后一镜衔接首帧（接插入镜前一镜）。理由里写判断依据（连续、同场跳切、转场）。auto=true 时没给的镜按剧本场次自动判一次。存后检查状态和事实矛盾（只报不拦）。', parameters: { type: 'object', properties: { chapter: { type: 'string' }, auto: { type: 'boolean', description: 'true＝没在 items 里的、还没标的镜按剧本场次自动判（同一场相邻→衔接首帧，换场/插入镜→无需衔接）' }, items: { type: 'array', items: { type: 'object', properties: { idx: { type: 'number' }, state: { type: 'string' }, reason: { type: 'string' } }, required: ['idx', 'state', 'reason'] } } }, required: ['chapter'] } } },
  { type: 'function', function: { name: 'patch_chapter_script', description: '局部改本章剧本（带具体要求的返工用它，不整章重写）：在原稿上按「原文片段→新文片段」或按场次整场替换。原文片段要逐字一致、在剧本里只出现一次；任何一处找不到或不唯一，整批拒绝、一字不改。存后照样跑剧本存盘检查，改前改后记进修改记录。', parameters: { type: 'object', properties: { chapter: { type: 'string', description: '章节标题或 id' }, requirement: { type: 'string', description: '这次返工的要求说明（谁提的、改什么、为什么），原样记进修改记录' }, edits: { type: 'array', description: '按顺序应用的修改', items: { type: 'object', properties: { old: { type: 'string', description: '原文片段（逐字，唯一）' }, new: { type: 'string', description: '新文片段（删掉就给空串）' }, scene: { type: 'number', description: '整场替换时填场次号 N（不填 old），new 以【第N场｜…】开头' } } } } }, required: ['chapter', 'requirement', 'edits'] } } },
  { type: 'function', function: { name: 'set_chapter_script', description: '写入本章剧本（拆分镜的唯一剧情蓝本）。已有非空剧本时默认拒绝覆盖，仅当用户明确要求重写剧本时才传 overwrite:true。', parameters: { type: 'object', properties: { chapter: { type: 'string', description: '章节标题或 id' }, script: { type: 'string', description: '完整剧本文本：场次【第N场｜时间｜地点】+ 出场人物 + 场景/动作描述 + 台词（人物名：台词）+ 必要旁白' }, overwrite: { type: 'boolean', description: 'true=允许覆盖已有剧本（仅当用户明确要求重写剧本时）' } }, required: ['chapter', 'script'] } } },
  { type: 'function', function: { name: 'save_context', description: '写入项目上下文文件：bible（人物圣经）/ style（风格指南）/ continuity（连续性记录，追加）。', parameters: { type: 'object', properties: { key: { type: 'string', enum: ['bible', 'style', 'continuity'] }, content: { type: 'string' } }, required: ['key', 'content'] } } },
  { type: 'function', function: { name: 'report', description: '向任务进度汇报一条状态（阶段/详情）。', parameters: { type: 'object', properties: { phase: { type: 'string' }, detail: { type: 'string' } }, required: ['detail'] } } },
  { type: 'function', function: { name: 'list_assets', description: '列出项目资产。不传 category 时按人物/服装/场景/道具分类返回（每类分页，默认每页 80 条，has_more 时再按类翻页）。写分镜前必须看完这四类，不要只列人物。传 category 时返回该类的分页结果。每条含 description/status/has_image；提示词请再按需查看。', parameters: { type: 'object', properties: { category: { type: 'string', enum: ASSET_CATEGORY_IDS }, page: { type: 'integer', description: '页码，从 1 起' }, page_size: { type: 'integer', description: '每页条数，默认 80，最大 200' } } } } },
  { type: 'function', function: { name: 'create_asset', description: '创建资产（人物/场景/道具/语音/其他）。category=costume（服装）/age（年龄）是「挂在角色下的变体」，必须用 parent_id 指向本项目的角色资产；否则该变体在生成阶段会被静默忽略（refs.js 只按 parent_id 把它映射到角色）。更推荐直接用 change_outfit/design_outfits（服装）或 change_age/design_ages（年龄）生成变体。', parameters: { type: 'object', properties: { category: { type: 'string', enum: ASSET_CATEGORY_IDS }, name: { type: 'string' }, description: { type: 'string' }, voice_desc: { type: 'string', description: '人物声音特征描述（仅人物）：性别+年龄段+音色质感，如「青年男性，嗓音低沉」。后续 design_voice 会优先用它作为音色描述。' }, parent_id: { type: 'string', description: '仅服装（costume）/年龄（age）变体需要：所挂角色（character）资产的 id。缺了会被拒绝。' } }, required: ['category', 'name'] } } },
  { type: 'function', function: { name: 'update_asset', description: '更新资产字段（描述/提示词/参考语音/一致性锚点）。注意：用户若在素材库手动保存过该资产的提示词（prompt_locked=1），本工具不会覆盖它，只会更新其他字段——不要试图用本工具改写用户手写的提示词。', parameters: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, voice_desc: { type: 'string', description: '人物声音特征描述：性别+年龄段+音色质感，如「青年男性，嗓音低沉」。' }, prompt: { type: 'string' }, negative_prompt: { type: 'string' }, voice_ref: { type: 'string' }, consistency_key: { type: 'string' } }, required: ['id'] } } },
  { type: 'function', function: { name: 'generate_asset_image', description: '文生图生成资产图片（Qwen-Image-2512）。prompt 为空时用资产描述兜底。', parameters: { type: 'object', properties: { asset_id: { type: 'string' }, prompt: { type: 'string' }, negative_prompt: { type: 'string' }, ratio: { type: 'string' }, resolution: { type: 'string', enum: IMAGE_RESOLUTIONS, description: '图片分辨率档位；缺省用项目设置' } }, required: ['asset_id'] } } },
  { type: 'function', function: { name: 'edit_asset_image', description: '图生图/图像编辑（Qwen-Image-Edit-2511）：以参考图 + 指令生成新图，用于一致性变体。reference_asset_id 传资产 id、reference_image_path 传参考图相对路径（二者选一，缺省用资产自身图）。', parameters: { type: 'object', properties: { asset_id: { type: 'string' }, prompt: { type: 'string' }, reference_asset_id: { type: 'string' }, reference_image_path: { type: 'string' }, ratio: { type: 'string', description: '输出宽高比；缺省跟随参考图' }, resolution: { type: 'string', enum: IMAGE_RESOLUTIONS, description: '图片分辨率档位；缺省用项目设置' } }, required: ['asset_id', 'prompt'] } } },
  { type: 'function', function: { name: 'change_outfit', description: '人物换装：以角色 canonical 参考图为参考，用图生图（Qwen-Image-Edit）生成该角色的一套新服装资产（category=costume，parent_id 指向角色），供分镜按章引用。label 为服装短名（如「进城旧衣」），用于资产命名与分镜引用；outfit 为服装外观描述。仅当剧情「确实发生换装事件」（沐浴/洗澡/更衣/换衣/换装/换上新衣）时才调用；不同场景、不同镜头、不同机位都不算换装，没有换装事件的角色一律直接用 canonical 图，禁止生成服装变体。剧情出现换装事件后，为对应角色生成一套新服装，并在换装事件之后的镜头用 set_storyboard 的 costumes 字段引用。同一个角色在一个分镜里只引用一件服装。', parameters: { type: 'object', properties: { character_id: { type: 'string' }, outfit: { type: 'string' }, label: { type: 'string' }, prompt: { type: 'string' } }, required: ['character_id', 'outfit'] } } },
  { type: 'function', function: { name: 'design_outfits', description: '仅当剧情确有换装事件（沐浴/更衣/换上新衣、时间跳跃后换装）时才调用。给角色一次性设计并生成多套服装资产（衣橱）：以角色 canonical 参考图为参考，用图生图为每套服装生成一张服装图（category=costume，parent_id 指向角色），供分镜按服装名引用对应那套。不同场景、不同镜头、不同机位都不算换装；没有换装事件的角色不要调用（直接用 canonical 图，避免素材冗余）。同一角色的整套素材通常只需要 1 套服装，不要按场景给同一角色生成多套。outfits 传该角色真正需要的服装清单，每套含 name（服装短名，如「进城旧衣」「沐浴后家居服」）与 description（服装外观描述）。', parameters: { type: 'object', properties: { character_id: { type: 'string' }, outfits: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' } }, required: ['name', 'description'] } } }, required: ['character_id', 'outfits'] } } },
  { type: 'function', function: { name: 'change_age', description: '人物年龄变体：以角色 canonical 参考图为参考，用图生图（Qwen-Image-Edit）生成该角色某一时期/年龄的样貌（category=age，parent_id 指向角色），保持脸/五官/发型/画风一致、只改年龄，供回忆/时间跳跃镜头按章引用。label 为年龄短名（如「年轻」「中年」「老年」），用于资产命名与分镜引用；age 为年龄/时期外观描述。仅当剧情「明确发生时间跳跃或年龄变化」（回忆/闪回、小时候、多年前、多年后、步入中老年等）时才调用；「年轻」「少年」这类普通外貌描写不算。同一个角色只需生成剧情真正需要的那一个时期变体，不要为同一角色生成多个年龄段。', parameters: { type: 'object', properties: { character_id: { type: 'string' }, age: { type: 'string' }, label: { type: 'string' }, prompt: { type: 'string' } }, required: ['character_id', 'age'] } } },
  { type: 'function', function: { name: 'design_ages', description: '仅当剧情明确展示角色不同年龄段/时期（回忆/闪回/时间跳跃/年龄变化）时才调用。给角色生成对应时期的年龄变体：以角色 canonical 参考图为参考，用图生图为每个时期生成一张年龄变体图（category=age，parent_id 指向角色），供分镜按变体名引用。剧情没有年龄变化、或只有「年轻/少年」这类普通外貌描写的角色不要调用（直接用 canonical 图，避免素材冗余）；同一个角色只需一个真正需要的时期变体时，不要生成多个。ages 传该角色的时期清单，每项含 name（年龄短名，如「年轻」「中年」「老年」）与 description（年龄/时期外观描述）。', parameters: { type: 'object', properties: { character_id: { type: 'string' }, ages: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' } }, required: ['name', 'description'] } } }, required: ['character_id', 'ages'] } } },
  { type: 'function', function: { name: 'view_asset', description: '查看某资产的参考图（视觉模型）：返回资产元数据与图片块；模型不支持图片输入时仅返回文本。', parameters: { type: 'object', properties: { asset_id: { type: 'string' } }, required: ['asset_id'] } } },
  { type: 'function', function: { name: 'view_shot_references', description: '查看某分镜的参考素材图（角色/场景/道具/服装，视觉模型）：返回清单与 ≤9 张参考图；模型不支持图片输入时仅返回文本。', parameters: { type: 'object', properties: { shot_id: { type: 'string' } }, required: ['shot_id'] } } },
  { type: 'function', function: { name: 'view_project_references', description: '查看用户上传的参考图片素材（视觉模型）：返回参考图清单与图片块，据此分析其内容/画风/元素并生成风格与设定一致的新素材；模型不支持图片输入时仅返回文本清单。', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'register_voice', description: '登记资产（人物）的参考音色文件名（相对项目 assets/voice/）。', parameters: { type: 'object', properties: { asset_id: { type: 'string' }, voice_ref: { type: 'string' } }, required: ['asset_id', 'voice_ref'] } } },
  { type: 'function', function: { name: 'design_voice', description: '用 Qwen3 TTS 音色设计工作流为人物设计音色：text 是人物朗读的简短自我介绍文案（20~30 字，约 5 秒，禁止长篇大论），voice_description 是音色描述（不限制字数，可详细写；必须包含性别与年龄段，如「青年男性，嗓音低沉」，缺失会导致音色性别/年龄错乱）。生成语音样本并存为该项目 voice_ref。', parameters: { type: 'object', properties: { asset_id: { type: 'string' }, text: { type: 'string', description: '人物朗读的简短自我介绍，20~30 字，约 5 秒' }, voice_description: { type: 'string', description: '音色描述，不限制字数，必须包含性别与年龄段' }, force: { type: 'boolean', description: '已有音色也重新生成；只在明确要求重做时用' } }, required: ['asset_id'] } } },
  { type: 'function', function: { name: 'generate_assets_batch', description: '按工作流类型分批统一生成项目素材：先文生图全部图片类资产（人物/场景/道具），再设计全部人物音色（Qwen3-TTS）。批次会一次性排入渲染槽位并发提交，实际并发上限由渲染槽位决定（RunningHub 按 runninghubConcurrency，本地 ComfyUI 恒为 1）。已生成成功的资产自动跳过（幂等）。only 可传 ["image"] 或 ["tts"] 只跑其中一类（用于把两类分到不同的 ComfyUI 实例）。', parameters: { type: 'object', properties: { only: { type: 'array', items: { type: 'string', enum: ['image', 'tts'] } } } } } },
  { type: 'function', function: { name: 'generate_asset_from_reference', description: '以某张用户上传的参考图为输入，用图生图（Qwen-Image-Edit）生成一个新素材资产（category/name 指定）。用于「参考生成新素材」：先分析参考图内容/风格，再据此派生新素材。category=costume/age 属「挂在角色下的变体」，必须用 parent_id 指向本项目的角色资产。', parameters: { type: 'object', properties: { reference_id: { type: 'string' }, category: { type: 'string', enum: ASSET_CATEGORY_IDS }, name: { type: 'string' }, prompt: { type: 'string' }, description: { type: 'string' }, parent_id: { type: 'string', description: '仅服装（costume）/年龄（age）变体需要：所挂角色（character）资产的 id。' } }, required: ['reference_id', 'category', 'name'] } } },
  { type: 'function', function: { name: 'set_storyboard', description: '写本章分镜（chapter 传章节标题或章节 id）。新任务用 segments：分镜（no、scene_name 照剧本场头、scene 场景资产名、link_state）+ 时刻列表（seconds 1–6、visual、camera、characters、offscreen、costumes、ages、props、dialogue、narration、blocking、must_see、must_see_kind、continuous），系统按技术上限装成子镜头（每段最长 15 秒、平均分配，只在时刻之间切）；写法见 skill(script-rules) 的拆镜部分。台词逐字照抄本章剧本、每行带说话人，每秒不超过 5.5 字；资产写名字，资产库还没有的名字先记下、不拒。整章以本次为准（旧子镜头标已作废，不删除）。不接受 video_prompt。旧格式 shots（直接写子镜头）只用于手动修补。', parameters: { type: 'object', properties: { chapter: { type: 'string', description: '用 segments 时必填：本章标题' }, segments: { type: 'array', description: '分镜列表（新格式）', items: { type: 'object', properties: { no: { type: 'number' }, scene_name: { type: 'string' }, scene: { type: 'string' }, link_state: { type: 'object', properties: { state: { type: 'string' }, reason: { type: 'string' } } }, moments: { type: 'array', items: { type: 'object', properties: { seconds: { type: 'number' }, visual: { type: 'string' }, camera: { type: 'string' }, characters: { type: 'array', items: { type: 'string' } }, offscreen: { type: 'array', items: { type: 'string' } }, costumes: { type: 'object', additionalProperties: { type: 'string' } }, ages: { type: 'object', additionalProperties: { type: 'string' } }, props: { type: 'array', items: { type: 'string' } }, dialogue: { type: 'array', items: { type: 'string' } }, narration: { type: 'string' }, blocking: { type: 'array', items: { type: 'object', properties: { who: { type: 'string' }, at: { type: 'string' }, facing: { type: 'string' }, pose: { type: 'string' }, move: { type: 'string' } } } }, must_see: { type: 'string' }, must_see_kind: { type: 'string', enum: ['screen', 'object'] }, continuous: { type: 'boolean' } } } } } } }, shots: { type: 'array', items: { type: 'object', properties: { idx: { type: 'number' }, chapter: { type: 'string' }, scene_name: { type: 'string' }, duration: { type: 'number' }, characters: { type: 'array', items: { type: 'string' } }, scenes: { type: 'array', items: { type: 'string' } }, props: { type: 'array', items: { type: 'string' } }, costumes: { type: 'array', items: { type: 'string' } }, ages: { type: 'array', items: { type: 'string' } }, audios: { type: 'array', items: { type: 'string' } }, sub_shots: { type: 'string' }, dialogue: { type: 'string' }, narration: { type: 'string' }, camera: { type: 'string' }, visual: { type: 'string' }, link_state: { type: 'object', description: '衔接状态（读剧情判断，不按地点）：{ state: 衔接首帧 | 衔接尾帧 | 无需衔接, reason }。衔接首帧＝本镜开头接上一镜最后 22 帧连同声音（同一场戏相邻镜、跨集首镜默认如此）；无需衔接＝切到别的场景（换场、跳时、闪回、插入镜）。理由写判断依据。没给的镜按剧本场次自动判。', properties: { state: { type: 'string' }, reason: { type: 'string' } } }, video_prompt: { type: 'string', description: '不要传：分镜阶段不写提示词，带了整批拒绝（提示词由「提示词撰写」任务写）。' } } } }, clear: { type: 'boolean', description: '只清空本次写入涉及章节的现有分镜（按 idx 重写本章），其他章节的分镜一律保留；省略=追加/更新' }, replace_chapter: { type: 'boolean', description: '本次是否是整章重写：true=本章没被本次写到的旧镜全部标「已作废」（不删除，可恢复）；false=一律不作废（只改部分镜头时用）；省略=本次镜号从 1 连续时，自动作废镜号更大的、本任务开始前就有的旧镜' } }, required: [] } } },
  { type: 'function', function: { name: 'list_shots', description: '列出项目分镜及其状态。', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'update_shot', description: '更新某分镜字段（video_prompt 为按 h3-prompt-writing 技能写好的 H3 视频提示词，生成视频前必须先写入）。', parameters: { type: 'object', properties: { shot_id: { type: 'string' }, sub_shots: { type: 'string' }, dialogue: { type: 'string' }, narration: { type: 'string' }, camera: { type: 'string' }, visual: { type: 'string' }, duration: { type: 'number' }, video_prompt: { type: 'string' }, mode: { type: 'string', description: '生成模式（缺省 auto=按参考素材自动推断）：reference=全能参考（多图+音视频）；image=图生视频（1 张图）；text=文生视频（不连接任何媒体节点）；digital_human=数字人（预留，暂不对接业务）。首尾帧不在本工具内使用，只能由用户在「插入自定义分镜」里手动选择' } }, required: ['shot_id'] } } },
  { type: 'function', function: { name: 'generate_shot_video', description: '为某分镜生成视频（MiniMax H3 Ref2VA）。', parameters: { type: 'object', properties: { shot_id: { type: 'string' } }, required: ['shot_id'] } } },
  { type: 'function', function: { name: 'regenerate_shot', description: '重新生成某分镜视频，可带反馈文字（如「镜头拉近/让人物微笑」）。render=false 时只用 LLM 按反馈改写 video_prompt，不提交 ComfyUI 渲染。append=true 时把新视频追加为该分镜的新候选（保留旧候选），默认 false 为替换整批候选。', parameters: { type: 'object', properties: { shot_id: { type: 'string' }, feedback: { type: 'string' }, render: { type: 'boolean', description: 'false=只做 LLM 改写提示词，不渲染视频；默认 true' }, append: { type: 'boolean', description: 'true=追加为新候选（保留旧候选），false=替换整批候选（默认）' } }, required: ['shot_id'] } } },
  { type: 'function', function: { name: 'set_chapter_music_cues', description: '为指定章节写 BGM cue 表（章内切曲、撤乐、音量自动化），合并成片（assemble_video / 导出）时按 cue 执行。cues 是数组，每条 {start, end, music_id, fade_in, fade_out, source_offset}：start/end 是成片时间轴上的秒数；music_id 填康康合集两位编号（与 set_chapter_music 同样解析），或 "silence" 表示这段撤掉全部 BGM、只留现场声和对白；fade_in/fade_out 是本段淡入、淡出秒数（缺省 1；交接时先淡出前一段，再淡入后一段，两首不叠放）；source_offset 是从曲子第几秒开始放（缺省时主曲从断点接着放，插入曲从 0 开始）。cue 没覆盖的时间放本章主曲（set_chapter_music 绑定的那首）；主曲在静音段和插入段期间暂停，结束后从断点继续。可选 volume（本段音量，缺省 0.25）、note（写这段的情绪与理由）。cue 之间不能重叠。传 cues=[] 清空 cue 表，恢复整章一首。可选 loops：登记曲子的乐句循环点 [{music_id, loop_start, loop_end, xfade}]（music_id 写 "main" 指本章主曲），曲子比要放的长度短时第一遍放到 loop_end、之后每遍从 loop_start 放到 loop_end，接缝交叉淡化 xfade 秒（缺省 1，不得短于 0.5）；不登记时按曲尾交叉淡化循环。不传 loops 保留已登记的，传 [] 清空。', parameters: { type: 'object', properties: { chapter: { type: 'string' }, cues: { type: 'array', items: { type: 'object', properties: { start: { type: 'number' }, end: { type: 'number' }, music_id: { type: 'string' }, fade_in: { type: 'number' }, fade_out: { type: 'number' }, source_offset: { type: 'number' }, volume: { type: 'number' }, note: { type: 'string' } }, required: ['start', 'end', 'music_id'] } }, loops: { type: 'array', items: { type: 'object', properties: { music_id: { type: 'string' }, loop_start: { type: 'number' }, loop_end: { type: 'number' }, xfade: { type: 'number' } }, required: ['music_id', 'loop_start', 'loop_end'] } } }, required: ['chapter', 'cues'] } } },
  { type: 'function', function: { name: 'write_shot_video_prompt', description: '按 h3-prompt-writing 技能为某分镜撰写视频提示词（依据画面/台词/参考素材生成，含 __MINIMAX_H3_REF_N__ 占位符），写回 shot.video_prompt，不渲染。用于手工插入的分镜没有提示词时自动补全。', parameters: { type: 'object', properties: { shot_id: { type: 'string' } }, required: ['shot_id'] } } },
  { type: 'function', function: { name: 'generate_chapter_videos', description: '为指定章节一次性生成/补齐全部镜头视频（确定性批量循环，不省略任何镜头）；无依赖关系的镜头会并发提交，引用资产尚未生成完成的镜头会暂缓（deferred）且不提交渲染；force=true 时强制重生成本章全部视频（含已 done）。失败的镜头标记为 failed 并继续，直到该章所有可跑镜头有结果。不受步数/时长限制。同章已有一次批量生成在跑时（例如上一次调用超时后重调），不会重复渲染：本次会等那一次跑完并返回它的结果；等待超时仍未跑完则返回 running=true 和进度（remaining>0），此时不要 assemble_video，稍后再调用本工具即可。', parameters: { type: 'object', properties: { chapter: { type: 'string' }, force: { type: 'boolean' } }, required: ['chapter'] } } },
  { type: 'function', function: { name: 'assemble_video', description: '用 ffmpeg 合并本章分镜视频为成片，并垫入该章背景音乐（若有）。chapter 缺省时合并全部分镜（不混背景音乐）。', parameters: { type: 'object', properties: { chapter: { type: 'string' }, allow_no_bgm: { type: 'boolean', description: '缺省 false；设为 true 可跳过缺 BGM 硬闸门（仅限特殊调试）' } } } } },
  { type: 'function', function: { name: 'post_produce_chapter', description: '成片后期（IC 内一条流水线）：按镜序拼接本章分镜 → 心声/画外台词时间窗内静音原声并用说话人克隆声线配上 → 剪掉既无台词也无表演的空档（不超过设定秒数，绝不剪进台词/心声窗口）→ 一句一条字幕 → 垫本章 BGM（曲库 / cue 切曲 / 循环交叉淡化）→ 输出成片并按交付设置交付。options 缺省取项目「后期设置」。', parameters: { type: 'object', properties: { chapter: { type: 'string' }, options: { type: 'object' } }, required: ['chapter'] } } },
  { type: 'function', function: { name: 'set_chapter_music', description: '为指定章节选定或撰写背景音乐。【不设默认曲，每章按情绪从康康合集曲库选】先 skill(ai-music-studio) 并 skill_reference(name="ai-music-studio", ref="康康合集-BGM情绪与使用指南.md")，按本章人物情绪变化对照指南「快速选曲」落到情绪类别，再选定 1 首（避开该曲「不宜直接套用」的情境），music_id 直接填指南里的两位编号（如 "17"）；caption 必须写明情绪类别和选这首的理由，格式「情绪类别：…｜选曲：NN｜曲名｜理由：…」，传了 music_id 却不写 caption 会报错。【静音】music_id="silence"（或「静音」）表示本章不垫 BGM、只留现场声和对白：深情对话、生离死别、情绪逼近高潮，或指南里没有对应情绪时用；不拿 01 囚笼兜底；caption 同样写情绪类别和理由。music_id 也可填曲名、曲库文件名或素材库 music 资产 id；不需要先用 list_assets 查资产 id——素材库里没有这首时后端会自动从曲库登记（只复制，不改原曲）。同一编号有两个版本时默认用映射表标注的默认版本，要换版本就把 music_id 写成完整文件名。调用成功（返回 bound=true）即已绑定为本章背景音乐，合并成片时自动垫入，之后不要再调用 generate_music 现场生成。music_id 对不上任何曲目时本工具直接报错并列出可选编号，请改正后重试，不要把 music_id 留空了事。【MiniMax 现场生成】仅在曲库不可用且项目开启自动配乐时使用：不传 music_id，caption 为结构化风格描述，lyrics 为歌词，duration 为秒数。', parameters: { type: 'object', properties: { chapter: { type: 'string' }, music_id: { type: 'string', description: '康康合集曲目编号（两位数，如 "17"）、曲名或曲库文件名；也可填素材库 music 资产 id；"silence" 表示本章静音（不垫 BGM）。' }, caption: { type: 'string' }, lyrics: { type: 'string' }, duration: { type: 'number' } }, required: ['chapter'] } } },
  { type: 'function', function: { name: 'generate_music', description: '为指定章节准备背景音乐（Andy 11-28：默认走曲库）。该章已用 set_chapter_music 选定曲目（music_id）时：只绑定选定的曲子。没选定时默认按《康康合集-BGM情绪与使用指南》从曲库挑一首绑定：先看首选（配置 bgm.preferred，目前 01 囚笼 / 03 Life Struggle / 05 Overturn / 07 Amazon），情绪对不上再从其余曲目里选，不调用 MiniMax。只有明确要求新生成（mode="generate"）才用 MiniMax Music3 按该章 caption/lyrics/duration 生成。', parameters: { type: 'object', properties: { chapter: { type: 'string' }, mode: { type: 'string', enum: ['library', 'generate'], description: '缺省 library（曲库按情绪选，首选优先）；只有导演明确要求生成新曲时才填 generate' } }, required: ['chapter'] } } },
  { type: 'function', function: { name: 'generate_music_asset', description: '为一条已创建的背景音乐资产（asset_id）生成音频。资产的 prompt（caption）/lyrics/max_duration 已写好；生成完成后写入音频并置 done，失败置 failed。', parameters: { type: 'object', properties: { asset_id: { type: 'string' } }, required: ['asset_id'] } } },
  { type: 'function', function: { name: 'apply_chapter_music', description: '把选定的背景音乐（music_id：素材库 music 资产 id，或康康合集曲目编号如 "17" / 曲名 / 曲库文件名）应用到多个章节（chapters 数组）：已全部出完片的章节绑定并重新合成成片；未出完片的章节只绑定（已绑定，出片合成时自动垫入），同样算成功。曲目须按《康康合集-BGM情绪与使用指南》的情绪类别选，不设默认曲；静音章节用 set_chapter_music(chapter, music_id="silence")，不要用本工具。', parameters: { type: 'object', properties: { music_id: { type: 'string' }, chapters: { type: 'array', items: { type: 'string' } } }, required: ['music_id', 'chapters'] } } },
  { type: 'function', function: { name: 'list_workflows', description: '列出已注册的 ComfyUI 工作流。', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'web_search', description: '联网搜索。type=web 查资料/确认事实；type=image 搜参考图片（返回图片 URL 数组）。遇到你不知道或不确凿的事实——品牌名、产品型号、年代物品的真实外观、专业术语、历史/地理/科技细节、真实存在的服饰/道具样式等——必须先查证再写，禁止凭空臆造年代/品牌/型号错误。需要某物品/服饰的参考图时用 type=image 搜图，再配 download_reference_image 下载为参考图。若设置里关闭了联网搜索，本工具会返回 disabled（此时改用既有知识继续，不要重试）。', parameters: { type: 'object', properties: { query: { type: 'string', description: '搜索关键词' }, type: { type: 'string', enum: ['web', 'image'], description: 'web=文字资料搜索（默认），image=图片搜索' }, engine: { type: 'string', description: 'type=web 时指定引擎 id 逗号分隔（如 bing-cn,baidu）；省略用国内引擎组合' }, limit: { type: 'number', description: '返回条数上限，默认 8' } }, required: ['query'] } } },
  { type: 'function', function: { name: 'download_reference_image', description: '把一张图片 URL 下载到本项目参考图（references/），登记为参考素材（origin=downloaded），供「资产图」阶段用图生图（generate_asset_from_reference）派生新素材。常用于把 web_search(type=image) 搜到的参考图（老电话/手机型号/服装等）落地。仅 http/https，下载会被 SSRF/大小/类型校验拦截。', parameters: { type: 'object', properties: { url: { type: 'string', description: '图片 URL（http/https）' }, name: { type: 'string', description: '参考图名称，如「诺基亚3310老手机」；缺省取 URL 文件名' }, category: { type: 'string', enum: ASSET_CATEGORY_IDS, description: '素材分类，默认 prop' }, description: { type: 'string', description: '参考图用途/内容描述' } }, required: ['url'] } } },
  { type: 'function', function: { name: 'opuscar_init', description: '初始化 lemo-opuscar 代码电影库：确认库根存在、创建影片工作区目录，返回 { lib_root, film_dir } 两个绝对路径（后续 opuscar_shell 的 cwd 与命令里的路径都要以这两个目录为界）。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'opuscar_shell', description: '在 lemo-opuscar 库根或影片工作区执行一条受控 shell 命令（渲染/合成/TTS 等）。cwd 只能 lib（库根，默认）或 film（影片工作区）。命令里的绝对路径必须落在 lib_root / film_dir 之内；危险命令（rm -rf / sudo / curl|sh 等）会被拦截。返回 { code, stdout, stderr }。可用 $LEMO_FILM 与 $LEMO_LIB 引用两个目录。', parameters: { type: 'object', properties: { command: { type: 'string', description: '要执行的命令，如 node core/render/video.mjs "$LEMO_FILM" --out "$LEMO_FILM/out/video.mp4"' }, cwd: { type: 'string', enum: ['lib', 'film'], description: '工作目录：lib=库根（默认），film=影片工作区' } }, required: ['command'] } } },
  { type: 'function', function: { name: 'opuscar_write_file', description: '向影片工作区写一个文本文件（TREATMENT.md / index.html / build.sh / content.json / lines.json 等）。path 为相对 film_dir 的路径。', parameters: { type: 'object', properties: { path: { type: 'string', description: '相对影片工作区(film_dir)的文件路径' }, content: { type: 'string', description: '文件完整内容' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'opuscar_read_file', description: '读取 lemo-opuscar 库内或影片工作区内的文本文件（如 AGENTS.md、styles/<slug>/STYLE.md、DIRECTOR.md、TECHNIQUE.md、core/README.md、TREATMENT.md、index.html）。path 为相对路径：优先在库根下解析，其次在影片工作区下解析。', parameters: { type: 'object', properties: { path: { type: 'string', description: '相对库根或影片工作区的文件路径' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'opuscar_save_film', description: '把影片工作区产出的成片（默认查找 film_dir/out/final.mp4、film_dir/out/video.mp4 等）复制为项目视频资产并置 done，供前端预览/下载。', parameters: { type: 'object', properties: { name: { type: 'string', description: '可选，成片显示名（缺省用资产名）' } }, required: [] } } },
  // —— 无限・卷轴：小说大纲规划工具 ——
  { type: 'function', function: { name: 'novel_init', description: '初始化小说工作台（无限・卷轴）：确认项目存在、确保 novel/ 目录与 memory/ 子目录已创建，返回当前小说目录下的结构概览（已存在的总纲/卷纲/章纲、角色数量、记忆文件列表）。调用 novel_* 工具前应先调用一次。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'novel_write_file', description: '向小说工作台写一个文本文件。path 为相对 novel/ 的路径（如 总纲.md、memory/设定.md）；路径禁止绝对路径与 "../"。', parameters: { type: 'object', properties: { path: { type: 'string', description: '相对 novel/ 目录的路径，如 总纲.md、memory/设定.md' }, content: { type: 'string', description: '文件完整内容' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'novel_read_file', description: '读取小说工作台下的文本文件。path 为相对 novel/ 的路径（如 总纲.md、卷纲.md、章纲.md、memory/设定.md）。不存在返回空字符串。', parameters: { type: 'object', properties: { path: { type: 'string', description: '相对 novel/ 目录的路径' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'novel_list_files', description: '递归列出 novel/ 目录下所有已存在文件（用于检查哪些层已经生成、哪些层还是空的）。返回形如 ["总纲.md","卷纲.md","memory/设定.md"]。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'novel_save_characters', description: '把角色列表写入 characters.json。characters 必须是数组，每项形如 { id, name, role, description, notes }。id 可省（空字符串即可）；name / role / description 建议填。', parameters: { type: 'object', properties: { characters: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' }, description: { type: 'string' }, notes: { type: 'string' } } } } }, required: ['characters'] } } },
  { type: 'function', function: { name: 'novel_get_characters', description: '读取当前小说的角色列表（从 characters.json）。返回数组；不存在或解析失败返回空数组。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'novel_list_chapters', description: '列出当前小说已建立的章节（含标题、卷号、序号、本章章纲、正文字数、是否已有正文）。用于判断哪些章节还没写正文、从哪里开始续写。返回 [{ title, seq, volume, outline, wordCount, hasContent }] 数组。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'novel_save_chapter', description: '保存/更新某一章（标题、所属卷号、本章章纲、正文）。title 为章节标题；volume 为该章所属卷号（从 1 开始）；outline 为本章章纲（这一章要写什么）；content 为本章正文。只更新章纲/卷号时请省略 content（省略＝不改正文，避免把已写正文清空）；传非空 content 才覆盖正文。标题已存在则更新，不存在则新建。', parameters: { type: 'object', properties: { title: { type: 'string', description: '章节标题，如「第1章 意外穿越」' }, volume: { type: 'integer', description: '所属卷号，从 1 开始' }, outline: { type: 'string', description: '本章章纲（这一章要写什么）' }, content: { type: 'string', description: '本章完整正文；只更新章纲/卷号时省略该参数' } }, required: ['title'] } } },
  { type: 'function', function: { name: 'novel_save_volumes', description: '保存结构化的分卷列表（覆盖写入 volumes.json）。每卷含：seq(卷号,从1开始)、title(卷名)、outline(本卷卷纲:这一卷要写什么/核心目标/卷末变化)、chapterFrom(起始章序号)、chapterTo(结束章序号)。用于把「第几章到第几章为一卷」以及每卷的卷纲绑定到卷上。', parameters: { type: 'object', properties: { volumes: { type: 'array', items: { type: 'object', properties: { seq: { type: 'integer', description: '卷号，从 1 开始' }, title: { type: 'string', description: '卷名，如「第一卷 山门」' }, outline: { type: 'string', description: '本卷卷纲：这一卷要写什么、核心目标、主要冲突、卷末变化' }, chapterFrom: { type: 'integer', description: '本卷起始章序号' }, chapterTo: { type: 'integer', description: '本卷结束章序号' } }, required: ['seq'] } } }, required: ['volumes'] } } },
  { type: 'function', function: { name: 'novel_get_volumes', description: '读取当前小说的结构化分卷列表（从 volumes.json）。返回 [{ seq, title, outline, chapterFrom, chapterTo }]；不存在返回空数组。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'novel_get_memory', description: '读取当前小说的全部上下文记忆（memory/ 目录下所有文件），返回 [{ name, content }]。写每一章前用它读最新记忆，保证人物状态/伏笔/剧情进展不前后矛盾。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'novel_save_memory', description: '写入/覆盖一个记忆文件。name 为记忆名（如 设定、伏笔、剧情进展；可带 .md 后缀或 memory/ 前缀，会自动规范到 memory/ 目录）；content 为该记忆的完整最新内容。写每章后用它更新剧情进展/伏笔/人物状态。', parameters: { type: 'object', properties: { name: { type: 'string', description: '记忆名，如 设定、伏笔、剧情进展' }, content: { type: 'string', description: '该记忆的完整最新内容' } }, required: ['name', 'content'] } } },
];

// 封闭参数白名单：从 TOOL_DEFINITIONS 的 parameters.properties 派生每个工具的顶层参数键。
// 对齐「未知字段=硬错误」原则：模型幻觉出多余字段时直接拒绝，避免「看似成功实则写错字段」。
// 工具 schema 是唯一权威来源，不另维护一份清单，防止漂移。
const ALLOWED_ARG_KEYS = new Map(
  TOOL_DEFINITIONS.map((t) => [t.function.name, new Set(Object.keys(t.function.parameters?.properties || {}))])
);

// ================= 运行时上下文 =================
// 需要拉起外部进程（ComfyUI / ffmpeg）的渲染类工具。
// 本机 LLM 与 ComfyUI 无法同时常驻（27B GGUF 15.66GB 与 H3 出图峰值叠加会爆显存），
// 故「只跑 LLM 文本」的阶段靠这张表在 runTool 层硬拦，见 runTool 的 renderDisabled 分支。
export const RENDER_TOOLS = new Set([
  'generate_asset_image', 'edit_asset_image', 'change_outfit', 'design_outfits',
  'change_age', 'design_ages',
  'generate_assets_batch', 'design_voice', 'generate_shot_video',
  'generate_asset_from_reference',
  'regenerate_shot', 'generate_chapter_videos', 'assemble_video', 'post_produce_chapter',
  'generate_music', 'generate_music_asset', 'apply_chapter_music',
  'generate_video_asset', 'clone_voice', 'generate_digital_human',
]);

// 镜头绑定字段（ag 绑定模式下 IC 写分镜不碰这些）。
export const BINDING_FIELDS = ['character_ids', 'scene_ids', 'prop_ids', 'costume_ids', 'age_ids', 'audio_ids'];

// Muse 出图模式下一律跳过的 IC 生图工具（文生图、图生图、换装、年龄变体、参考生成）。
export const MUSE_IMAGE_TOOLS = new Set([
  'generate_asset_image', 'edit_asset_image', 'change_outfit', 'design_outfits',
  'change_age', 'design_ages', 'generate_asset_from_reference',
]);

// 走 generate_assets_batch 文生图的资产类别。服装走 change_outfit/design_outfits（图生图），
// 不在此列 —— stages.pendingByStage 复用本常量，保证「待办数」与「实际会做什么」永远一致。
export const IMAGE_ASSET_CATEGORIES = ['character', 'scene', 'prop', 'other'];

// Qwen-Image 2.1 / Krea2 文生图工作流：生成「人物素材」时需强制注入统一构图约束（见 CHARACTER_T2I_LAYOUT_CONSTRAINT）
const CHARACTER_T2I_WORKFLOWS = new Set(['krea2_hyperreal_t2i', 'qwen_image_2_1_t2i_api', 'qwen_image_2_1_t2i_gguf', 'qwen_image_2_1_t2i_gguf_q4']);

export function createToolRuntime({ projectId, jobId, onProgress, isAborted, chapter, renderDisabled, llmDisabled, assetId }) {
  const cfg = loadConfig();
  const project = Projects.get(projectId);
  if (!project) throw new Error('项目不存在：' + projectId);
  ensureProjectDirs(projectId);
  return {
    cfg, project, projectId, jobId,
    chapter: chapter || '',
    assetId: assetId || '',
    renderDisabled: !!renderDisabled,
    // 与 renderDisabled 对称：渲染阶段 / 纯渲染任务置 true → 禁止调用 LLM。
    // LLM 与 ComfyUI 单卡不能同时常驻（见 stages.js 设计说明），故换装/年龄的视觉精修、
    // 视频提示词 LLM 改写等可选 LLM 步骤在此下跳过或直接拒绝。
    llmDisabled: !!llmDisabled,
    onProgress: onProgress || (() => {}),
    isAborted: isAborted || (() => false),
    report(patch) {
      if (this.onProgress) this.onProgress(patch);
      logger.info('agent: ' + (patch.phase || '') + ' ' + (patch.detail || ''), patch);
    },
  };
}

// ================= 内部辅助 =================
function saveToProject(ctx, relPath, buf) {
  const abs = resolveProjectPath(ctx.projectId, relPath);
  if (!abs) throw new Error('非法保存路径：' + relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buf);
  return relPath;
}

async function downloadOutputTo(ctx, out, relPath) {
  const abs = resolveProjectPath(ctx.projectId, relPath);
  if (!abs) throw new Error('非法输出路径：' + relPath);
  return downloadToFile(ctx.cfg, out, abs);
}

// 图生图输出尺寸归一化：工作流对输出尺寸的控制不一致（部分保留参考图、部分内部缩放），
// 所以按项目/页面选择的档位在落盘后统一缩放一次。
// 1K + 未显式指定比例时直接跳过，保持原有产物与性能；ffmpeg 失败只告警，不阻断生图。
async function normalizeGeneratedImage(ctx, relPath, resolution, ratio = '') {
  if (!resolution || (resolution === '1K' && !ratio)) return;
  try {
    const abs = resolveProjectPath(ctx.projectId, relPath);
    if (!abs) return;
    const { width, height } = await probeImageSize(abs);
    if (!width || !height) return;
    const [w, h] = imageSizeFor(ratio || (width + ':' + height), resolution);
    if (w === width && h === height) return;
    await resizeImageFile(abs, w, h, { fit: ratio ? 'cover' : 'contain', isAborted: ctx.isAborted });
  } catch (e) {
    logger.warn('图片分辨率归一化失败，保留原图', { path: relPath, error: e.message });
  }
}

function assetFallback(asset, project) {
  return fallbackAssetPrompt({ type: asset.category, name: asset.name, description: asset.description, style: project.style });
}

// 新文字策略：素材允许保留与主体相关的真实文字（包装/标签/招牌/书名/品牌 logo 等）。
// 历史资产里由旧模板写下的负向词条（text / letters / logo …）会继续把字擦掉，而负向提示词
// 没有前端编辑入口，所以在提交渲染前统一剔除这些词条；其余负向词条原样保留。
const LEGACY_TEXT_NEG_TOKENS = new Set(['text', 'subtitles', 'subtitle', 'caption', 'captions', 'letter', 'letters', 'word', 'words', 'text overlay', 'signature', 'logo']);
function sanitizeNegativePrompt(neg) {
  if (!neg) return '';
  return String(neg)
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .filter((t) => !LEGACY_TEXT_NEG_TOKENS.has(t.toLowerCase()))
    .join(', ');
}

export function visionEnabled(ctx) { return !!(ctx.cfg?.llm?.vision); }

// 把本地图片绝对路径列表转成 { data, mimeType } 图片块（视觉模型投喂），跳过不可读/超大文件
// 视觉投喂的参考图做限流：默认最多 6 张、单张 ≤2.5MB，避免大量超大图把对话上下文撑爆，
// 进而触发 openclaude 的 active-message 安全上限（自动压缩压不动时直接停跑）。
function imagesFromPaths(absPaths, max = 6) {
  const out = [];
  for (const p of (absPaths || [])) {
    if (out.length >= max) break;
    if (!p) continue;
    const img = imageToDataUrl(p, { maxBytes: 2.5 * 1024 * 1024 });
    if (img) out.push(img);
  }
  return out;
}

// 超时预算按本机实测吞吐给：视频单条 15-30 分钟，且 ComfyUI 队列串行，
// 超时必须覆盖排队等待，否则产物已生成却无人回收。
// 关闭「多用户排队调度」（单人自用）时不设生成超时：渲染再慢也一直等，
// 只能由「停止」或 ComfyUI 任务丢失检测结束，避免正常出片被固定时长误杀。
const QUEUE_SCHEDULING_OFF = (cfg) => cfg?.generation?.queue?.enabled === false;
const IMG_TIMEOUT = (cfg) => (QUEUE_SCHEDULING_OFF(cfg) ? 0 : (Number(cfg?.generation?.imageTimeoutMinutes) || 30) * 60 * 1000);
const VID_TIMEOUT = (cfg) => (QUEUE_SCHEDULING_OFF(cfg) ? 0 : (Number(cfg?.generation?.videoTimeoutMinutes) || 120) * 60 * 1000);

// ================= 工具处理函数 =================
// 章节进度摘要（列表里带 shotCount/doneCount/genStatus）统一走 lib/core 的 chapterStats：
// 界面路由 GET /api/projects/:id/chapters 用的是同一份，避免「生成中」判定这种口径再各写一遍。
// 章节收敛：ctx.chapter 可能是标题或 id；无目标（全部章节）返回 null。
// 用于 get_project / list_chapters / list_shots 按目标章过滤，避免「每章一个会话」里仍返回
// 全项目的章节正文与全部分镜，导致上下文随总章节数无界膨胀（15 集左右写视频提示词开始空/截断的根因）。
function targetChapterTitle(ctx) {
  const want = String(ctx.chapter || '').trim();
  if (!want) return '';
  const c = Chapters.list(ctx.projectId).find((c) => c.title === want || c.id === want);
  return c ? c.title : want;
}

// 章节正文长度上限：与 buildTaskPrompt 的 .slice(0, 6000) 对齐，避免超长小说正文反复整段进上下文。
const NOVEL_CAP = 6000;

async function hGetProject(ctx) {
  const assets = Assets.list(ctx.projectId);
  const shots = Shots.list(ctx.projectId);
  const target = targetChapterTitle(ctx);
  const chapters = Chapters.list(ctx.projectId)
    .filter((c) => !target || c.title === target)
    .map((c) => { const st = chapterStats(ctx.projectId, c.title); return { id: c.id, title: c.title, seq: c.seq, status: c.status, novel: String(c.novel || '').slice(0, NOVEL_CAP), hasScript: !!String(c.script || '').trim(), scriptChars: String(c.script || '').length, shotCount: st.total, doneCount: st.done, genStatus: st.status }; });
  const shotList = target ? shots.filter((s) => s.chapter === target) : shots;
  return JSON.stringify({
    project: { id: ctx.project.id, name: ctx.project.name, style: ctx.project.style, video_resolution: ctx.project.video_resolution, video_aspect_ratio: ctx.project.video_aspect_ratio, enable_bgm: ctx.project.enable_bgm !== false, ...expressionSwitchValues(ctx.project) },
    // 界面设置键（自动续章开关、交付目录等，见 lib/core/project-ui-settings.js）不是创作上下文，不交给模型
    context: stripUiContextKeys(ctx.project.context || {}),
    chapters,
    assets: assets.map((a) => ({ id: a.id, category: a.category, name: a.name, image_path: a.image_path, voice_ref: a.voice_ref, voice_desc: a.voice_desc, parent_id: a.parent_id || '', source: a.source || '', status: a.status })),
    shots: shotList.map((s) => ({ id: s.id, idx: s.idx, chapter: s.chapter || '', scene_name: s.scene_name, status: s.status, has_prompt: !!(s.video_prompt && String(s.video_prompt).trim()), video_path: s.video_path })),
  });
}
async function hListChapters(ctx) {
  const target = targetChapterTitle(ctx);
  return JSON.stringify(Chapters.list(ctx.projectId)
    .filter((c) => !target || c.title === target)
    .map((c) => { const st = chapterStats(ctx.projectId, c.title); return { id: c.id, title: c.title, seq: c.seq, status: c.status, novel: String(c.novel || '').slice(0, NOVEL_CAP), hasScript: !!String(c.script || '').trim(), scriptChars: String(c.script || '').length, shotCount: st.total, doneCount: st.done, genStatus: st.status }; }));
}

// 章节解析：标题或 id 都认（get_chapter / set_chapter_script 共用；与 set_storyboard 同口径）。
function resolveChapterRef(ctx, raw) {
  const chs = Chapters.list(ctx.projectId);
  const want = String(raw == null ? '' : raw).trim() || String(ctx.chapter || '').trim();
  if (!want) throw new Error('缺少 chapter：请传章节标题或 id（可用 list_chapters 查看本项目章节）');
  const hit = chs.find((c) => c.title === want || c.id === want);
  if (!hit) throw new Error('章节不存在：' + want + '（本项目现有章节：' + chs.map((c) => c.title).join('、') + '）');
  return hit;
}

async function hGetChapter(ctx, args) {
  const c = resolveChapterRef(ctx, args.chapter);
  // 2026-11-26（主会话 / 总导：剧本生成先写后读规则）：本章还没剧本、要写剧本时，先读规则再给原著正文——
  // 以前是先写、被拒、读完 10 秒后交几乎同一份。没读完的，正文先不给，告诉它先读哪几样。
  // 只写剧本任务（ctx.scriptRewrite）：本章已有旧剧本也按「要写剧本」处理——先读规则才给原著，旧剧本不给（按原著从头写）
  // V3 第三轮（11-26）：以前重写模式对所有章都不给剧本，第2–5章都读不到上一章末场，跨章接续只能按原著推定。
  // 现在只有本任务要写的那一章算重写；别的章照常给剧本（R-006 第6条：读上章末场）。
  const isTaskChapter = !String(ctx.chapter || '').trim() || c.title === ctx.chapter || c.id === ctx.chapter;
  const rewriteThis = !!ctx.scriptRewrite && isTaskChapter;
  if (stageGuardsOn(ctx) && (!String(c.script || '').trim() || rewriteThis) && String(c.novel || '').trim()) {
    const missing = scriptReadMissing(ctx);
    if (missing.length) {
      return JSON.stringify({ id: c.id, title: c.title, seq: c.seq, novel: '', novel_chars: String(c.novel || '').length, script: '',
        novel_withheld: '先读 ' + missing.join('、') + '，再调用 get_chapter 拿原著。' });
    }
  }
  if (rewriteThis) return JSON.stringify({ id: c.id, title: c.title, seq: c.seq, novel: c.novel || '', script: '', script_note: '重写模式：不给旧剧本，按原著和规则从头写' });
  // 提示词任务按场做：带上一章结尾状态（判断第一场接不接，G-008）
  if (ctx.planMode && isTaskChapter) return JSON.stringify({ id: c.id, title: c.title, seq: c.seq, novel: c.novel || '', script: c.script || '', prev_chapter_end: prevChapterEnd(ctx.projectId, c) });
  const cb = costumeBaseForChapter(ctx.projectId, c);
  return JSON.stringify({ id: c.id, title: c.title, seq: c.seq, novel: c.novel || '', script: c.script || '', ...(cb.length ? { costume_base: cb, costume_base_note: '这些人物在所列镜号范围内登记了基础形象：costumes 可以留空照写，不算缺服装，不要因此不拆（adapt-rules J-007）' } : {}) });
}

// 和上一集接上（总导 12-06，F-008a）：拆镜时给上一章最后一个子镜头的结尾状态；上一章还没分镜的标「待出」
function prevChapterEnd(projectId, c) {
  const chs = Chapters.list(projectId).slice().sort((a, b) => (a.seq || 0) - (b.seq || 0));
  const i = chs.findIndex((x) => x.id === c.id);
  if (i <= 0) return null;
  const prev = chs[i - 1];
  const shots = Shots.list(projectId).filter((s) => s.chapter === prev.title).sort((a, b) => a.idx - b.idx);
  const last = shots[shots.length - 1];
  const lastScene = String(prev.script || '').split(/(?=【\s*第\s*\d+\s*场)/).filter((x) => /^【\s*第/.test(x)).pop() || '';
  if (!last) return { chapter: prev.title, status: '待出', note: '上一章分镜还没出，按剧本上一章末场写开场状态，link_state 的 reason 注明「上一章分镜待出」', last_scene_script: lastScene.slice(0, 1500) };
  const all = Assets.list(projectId); const nm = (ids) => (ids || []).map((id) => (all.find((a) => a.id === id) || {}).name).filter(Boolean);
  const seg = Number(last.segment_no) || 0;
  const lastLine = String(last.sub_shots || '').split(/\r?\n/).filter(Boolean).pop() || '';
  let blocking = null; try { blocking = last.blocking ? JSON.parse(last.blocking) : null; } catch { blocking = null; }
  return { chapter: prev.title, status: '已出', segment_no: seg, scene_name: last.scene_name || '', scene: nm(last.scene_ids)[0] || '', characters: nm(last.character_ids), costumes: nm(last.costume_ids), props: nm(last.prop_ids), last_moment: lastLine, camera: String(last.camera || '').split('；').pop(), blocking, pending_names: last.pending_names ? JSON.parse(last.pending_names) : null };
}

// 本章登记了基础形象的人物（项目 context.costume_base，总导 12-05：写手读不到清单、靠猜，第22章说缺服装没去试）
function costumeBaseForChapter(projectId, c) {
  try {
    const p = Projects.get(projectId); const list = (p && p.context && p.context.costume_base) || [];
    if (!Array.isArray(list) || !list.length) return [];
    const no = (x) => { const m = String(x == null ? '' : x).match(/\d+/); return m ? Number(m[0]) : NaN; };
    const ch = no(c.title); const chars = Assets.list(projectId, 'character');
    return list.filter((r) => r && no(r.chapter) === ch).map((r) => {
      const a = chars.find((x) => String(x.id).toLowerCase().startsWith(String(r.character_id || '').toLowerCase()));
      return { character: a ? a.name : String(r.character_id || ''), shots: r.from == null && r.to == null ? '全章' : (r.from ?? 1) + '–' + (r.to ?? '末'), note: String(r.note || '') };
    });
  } catch { return []; }
}

// 剧本检查要用的项目信息（需求定稿第四节 17）：地点表；比对完整性的名字 = 人物资产名和别名、地点表、前面各章剧本里的说话人、在场、场头地点；前 9 章剧本（数旁白）
function scriptCheckContext(projectId, c) {
  const locations = getLocations(projectId);
  const chs = Chapters.list(projectId).slice().sort((a, b) => (a.seq || 0) - (b.seq || 0));
  const prev = chs.filter((x) => (x.seq || 0) < (c.seq || 0) && String(x.script || '').trim());
  const people = []; const places = [];
  try {
    for (const a of liveAssets(projectId, 'character')) people.push({ name: a.name, aliases: (a.params && a.params.aliases) || [] });
  } catch { /* 读不到资产就只用剧本里的名字 */ }
  for (const r of (locations && locations.rows) || []) places.push({ name: r.name, aliases: r.aliases || [] });
  for (const x of prev) {
    const n = scriptNamesOf(x.script);
    for (const sp of n.speakers) people.push({ name: sp.name, aliases: [] });
    for (const line of n.cast) for (const nm of line.split(/[、，,；;\s]+/)) if (nm.trim()) people.push({ name: nm.trim().replace(/[（(].*$/, ''), aliases: [] });
    for (const pl of n.places) places.push({ name: pl.name.split(/[·・]/)[0], aliases: [] });
  }
  return { locations, novel: c.novel || '', people, places, prevScripts: prev.map((x) => x.script) };
}

async function hSetChapterScript(ctx, args) {
  const c = resolveChapterRef(ctx, args.chapter);
  const script = String(args.script == null ? '' : args.script).trim();
  if (!script) throw new Error('剧本不能为空');
  assertStageSkills(ctx, 'set_chapter_script');
  const existing = String(c.script || '').trim();
  // 已有剧本是用户/AI 已确认的剧情蓝本：默认拒绝覆盖，避免流水线重跑把用户手改稿吞掉。
  if (existing && args.overwrite !== true) {
    throw new Error('本章已有剧本（' + existing.length + ' 字），请直接按现有剧本拆分镜；仅当用户明确要求重写剧本时才传 overwrite:true');
  }
  // 覆盖旧剧本前留档（<项目>/script_history.jsonl）：只写剧本任务按新规则重写时，旧稿还能找回
  if (existing) appendProjectJsonl(projectDir(ctx.projectId), 'script_history.jsonl', { ts: Date.now(), job_id: ctx.jobId || '', chapter: c.title, chars: existing.length, script: existing });
  Chapters.update(c.id, { script });
  noteScriptSaved(ctx, c.title);
  if (ctx.report) ctx.report({ phase: '剧本', detail: '已写入「' + c.title + '」剧本（' + script.length + ' 字）' });
  // 存盘自检（只报不拦）：返回给写手当场改，并记进 <项目>/script_checks.jsonl
  const checks = checkScriptW(script, scriptCheckContext(ctx.projectId, c));
  if (checks.length) appendProjectJsonl(projectDir(ctx.projectId), 'script_checks.jsonl', { ts: Date.now(), job_id: ctx.jobId || '', chapter: c.title, chars: script.length, novel_chars: String(c.novel || '').length, checks });
  return JSON.stringify({ chapter: c.title, chars: script.length, overwritten: !!existing,
    ...(checks.length ? { checks, checks_rule: '已存。按上面的提示改好，用 set_chapter_script(overwrite=true) 重存' } : {}) });
}

// 衔接状态写入：衔接尾帧＝要求下一镜衔接首帧（字段只存本镜和上一镜的关系）
function applyLinkState(projectId, sh, link) {
  if (link.state === 'tail') {
    const list = Shots.listInNarrativeOrder(projectId); const i = list.findIndex((x) => x.id === sh.id);
    const next = list.slice(i + 1).find((x) => !isInsertShot(x));
    if (!next) throw new Error('标了衔接尾帧，但后面没有下一镜');
    Shots.setCutIn(next.id, { state: 'head', reason: '上一镜标了衔接尾帧：' + link.reason, at: Date.now() });
    return;
  }
  Shots.setCutIn(sh.id, link);
}
const isInsertShot = (s) => /insert/.test(String((s && s.mode) || '')) || /^\s*插入/.test(String((s && s.visual) || ''));
/** 本章没标衔接状态的镜按剧本场次和【衔接→】自动判一次落库（auto:true），再查矛盾。返回 { filled:[], warn:[] }。 */
export function autoFillLinks(projectId, title) {
  const chList = Chapters.list(projectId); const ci = chList.findIndex((c) => c.title === title);
  const list = Shots.listInNarrativeOrder(projectId);
  const prevScript = ci > 0 ? (chList[ci - 1].script || '') : '';
  const filled = []; const warn = [];
  const chShots = list.filter((x) => x.chapter === title);
  for (const sh of chShots) {
    if (sh.cut_in) continue;
    const prev = leadInPrevOf(sh, list);
    // 跨集首镜：只看上一章最后一个【衔接→下一章】的「方式」，条件句或说不清时看本镜分镜写没写接上一章末帧（问题修复&&推进 12-05）
    const cross = prev && (prev.chapter || '') !== (sh.chapter || '') ? crossChapterLink(prevScript, sh, prev) : null;
    const pn = prev && (prev.chapter || '') === (sh.chapter || '') ? (/【\s*第\s*(\d+)\s*场/.exec(String(prev.scene_name || '')) || [])[1] : null;
    const curScript = (chList[ci] && chList[ci].script) || '';
    const a = autoLink(sh, prev, { crossOk: cross ? cross.ok : true, sceneWay: pn ? sceneTransitionWay(curScript, pn) : null });
    if (cross && a) a.reason = (a.state === 'head' ? '自动：跨集，' : '自动：') + cross.reason;
    Shots.setCutIn(sh.id, { ...a, auto: true, at: Date.now() });
    filled.push(title + '第' + sh.idx + '镜' + LINK[a.state]);
  }
  const fresh = Shots.listInNarrativeOrder(projectId);
  for (const sh of fresh.filter((x) => x.chapter === title)) for (const m of linkContradictions(sh, leadInPrevOf(sh, fresh))) warn.push(title + '第' + sh.idx + '镜：' + m);
  return { filled, warn };
}

async function hSetLinkStates(ctx, args) {
  const c = resolveChapterRef(ctx, args.chapter);
  const items = Array.isArray(args.items) ? args.items : [];
  if (!items.length && args.auto !== true) throw new Error('items 至少一项 { idx, state, reason }，或传 auto:true 自动判');
  const chShots = Shots.list(ctx.projectId).filter((x) => x.chapter === c.title);
  const norm = items.map((it) => { const sh = chShots.find((x) => Number(x.idx) === Number(it.idx)); if (!sh) throw new Error(c.title + '没有第' + it.idx + '镜'); return { sh, link: normalizeLink(it) }; });
  for (const x of norm) applyLinkState(ctx.projectId, x.sh, x.link);
  const r = args.auto === true ? autoFillLinks(ctx.projectId, c.title) : { filled: [], warn: [] };
  if (args.auto !== true) { const fresh = Shots.listInNarrativeOrder(ctx.projectId); for (const sh of fresh.filter((x) => x.chapter === c.title)) for (const m of linkContradictions(sh, leadInPrevOf(sh, fresh))) r.warn.push(c.title + '第' + sh.idx + '镜：' + m); }
  const after = Shots.list(ctx.projectId).filter((x) => x.chapter === c.title);
  const cnt = (st) => after.filter((x) => (linkOf(x) || {}).state === st).length;
  return JSON.stringify({ chapter: c.title, set: norm.length, auto_filled: r.filled.length, counts: { 衔接首帧: cnt('head'), 无需衔接: cnt('none'), 未标: after.filter((x) => !linkOf(x)).length },
    ...(r.warn.length ? { contradictions: r.warn, rule: '状态和事实对不上：改状态，或改分镜让事实对上' } : {}) });
}

async function hPatchChapterScript(ctx, args) {
  const c = resolveChapterRef(ctx, args.chapter);
  const requirement = String(args.requirement || '').trim();
  if (!requirement) throw new Error('requirement 必填：写清这次返工的要求（谁提的、改什么、为什么）');
  assertStageSkills(ctx, 'patch_chapter_script');
  const before = String(c.script || '');
  const r = applyScriptPatch(before, args.edits);
  if (!r.ok) throw new Error('局部改剧本整批拒绝，一字没改：' + r.errors.join('；'));
  appendProjectJsonl(projectDir(ctx.projectId), 'script_history.jsonl', { ts: Date.now(), job_id: ctx.jobId || '', chapter: c.title, chars: before.length, script: before, via: 'patch_chapter_script', requirement });
  const diff = r.diff.map((d) => ({ i: d.i, kind: d.kind, ...(d.scene ? { scene: d.scene } : {}), old: d.old.slice(0, 2000), new: d.new.slice(0, 2000) }));
  withWriteCtx('agent:patch_chapter_script', () => Chapters.update(c.id, { script: r.script }), { job_id: ctx.jobId || '', requirement: requirement.slice(0, 2000), script_patch: diff, rules_version: (loadRuleIndex('script-rules') || {}).version || '' });
  noteScriptSaved(ctx, c.title);
  if (ctx.report) ctx.report({ phase: '剧本', detail: '局部改「' + c.title + '」剧本 ' + diff.length + ' 处（' + before.length + '→' + r.script.length + ' 字）' });
  const checks = checkScriptW(r.script, scriptCheckContext(ctx.projectId, c));
  if (checks.length) appendProjectJsonl(projectDir(ctx.projectId), 'script_checks.jsonl', { ts: Date.now(), job_id: ctx.jobId || '', chapter: c.title, chars: r.script.length, novel_chars: String(c.novel || '').length, checks, via: 'patch_chapter_script' });
  return JSON.stringify({ chapter: c.title, patched: diff.length, chars_before: before.length, chars: r.script.length,
    ...(checks.length ? { checks, checks_rule: '已存，但剧本存盘检查发现上面这些问题：再用 patch_chapter_script 局部改好' } : {}) });
}

async function hSaveContext(ctx, args) {
  // key 值域与工具 schema 的 enum、以及 PUT /api/projects/:id/context 的 400 口径一致。
  // 不校验的话：key='bible2' 之类会当 style.md 落盘（写坏风格指南文件），DB 里却多出一个野键。
  if (!CONTEXT_KEYS.includes(args.key)) {
    throw new Error('key 只能是 ' + CONTEXT_KEYS.join('/') + '（当前：' + args.key + '）');
  }
  const dir = path.join(projectDir(ctx.projectId), 'context');
  fs.mkdirSync(dir, { recursive: true });
  if (args.key === 'continuity') {
    const f = path.join(dir, 'continuity.json');
    let arr = [];
    try { arr = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
    // 文件可能是被手改坏的非数组 JSON：直接 push 会抛 TypeError，整次写入失败。
    // 与路由侧（context/route.js）一致，非数组一律当空列表重来。
    if (!Array.isArray(arr)) arr = [];
    arr.push({ t: Date.now(), content: args.content });
    fs.writeFileSync(f, JSON.stringify(arr, null, 2));
  } else {
    const f = path.join(dir, args.key === 'bible' ? 'bible.md' : 'style.md');
    fs.writeFileSync(f, args.content);
  }
  // 多章节并行时，各 Agent 手里的 ctx.project.context 可能是旧快照。
  // 只合并本次写入的 key，避免整段覆盖掉另一章刚写的 bible/style/continuity。
  const fresh = Projects.setContextKey(ctx.projectId, args.key, args.content);
  if (fresh) ctx.project.context = fresh;
  return '已保存上下文：' + args.key;
}

async function hLoadSkill(ctx, args) {
  const name = args.name;
  if (!icSkillAllowed(name)) throw new Error('技能「' + name + '」是打分 / 评审类，IC 工作流不用（按规则逐条自检、当场改，不打分）。请用 adapt-rules、story-pipeline-cn 等规则书技能');
  const skill = loadSkillWithResources(name);
  if (!skill) throw new Error('技能不存在：' + name);
  const NL = String.fromCharCode(10);
  const parts = [renderSkillContent(skill)];
  // 续轮6：规则书技能（有 规则全文.index.json）正文已接近 40000 字上限，参考文件索引只列文件名、不带预览。
  if (skill.references && skill.references.length && loadRuleIndex(name)) {
    parts.push('【技能参考文件】skill_reference(name="' + name + '", ref=…) 可读：' + skill.references.map((r) => r.name).join('、'));
  } else if (skill.references && skill.references.length) {
    parts.push('【技能参考文件索引】需要某个文件全文时，调用 skill_reference(name="' + name + '", ref="<文件名>")：');
    for (const r of skill.references) {
      const preview = String(r.content || '').slice(0, 160).replace(/\s+/g, ' ');
      parts.push('- ' + r.name + '（约 ' + r.content.length + ' 字）' + (preview ? '：' + preview : ''));
    }
  }
  const content = parts.join(NL + NL);
  assertToolTextLimit(content, '技能 ' + name);
  const idx = loadRuleIndex(name);
  // 续轮12快：记「实际返回给 Agent 的内容」的字数与 md5，复查时可与规则书原文对账；剧本/分镜写入前据此判「本任务读没读过」。
  const md5 = createHash('md5').update(content, 'utf8').digest('hex');
  noteSkillServed(ctx, name, { md5, chars: content.length, version: idx ? idx.version || '' : '' });
  if (idx) {
    const secs = idx.sections.filter((s) => s.tier === 'map' || s.tier === 'base').map((s) => s.id);
    logRuleUsage(ctx, { tool: 'skill', skill: name, version: idx.version || '', sections: secs, chars: content.length, md5 });
  } else {
    logRuleUsage(ctx, { tool: 'skill', skill: name, version: '', sections: [], chars: content.length, md5 });
  }
  return content;
}

// 续轮6：外部写手单个工具结果超过约 5 万字会静默失败 → 一律 40000 字上限，超了报错、不截断。
function assertToolTextLimit(content, what) {
  if (String(content || '').length > RULE_TEXT_LIMIT) {
    throw new Error(what + ' 内容过长（' + String(content).length + ' 字，单次上限 ' + RULE_TEXT_LIMIT + ' 字），不截断：请先看地图，再用 skill_lines(name, from, to) 分段读');
  }
}

function stageMusicAllowed(ctx) {
  try {
    const p = Projects.get(ctx.projectId) || ctx.project || {};
    return !!(p.context && p.context.storyboard_allow_music === true);
  } catch { return false; }
}

function logRuleUsage(ctx, rec) {
  if (!ctx || !ctx.projectId) return;
  appendProjectJsonl(projectDir(ctx.projectId), 'rule_usage.jsonl', { ts: Date.now(), job_id: ctx.jobId || '', shot_id: '', ...rec });
}

async function hSkillLines(ctx, args) {
  const name = String(args.name || '').trim();
  if (!icSkillAllowed(name)) throw new Error('技能「' + name + '」是打分 / 评审类，IC 工作流不用');
  const r = readSkillLines(name, args.from, args.to);
  noteSkillLinesServed(ctx, name, r.sections);
  logRuleUsage(ctx, { tool: 'skill_lines', skill: name, version: r.version, sections: r.sections, from: r.from, to: r.to });
  return r.text;
}

async function hReportRuleGap(ctx, args) {
  if (!ctx.projectId) throw new Error('没有项目上下文，不能登记规则缺口');
  const rec = { ts: Date.now(), job_id: ctx.jobId || '', shot_id: String(args.shot_id || ''), situation: String(args.situation || ''), what_i_did: String(args.what_i_did || ''), why: String(args.why || '') };
  if (!rec.situation.trim() || !rec.what_i_did.trim() || !rec.why.trim()) throw new Error('situation / what_i_did / why 都必须填写');
  fs.mkdirSync(projectDir(ctx.projectId), { recursive: true });
  fs.appendFileSync(path.join(projectDir(ctx.projectId), 'rule_gaps.jsonl'), JSON.stringify(rec) + '\n');
  return '已登记规则缺口' + (rec.shot_id ? '（' + rec.shot_id + '）' : '');
}

async function hSkillReference(ctx, args) {
  if (!icSkillAllowed(args.name)) throw new Error('技能「' + args.name + '」是打分 / 评审类，IC 工作流不用');
  const skill = loadSkillWithResources(args.name);
  if (!skill) throw new Error('技能不存在：' + args.name);
  const refs = skill.references || [];
  const ref = refs.find((r) => r.name === args.ref);
  if (!ref) throw new Error('参考文件不存在：' + args.ref + '。可用：' + refs.map((r) => r.name).join(', '));
  const content = String(ref.content || '');
  assertToolTextLimit(content, '参考文件 ' + args.ref);
  noteSkillRefServed(ctx, args.name, args.ref);
  return content;
}

async function hReport(ctx, args) {
  ctx.report({ phase: args.phase || '', detail: args.detail || '' });
  return '已汇报';
}

async function hListAssets(ctx, args) {
  const page = args && args.page != null ? args.page : 1;
  const pageSize = args && args.page_size != null ? args.page_size : CATALOG_PAGE_SIZE;
  // 不传 category：返回按人物/服装/场景/道具分类的分页清单（第25/26章事故：模型只列了人物）。
  // 传 category：返回该类分页。写分镜不再把全库（含 music 长 caption）一次性塞进上下文。
  if (!args || !args.category) {
    return JSON.stringify(buildGroupedCatalog(Assets.list(ctx.projectId), { page, pageSize }));
  }
  const all = Assets.list(ctx.projectId);
  const pageObj = buildCategoryPage(all, args.category, { page, pageSize });
  // 保留 prompt 字段：但 music 仍截到 200 字，避免单类翻页也被 caption 撑爆。
  const byId = Object.fromEntries(all.map((a) => [a.id, a]));
  pageObj.items = pageObj.items.map((it) => {
    const a = byId[it.id];
    if (!a) return it;
    const clip = (s) => {
      const v = String(s || '');
      return (a.category === 'music' && v.length > 200) ? v.slice(0, 200) + '…（共 ' + v.length + ' 字，已截短）' : v;
    };
    return {
      ...it,
      voice_desc: a.voice_desc || '',
      prompt: clip(a.prompt),
      prompt_used: clip(a.prompt_used),
      prompt_locked: a.prompt_locked ? 1 : 0,
      image_path: a.image_path,
      voice_ref: a.voice_ref,
      ...(a.category === 'music' ? { audio_path: a.audio_path || '' } : {}),
    };
  });
  return JSON.stringify(pageObj);
}

// 资产写入前的 parent_id 统一校验（Agent 工具侧）：
//   变体（服装/年龄）：必须用 parent_id 指向本项目的角色素材。refs.js 只按 parent_id 把变体映射到
//     角色（镜头里有该角色时才拿它替换角色参考图），缺父/父不是角色的变体在生成阶段被完全忽略，
//     却照样出现在素材库与分镜引用列表里 —— 用户以为绑上了、分镜也「更新成功」，实际静默无效。
//     db 层 Assets.create 会抛 BAD_VARIANT_PARENT，但那是「模型看不懂的 DB 错误」，这里给出可读指引，
//     把 LLM 引导到只干这件事的专用工具（change_outfit / design_outfits / change_age / design_ages）。
//   非变体分类：parent_id 无意义（只会让 Assets.remove 把它当子变体级联删、usageOf 把它计成 children），
//     传了就直接拒绝，绝不静默丢弃（静默丢弃 = 模型以为写成功，是同一类坑）。
function resolveAssetParent(ctx, category, parentId) {
  const pid = String(parentId || '').trim();
  if (!isVariantAssetCategory(category)) {
    if (pid) throw new Error('parent_id 只能用于服装（costume）/年龄（age）变体；' + category + ' 不挂在其它素材下，请去掉 parent_id');
    return '';
  }
  const parent = pid ? Assets.get(pid) : null;
  if (!parent || parent.project_id !== ctx.projectId || parent.category !== 'character') {
    const hint = category === 'costume'
      ? '生成服装建议改用 change_outfit / design_outfits（会以角色 canonical 图为参考出图）'
      : '生成年龄变体建议改用 change_age / design_ages（会以角色 canonical 图为参考出图）';
    throw new Error('服装/年龄变体必须用 parent_id 绑定到本项目的一个角色（character）资产；' + hint);
  }
  return pid;
}

// 资产「查同名 → 没有再建」的原子版本（双队列资产锁）：分镜 job 与出片 job 可能在两个 MCP 子进程里
// 同时为同一个名字建资产。在 SQLite 写锁事务（BEGIN IMMEDIATE）里重查再建，第二个进程会等第一个提交后
// 查到对方的行并复用。返回 { asset, reused }。
export function createAssetUnique(projectId, fields) {
  const category = fields.category;
  const isVariant = isVariantAssetCategory(category);
  return txImmediate(() => {
    const hit = findExistingByName(Assets.list(projectId, category), fields.name, { parentId: fields.parent_id || '', isVariant });
    if (hit) return { asset: hit, reused: true };
    return { asset: Assets.create(projectId, fields), reused: false };
  });
}

async function hCreateAsset(ctx, args) {
  const parentId = resolveAssetParent(ctx, args.category, args.parent_id);
  // 幂等：同分类+同名资产已存在则复用，避免续跑时重复建。
  // 变体（服装/年龄）还要按 parent_id 区分：同一套「旧衣」可能是不同角色各自的，
  // 只按 name 复用会把 A 角色的服装错算成 B 角色的（refs.js 按 parent_id 映射，挂到别的角色上）。
  // 双队列：查 + 建在同一个写锁事务里（createAssetUnique），两个进程同时建同名资产也只会有一条。
  const made = createAssetUnique(ctx.projectId, { category: args.category, name: args.name, description: args.description || '', voice_desc: args.voice_desc || '', parent_id: parentId });
  const existing = made.reused ? made.asset : null;
  if (existing) {
    // 续跑复用：此前没写声音画像而这次提供了，补上（否则设计音色仍会性别错乱）
    if (existing.category === 'character' && args.voice_desc && !(existing.voice_desc || '').trim()) {
      Assets.update(existing.id, { voice_desc: args.voice_desc });
      logger.info('续跑资产补 voice_desc：' + existing.name);
    }
    return JSON.stringify({ id: existing.id, category: existing.category, name: existing.name, parent_id: existing.parent_id || '', reused: true, status: existing.status, image_path: existing.image_path });
  }
  const a = made.asset;
  return JSON.stringify({ id: a.id, category: a.category, name: a.name, parent_id: a.parent_id || '', voice_desc: a.voice_desc });
}

// 用户在前端「素材库」手动保存过的提示词（prompt_locked=1）是权威，LLM 不得覆盖：
// 否则用户改完提示词、再跑一次 LLM 阶段，提示词就被 LLM 重写回去了（用户看到的现象就是「改了不生效」）。
// 想把提示词交回给 LLM 改写，只需在素材库里把提示词清空保存（清空即解锁）。
export function keepsUserPrompt(asset) {
  return !!(asset && asset.prompt_locked && String(asset.prompt || '').trim());
}

async function hUpdateAsset(ctx, args) {
  const patch = {};
  for (const k of ['name', 'description', 'voice_desc', 'prompt', 'negative_prompt', 'voice_ref', 'consistency_key']) {
    if (args[k] != null) patch[k] = args[k];
  }
  const asset = Assets.get(args.id);
  if (!asset || asset.project_id !== ctx.projectId) throw new Error('资产不存在：' + args.id);
  let keptPrompt = false;
  const imgBusy = Queue.activeByDedupe('asset:' + asset.id);
  const voiceBusy = Queue.activeByDedupe('voice:' + asset.id);
  const deferred = [];
  // 正在渲染时不要改输入：否则出来的图/音色对应的是旧提示词，下一阶段又会重做一遍。
  if (patch.prompt != null && imgBusy) { delete patch.prompt; deferred.push('prompt'); }
  if (patch.voice_desc != null && voiceBusy) { delete patch.voice_desc; deferred.push('voice_desc'); }
  if (patch.prompt != null && keepsUserPrompt(asset) && String(patch.prompt) !== String(asset.prompt)) {
    delete patch.prompt;
    keptPrompt = true;
  }
  Assets.update(args.id, patch);
  if (deferred.length) {
    return '已更新资产 ' + args.id + '（' + deferred.join('/') + ' 正在渲染，本次未改动；请等渲染结束后再更新，避免成品与提示词不一致）';
  }
  return keptPrompt
    ? ('已更新资产 ' + args.id + '（提示词保持用户手写版本不变：素材库里手动保存的提示词优先于 LLM；如需让 LLM 改写，请在素材库把该资产的提示词清空保存）')
    : ('已更新资产 ' + args.id);
}

// 其他章节正在渲染同一素材时，等待它完成，而不是立刻跳过：
// 跳过会让本批以为素材已就绪，后续视频阶段又因缺图失败/重试。最多等到队列超时。
async function waitForActiveRender(dedupeKey, isAborted, maxMs = 30 * 60 * 1000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (isAborted && isAborted()) throw new Error('任务已停止（等待其他任务完成渲染）');
    if (!Queue.activeByDedupe(dedupeKey)) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function assetImageReady(asset) {
  return !!(asset && asset.image_path && asset.status === 'done' && (asset.prompt_used || '') === (asset.prompt || ''));
}

async function hGenerateAssetImage(ctx, args) {
  let asset = Assets.get(args.asset_id);
  if (!asset || asset.project_id !== ctx.projectId) throw new Error('资产不存在');
  // 已上传成品图：禁止因提示词变更被自动重画。显式 force=true（用户在素材库点重新生成）才放行。
  if (uploadedImageProtected(asset) && !args.force) {
    return JSON.stringify({ asset_id: asset.id, skipped: true, reason: 'uploaded 成品图受保护，不会因提示词变更自动重画' });
  }
  const dedupeKey = 'asset:' + asset.id;
  if (Queue.activeByDedupe(dedupeKey)) {
    if (!(await waitForActiveRender(dedupeKey, ctx.isAborted))) throw new Error('等待其他任务完成该素材渲染超时');
    asset = Assets.get(asset.id) || asset;
    if (assetImageReady(asset)) {
      return JSON.stringify({ asset_id: asset.id, skipped: true, reason: '其他任务已完成该素材生成' });
    }
  }
  const fb = assetFallback(asset, ctx.project);
  // 资产自身的提示词优先（用户编辑过 / LLM 阶段写过的，都应盖过调用方这次的临时 prompt），args.prompt 仅作兜底
  const prompt = asset.prompt || args.prompt || fb.prompt;
  const negative_prompt = sanitizeNegativePrompt(asset.negative_prompt || args.negative_prompt || fb.negative_prompt);
  // 按资产类型选合适尺寸：人物三视图/场景用 16:9，道具白底用 1:1，其余默认 16:9；可用参数 args.ratio 覆盖
  const RATIO_BY_CATEGORY = { character: '16:9', scene: '16:9', prop: '1:1', other: '16:9' };
  const ratio = RATIO_LIST.includes(args.ratio) ? args.ratio : (RATIO_BY_CATEGORY[asset.category] || '16:9');
  // 分辨率档位：调用方显式指定 > 项目设置 > 1K；具体像素按宽高比由 imageSizeFor 计算
  const resolution = IMAGE_RESOLUTIONS.includes(args.resolution) ? args.resolution : (ctx.project.image_resolution || '1K');
  const [w, h] = imageSizeFor(ratio, resolution);
  const spec = getSpecForKind(ctx.cfg, 't2i');
  // Qwen-Image 2.1 / Krea2 文生图生成「人物素材」时，强制注入统一构图约束（白底 + 左1/3面部特写 + 右2/3三视图）
  const positive_prompt = asset.category === 'character' && CHARACTER_T2I_WORKFLOWS.has(spec.id) && !prompt.includes('左侧1/3')
    ? prompt + '\n' + CHARACTER_T2I_LAYOUT_CONSTRAINT
    : prompt;
  const prefix = 'assets/' + slugify(asset.name) + '_' + uid().slice(0, 8);
  const prevImage = asset.image_path || '';
  const restoreAsset = (error = '') => Assets.update(asset.id, { status: prevImage ? 'done' : 'failed', error });
  ctx.report({ phase: '资产生成', detail: '文生图：' + asset.name });
  Assets.update(asset.id, { status: 'generating' });
  let outputs;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      ({ outputs } = await runWorkflow(ctx.cfg, spec, {
        positive_prompt, negative_prompt, width: w, height: h, seed: randomSeed(), filename_prefix: prefix,
      }, { timeoutMs: IMG_TIMEOUT(ctx.cfg), isAborted: ctx.isAborted, jobId: ctx.jobId, projectId: ctx.projectId, chapter: '', subject: asset.name || asset.id, dedupeKey, onStatus: (s) => { if (s.kind === 'error') throw new Error(s.message); } }));
      break;
    } catch (e) {
      // 流水线 / 手动入口并发提交同一资产：等先到的任务完成；若已完成则跳过，不重复扣费。
      if (e && e.code === 'DUPLICATE_RENDER' && attempt === 0) {
        const ok = await waitForActiveRender(dedupeKey, ctx.isAborted);
        if (!ok) { restoreAsset('等待其他任务完成该素材渲染超时'); throw new Error('等待其他任务完成该素材渲染超时'); }
        const fresh = Assets.get(asset.id);
        if (assetImageReady(fresh)) {
          Assets.update(asset.id, { status: 'done', error: '' });
          return JSON.stringify({ asset_id: asset.id, skipped: true, reason: '其他任务已完成该素材生成' });
        }
        // 先到的任务失败/取消，或它生成后提示词又被改过：用本批的提示词再提交一次
        continue;
      }
      Assets.update(asset.id, { status: prevImage ? 'done' : 'failed', error: e.message });
      throw e;
    }
  }
  if (!outputs) { restoreAsset('资产生成未完成'); throw new Error('资产生成未完成'); }
  const img = pickOutput(outputs, 'images');
  if (!img) { restoreAsset('文生图工作流未返回图片'); throw new Error('文生图工作流未返回图片'); }
  const ext = path.extname(img.filename) || '.png';
  const relDir = 'assets/' + PROJECT_ASSET_SUBDIRS[asset.category] + '/';
  const relPath = relDir + slugify(asset.name) + '_' + uid().slice(0, 8) + ext;
  await downloadOutputTo(ctx, img, relPath);
  Assets.update(asset.id, { image_path: relPath, source: 'generated', prompt, prompt_used: prompt, negative_prompt, status: 'done', error: '' });
  return JSON.stringify({ asset_id: asset.id, image_path: relPath });
}

// 复用：以参考图跑图生图，返回产物 { img, ext }（调用方负责下载落盘）。
// refs 支持 1..N 张参考图（多图参考生图 = 单图的一般化）：spec 带 media 绑定时走 references 多图装配，
// 否则回落到单张 image 角色，保持旧 i2i 规格行为不变。
async function runI2iEdit(ctx, { refs, prompt, namePrefix, seed, dedupeKey }) {
  const list = (Array.isArray(refs) ? refs : [refs]).filter(Boolean);
  if (!list.length) throw new Error('缺少参考图');
  const references = [];
  for (const refAbs of list) {
    const refName = await uploadTaskInput(ctx.cfg, refAbs, 'ic_ref_' + ctx.projectId.slice(0, 8) + '_' + uid().slice(0, 8) + path.extname(refAbs));
    references.push({ type: 'image', filename: refName });
  }
  const spec = getSpecForKind(ctx.cfg, 'i2i');
  const prefix = namePrefix || ('assets/edit_' + uid().slice(0, 8));
  // 图生图没有负向提示词通道，文字只能靠正向指令保住：参考图上的文字/标签/包装信息默认保留，
  // 否则 Qwen-Image-Edit 会把产品包装、书封、招牌上的字当成噪声擦掉。
  const editPrompt = prompt + '\n参考图中已有的文字、标签、包装说明与 logo 保持原样（除非上面的指令明确要求改动），不要擦除或改写。';
  const params = { positive_prompt: editPrompt, seed: seed ?? randomSeed(), filename_prefix: prefix };
  if (spec.media) params.references = references;
  else params.image = references[0].filename;
  const { outputs } = await runWorkflow(ctx.cfg, spec, params, { timeoutMs: IMG_TIMEOUT(ctx.cfg), isAborted: ctx.isAborted, jobId: ctx.jobId, projectId: ctx.projectId, dedupeKey, onStatus: (s) => { if (s.kind === 'error') throw new Error(s.message); } });
  const img = pickOutput(outputs, 'images');
  if (!img) throw new Error('图生图工作流未返回图片');
  return { img, ext: path.extname(img.filename) || '.png' };
}

async function hEditAssetImage(ctx, args) {
  const asset = Assets.get(args.asset_id);
  if (!asset || asset.project_id !== ctx.projectId) throw new Error('资产不存在');
  let refAbs;
  if (args.reference_image_path) {
    refAbs = resolveProjectPath(ctx.projectId, args.reference_image_path);
  } else {
    const refAsset = args.reference_asset_id ? Assets.get(args.reference_asset_id) : asset;
    // 参考资产必须属于本项目：跨项目 id 在下面按本项目路径解析，会指向本项目里的同名相对路径
    // （两个项目的 assets/character/xxx.png 都可能存在），等于拿错图当参考。
    if (!refAsset || refAsset.project_id !== ctx.projectId) throw new Error('参考资产不存在');
    refAbs = resolveProjectPath(ctx.projectId, refAsset.image_path);
  }
  if (!refAbs || !fs.existsSync(refAbs)) throw new Error('参考图不存在，请先生成/上传参考图');
  const fb = assetFallback(asset, ctx.project);
  // 资产自身的提示词优先（用户编辑过 / LLM 阶段写过的，都应盖过调用方这次的临时 prompt），args.prompt 仅作兜底
  const prompt = asset.prompt || args.prompt || fb.prompt;
  const ratio = RATIO_LIST.includes(args.ratio) ? args.ratio : '';
  const resolution = IMAGE_RESOLUTIONS.includes(args.resolution) ? args.resolution : (ctx.project.image_resolution || '1K');
  ctx.report({ phase: '资产生成', detail: '图生图：' + asset.name });
  const { img, ext } = await runI2iEdit(ctx, { refs: [refAbs], prompt, namePrefix: 'assets/' + slugify(asset.name) + '_edit_' + uid().slice(0, 8), dedupeKey: 'asset:' + asset.id });
  const relDir = 'assets/' + PROJECT_ASSET_SUBDIRS[asset.category] + '/';
  const relPath = relDir + slugify(asset.name) + '_' + uid().slice(0, 8) + ext;
  await downloadOutputTo(ctx, img, relPath);
  await normalizeGeneratedImage(ctx, relPath, resolution, ratio);
  // 追加版本，仍以最新为准
  const versions = [...(asset.versions || []), asset.image_path].filter(Boolean);
  Assets.update(asset.id, { image_path: relPath, source: 'generated', prompt, prompt_used: prompt, versions, status: 'done', error: '' });
  return JSON.stringify({ asset_id: asset.id, image_path: relPath });
}

// 变体（换装 / 年龄）是否可以直接复用已有图。
// 复用条件必须包含「内容与提示词都没被改过」：用户可能在前端把变体的提示词改了并保存，
// 这时 prompt ≠ prompt_used —— 直接复用旧图等于把用户的修改吞掉（就是「改了提示词不生效」）。
export function variantReusable(existing, description, explicitPrompt) {
  if (!existing || !existing.image_path || existing.status !== 'done') return false;
  if (String(existing.description || '') !== String(description || '')) return false;
  if (String(existing.prompt || '') !== String(existing.prompt_used || '')) return false;
  if (explicitPrompt != null && String(existing.prompt || '') !== String(explicitPrompt)) return false;
  return true;
}

// 变体出图用的提示词：调用方显式给的 > 资产里被改过的（用户手改的优先）> 兜底/视觉精修。
// 注意「被改过」= prompt ≠ prompt_used：只有这时资产自身的提示词才代表用户的新指令。
export function variantPrompt(existing, explicitPrompt, fallback) {
  if (explicitPrompt != null && String(explicitPrompt).trim()) return String(explicitPrompt);
  const own = String((existing && existing.prompt) || '').trim();
  if (own && own !== String((existing && existing.prompt_used) || '')) return own;
  return fallback;
}

// 自动生成的 BGM 回写「背景音乐库」：同名资产复用（原地更新），否则每次重新生成都会新增一条
// 同名资产——音乐库堆重复条目，audios 按名字映射时指向哪一条还取决于列表顺序。
export function upsertMusicAsset(ctx, name, patch) {
  // 双队列资产锁：查同名 + 建在同一个写锁事务里（分镜 job 的 set_chapter_music 和出片 job 可能同时走到这里）
  const asset = txImmediate(() => Assets.list(ctx.projectId, 'music').find((a) => a.name === name)
    || Assets.create(ctx.projectId, { category: 'music', name }));
  Assets.update(asset.id, patch);
  return asset.id;
}

async function hChangeOutfit(ctx, args) {
  const char = Assets.get(args.character_id);
  if (!char || char.project_id !== ctx.projectId) throw new Error('角色资产不存在');
  if (char.category !== 'character') throw new Error('change_outfit 只能对角色（character）资产使用');
  const refAbs = resolveProjectPath(ctx.projectId, char.image_path);
  if (!refAbs || !fs.existsSync(refAbs)) throw new Error('角色参考图不存在，请先生成/上传角色 canonical 图');
  const outfit = String(args.outfit || '').trim();
  if (!outfit) throw new Error('请提供 outfit（服装描述）');
  const label = String(args.label || '').trim();
  const name = char.name + '-' + (label || outfit);
  // 同名变体（不限状态）：内容/提示词改过就原地重做——既不新建重复资产，也不复用旧图吞掉修改。
  const existing = findExistingCostume(liveAssets(ctx.projectId, 'costume'), char, { label, outfit, name });
  if (variantReusable(existing, outfit, args.prompt)) {
    return JSON.stringify({ costume_id: existing.id, image_path: existing.image_path, parent_id: existing.parent_id, reused: true });
  }

  let prompt = variantPrompt(existing, args.prompt, '');
  if (!prompt) {
    const base = 'Keep the character identity, face, hairstyle, expression and art style exactly the same as the reference image; change only the clothing to: ' + outfit + '. Keep the pose and background unchanged.';
    // 视觉精修只要求「开了 vision 且配了 Base URL」：本地无鉴权的多模态端点（llama.cpp 等）
    // 本来就没有 api_key，卡 apiKey 会让这些用户的视觉精修永远静默降级。
    if (!ctx.llmDisabled && visionEnabled(ctx) && brainReady(ctx.cfg)) {
      try {
        const img = imageToDataUrl(refAbs);
        const dataUrls = img ? ['data:' + img.mimeType + ';base64,' + img.data] : [];
        const r = await brainChat(ctx.cfg, [
          { role: 'system', content: '你是图生图（Qwen-Image-Edit）换装提示词专家。基于参考图与服装描述，输出一段英文编辑指令：保持角色身份/脸部/发型/画风一致，只更换服装；不要输出任何解释，只输出指令文本。' },
          buildVisionUserMessage('参考图如下。请为以下服装写英文图生图换装指令：' + outfit, dataUrls),
        ], { temperature: 0.5, maxTokens: 400 });
        prompt = (r.content || '').trim() || base;
      } catch (e) { logger.warn('换装视觉精修失败，用默认指令', { error: e.message }); prompt = base; }
    } else {
      prompt = base;
    }
  }

  ctx.report({ phase: '人物换装', detail: '为 ' + char.name + ' 生成服装「' + outfit + '」（图生图）' });
  const { img, ext } = await runI2iEdit(ctx, { refs: [refAbs], prompt, namePrefix: 'assets/costume_' + slugify(char.name) + '_' + uid().slice(0, 8), dedupeKey: 'outfit:' + char.id });
  const relPath = 'assets/' + PROJECT_ASSET_SUBDIRS.costume + '/' + slugify(name) + '_' + uid().slice(0, 8) + ext;
  await downloadOutputTo(ctx, img, relPath);
  await normalizeGeneratedImage(ctx, relPath, ctx.project.image_resolution || '1K');
  // 双队列资产锁：出图要几分钟，期间另一条 job（另一个进程）可能已建了同一套服装 → 写锁事务里重查再建
  const costume = existing || txImmediate(() => findExistingCostume(liveAssets(ctx.projectId, 'costume'), char, { label, outfit, name })
    || Assets.create(ctx.projectId, { category: 'costume', name, description: outfit, prompt, parent_id: char.id }));
  // prompt_used 必须落库（= 本次真正用于出图的提示词）：批量/阶段判定「提示词是否改过」全靠它。
  Assets.update(costume.id, { image_path: relPath, source: 'generated', description: outfit, prompt, prompt_used: prompt, status: 'done', error: '' });
  return JSON.stringify({ costume_id: costume.id, image_path: relPath, parent_id: char.id, prompt });
}

// 一次性给角色设计并生成多套服装（衣橱）：复用 change_outfit 的图生图换装，逐套生成服装资产
async function hDesignOutfits(ctx, args) {
  const char = Assets.get(args.character_id);
  if (!char || char.project_id !== ctx.projectId) throw new Error('角色资产不存在');
  if (char.category !== 'character') throw new Error('design_outfits 只能对角色（character）资产使用');
  const outfits = Array.isArray(args.outfits) ? args.outfits : [];
  if (!outfits.length) throw new Error('请提供 outfits（该角色的多套服装清单）');
  // 依赖判定：服装变体是图生图，必须等父角色的 canonical 图完成，否则每一套都会失败。
  if (!(char.status === 'done' && char.image_path && fs.existsSync(resolveProjectPath(ctx.projectId, char.image_path)))) {
    return JSON.stringify({
      character_id: char.id, character_name: char.name,
      costumes: outfits.map((o) => ({ name: String((o && o.name) || ''), deferred: true })),
      note: '父角色 canonical 图尚未生成完成，服装变体暂缓：请先生成该角色图片',
    });
  }
  // 并发提交：真正限流的是 runWorkflow 的渲染槽位（RunningHub 按 runninghubConcurrency，
  // 本地 ComfyUI 恒为 1），这里一次性把整套服装排进队列即可。
  const results = await Promise.all(outfits.map(async (o) => {
    const name = String((o && o.name) || '').trim();
    const description = String((o && o.description) || name || '').trim();
    if (!description) return null;
    try {
      const r = await hChangeOutfit(ctx, { character_id: char.id, outfit: description, label: name });
      return { name: name || description, ...JSON.parse(r) };
    } catch (e) {
      logger.warn('design_outfits 单套生成失败：' + (name || description), { error: e.message });
      return { name: name || description, error: e.message };
    }
  }));
  const list = results.filter(Boolean);
  const okCount = list.filter((r) => !r.error).length;
  ctx.report({ phase: '人物换装', detail: '为 ' + char.name + ' 设计衣橱：生成 ' + okCount + '/' + outfits.length + ' 套服装' });
  return JSON.stringify({ character_id: char.id, character_name: char.name, costumes: list });
}

// 人物年龄变体：复用换装的图生图一致性思路，只把「换服装」改成「改年龄」。
// 产出 category=age、parent_id 指向角色，供回忆/时间跳跃镜头按章引用。
async function hChangeAge(ctx, args) {
  const char = Assets.get(args.character_id);
  if (!char || char.project_id !== ctx.projectId) throw new Error('角色资产不存在');
  if (char.category !== 'character') throw new Error('change_age 只能对角色（character）资产使用');
  const refAbs = resolveProjectPath(ctx.projectId, char.image_path);
  if (!refAbs || !fs.existsSync(refAbs)) throw new Error('角色参考图不存在，请先生成/上传角色 canonical 图');
  const age = String(args.age || '').trim();
  if (!age) throw new Error('请提供 age（年龄/时期描述）');
  const label = String(args.label || '').trim();
  const name = char.name + '-' + (label || age);
  // 同名变体（不限状态）优先；其次按描述精确匹配（避免旧数据命名不一致时重复生成）。
  // 不再用 name.includes(label) 这种模糊匹配 —— 它可能命中另一个变体，把改过的内容静默跳过。
  const ages = liveAssets(ctx.projectId, 'age').filter((a) => a.parent_id === char.id);
  const existing = ages.find((a) => a.name === name) || ages.find((a) => String(a.description || '') === age);
  if (variantReusable(existing, age, args.prompt)) {
    return JSON.stringify({ age_id: existing.id, image_path: existing.image_path, parent_id: existing.parent_id, reused: true });
  }

  let prompt = variantPrompt(existing, args.prompt, '');
  if (!prompt) {
    const base = 'Keep the character exactly the same species and identity as the reference image (a cat stays a cat, a human stays a human; never turn an animal into a human or a human into an animal). Keep the face, body structure, fur/feathers, hairstyle/fur pattern, and art style unchanged; change only the age/life stage to: ' + age + '. Keep the pose and outfit unchanged.';
    // 视觉精修只要求「开了 vision 且配了 Base URL」：本地无鉴权的多模态端点（llama.cpp 等）
    // 本来就没有 api_key，卡 apiKey 会让这些用户的视觉精修永远静默降级。
    if (!ctx.llmDisabled && visionEnabled(ctx) && brainReady(ctx.cfg)) {
      try {
        const img = imageToDataUrl(refAbs);
        const dataUrls = img ? ['data:' + img.mimeType + ';base64,' + img.data] : [];
        const r = await brainChat(ctx.cfg, [
          { role: 'system', content: '你是图生图（Qwen-Image-Edit）年龄变体提示词专家。基于参考图与年龄描述，输出一段英文编辑指令：保持角色物种与身份一致（猫仍是猫、人仍是人，禁止把动物变成人或把人变成动物）、保持脸部/五官/发型/毛色/身体结构/画风一致，只改年龄/生命阶段；不要输出任何解释，只输出指令文本。' },
          buildVisionUserMessage('参考图如下。请为以下年龄/时期写英文图生图变体指令：' + age, dataUrls),
        ], { temperature: 0.5, maxTokens: 400 });
        prompt = (r.content || '').trim() || base;
      } catch (e) { logger.warn('年龄变体视觉精修失败，用默认指令', { error: e.message }); prompt = base; }
    } else {
      prompt = base;
    }
  }

  ctx.report({ phase: '人物年龄', detail: '为 ' + char.name + ' 生成年龄变体「' + age + '」（图生图）' });
  const { img, ext } = await runI2iEdit(ctx, { refs: [refAbs], prompt, namePrefix: 'assets/age_' + slugify(char.name) + '_' + uid().slice(0, 8), dedupeKey: 'age:' + char.id });
  const relPath = 'assets/' + PROJECT_ASSET_SUBDIRS.age + '/' + slugify(name) + '_' + uid().slice(0, 8) + ext;
  await downloadOutputTo(ctx, img, relPath);
  await normalizeGeneratedImage(ctx, relPath, ctx.project.image_resolution || '1K');
  // 双队列资产锁：同 change_outfit，写锁事务里重查再建
  const ageAsset = existing || txImmediate(() => liveAssets(ctx.projectId, 'age').find((a) => a.parent_id === char.id && a.name === name)
    || Assets.create(ctx.projectId, { category: 'age', name, description: age, prompt, parent_id: char.id }));
  Assets.update(ageAsset.id, { image_path: relPath, source: 'generated', description: age, prompt, prompt_used: prompt, status: 'done', error: '' });
  return JSON.stringify({ age_id: ageAsset.id, image_path: relPath, parent_id: char.id, prompt });
}

// 一次性给角色设计并生成多个时期/年龄变体：复用 change_age 的图生图变体，逐时期生成 age 资产
async function hDesignAges(ctx, args) {
  const char = Assets.get(args.character_id);
  if (!char || char.project_id !== ctx.projectId) throw new Error('角色资产不存在');
  if (char.category !== 'character') throw new Error('design_ages 只能对角色（character）资产使用');
  const ages = Array.isArray(args.ages) ? args.ages : [];
  if (!ages.length) throw new Error('请提供 ages（该角色的多时期清单）');
  // 依赖判定：年龄变体同为图生图，必须等父角色 canonical 图完成。
  if (!(char.status === 'done' && char.image_path && fs.existsSync(resolveProjectPath(ctx.projectId, char.image_path)))) {
    return JSON.stringify({
      character_id: char.id, character_name: char.name,
      ages: ages.map((o) => ({ name: String((o && o.name) || ''), deferred: true })),
      note: '父角色 canonical 图尚未生成完成，年龄变体暂缓：请先生成该角色图片',
    });
  }
  const results = await Promise.all(ages.map(async (o) => {
    const name = String((o && o.name) || '').trim();
    const description = String((o && o.description) || name || '').trim();
    if (!description) return null;
    try {
      const r = await hChangeAge(ctx, { character_id: char.id, age: description, label: name });
      return { name: name || description, ...JSON.parse(r) };
    } catch (e) {
      logger.warn('design_ages 单时期生成失败：' + (name || description), { error: e.message });
      return { name: name || description, error: e.message };
    }
  }));
  const list = results.filter(Boolean);
  const okCount = list.filter((r) => !r.error).length;
  ctx.report({ phase: '人物年龄', detail: '为 ' + char.name + ' 设计年龄变体：生成 ' + okCount + '/' + ages.length + ' 个时期' });
  return JSON.stringify({ character_id: char.id, character_name: char.name, ages: list });
}

async function hViewAsset(ctx, args) {
  const a = Assets.get(args.asset_id);
  if (!a || a.project_id !== ctx.projectId) throw new Error('资产不存在');
  const text = JSON.stringify({ id: a.id, category: a.category, name: a.name, description: a.description, prompt: a.prompt || '', prompt_used: a.prompt_used || '', prompt_locked: a.prompt_locked ? 1 : 0, negative_prompt: a.negative_prompt || '', image_path: a.image_path, voice_desc: a.voice_desc || '', parent_id: a.parent_id || '', status: a.status });
  if (!visionEnabled(ctx)) return text + '（当前模型不支持图片输入，仅返回文本描述）';
  const abs = resolveProjectPath(ctx.projectId, a.image_path);
  const images = imagesFromPaths([abs], 1);
  return images.length ? { text, images } : text + '（该资产暂无参考图）';
}

async function hViewShotReferences(ctx, args) {
  const shot = Shots.get(args.shot_id);
  if (!shot || shot.project_id !== ctx.projectId) throw new Error('分镜不存在');
  const assets = Assets.list(ctx.projectId);
  const byId = (id) => assets.find((x) => x.id === id);
  const chars = (shot.character_ids || []).map(byId).filter(Boolean);
  const scenes = (shot.scene_ids || []).map(byId).filter(Boolean);
  const props = (shot.prop_ids || []).map(byId).filter(Boolean);
  const costumes = (shot.costume_ids || []).map(byId).filter(Boolean);
  const ages = (shot.age_ids || []).map(byId).filter(Boolean);
  const audios = (shot.audio_ids || []).map(byId).filter(Boolean);
  // 同一角色只给一张图：已挂服装/年龄变体时，变体图就是实际提交的角色参考图（服装优先于年龄），
  // 不再把角色原图也塞进图片块——否则模型会看到同一个人物的两张设定图。
  const costumeCharIds = new Set(costumes.map((a) => a.parent_id).filter(Boolean));
  const variantCharIds = new Set([...costumeCharIds, ...ages.map((a) => a.parent_id).filter(Boolean)]);
  const text = JSON.stringify({
    characters: chars.map((c) => ({ id: c.id, name: c.name, image_path: c.image_path })),
    scenes: scenes.map((s) => ({ id: s.id, name: s.name, image_path: s.image_path })),
    props: props.map((p) => ({ id: p.id, name: p.name, image_path: p.image_path })),
    costumes: costumes.map((c) => ({ id: c.id, name: c.name, image_path: c.image_path, parent_id: c.parent_id || '' })),
    ages: ages.map((a) => ({ id: a.id, name: a.name, image_path: a.image_path, parent_id: a.parent_id || '' })),
    audios: audios.map((a) => ({ id: a.id, name: a.name, category: a.category, audio_path: a.audio_path || a.voice_ref })),
  });
  if (!visionEnabled(ctx)) return text + '（当前模型不支持图片输入，仅返回文本清单）';
  const absPaths = [
    ...chars.filter((c) => !variantCharIds.has(c.id)),
    ...scenes, ...props,
    ...costumes,
    ...ages.filter((a) => !costumeCharIds.has(a.parent_id)),
  ].map((x) => resolveProjectPath(ctx.projectId, x.image_path)).filter(Boolean);
  const images = imagesFromPaths(absPaths, 6);
  return images.length ? { text, images } : text + '（该分镜暂无参考图）';
}

// 解析目标章节 id 集合：ctx.chapter 可能是标题或 id；无目标（全部章节）返回 null。
export function targetChapterIdSet(ctx) {
  if (!ctx.chapter) return null;
  const set = new Set();
  for (const c of Chapters.list(ctx.projectId)) {
    if (c.title === ctx.chapter || c.id === ctx.chapter) set.add(c.id);
  }
  return set;
}

async function hViewProjectReferences(ctx) {
  const refs = filterReferenceImages(ReferenceImages.list(ctx.projectId, { mode: 'reference' }), targetChapterIdSet(ctx));
  const text = JSON.stringify(refs.map((r) => ({ id: r.id, chapter_id: r.chapter_id || '', name: r.name, image_path: r.image_path, category: r.category, description: r.description || '' })));
  if (!visionEnabled(ctx)) return text + '（当前模型不支持图片输入，仅返回文本清单）';
  const absPaths = refs.map((r) => resolveProjectPath(ctx.projectId, r.image_path)).filter(Boolean);
  const images = imagesFromPaths(absPaths, 6);
  return images.length ? { text, images } : text + '（暂无参考图）';
}

async function hWebSearch(ctx, args) {
  // 设置里关闭联网搜索时，两个工具都返回 disabled（不抛错），让 Agent 用既有知识继续、不要重试。
  if (ctx.cfg.search?.enabled === false) {
    return JSON.stringify({ disabled: true, message: '联网搜索已在设置中关闭。请改用你的既有知识继续，不要重试。' });
  }
  if (args.type === 'image') {
    return JSON.stringify(await searchImages(args.query, { limit: args.limit }));
  }
  return JSON.stringify(await searchWeb(args.query, { limit: args.limit, engine: args.engine }));
}

async function hDownloadReferenceImage(ctx, args) {
  if (ctx.cfg.search?.enabled === false) {
    return JSON.stringify({ disabled: true, message: '联网搜索已在设置中关闭，无法下载参考图。' });
  }
  const url = String(args.url || '').trim();
  if (!url) throw new Error('请提供图片 URL');
  const { buffer, ext } = await downloadImageSafe(url);
  // 参考图必须归属某章（references 上传链路要求 chapter_id 必填）；优先当前目标章节，否则第一章。
  const chapters = Chapters.list(ctx.projectId);
  if (!chapters.length) throw new Error('项目还没有章节，无法登记参考图');
  const chapterId = (chapters.find((c) => c.title === ctx.chapter || c.id === ctx.chapter) || chapters[0]).id;
  const category = ASSET_CATEGORY_IDS.includes(args.category) ? args.category : 'prop';
  let baseName = String(args.name || '').trim();
  if (!baseName) {
    try {
      const p = new URL(url).pathname;
      const b = path.basename(p, path.extname(p));
      if (b) baseName = decodeURIComponent(b).slice(0, 40);
    } catch { /* 用兜底名 */ }
  }
  const name = (baseName || '下载参考图').trim();
  const relPath = 'references/' + slugify(name) + '_' + uid().slice(0, 8) + ext;
  const abs = resolveProjectPath(ctx.projectId, relPath);
  if (!abs) throw new Error('非法保存路径');
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buffer);
  const ref = ReferenceImages.create(ctx.projectId, {
    chapter_id: chapterId,
    name,
    image_path: relPath,
    mode: 'reference',
    category,
    description: String(args.description || '').trim(),
    origin: 'downloaded',
  });
  ctx.report({ phase: '下载参考图', detail: '已下载并登记参考图：' + name });
  return JSON.stringify({ reference_id: ref.id, name: ref.name, image_path: relPath, category });
}

async function hGenerateAssetFromReference(ctx, args) {
  const ref = ReferenceImages.get(args.reference_id);
  if (!ref || ref.project_id !== ctx.projectId) throw new Error('参考素材不存在');
  const category = args.category || 'other';
  const name = String(args.name || '').trim();
  if (!name) throw new Error('请提供新素材名称 name');
  // 变体（服装/年龄）必须绑角色；非变体传了 parent_id 直接拒绝（见 resolveAssetParent）
  const parentId = resolveAssetParent(ctx, category, args.parent_id);
  const refAbs = resolveProjectPath(ctx.projectId, ref.image_path);
  if (!refAbs || !fs.existsSync(refAbs)) throw new Error('参考图不存在，请先上传参考图');
  const asset = Assets.create(ctx.projectId, { category, name, description: args.description || '', parent_id: parentId }, { allowDuplicate: false });
  const fb = fallbackAssetPrompt({ type: category, name, description: args.description || '', style: ctx.project.style });
  const prompt = args.prompt || fb.prompt;
  ctx.report({ phase: '资产生成', detail: '参考图生成新素材：' + name });
  const { img, ext } = await runI2iEdit(ctx, { refs: [refAbs], prompt, namePrefix: 'assets/' + slugify(name) + '_ref_' + uid().slice(0, 8), dedupeKey: 'ref-asset:' + asset.id });
  const relDir = 'assets/' + (PROJECT_ASSET_SUBDIRS[category] || 'other') + '/';
  const relPath = relDir + slugify(name) + '_' + uid().slice(0, 8) + ext;
  await downloadOutputTo(ctx, img, relPath);
  await normalizeGeneratedImage(ctx, relPath, ctx.project.image_resolution || '1K');
  Assets.update(asset.id, { image_path: relPath, source: 'generated', prompt, prompt_used: prompt, status: 'done', error: '' });
  return JSON.stringify({ asset_id: asset.id, image_path: relPath, reference_id: ref.id });
}

async function hRegisterVoice(ctx, args) {
  const a = Assets.get(args.asset_id);
  if (!a || a.project_id !== ctx.projectId) throw new Error('资产不存在');
  const rel = sanitizeVoiceRef(args.voice_ref, {
    resolveAbs: (r) => resolveProjectPath(ctx.projectId, r),
    exists: (abs) => { try { return fs.existsSync(abs); } catch { return false; } },
  });
  if (!rel) throw new Error('voice_ref 只能指向本项目 assets/voice/ 下已存在的文件');
  // 手填/上传的参考语音同样标记「声音限制已用」，避免音色阶段重复重做。不改 source。
  Assets.update(args.asset_id, patchWithoutClobberingUploadedSource(a, { voice_ref: rel, voice_desc_used: a.voice_desc || '' }));
  return '已登记参考语音';
}

async function hDesignVoice(ctx, args) {
  let asset = Assets.get(args.asset_id);
  if (!asset || asset.project_id !== ctx.projectId) throw new Error('资产不存在');
  const voiceFileExists = (rel) => {
    try { return !!(rel && fs.existsSync(resolveProjectPath(ctx.projectId, rel))); } catch { return false; }
  };
  if (shouldSkipDesignVoice(asset, voiceFileExists) && !args.force) {
    return JSON.stringify({ asset_id: asset.id, voice_ref: asset.voice_ref, skipped: true, reason: '已有 voice_ref，跳过生成' });
  }
  const dedupeKey = 'voice:' + asset.id;
  if (Queue.activeByDedupe(dedupeKey)) {
    if (!(await waitForActiveRender(dedupeKey, ctx.isAborted))) throw new Error('等待其他任务完成该角色音色超时');
    asset = Assets.get(asset.id) || asset;
    let exists = false;
    try { exists = !!(asset.voice_ref && fs.existsSync(resolveProjectPath(ctx.projectId, asset.voice_ref))); } catch {}
    if (exists && (asset.voice_desc_used || '') === (asset.voice_desc || '')) {
      return JSON.stringify({ asset_id: asset.id, skipped: true, reason: '其他任务已完成该角色音色' });
    }
  }
  // 朗读文案：优先显式传入；其次从声音画像取；绝不用「外貌描述」当朗读文案（那是给文生图的）。
  // 都缺时给通用自我介绍模板，避免批量阶段念出一段外貌描写。
  const MAX_TTS_TEXT = 30;
  let text = (args.text || '').trim();
  if (!text) text = (asset.voice_desc || '').trim() || ('你好，我是' + asset.name + '。很高兴认识你。');
  if (text.length > MAX_TTS_TEXT) {
    logger.warn('音色设计朗读文案过长（' + text.length + ' 字），已截断到 ' + MAX_TTS_TEXT + ' 字：' + asset.name);
    text = text.slice(0, MAX_TTS_TEXT);
  }
  // 音色描述：显式传入（含空串=用户想清空） > 资产声音画像(voice_desc) > 从名称/描述推断性别年龄 > 中性兜底。
  // 必须让性别/年龄显式进入 voice_description——缺失时 Qwen3-TTS 自由发挥，男主会变女声。
  const hasExplicitVoiceDesc = Object.prototype.hasOwnProperty.call(args, 'voice_description');
  const rawVoiceDesc = hasExplicitVoiceDesc ? (args.voice_description || '').trim() : '';
  const voice_description = rawVoiceDesc
    || (asset.voice_desc || '').trim()
    || inferVoiceBaseline(asset.name, asset.description)
    || '自然清晰的中性嗓音，无明显性别特征';
  // 若用户显式传了空串（想清空），用默认兜底且后续把 asset.voice_desc 设为空
  const explicitEmpty = hasExplicitVoiceDesc && rawVoiceDesc === '';
  if (!rawVoiceDesc && !(asset.voice_desc || '').trim()) {
    logger.warn('音色描述使用推断兜底（资产缺 voice_desc）：' + asset.name + ' → ' + voice_description);
  }
  const spec = getSpecForKind(ctx.cfg, 'tts');
  const prefix = 'voice/' + slugify(asset.name) + '_' + uid().slice(0, 8);
  const prevRef = asset.voice_ref || asset.audio_path || '';
  ctx.report({ phase: '音色设计', detail: '设计音色：' + asset.name });
  Assets.update(asset.id, { status: 'generating' });
  try {
    const { outputs } = await runWorkflow(ctx.cfg, spec, {
      text, voice_description, seed: randomSeed(), filename_prefix: prefix,
    }, { timeoutMs: IMG_TIMEOUT(ctx.cfg), isAborted: ctx.isAborted, jobId: ctx.jobId, projectId: ctx.projectId, chapter: '', subject: asset.name || asset.id, dedupeKey: 'voice:' + asset.id, onStatus: (s) => { if (s.kind === 'error') throw new Error(s.message); } });
    const aud = pickOutput(outputs, 'audio');
    if (!aud) throw new Error('音色设计工作流未返回音频');
    const ext = path.extname(aud.filename) || '.wav';
    const relPath = 'assets/voice/' + slugify(asset.name) + '_' + uid().slice(0, 8) + ext;
    await downloadOutputTo(ctx, aud, relPath);
    // 若用户显式传了空串（想清空），把 asset.voice_desc 设为空；否则写入生成时用的 voice_description
    const savedVoiceDesc = explicitEmpty ? '' : voice_description;
    Assets.update(asset.id, patchWithoutClobberingUploadedSource(asset, { voice_ref: relPath, audio_path: relPath, source: 'generated', status: 'done', voice_desc: savedVoiceDesc, voice_desc_used: voice_description, error: '' }));
    return JSON.stringify({ asset_id: asset.id, voice_ref: relPath });
  } catch (e) {
    Assets.update(asset.id, { status: prevRef ? 'done' : 'failed', error: e.message });
    throw e;
  }
}

// —— 音色克隆（Qwen3-TTS Voice Clone）共享执行体 ——
// 上传参考音色 → 跑 tts_clone 工作流 → 下载语音到 targetRelPath，返回最终相对路径。
async function synthesizeClone(ctx, { text, refAbs, filenamePrefix, targetRelPath }) {
  const refExt = path.extname(refAbs) || '.wav';
  const refName = 'ic_vc_' + ctx.projectId.slice(0, 8) + '_' + uid().slice(0, 8) + refExt;
  const refFilename = await uploadTaskInput(ctx.cfg, refAbs, refName);
  const spec = getSpecForKind(ctx.cfg, 'tts_clone');
  const { outputs } = await runWorkflow(ctx.cfg, spec, {
    text,
    ref_audio: refFilename,
    seed: randomSeed(),
    filename_prefix: filenamePrefix,
  }, {
    timeoutMs: IMG_TIMEOUT(ctx.cfg),
    isAborted: ctx.isAborted,
    jobId: ctx.jobId,
    projectId: ctx.projectId,
    chapter: '',
    subject: '音色克隆',
    onStatus: (s) => { if (s.kind === 'error') throw new Error(s.message); },
  });
  const aud = pickOutput(outputs, 'audio');
  if (!aud) throw new Error('音色克隆工作流未返回音频');
  const ext = path.extname(aud.filename) || '.wav';
  await downloadOutputTo(ctx, aud, targetRelPath + ext);
  return targetRelPath + ext;
}

// 独立「音色克隆」工具：把参考音色克隆成朗读 text 的语音，落为 voice 资产。
async function hCloneVoice(ctx, args) {
  const asset = Assets.get(args.asset_id);
  if (!asset || asset.project_id !== ctx.projectId || asset.category !== 'voice') throw new Error('语音资产不存在');
  const text = String(args.text || '').trim();
  if (!text) throw new Error('缺少说话内容 text');
  const refRel = String(args.ref_audio || asset.voice_ref || '').trim();
  if (!refRel) throw new Error('缺少参考音色 ref_audio');
  const refAbs = resolveProjectPath(args.ref_audio_project_id || ctx.projectId, refRel);
  if (!refAbs || !fs.existsSync(refAbs)) throw new Error('参考音色文件不存在：' + refRel);

  const prefix = 'assets/voice/' + slugify(asset.name) + '_' + uid().slice(0, 8);
  ctx.report({ phase: '音色克隆', detail: '克隆音色：' + asset.name });
  Assets.update(asset.id, { status: 'generating' });
  try {
    const relPath = await synthesizeClone(ctx, { text, refAbs, filenamePrefix: 'voice/' + uid().slice(0, 8), targetRelPath: prefix });
    Assets.update(asset.id, { voice_ref: relPath, audio_path: relPath, source: 'generated', status: 'done', params: { text, ref_audio: refRel, ref_audio_project_id: args.ref_audio_project_id || '' }, error: '' });
    return JSON.stringify({ asset_id: asset.id, voice_ref: relPath });
  } catch (e) {
    Assets.update(asset.id, { status: asset.voice_ref ? 'done' : 'failed', error: e.message });
    throw e;
  }
}

// 数字人两步流水线：① 语音克隆（参考音色 + 说话内容）→ 语音；② 头像 + 语音 → r2v 数字人视频。
async function hGenerateDigitalHuman(ctx, args) {
  const asset = (args && args.asset_id) ? Assets.get(args.asset_id) : null;
  if (!asset || asset.project_id !== ctx.projectId || asset.category !== 'video') throw new Error('视频资产不存在');
  const text = String(args.text || '').trim();
  if (!text) throw new Error('缺少说话内容 text');
  const prompt = String(args.prompt || asset.prompt || '').trim();
  if (!prompt) throw new Error('缺少动作描述提示词 prompt');
  const avatarRel = String(args.avatar || '').trim();
  if (!avatarRel) throw new Error('缺少人物头像 avatar');
  const refRel = String(args.ref_audio || '').trim();
  if (!refRel) throw new Error('缺少参考音色 ref_audio');

  const avatarAbs = resolveProjectPath(ctx.projectId, avatarRel);
  if (!avatarAbs || !fs.existsSync(avatarAbs)) throw new Error('人物头像不存在：' + avatarRel);
  const refAbs = resolveProjectPath(args.ref_audio_project_id || ctx.projectId, refRel);
  if (!refAbs || !fs.existsSync(refAbs)) throw new Error('参考音色不存在：' + refRel);

  const reso = String(args.resolution || '480P');
  const ratio = String(args.aspect_ratio || '16:9');
  const seconds = Number(args.seconds) > 0 ? Number(args.seconds) : 5;

  ctx.report({ phase: '数字人', detail: '① 语音克隆：' + text });
  Assets.update(asset.id, { status: 'generating', prompt });
  try {
    const speechRel = await synthesizeClone(ctx, { text, refAbs, filenamePrefix: 'voice/' + uid().slice(0, 8), targetRelPath: 'uploads/dh_speech_' + uid().slice(0, 8) });

    const avatarName = 'ic_dh_' + ctx.projectId.slice(0, 8) + '_img_' + uid().slice(0, 8) + (path.extname(avatarAbs) || '.png');
    const avatarFilename = await uploadTaskInput(ctx.cfg, avatarAbs, avatarName);
    const speechAbs = resolveProjectPath(ctx.projectId, speechRel);
    const speechName = 'ic_dh_' + ctx.projectId.slice(0, 8) + '_audio_' + uid().slice(0, 8) + (path.extname(speechAbs) || '.wav');
    const speechFilename = await uploadTaskInput(ctx.cfg, speechAbs, speechName);

    const { spec, scale, resolution: wfResolution } = getR2vSpecForResolution(ctx.cfg, reso, 'digital_human', 1);
    ctx.report({ phase: '数字人', detail: '② 生成数字人视频' });
    const wfParams = {
      positive_prompt: prompt,
      seconds,
      aspect_ratio: ratio,
      resolution: wfResolution,
      seed: randomSeed(),
      filename_prefix: 'video/' + slugify(asset.name) + '_' + uid().slice(0, 8),
      references: [{ type: 'image', filename: avatarFilename }, { type: 'audio', filename: speechFilename }],
      mode: 'digital_human',
    };
    if (scale) wfParams.scale = scale;
    const { outputs } = await runWorkflow(ctx.cfg, spec, wfParams, { jobId: ctx.jobId, timeoutMs: VID_TIMEOUT(ctx.cfg), isAborted: ctx.isAborted, onStatus: (s) => { if (s.kind === 'error') throw new Error(s.message); } });
    const vid = pickOutput(outputs, 'videos');
    if (!vid) throw new Error('数字人工作流未返回视频文件');
    const ext = path.extname(vid.filename) || '.mp4';
    const relPath = 'assets/videos/' + slugify(asset.name) + '_' + uid().slice(0, 8) + ext;
    await downloadOutputTo(ctx, vid, relPath);
    Assets.update(asset.id, { video_path: relPath, prompt_used: prompt, source: 'generated', status: 'done', params: { mode: 'digital_human_tts', text, prompt, avatar: avatarRel, ref_audio: refRel, ref_audio_project_id: args.ref_audio_project_id || '', seconds, resolution: reso, aspect_ratio: ratio } });
    return JSON.stringify({ asset_id: asset.id, name: asset.name, video_path: relPath });
  } catch (e) {
    const aborted = !!(ctx.isAborted && ctx.isAborted());
    if (aborted && asset.video_path) Assets.update(asset.id, { status: 'done' });
    else Assets.update(asset.id, { status: 'failed' });
    throw e;
  }
}

// 按工作流分批统一生成：① 文生图全部图片资产 → ② Qwen3-TTS 全部人物音色（同一工作流连续跑完再切下一类，省模型加载）
// only 缺省时图+音色一起跑（Agent 原有行为不变）；传 only 可只跑其中一类，
// 供阶段调度把「资产图」和「音色」拆到不同的 ComfyUI 实例（CK 开关要求不同）
async function hGenerateAssetsBatch(ctx, args) {
  const only = args && Array.isArray(args.only) ? args.only : null;
  // 值域与工具 schema 的 enum 一致：只有 image / tts 两类。写错（如 ['video']）时
  // 会两类都不跑，却回报一条「全部完成、0 失败」的成功结果，阶段调度据此以为已经做完了。
  if (only) {
    const bad = only.filter((k) => k !== 'image' && k !== 'tts');
    if (bad.length) throw new Error('only 只能是 image / tts（收到：' + bad.join('、') + '）');
  }
  // Muse 出图模式：批量任务只做音色，图片一张都不生成（缺图记缺件单）。
  const wantImage = (!only || only.includes('image')) && !gapListOn(ctx.projectId);
  const wantVoice = !only || only.includes('tts');
  const assets = Assets.list(ctx.projectId);
  // 缺件单模式按章排的音色任务：只处理 ctx.assetScope 里的资产（其余资产仍可作为「同名 voice 资产」登记来源）
  const inScope = (a) => !(ctx.assetScope instanceof Set) || ctx.assetScope.has(a.id);
  const imageAssets = assets.filter((a) => IMAGE_ASSET_CATEGORIES.includes(a.category) && inScope(a));
  const charAssets = assets.filter((a) => a.category === 'character' && inScope(a));
  const res = { images: { total: 0, generated: 0, failed: 0 }, voices: { total: 0, generated: 0, failed: 0, skipped: 0 } };

  if (wantImage) {
    // 并发提交：真正限流的是 runWorkflow 里的渲染槽位（RunningHub 按 runninghubConcurrency，
    // 本地 ComfyUI 恒为 1），这里把整批一次性排进队列即可。
    // 跳过「已生成且提示词未变过」的资产；用户若改过 prompt（与上次生成用的 prompt_used 不同）则重新生成。
    const optionalImageIds = imageOptionalCharacterIds(ctx.projectId);
    const pending = imageAssets.filter((a) => !(a.category === 'character' && optionalImageIds.has(a.id)) && !shouldSkipAssetImage(a));
    ctx.report({ phase: '资产生成', detail: '第1批·文生图：' + pending.length + ' 个图片资产（并发 ' + renderConcurrencyLimit(ctx.cfg) + '）' });
    await Promise.all(pending.map(async (a) => {
      if (ctx.isAborted && ctx.isAborted()) return;
      res.images.total++;
      try { await hGenerateAssetImage(ctx, { asset_id: a.id }); res.images.generated++; }
      catch (e) {
        if (ctx.isAborted && ctx.isAborted()) return;
        res.images.failed++; Assets.update(a.id, { status: 'failed', error: e.message }); ctx.report({ phase: '资产生成', detail: '图片失败 ' + a.name + '：' + e.message });
      }
    }));
    if (ctx.isAborted && ctx.isAborted()) return JSON.stringify({ ...res, aborted: true });
  }

  if (wantVoice) {
    // 音色同样按渲染槽位并发；跳过逻辑与串行版本一致。
    ctx.report({ phase: '音色设计', detail: '第2批·音色设计：' + charAssets.length + ' 个角色音色（并发 ' + renderConcurrencyLimit(ctx.cfg) + '）' });
    await Promise.all(charAssets.map(async (a) => {
      if (ctx.isAborted && ctx.isAborted()) return;
      // 已有可用 voice_ref 一律跳过生成（含已登记的上传音色），不因 voice_desc 变化重做。
      const voiceFileExists = (rel) => {
        try { return !!(rel && fs.existsSync(resolveProjectPath(ctx.projectId, rel))); } catch { return false; }
      };
      if (shouldSkipDesignVoice(a, voiceFileExists)) return;
      // 人物尚未登记、但素材库已有对应 voice 资产：只做登记，不跑 TTS。
      if (!String(a.voice_ref || '').trim()) {
        const voices = assets.filter((x) => x.category === 'voice' && x.status === 'done' && (x.audio_path || x.voice_ref));
        const hit = findExistingByName(voices, a.name + '音色') || findExistingByName(voices, a.name);
        const candidate = hit ? (hit.audio_path || hit.voice_ref) : '';
        const rel = candidate ? sanitizeVoiceRef(candidate, {
          resolveAbs: (r) => resolveProjectPath(ctx.projectId, r),
          exists: (abs) => { try { return fs.existsSync(abs); } catch { return false; } },
        }) : null;
        if (rel) {
          Assets.update(a.id, patchWithoutClobberingUploadedSource(a, { voice_ref: rel, voice_desc_used: a.voice_desc || '' }));
          res.voices.skipped++;
          return;
        }
      }
      // 无声音画像且无法从名称/描述推断性别年龄 → 跳过并提示，不静默出性别错乱的音色
      const base = inferVoiceBaseline(a.name, a.description);
      if (!(a.voice_desc || '').trim() && !base) {
        res.voices.skipped++;
        ctx.report({ phase: '音色设计', detail: '跳过 ' + a.name + '：资产无声音特征描述（voice_desc），无法推断性别/年龄。请先在 LLM 阶段调用 create_asset/update_asset 补充 voice_desc 或用 design_voice 为其设计音色。' });
        return;
      }
      res.voices.total++;
      try { await hDesignVoice(ctx, { asset_id: a.id }); res.voices.generated++; }
      catch (e) {
        if (ctx.isAborted && ctx.isAborted()) return;
        res.voices.failed++; Assets.update(a.id, { status: 'failed', error: e.message }); ctx.report({ phase: '音色设计', detail: '音色失败 ' + a.name + '：' + e.message });
      }
    }));
    if (ctx.isAborted && ctx.isAborted()) return JSON.stringify({ ...res, aborted: true });
  }

  return JSON.stringify(res);
}

// —— 换装事件自动识别与服装资产生成（确定性兜底，不依赖 LLM 记忆） ——
// 剧情里的「沐浴/洗澡/更衣/换衣/换装」意味着角色着装状态发生变化（洗澡后理应换干净衣服）。
// 系统据此自动为对应角色生成一套服装资产（change_outfit，图生图保持脸/发型/画风一致），
// 并自动绑定到「换装事件之后」的镜头；事件之前的镜头继续用角色原图或旧服装。
// 「沐浴」单独出现不算换装（「沐浴在晨光里」「沐浴露」都是普通描写），但「在屋后沐浴」是动作本身。
const OUTFIT_BATH_RE = /沐浴(?!在|露)|出浴|洗完澡|洗澡|浴桶/;
const OUTFIT_CHANGE_RE = /更衣|换衣|换装|换衣服|换了衣服|换上一身|换了一身|换上一套|换了一套|换上新衣|换上新裳|换上新衣裳/;

function detectOutfitChange(text) {
  if (!text) return null;
  const m = String(text).match(OUTFIT_BATH_RE);
  if (m) return { kind: 'bath', keyword: m[0] };
  const c = String(text).match(OUTFIT_CHANGE_RE);
  if (c) return { kind: 'change', keyword: c[0] };
  return null;
}

function inferOutfitDescription(text, kind, keyword) {
  if (kind === 'bath') return '沐浴后换上的干净衣裳';
  if (kind === 'change') {
    const t = String(text);
    const i = t.indexOf(keyword);
    if (i >= 0) {
      let seg = t.slice(i + keyword.length, i + keyword.length + 16);
      seg = seg.replace(/^[的了过，。；：!！?？]+/, '').trim();
      const cut = seg.search(/[，。；：!！?？]/);
      if (cut >= 0) seg = seg.slice(0, cut);
      if (seg.trim()) return seg.trim();
    }
    return '新换的衣裳';
  }
  return '新换的衣裳';
}


// 扫描本次写入分镜所属章节的换装事件，自动生成服装资产并绑定到事件之后的镜头。
// 幂等：同名服装已存在则复用（change_outfit 内部去重）；生成失败不阻塞分镜写入（该镜继续用角色原图兜底）。
async function autoResolveOutfits(ctx, chapters) {
  // ag 绑定模式：IC 不改服装绑定（只读现有绑定）。
  if (!icAutoBindOn(ctx.projectId)) return { generated: 0, bound: 0, notes: ['ag 绑定模式：IC 不改服装绑定'] };
  const chapterSet = new Set((chapters || []).filter(Boolean).map(String));
  if (!chapterSet.size) return { generated: 0, bound: 0, notes: [] };
  const shots = Shots.list(ctx.projectId)
    .filter((s) => chapterSet.has(String(s.chapter || '')))
    .sort((a, b) => String(a.chapter || '').localeCompare(String(b.chapter || ''), 'zh') || (a.idx - b.idx));
  if (!shots.length) return { generated: 0, bound: 0, notes: [] };

  // 本阶段禁止渲染（LLM 创作阶段）时只检测、不生成：兜底要图生图出图，而那个阶段的硬约束是不碰
  // ComfyUI（见 runTool 对 RENDER_TOOLS 的拦截、agent-loop 系统提示「这些工具只会返回已跳过」）。
  // 原先 set_storyboard 直接调 hChangeOutfit，绕过了这层拦截：LLM 阶段照跑一次渲染，ComfyUI 没启动
  // 时会白等一次超时。生成改由「资产图」阶段执行（stages.js RENDER_STAGE_TOOLS.image →
  // resolveShotProvisions），那里才有 ComfyUI。这里把待兜底镜头数回报出去，免得静默消失。
  if (ctx.renderDisabled) {
    const pending = shots.filter((s) => detectOutfitChange([s.scene_name, s.visual, s.dialogue, s.sub_shots].filter(Boolean).join(' '))).length;
    return { generated: 0, bound: 0, notes: [], deferred: pending };
  }

  const assets = Assets.list(ctx.projectId);
  const byId = {};
  const charById = {};
  for (const a of assets) { byId[a.id] = a; if (a.category === 'character') charById[a.id] = a; }

  const currentCostume = {};   // charId -> costumeId（本章内当前着装）
  let prevChapter = null;
  let generated = 0, bound = 0;
  const notes = [];
  const textOf = (s) => [s.scene_name, s.visual, s.dialogue, s.sub_shots].filter(Boolean).join(' ');

  for (const s of shots) {
    // 用户已停止：不再往下识别/生成换装变体。每个事件都会真的提交一次图生图，
    // 停止之后继续跑等于白烧 GPU（已提交的项目会排在 ComfyUI 队列里被挨个执行）。
    if (ctx.isAborted && ctx.isAborted()) break;
    // 章节边界：重置「当前着装」状态（换装跟随剧情在同一章内连续）
    if (prevChapter !== null && s.chapter !== prevChapter) { for (const k of Object.keys(currentCostume)) delete currentCostume[k]; }
    prevChapter = s.chapter;

    const charIds = (s.character_ids || []).filter((id) => charById[id]);
    const charNames = charIds.map((id) => charById[id] && charById[id].name).filter(Boolean);
    const text = textOf(s);
    const costumeIds = new Set(s.costume_ids || []);

    // 已显式引用服装的角色（LLM 在 costumes 字段里绑定了服装资产）跳过自动兜底，避免重复生成。
    // 判定必须只看「库里已有的绑定」，即必须在并入 currentCostume 之前算：
    // currentCostume 是本函数刚刚自动生成/绑定出来的结果，把它一起算进去的话，同一章里
    // 第二次换装事件会被当成「已显式引用」直接 continue —— 服装只换一次，之后永不更新。
    const charHasCostume = {};
    for (const costumeId of costumeIds) { const a = byId[costumeId]; if (a && a.parent_id) charHasCostume[a.parent_id] = true; }

    // 1) 再应用当前着装到本镜（若此前已发生换装）
    for (const cid of charIds) if (currentCostume[cid]) costumeIds.add(currentCostume[cid]);

    // 2) 检测本镜是否发生换装事件，归属到具体角色并生成服装资产（自下一镜起生效）
    const evt = detectOutfitChange(text);
    if (evt) {
      for (const cid of charIds) {
        if (charHasCostume[cid]) continue;
        const char = charById[cid];
        // 归属判定用 textMentions：文本里「小明」提到的是「小明」，不是同场的短名「明」
        //（旧写法 text.includes(char.name) 会给「明」也错生成一套服装，并写进本镜 costume_ids）
        const named = charIds.length === 1 || textMentions(text, char.name, charNames);
        if (!named) continue;
        const outfit = inferOutfitDescription(text, evt.kind, evt.keyword);
        // Muse 出图模式：IC 不生成换装图（直接调 hChangeOutfit 会绕过 runTool 的拦截），只记一笔；已有服装的继承绑定照旧。
        if (gapListOn(ctx.projectId)) { notes.push('Muse 出图模式：' + char.name + ' 换装（' + outfit + '）不由 IC 生成，缺图走缺件单'); continue; }
        try {
          const r = await hChangeOutfit(ctx, { character_id: cid, outfit });
          const info = JSON.parse(r);
          currentCostume[cid] = info.costume_id;
          generated++;
          notes.push('自动换装：' + char.name + ' → ' + outfit);
        } catch (e) {
          logger.warn('自动换装失败：' + char.name + '（' + outfit + '）', { error: e.message });
          notes.push('自动换装失败：' + char.name + '（' + e.message + '）');
        }
      }
    }

    // 3) 写回本镜 costume_ids（含新生成/复用的服装）
    const existing = [...(s.costume_ids || [])].sort();
    const next = [...costumeIds].sort();
    if (JSON.stringify(existing) !== JSON.stringify(next)) {
      Shots.update(s.id, { costume_ids: next });
      bound++;
    }
  }
  return { generated, bound, notes };
}

// —— 年龄变化事件自动识别与年龄变体资产生成（确定性兜底，不依赖 LLM 记忆） ——
// 剧情里的「回忆/年轻时/N年前/多年后/步入中年/步入老年」意味着角色年龄状态发生变化。
// 系统据此以角色 canonical 图为参考自动生成年龄变体（change_age，图生图保持身份一致、只改年龄），
// 并绑定到「时间跳跃之后」的镜头；事件之前的镜头继续用角色原图（或旧年龄变体）。
// 只认「明确的时间跳跃/时期切换」，不认「年轻/少年/白发」这类外貌描写：
// 它们经常只是普通形容词（「年轻女子」「少年感」「白发苍苍的老者」是角色设定而非时间跳跃），
// 拿它们当触发词会把同一章所有角色都生成一遍年龄变体，产出大量用不上的素材。
const AGE_OLD_RE = /老年时|步入老年|年迈|变老了?|老了|苍老/;
const AGE_MID_RE = /中年时|步入中年|人到中年/;
const AGE_YOUNG_RE = /小时候|童年时|幼年时|年轻时|少年时|少女时代|学生时代|闪回|时间回到|\d+\s*年前|多年前|当年/;
const AGE_OLDER_RE = /长大后|成年后|多年后|数年后|\d+\s*年后/;

function detectAgeChange(text) {
  if (!text) return null;
  const t = String(text);
  let m = t.match(AGE_OLD_RE); if (m) return { keyword: m[0], variant: { label: '老年', age: '老年时的样貌' } };
  m = t.match(AGE_MID_RE); if (m) return { keyword: m[0], variant: { label: '中年', age: '中年时的样貌' } };
  m = t.match(AGE_YOUNG_RE); if (m) return { keyword: m[0], variant: { label: '年轻', age: '年轻时的样貌' } };
  m = t.match(AGE_OLDER_RE); if (m) return { keyword: m[0], variant: { label: '更年长', age: '更年长时的样貌' } };
  return null;
}

// 扫描本次写入分镜所属章节的年龄变化事件，自动生成年龄变体并绑定到事件之后的镜头。
// 幂等：同名年龄变体已存在则复用（change_age 内部去重）；生成失败不阻塞分镜写入（该镜继续用角色原图兜底）。
async function autoResolveAges(ctx, chapters) {
  // ag 绑定模式：IC 不改年龄变体绑定（只读现有绑定）。
  if (!icAutoBindOn(ctx.projectId)) return { generated: 0, bound: 0, notes: ['ag 绑定模式：IC 不改年龄变体绑定'] };
  const chapterSet = new Set((chapters || []).filter(Boolean).map(String));
  if (!chapterSet.size) return { generated: 0, bound: 0, notes: [] };
  const shots = Shots.list(ctx.projectId)
    .filter((s) => chapterSet.has(String(s.chapter || '')))
    .sort((a, b) => String(a.chapter || '').localeCompare(String(b.chapter || ''), 'zh') || (a.idx - b.idx));
  if (!shots.length) return { generated: 0, bound: 0, notes: [] };

  // 同 autoResolveOutfits：LLM 阶段（renderDisabled）只检测不生成，生成推迟到「资产图」阶段。
  if (ctx.renderDisabled) {
    const pending = shots.filter((s) => detectAgeChange([s.scene_name, s.visual, s.dialogue, s.sub_shots].filter(Boolean).join(' '))).length;
    return { generated: 0, bound: 0, notes: [], deferred: pending };
  }

  const assets = Assets.list(ctx.projectId);
  const byId = {};
  const charById = {};
  for (const a of assets) { byId[a.id] = a; if (a.category === 'character') charById[a.id] = a; }

  const currentAge = {};   // charId -> ageId（本章内当前年龄）
  let prevChapter = null;
  let generated = 0, bound = 0;
  const notes = [];
  const textOf = (s) => [s.scene_name, s.visual, s.dialogue, s.sub_shots].filter(Boolean).join(' ');

  for (const s of shots) {
    // 同 autoResolveOutfits：停止后不再继续生成年龄变体（每次都会真提交一次图生图）
    if (ctx.isAborted && ctx.isAborted()) break;
    if (prevChapter !== null && s.chapter !== prevChapter) { for (const k of Object.keys(currentAge)) delete currentAge[k]; }
    prevChapter = s.chapter;

    const charIds = (s.character_ids || []).filter((id) => charById[id]);
    const charNames = charIds.map((id) => charById[id] && charById[id].name).filter(Boolean);
    const text = textOf(s);
    const ageIds = new Set(s.age_ids || []);

    // 已显式引用年龄变体的角色（LLM 在 ages 字段里绑定）跳过自动兜底，避免重复生成。
    // 与服装同理：必须在并入 currentAge 之前判定，否则同一章内第二次时间跳跃会被跳过。
    const charHasAge = {};
    for (const ageId of ageIds) { const a = byId[ageId]; if (a && a.parent_id) charHasAge[a.parent_id] = true; }

    // 1) 再应用当前年龄到本镜（若此前已发生时间跳跃）
    for (const cid of charIds) if (currentAge[cid]) ageIds.add(currentAge[cid]);

    // 2) 检测本镜是否发生年龄变化事件，归属到具体角色并生成年龄变体（自下一镜起生效）
    const evt = detectAgeChange(text);
    if (evt) {
      for (const cid of charIds) {
        if (charHasAge[cid]) continue;
        const char = charById[cid];
        // 同 autoResolveOutfits：年龄变体只归属「文本真正提到」的角色（短名不被同场更长名吞掉）
        const named = charIds.length === 1 || textMentions(text, char.name, charNames);
        if (!named) continue;
        // Muse 出图模式：IC 不生成年龄变体图（直接调 hChangeAge 会绕过 runTool 的拦截）。
        if (gapListOn(ctx.projectId)) { notes.push('Muse 出图模式：年龄变体不由 IC 生成，缺图走缺件单'); continue; }
        try {
          const r = await hChangeAge(ctx, { character_id: cid, age: evt.variant.age, label: evt.variant.label });
          const info = JSON.parse(r);
          currentAge[cid] = info.age_id;
          generated++;
          notes.push('自动年龄变体：' + char.name + ' → ' + evt.variant.age);
        } catch (e) {
          logger.warn('自动年龄变体失败：' + char.name + '（' + evt.variant.age + '）', { error: e.message });
          notes.push('自动年龄变体失败：' + char.name + '（' + e.message + '）');
        }
      }
    }

    // 3) 写回本镜 age_ids（含新生成/复用的年龄变体）
    const existing = [...(s.age_ids || [])].sort();
    const next = [...ageIds].sort();
    if (JSON.stringify(existing) !== JSON.stringify(next)) {
      Shots.update(s.id, { age_ids: next });
      bound++;
    }
  }
  return { generated, bound, notes };
}

// set_storyboard 每个分镜只认这些字段，与工具 schema 的 items.properties 一一对应。
// 拼错/传错（visual 写成 sence_name 之外的名字、characters 写成 cast 等）原先会被静默丢弃：
// 分镜照建、内容为空，回报却是「分镜已写入」——模型以为写好了，出片时才发现没有画面/角色。
// 与外部写入 API（shot-write.js 对未声明字段直接 400）同口径：宁可当场报错让模型自纠。
const SHOT_INPUT_KEYS = new Set(['idx', 'chapter', 'scene_name', 'duration', 'characters', 'scenes', 'props', 'costumes', 'ages', 'audios', 'sub_shots', 'dialogue', 'narration', 'camera', 'visual', 'mode', 'video_prompt', 'link_state']);

// 分镜时长的唯一入口。非数字（模型爱写 "8秒"、"约 10 秒"）必须当场拒绝：静默写成 NaN 会让这条
// 分镜**永远出不了片** —— validateSubShots 里 parseFloat(NaN) || 0 = 0，任何子分镜都判「超过总时长」，
// 重试多少次都一样，而错误信息里只有「超过」两个字，看不出根因在时长上。
// 数字越界仍按原行为夹到 [SHOT_DURATION_MIN, SHOT_DURATION_MAX]。
const durationOf = (sb) => {
  const raw = sb.duration;
  if (raw == null || raw === '') return SHOT_DURATION_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error('分镜 duration 必须是数字（秒），当前：' + JSON.stringify(raw));
  return Math.min(SHOT_DURATION_MAX, Math.max(SHOT_DURATION_MIN, n));
};

async function hSetStoryboard(ctx, args, opts = {}) {
  let costumeNotes = [];
  // 新格式（总导 12-06）：分镜 + 时刻 → 系统装成子镜头。旧格式（直接传 shots）留给手动修补。
  let plans = null;
  let castInput = null; // 入画名单（总导 12-10：出图只派入画过的人物）
  if (args && Array.isArray(args.segments)) {
    if (args.shots) throw new Error('segments 和 shots 只能传一个');
    const chapter = String(args.chapter || ctx.chapter || '').trim();
    if (!chapter) throw new Error('用 segments 写分镜要带 chapter');
    // 装段时按提示词规则书算这一段要读多少规则，超预算（too_dense）就多切一段
    const h3idx = loadRuleIndex('h3-prompt-writing');
    const ruleCost = h3idx ? (shot) => !!requiredRanges(h3idx, shot, ctx.project, { switches: expressionSwitchValues(ctx.project), extraIndexes: promptExtraIndexes() }).too_dense : null;
    // 一次写全章（总导 12-12：第 22 章分批交，每批都按「整章以本次为准」把前一批作废了，最后只剩 1 镜）：
    // 分镜编号要从 1 起连续到最后；被拒就整批改好、整批重交，不分批、不单段试写
    if (opts.idxBase == null) {
      const nos = args.segments.map((sg, i) => Number(sg && sg.no != null ? sg.no : i + 1));
      const bad = nos.some((n, i) => n !== i + 1);
      if (bad) throw new Error('segments 要一次写全章：分镜编号从 1 起连续写到最后一个（这次是第 ' + nos.join('、') + ' 个）。每次写入都以本次为准，本次没有的旧分镜会作废——不要分批、不要单段试写；被拒就把整批改好再整批重交（整批未写入）');
    }
    const packed = packSegments({ chapter, segments: args.segments }, undefined, { ruleCost });
    if (packed.errors.length) throw new Error('分镜格式不对（整批未写入）：' + packed.errors.slice(0, 12).join('；'));
    plans = packed.plans;
    castInput = { segments: args.segments, merge: opts.idxBase != null };
    const base = Number(opts.idxBase) || 0;
    args = { ...args, shots: packed.shots.map((s, i) => ({ ...s, idx: base + i + 1 })), replace_chapter: opts.idxBase != null ? false : (args.replace_chapter === false ? false : true) };
    delete args.segments; delete args.chapter;
  }
  // 字段白名单先于一切：不认的字段一律拒绝，避免「悄悄丢掉内容却回报成功」
  const unknownShotKeys = [];
  const badShots = [];
  (args.shots || []).forEach((sb, i) => {
    // 不是对象的元素必须当场拒绝：后面几轮校验直接按字段取值，遇到 null 会抛 TypeError
    // （"Cannot read properties of null"），模型看不出自己错在哪一条。
    if (!sb || typeof sb !== 'object' || Array.isArray(sb)) { badShots.push('第' + (i + 1) + '条'); return; }
    for (const k of Object.keys(sb)) if (!SHOT_INPUT_KEYS.has(k)) unknownShotKeys.push('第' + (i + 1) + '条.' + k);
  });
  if (badShots.length) {
    throw new Error('分镜必须是对象（每条含 chapter/idx/visual 等字段）：' + badShots.join('、') + ' 不是对象');
  }
  if (unknownShotKeys.length) {
    throw new Error('分镜含未声明字段：' + [...new Set(unknownShotKeys)].join('、') + '。每条分镜只支持：' + [...SHOT_INPUT_KEYS].join('、'));
  }
  // 续轮12快 b（EP6 重拆核查）：分镜阶段不写提示词。提示词只由「提示词撰写」任务写（读规则 + ranges_ack + save_ack），
  // 参考编号也只由它按 IC 实际绑定顺序（get_shot_prompt_brief.references）给出，分镜 Agent 不得自己编。
  const withPrompt = (args.shots || []).filter((sb) => sb.video_prompt != null && String(sb.video_prompt).trim()).map((sb, i) => (sb.idx != null ? sb.idx : '#' + (i + 1)));
  if (withPrompt.length) {
    throw new Error('分镜被拒（整批未写入）：set_storyboard 不接受 video_prompt（第 ' + withPrompt.join('、') + ' 镜带了）。分镜阶段只写分镜，视频提示词由本任务收尾的「提示词撰写」按 h3-prompt-writing 逐镜写；去掉 video_prompt 字段后重写');
  }
  const uiWithSpeech = (args.shots || []).filter((sb) => isUiInsert(sb) && (String(sb.dialogue || '').trim() || String(sb.narration || '').trim())).map((sb, i) => (sb.idx != null ? sb.idx : '#' + (i + 1)));
  if (uiWithSpeech.length) {
    throw new Error('分镜被拒（整批未写入）：屏幕字插入镜（ui_insert）无配音轨，不能挂 dialogue/narration（第 ' + uiWithSpeech.join('、') + ' 镜带了）。请把台词/旁白移入相邻人物镜后再重写');
  }
  // 续轮12快 a：本任务没读过 adapt-rules / sd-storyboard-engine 就不许写分镜
  assertStageSkills(ctx, 'set_storyboard');
  // 台词时长校验：中文旁白约 4-5 字/秒，超速会被 H3/TTS 压缩成听不清的模糊声。
  // 硬性拒绝，强制 Agent 缩短台词或拆分镜头，而不是生成后才发现语音对不上。
  const MAX_RATE = SHOT_DIALOGUE_MAX_RATE; // 有效发音字/秒（与 segment-pack.js 同口径：剥离说话人前缀与标点空白）
  const over = [];
  for (const sb of args.shots || []) {
    const dur = durationOf(sb);
    const chars = spokenDialogueChars(sb.dialogue);
    if (chars && chars / dur > MAX_RATE) {
      const pl = plans && plans[(args.shots || []).indexOf(sb)];
      over.push({ idx: sb.idx, ...(pl && pl.segment_no ? { segment_no: pl.segment_no } : {}), durationSec: dur, dialogueChars: chars, maxChars: Math.floor(dur * MAX_RATE), dialoguePreview: String(sb.dialogue || '').replace(/\s+/g, ' ').slice(0, 50) });
    }
  }
  if (over.length) {
    throw new Error('台词与时长不匹配：每秒最多 5.5 字，超出会被压缩成听不清的模糊声。请把以下镜头的台词缩短到 maxChars 字以内（或拆成更多镜头 / 延长到最长 15 秒）：' + JSON.stringify(over));
  }
  // 多人对话校验：单分镜最多 MAX_SPEAKERS_PER_SHOT 个说话人；≥3 人对话必须拆成多个分镜，
  // 避免参考音频超限（每说话人一段参考音色）且避免多人同框对话质量下降。
  const multiSpeaker = [];
  for (const sb of args.shots || []) {
    const speakers = dialogueSpeakerNames(sb.dialogue);
    if (speakers.length > MAX_SPEAKERS_PER_SHOT) {
      multiSpeaker.push({ idx: sb.idx, speakers });
    }
  }
  if (multiSpeaker.length) {
    throw new Error('分镜对话人数过多：每个分镜最多 ' + MAX_SPEAKERS_PER_SHOT + ' 个说话人，请把多人对话拆成多个分镜（每个分镜最多 ' + MAX_SPEAKERS_PER_SHOT + ' 人说话）。涉及分镜：' + JSON.stringify(multiSpeaker));
  }
  // 子分镜时间轴落在时长内（跟进2 12-04：V3 第17章一镜 duration=13、sub_shots 写到 15 秒，写入时没拦，出片时才被拦两次）。
  // 写入时就整批拒绝，点名镜号，让写稿当场改时间轴或改时长。
  const timeOver = [];
  for (const sb of args.shots || []) {
    if (!sb || typeof sb !== 'object') continue;
    let dur; try { dur = durationOf(sb); } catch { continue; }
    const err = validateSubShots(dur, sb.sub_shots);
    if (err) timeOver.push({ idx: sb.idx, duration: dur, sub_shots_end: parseSubShotEndSeconds(sb.sub_shots) });
  }
  if (timeOver.length) {
    throw new Error('子分镜时间轴超过本镜时长（整批未写入）：sub_shots 里每段的起止秒数都要落在 0 到 duration 之内。请按本镜 duration 重排时间段，或在 15 秒上限内把 duration 调到与时间轴一致。涉及分镜：' + JSON.stringify(timeOver));
  }
  // T2 第3批（TR-V15/TR-E05 台词硬拦，草案）：本批里带了 video_prompt 的条目，dialogue 每句都要在 <d> 里。
  // 放在写入循环之前整批预检：有一条不过就整批不写（不会写一半）。没带 video_prompt 的条目不查，由出片前那道兜底。
  const dGate = [];
  for (const sb of args.shots || []) {
    if (sb.video_prompt == null || !String(sb.video_prompt).trim()) continue;
    const g = checkDialogueInD(withNarration(sb.dialogue || '', sb.narration), String(sb.video_prompt).trim(), shotVoiceText(sb));
    if (g.errors.length) dGate.push({ idx: sb.idx, errors: g.errors.map((e) => e.code + ' ' + e.msg) });
  }
  if (dGate.length) {
    throw new Error('分镜提示词被拒（TR-V15/TR-E05 台词硬拦）：对白、心声、电话声都要逐句写进 <d>（系统声也要进 <d> 由 H3 直出；只有旁白后期配，不查），一条 <d> 只装一个说话人。涉及分镜：' + JSON.stringify(dGate));
  }
  // 章节归属先整批解析：分镜是按「章节标题」挂到章节上的（chapter 就是业务键），所以 chapter 必须
  // 是本项目已存在的章节。模型可能传标题、也可能传 id（get_project / list_chapters 同时给出两者），
  // 两个都认。这一步必须在 clear 之前完成：否则一次非法写入会把整章分镜清空后才抛错。
  // 不做这一步的后果：写出「章节视图里看不到、也永远不会被生成」的孤儿分镜，却回报「分镜已写入」。
  const chapterMap = new Map();
  for (const c of Chapters.list(ctx.projectId)) { chapterMap.set(c.title, c.title); chapterMap.set(c.id, c.title); }
  const resolveChapter = (raw) => {
    const want = String(raw == null ? '' : raw).trim() || String(ctx.chapter || '').trim();
    if (!want) throw new Error('分镜缺少 chapter：请传章节标题或 id（可用 list_chapters 查看本项目章节）');
    const title = chapterMap.get(want);
    if (title === undefined) {
      throw new Error('章节不存在：' + want + '（本项目现有章节：' + [...new Set(chapterMap.values())].join('、') + '）');
    }
    return title;
  };
  const shotInputs = args.shots || [];
  const chapterTitles = shotInputs.map((sb) => resolveChapter(sb.chapter));
  // 已归档的资产不参与按名字解析（总导 11-26：V3 有 5 对同名人物，旧流程那个已归档）
  const archivedIds = archivedIdSet(ctx.projectId, ctx.project);
  const assets = Assets.list(ctx.projectId).filter((a) => !isArchivedAsset(a, archivedIds));   // 含名字带〔作废〕的（站位 12-04）
  const dupNames = {};
  const byName = (cat) => {
    const m = {};
    for (const a of assets) if (a.category === cat) { if (m[a.name] && m[a.name] !== a.id) (dupNames[cat] = dupNames[cat] || new Set()).add(a.name); m[a.name] = a.id; }
    // 别名（资产 params.aliases，12-05 站位：剧本叫「艳丽女销售」，库里是「郑莉」）：正名没占用才补
    for (const a of assets) if (a.category === cat) for (const al of ((a.params && a.params.aliases) || [])) if (al && !m[al]) m[al] = a.id;
    return m;
  };
  const charMap = byName('character'); const sceneMap = byName('scene'); const propMap = byName('prop'); const costumeMap = byName('costume'); const ageMap = byName('age');
  // 音频素材跨 voice/music/sfx 三类：统一按名字映射（作为 H3 音色参考）
  const audioMap = {};
  for (const a of assets) if (['voice', 'music', 'sfx'].includes(a.category)) audioMap[a.name] = a.id;
  // 续轮12快 c/d：有人物没服装、台词/心声不是剧本原句 → 整批拒绝（在任何写入之前）
  if (stageGuardsOn(ctx)) {
    const scriptOf = new Map();
    for (const c of Chapters.list(ctx.projectId)) scriptOf.set(c.title, String((Chapters.get ? (Chapters.get(c.id) || c) : c).script || ''));
    const hard = [];
    let costumeBase = [];
    try { const p = Projects.get(ctx.projectId); const v = p && p.context && p.context.costume_base; if (Array.isArray(v)) costumeBase = v; } catch { /* 读不到豁免段就按无豁免处理 */ }
    shotInputs.forEach((sb, i) => {
      const label = sb.idx != null ? sb.idx : '#' + (i + 1);
      const cIds = (sb.characters || []).map((n) => resolveNameFromMap(charMap, n)).filter(Boolean);
      const coIds = (sb.costumes || []).map((n) => resolveNameFromMap(costumeMap, n)).filter(Boolean);
      const ce = costumeBindingError({ ...sb, idx: label }, cIds, coIds, { costumeBase, chapter: chapterTitles[i] });
      if (ce) costumeNotes.push(ce);
      const dg = checkDialogueAgainstScript(sb.dialogue || '', scriptOf.get(chapterTitles[i]) || '');
      for (const e of dg.errors) hard.push('第' + label + '镜台词「' + e.line + '」：' + e.why + (e.text ? '（对不上的一句：' + e.text + '）' : ''));
    });
    if (hard.length) throw new Error('分镜被拒（整批未写入）：' + hard.join('；') + '。台词、心声必须逐字照抄本章剧本原句（get_chapter 读 script）');
  }
  // 名字解析不到 / 有歧义：写入之前整批拒绝，列出名字（总导 11-26：原先静默丢掉还回「已写入」，第 1 章 31 镜绑定全空）。
  // 歧义（未归档的同名资产不止一个）一律拒；解析不到的，Muse 出图项目（IC 不会自动建这些资产）也拒，其它项目照旧只提示。
  {
    const amb = []; const miss = [];
    const chk = (names, map, cat, label) => { for (const n of names || []) { if (dupNames[cat] && dupNames[cat].has(String(n))) amb.push(label + '「' + n + '」'); else if (resolveNameFromMap(map, n) === undefined) miss.push(label + '「' + n + '」'); } };
    for (const sb of shotInputs) { chk(sb.characters, charMap, 'character', '人物'); chk(sb.scenes, sceneMap, 'scene', '场景'); chk(sb.props, propMap, 'prop', '道具'); chk(sb.costumes, costumeMap, 'costume', '服装'); chk(sb.ages, ageMap, 'age', '年龄变体'); }
    const strictMiss = !plans && gapListOn(ctx.projectId) && miss.length;
    if (amb.length || strictMiss) {
      throw new Error('分镜被拒（整批未写入）：' + (amb.length ? '这些名字在素材库里有多个同名资产，分不清绑哪个：' + [...new Set(amb)].join('、') + '。' : '') + (strictMiss ? '这些名字在素材库里找不到：' + [...new Set(miss)].join('、') + '。用 list_assets 查准名字（只用库里已有的；缺的资产走缺图单，不要编名字）。' : ''));
    }
  }
  // 分时段机位必须写朝向（总导 12-15 第1集座位跳）：本镜地点有场景母本的，sub_shots 机位格写机位朝哪个方位
  {
    const noDir = []; const hints = [];
    for (const sb of shotInputs) {
      if (!sb || typeof sb !== 'object') continue;
      const sids = (sb.scenes || []).map((n) => sceneMap[n]).filter(Boolean);
      const sm = sids.map((id) => sceneMasterForAsset(ctx.projectId, id)).find(Boolean);
      if (!sm) continue;
      const ci = camCellIssues(sb.sub_shots);
      if (ci.noDir.length || ci.noCam.length) { noDir.push('第' + sb.idx + '镜' + camIssueText(ci)); const h = layoutHint(getSceneMaster(ctx.projectId, sm.scene_id)); if (h && !hints.includes(h)) hints.push(h); }
    }
    if (noDir.length) throw new Error('分镜被拒（整批未写入）：分时段机位要写清（' + noDir.join('；') + '）。机位格写景别、机位位置、朝哪个方位，如「近景，江澈工位前方，朝南对着江澈」「中景，小过道西侧，朝东北」，车里写朝车头 / 车尾；黑场、Q版、屏幕插入特写和「同一机位」接上一段的不用写。没写朝向 IC 认不出用哪张场景图，同一地点的陈设、座位会每镜各画各的。' + (hints.length ? '各地点方位：' + hints.join('｜') : ''));
  }
  // clear 只清「本次写入涉及的章节」：原先删的是整个项目的分镜，让「重新生成第2章分镜」把第1章
  // 已出片的镜头一并删掉，还回报「分镜已写入」——看起来完全正常。外部写入 API 的整章写入同口径
  // （app/api/.../storyboard/route.js 只删本章）。其他章节的分镜一律保留。
  const clearTitles = new Set(chapterTitles);
  let existing = Shots.list(ctx.projectId);
  if (args.clear) {
    // 断点续跑防护：clear 会删掉本章分镜（含已渲染的视频）。LLM 阶段重跑时模型若带 clear
    // 重写整章，已花钱出的视频会全部作废，下一次视频阶段又整章重跑。
    // 有成品/正在生成时一律拒绝清空，让模型改用「不带 clear 的 idx upsert」。
    const protectedShots = existing.filter(
      (s) => clearTitles.has(s.chapter) && (s.video_path || s.status === 'done' || s.status === 'generating' || s.status === 'queued'),
    );
    if (protectedShots.length) {
      throw new Error('本章已有 ' + protectedShots.length + ' 个已生成或生成中的分镜，clear 会删除这些成品视频；请去掉 clear，按 idx 更新已有分镜。');
    }
    for (const s of existing) if (clearTitles.has(s.chapter)) Shots.remove(s.id);
    existing = existing.filter((s) => !clearTitles.has(s.chapter));
  }
  // 每章独立 idx 空间：同一 (chapter, idx) 视为同一个镜头，不同章节互不干扰
  const key = (ch, idx) => String(ch || '') + '\u0000' + String(idx);
  const byKey = {}; for (const s of existing) byKey[key(s.chapter, s.idx)] = s;
  const chapterMax = {}; for (const s of existing) chapterMax[s.chapter || ''] = Math.max(chapterMax[s.chapter || ''] || 0, s.idx);
  // 镜号先整批归一（与外部写入 API 的 shot-write.js 同口径：≥1 的整数，章内唯一）：
  // ① 分两遍：先把**全部**显式 idx 计入各章上限，再给省略 idx 的镜头续号。单遍分配时
  //    「自动号在前、显式号在后」会撞号（[无 idx, idx:1] → [1,1]），后一条走 upsert 覆盖前一条，
  //    内容被静默丢掉；
  // ② 越界/非数字在这里拦下，避免 1.5 这类镜号落库后章内序号失去意义。
  for (let i = 0; i < shotInputs.length; i++) {
    const raw = shotInputs[i].idx;
    if (raw == null) continue;
    const n = Math.trunc(Number(raw));
    if (!Number.isFinite(n) || n < 1) throw new Error('分镜 idx 必须是 ≥1 的整数（当前：' + raw + '）');
    const ch = chapterTitles[i];
    chapterMax[ch] = Math.max(chapterMax[ch] || 0, n);
  }
  const idxs = chapterTitles.map((ch, i) => {
    const raw = shotInputs[i].idx;
    if (raw != null) return Math.trunc(Number(raw));
    const n = (chapterMax[ch] || 0) + 1; chapterMax[ch] = n; return n;
  });
  // 残留旧镜判定必须在写入之前做：replace_chapter=true 遇到正在生成的旧镜要整批拒绝，不能写一半。
  const retirePlan = planStaleShotRetire(ctx, args, existing, chapterTitles, idxs);
  let added = 0, updated = 0;
  // 资产名按名字映射成 id；名字对不上（拼错、资产还没建）原先静默丢弃 —— 分镜照建、参考屏蔽，
  // 回报却是「分镜已写入」。这里收集未命中的名字，随结果一并回报（不拒绝整批：模型可先建资产再回填）。
  const missingRefs = [];
  const autoBind = icAutoBindOn(ctx.projectId);
  let shotMissing = {};
  const idsOf = (names, map, cat) => (names || []).map((n) => {
    const id = resolveNameFromMap(map, n);
    if (id === undefined) { missingRefs.push(cat + '「' + n + '」'); (shotMissing[cat] = shotMissing[cat] || []).push(String(n)); }
    return id;
  }).filter(Boolean);
  const touched = [];
  const staleRendered = [];   // 已出片但内容被改的镜（待重写提示词、重出）
  const writtenChapters = new Set();
  for (let i = 0; i < shotInputs.length; i++) {
    const sb = shotInputs[i];
    const ch = chapterTitles[i];
    const idx = idxs[i];
    writtenChapters.add(ch);
    shotMissing = {};
    const fields = {
      chapter: ch,
      scene_name: sb.scene_name || ((sb.scenes || []).join('、')),
      camera: sb.camera || '', visual: sb.visual || '', dialogue: sb.dialogue || '', narration: sb.narration || '',
      sub_shots: sb.sub_shots || '', duration: durationOf(sb),
      character_ids: idsOf(sb.characters, charMap, '人物'),
      scene_ids: idsOf(sb.scenes, sceneMap, '场景'),
      prop_ids: idsOf(sb.props, propMap, '道具'),
      costume_ids: idsOf(sb.costumes, costumeMap, '服装'),
      age_ids: idsOf(sb.ages, ageMap, '年龄变体'),
      audio_ids: idsOf(sb.audios, audioMap, '音频'),
      resolution: ctx.project.video_resolution || '480P',
      aspect_ratio: ctx.project.video_aspect_ratio || '16:9',
      mode: sb.mode || '',
    };
    // 场景多视角（总导 11-28）：本地点有过审总图的，自动绑定不绑阶段变体和 _MV，换成该地点的多视角总图（出片时系统按机位送总图 + 机位场景图）
    if (autoBind && Array.isArray(fields.scene_ids) && fields.scene_ids.length) {
      const all = Assets.list(ctx.projectId);
      const swapped = fields.scene_ids.map((id) => mvOverviewAssetFor(ctx.projectId, id, { getAsset: (x) => all.find((y) => y.id === x), listAssets: () => all }) || id);
      fields.scene_ids = [...new Set(swapped)];
    }
    // ag 绑定模式（系统设置「资产绑定方式」）：IC 不按名字写绑定，已有镜头的绑定原样保留，新镜头留空，由我方 Agent 用 PATCH /shots/:sid 绑。
    if (!autoBind) for (const f of BINDING_FIELDS) delete fields[f];
    const k = key(ch, idx);
    // 续轮12快 b：改了内容的旧镜，旧提示词作废（先存档到 prompt_history.jsonl 再清空），
    // 让收尾的「提示词撰写」按新分镜重写，不因「提示词已齐」跳过。
    // 已出片的镜同样作废（12-10 第5章第4镜：只改了文字、旧提示词和旧片原样留着，字幕对不上画面）：
    // 旧片留作历史候选，提示词重写后与 video_prompt_used 不同，出片阶段自动重出。
    if (byKey[k] !== undefined && stageGuardsOn(ctx)) {
      const old = byKey[k];
      const oldPrompt = String(old.video_prompt || '').trim();
      const hasVid = old.status === 'done' && old.video_path;
      const same = (a, b) => JSON.stringify(a == null ? '' : a) === JSON.stringify(b == null ? '' : b);
      const changed = ['visual', 'dialogue', 'camera', 'sub_shots', 'narration'].some((f) => !same(String(old[f] || ''), fields[f]))
        || Number(old.duration) !== Number(fields.duration)
        || BINDING_FIELDS.some((f) => fields[f] !== undefined && !same([...(old[f] || [])].sort(), [...fields[f]].sort()));
      if (oldPrompt && changed) {
        appendProjectJsonl(projectDir(ctx.projectId), 'prompt_history.jsonl', { ts: Date.now(), job_id: ctx.jobId || '', shot_id: old.id, chapter: ch, idx, reason: 'set_storyboard 改了分镜内容，旧提示词作废待重写' + (hasVid ? '（已出片，旧片留作候选，待重出）' : ''), video_prompt: oldPrompt });
        fields.video_prompt = '';
        if (hasVid) staleRendered.push(idx);
      }
    }
    if (byKey[k] !== undefined) {
      Shots.update(byKey[k].id, fields);
      updated++;
      touched.push({ id: byKey[k].id, idx, reused: true });
      if (plans) Shots.setPlanFields(byKey[k].id, { segment_no: plans[i].segment_no, blocking: plans[i].blocking, pending_names: Object.keys(shotMissing).length ? shotMissing : '' });
    } else {
      const shot = Shots.create(ctx.projectId, { ...fields, idx });
      if (plans) Shots.setPlanFields(shot.id, { segment_no: plans[i].segment_no, blocking: plans[i].blocking, pending_names: Object.keys(shotMissing).length ? shotMissing : '' });
      // 新建的行必须登记回 byKey：否则同一次调用里出现两条 (chapter, idx) 相同的分镜时，
      // 两条都会走 create，落库成「同章同镜号」的重复镜头（注释里承诺的是「视为同一个镜头」）。
      byKey[k] = shot;
      added++;
      touched.push({ id: shot.id, idx: shot.idx });
    }
  }
  // 非破坏：仅新增/更新，绝不自动删除既有分镜（保证旧章节保留，多章节可继续追加）。
  // 重写后多出来的旧镜只「作废」（status=obsolete，行和视频都留着），见 planStaleShotRetire。
  const retired = [];
  for (const s of retirePlan.toRetire) {
    const r = Shots.retire(s.id, { reason: '分镜重写后多出的旧镜（新分镜 ' + (retirePlan.newCount[s.chapter] || 0) + ' 镜）' + (ctx.jobId ? '，任务 ' + String(ctx.jobId).slice(0, 8) : '') });
    if (r) retired.push(r);
  }
  // 衔接状态（Andy 12-05：读剧情定衔接）：本批每镜带的 link_state 写进去；没带、也没标过的按剧本场次和【衔接→】自动判一次
  const leadInSet = []; const cutErrs = []; const cutWarn = [];
  try {
    for (let i = 0; i < shotInputs.length; i++) {
      if (!shotInputs[i].link_state) continue;
      const sh = Shots.list(ctx.projectId).find((x) => x.chapter === chapterTitles[i] && Number(x.idx) === Number(idxs[i]));
      if (!sh) continue;
      try { applyLinkState(ctx.projectId, sh, normalizeLink(shotInputs[i].link_state)); } catch (e) { cutErrs.push(chapterTitles[i] + '第' + idxs[i] + '镜：' + e.message); }
    }
    for (const title of writtenChapters) { const r = autoFillLinks(ctx.projectId, title); leadInSet.push(...r.filled); cutWarn.push(...r.warn); }
  } catch (e) { logger.warn('写衔接状态失败：' + e.message); }
  // 换装兜底：识别本次写入章节内的沐浴/更衣/换装事件，自动生成服装资产并绑定到事件之后的镜头。
  // 这里用「解析后的章节标题」而不是原始参数：模型传 id 时也要能定位到正确的章节。
  const chapters = [...writtenChapters];
  if (castInput && chapters.length === 1) {
    try { writeChapterCast(ctx.projectId, chapters[0], castInput.segments, { merge: castInput.merge }); } catch (e) { logger.warn('写入画名单失败：' + e.message); }
  }
  const outfitRes = plans ? { generated: 0, bound: 0, deferred: 0 } : await autoResolveOutfits(ctx, chapters);
  if (outfitRes.generated) ctx.report({ phase: '人物换装', detail: '自动识别换装事件，生成服装资产 ' + outfitRes.generated + ' 套' });
  const ageRes = plans ? { generated: 0, bound: 0, deferred: 0 } : await autoResolveAges(ctx, chapters);
  if (ageRes.generated) ctx.report({ phase: '人物年龄', detail: '自动识别年龄变化事件，生成年龄变体 ' + ageRes.generated + ' 个' });
  let out = '分镜已写入（新增 ' + added + '，更新 ' + updated + '）' + (plans ? '：' + new Set(plans.map((p) => p.segment_no)).size + ' 个分镜装成 ' + plans.length + ' 个子镜头' : '');
  if (costumeNotes.length) out += '；服装没绑（照写不拒，出片前补绑）：' + costumeNotes.join('；');
  const shotLabel = (s) => s.chapter + '第' + s.idx + '镜';
  if (staleRendered.length) out += '；第' + staleRendered.join('、') + '镜已出片、这次改了内容：旧提示词已存档清空，提示词撰写后会重出（旧片留作候选）';
  if (retired.length) out += '；已作废旧分镜残留 ' + retired.length + ' 镜（' + retired.map(shotLabel).join('、') + '）：不删除，不再生成、不进成片；需要时可恢复（DELETE /api/projects/:id/shots/:sid/retire）';
  if (retirePlan.kept.length) out += '；注意：还有 ' + retirePlan.kept.length + ' 条旧镜没被本次覆盖、也没有作废（' + retirePlan.kept.map((k) => shotLabel(k.shot) + '：' + k.why).join('，') + '），它们会照常生成并合进成片；如果这是整章重写，请带 replace_chapter=true 再写一次';
  if (outfitRes.generated) out += '；自动换装生成服装资产 ' + outfitRes.generated + ' 套、绑定 ' + outfitRes.bound + ' 镜';
  if (ageRes.generated) out += '；自动年龄变体生成 ' + ageRes.generated + ' 个、绑定 ' + ageRes.bound + ' 镜';
  // 本阶段不渲染（LLM 创作阶段）时兜底被推迟：把待处理的事件数回报出去，别让模型以为已经处理完
  if (outfitRes.deferred) out += '；检测到 ' + outfitRes.deferred + ' 个换装事件：服装资产将在「资产图」阶段生成并绑定（本阶段不渲染）';
  if (ageRes.deferred) out += '；检测到 ' + ageRes.deferred + ' 个年龄变化：年龄变体将在「资产图」阶段生成并绑定（本阶段不渲染）';
  // 兜底失败原先只写进 notes 且从不使用：服装/年龄变体没生成、镜头继续用原图出片，模型却看不到。
  if (missingRefs.length) out += plans
    ? '；资产库还没有（名字已记下，资产线建好后按名字绑回）：' + [...new Set(missingRefs)].join('、')
    : '；未找到同名资产（已忽略）：' + [...new Set(missingRefs)].join('、') + '。请先创建资产或修正名字';
  // ag 绑定方式：IC 不写绑定，按名字给的绑定一个都没写入——说清楚，不能让写手以为绑上了
  if (!autoBind && shotInputs.some((sb) => ['characters', 'scenes', 'props', 'costumes', 'ages'].some((f) => (sb[f] || []).length))) out += '；绑定字段已忽略，因为本项目绑定方式为外部（ag）：这次按名字给的人物 / 场景 / 道具 / 服装绑定都没写入。要 IC 写绑定，把项目的资产绑定方式改成 ic';
  // 缺场景/服装/道具（或人物）时给出与「未找到同名资产」同口径的提示：不拒绝整批，已写入保留。
  // 条件：该字段未传或为空数组，且项目库里已经有对应分类资产。纯空镜也可能误报道具，文案写明可补绑。
  const bindWarnings = collectMissingBindingWarnings({ shots: shotInputs, chapterTitles, idxs, assets });
  if (bindWarnings.length) out += '；' + bindWarnings.join('；');
  const failed = [...(outfitRes.notes || []), ...(ageRes.notes || [])].filter((n) => /失败/.test(n));
  if (failed.length) out += '；' + failed.join('；');
  // 把 shot_id 一并返回：只做分镜时，list_shots / get_project / list_assets 结果可能被外部 Agent
  // 转存成文件（本轮又禁止读文件），模型拿不到 id 就写不进 video_prompt。touched 本来就算过，只是没回传。
  if (leadInSet.length) out += '；自动补了衔接状态 ' + leadInSet.length + ' 镜（同一场相邻→衔接首帧，换场、插入镜→无需衔接；不对用 set_link_states 改）';
  if (cutErrs.length) out += '；衔接状态没写进去：' + cutErrs.join('；');
  if (cutWarn.length) out += '；衔接检查：' + cutWarn.join('；');
  // S-025【必见】落镜、R-009 心声占比（只报不拦）
  try {
    for (const ch of chapters) {
      const c = Chapters.list(ctx.projectId).find((x) => x.title === ch);
      const chShots = Shots.list(ctx.projectId).filter((s) => s.chapter === ch);
      const notes = [...storyboardScriptNotes(c && c.script, chShots), ...storyboardNotInScript(c && c.script, chShots, liveAssets(ctx.projectId)), ...storyboardContinuityNotes(c && c.script, chShots, liveAssets(ctx.projectId)), ...storyboardSeatNotes(loadBlocking(ctx.projectId, ch), chShots), ...chShots.flatMap((s) => uiInsertProblems(s, liveAssets(ctx.projectId)).map((x) => '镜' + s.idx + ' ' + x))];
      // 剧本【必见】分镜里没原文：认准的补到那一刻，认不准的报出来（总导 12-12 21-8、21-23）
      try { notes.push(...applyMustSeeFills(ctx.projectId, ch, c && c.script)); } catch (e) { notes.push('必见补原文失败：' + (e.message || e)); }
      // 屏幕字没绑 UI 母版：报出来，缺的母版进缺图单（总导 12-04 批：交站位出；已有的只提示改绑）
      const uiGaps = uiMasterGaps(chShots, liveAssets(ctx.projectId));
      if (uiGaps.length) {
        notes.push(...uiMasterNotes(uiGaps));
        const have = new Set((getGapList(ctx.projectId).items || []).filter((x) => x.status !== 'void').map((x) => x.key || gapKey(x)));
        const items = uiGaps.flatMap((g) => g.wants.filter((w) => !w.existing).map((w) => ({ kind: 'prop', name: w.full || (w.name + '·UI 母版'), requirement: 'UI 母版（' + ch + ' 镜' + g.idx + '）：横版 16:9，手机特写（手握或放在桌上），手机竖放、高度占满画面，背景真实场景、不模糊垫底；屏幕上' + (w.text ? '面板文字逐字照写：' + w.text : '内容照本镜分镜') + (g.must.length ? '；必见：' + g.must.join('；') : ''), reason: ch + ' 镜' + g.idx + (g.mismatch ? ' 绑的母版「' + g.mismatch.name + '」' + g.mismatch.why : ' 分镜写了母版但项目里没有') }))).filter((x) => !have.has(gapKey(x)));
        if (items.length) mergeGapList(ctx.projectId, { items }, { job_id: ctx.jobId || '' });
      }
      // 场景替身（总导 12-05）：场头地点在绑定场景里找不到 → 报出来，出片预检会拦
      { const la = liveAssets(ctx.projectId); for (const sh of chShots) { const miss = sceneStandIns(sh, la); if (miss.length) notes.push('第' + sh.idx + '镜' + sceneStandInText(sh, miss, la)); } }
      if (notes.length) out += '；' + ch + '：' + notes.join('；');
    }
  } catch (e) { logger.warn('分镜存盘提示没算出来：' + e.message); }
  if (touched.length) out += '；shot_id：' + touched.map((t) => '第' + t.idx + '镜=' + t.id).join('，');
  return out;
}

// 重写分镜的残留旧镜判定（第19章事故，2026-11-17：旧分镜 32 镜，新分镜按 idx 1–26 upsert，
// 27–32 原样留在库里，被批量生成重新渲染并合进成片，结尾重复约 52 秒）。根因：set_storyboard 是
// 按 idx 的 upsert，从不删旧镜；clear 在本章已有成品时又被拒绝——于是「整章重写成更少的镜」必然留尾巴。
// 规则（每个写入章节各自判）：
//   replace_chapter=true  → 本章所有没被本次写到的旧镜都作废（整章以本次为准）；
//   replace_chapter=false → 一律不作废，只在结果里列出没覆盖到的旧镜；
//   省略                  → 只有本次写入的镜号恰好是 1..N 连续时，才作废 idx > N、并且在本任务开始前
//                           就已存在（updated_at < 任务 startedAt）的旧镜；本任务里刚写过 / 刚生成过的镜、
//                           不在任务里调用（没有 jobId）时都只列出、不动。
// 正在生成 / 排队的旧镜一律不动；replace_chapter=true 时遇到它们直接拒绝整批。
function planStaleShotRetire(ctx, args, existing, chapterTitles, idxs) {
  const mode = args.replace_chapter === true ? 'all' : (args.replace_chapter === false ? 'none' : 'auto');
  const job = ctx.jobId ? Jobs.get(ctx.jobId) : null;
  const jobStart = job && Number(job.startedAt) ? Number(job.startedAt) : 0;
  const written = new Map();
  chapterTitles.forEach((ch, i) => { if (!written.has(ch)) written.set(ch, new Set()); written.get(ch).add(idxs[i]); });
  const toRetire = []; const kept = []; const newCount = {};
  for (const [ch, set] of written) {
    newCount[ch] = set.size;
    const leftovers = existing.filter((s) => s.chapter === ch && !set.has(s.idx));
    if (!leftovers.length) continue;
    const n = set.size;
    const contiguous = n > 0 && Math.min(...set) === 1 && Math.max(...set) === n;
    for (const s of leftovers) {
      const busy = s.status === 'generating' || s.status === 'queued';
      let why = '';
      if (mode === 'none') why = 'replace_chapter=false';
      else if (busy) why = '正在生成';
      else if (mode === 'auto') {
        if (!contiguous) why = '本次写入的镜号不是从 1 连续的整章';
        else if (!jobStart) why = '不在任务中调用，判断不了是不是旧镜';
        else if (!(Number(s.updated_at) < jobStart)) why = '本任务里刚写过或刚生成过';
      }
      if (why) kept.push({ shot: s, why }); else toRetire.push(s);
    }
  }
  if (mode === 'all') {
    const busy = kept.filter((k) => k.why === '正在生成');
    if (busy.length) throw new Error('replace_chapter：本章还有正在生成的旧镜（' + busy.map((k) => '第' + k.shot.idx + '镜').join('、') + '），请等生成结束再整章重写');
  }
  return { toRetire, kept, newCount };
}

// 换装/年龄兜底（原先在 set_storyboard 内联执行，见上面的 renderDisabled 分支）：它要图生图出图，
// 所以只能在有 ComfyUI 的阶段调用 —— 即「资产图」阶段（stages.js RENDER_STAGE_TOOLS.image）。
// chapters 传章节标题数组；返回两个子结果（generated/bound/notes/deferred）与可展示的汇总文本。
export async function resolveShotProvisions(ctx, chapters) {
  const outfit = await autoResolveOutfits(ctx, chapters);
  const age = await autoResolveAges(ctx, chapters);
  const lines = [];
  if (outfit.generated) lines.push('自动换装：生成服装资产 ' + outfit.generated + ' 套、绑定 ' + outfit.bound + ' 镜');
  if (age.generated) lines.push('自动年龄变体：生成 ' + age.generated + ' 个、绑定 ' + age.bound + ' 镜');
  const failed = [...(outfit.notes || []), ...(age.notes || [])].filter((n) => /失败/.test(n));
  if (failed.length) lines.push(failed.join('；'));
  return { outfit, age, text: lines.join('；') };
}

async function hListShots(ctx) {
  const target = targetChapterTitle(ctx);
  const shots = target
    ? Shots.list(ctx.projectId).filter((s) => s.chapter === target)
    : Shots.list(ctx.projectId);
  return JSON.stringify(shots.map((s) => ({ id: s.id, idx: s.idx, chapter: s.chapter || '', scene_name: s.scene_name, status: s.status, has_prompt: !!(s.video_prompt && String(s.video_prompt).trim()), has_video: !!s.video_path, error: s.error, duration: s.duration })));
}

async function hUpdateShot(ctx, args) {
  // 归属校验：与其他写工具同口径（generate_shot_video / update_asset 都先比对 project_id）。
  // 不校验的话，传入别的项目的 shot_id 会改掉那个项目的分镜，而变更日志记在本项目名下 ——
  // 回滚时两边都对不上。顺带把分镜读一次复用，不重复查库。
  const shot = Shots.get(args.shot_id);
  if (!shot || shot.project_id !== ctx.projectId) throw new Error('分镜不存在');
  const patch = {};
  for (const k of ['sub_shots', 'dialogue', 'narration', 'camera', 'visual', 'duration', 'video_prompt', 'mode']) if (args[k] != null) patch[k] = args[k];
  if (isUiInsert({ ...shot, ...patch })) {
    if (patch.video_prompt != null && String(patch.video_prompt).trim()) throw new Error('第' + shot.idx + '镜是屏幕字插入镜（ui_insert），本机合成出片，不写视频提示词');
    const nextDlg = patch.dialogue !== undefined ? patch.dialogue : shot.dialogue;
    const nextNar = patch.narration !== undefined ? patch.narration : shot.narration;
    if (((patch.dialogue !== undefined || patch.mode === 'ui_insert') && String(nextDlg || '').trim())
      || ((patch.narration !== undefined || patch.mode === 'ui_insert') && String(nextNar || '').trim())) {
      throw new Error('第' + shot.idx + '镜是屏幕字插入镜（ui_insert），无配音轨，不能挂 dialogue/narration；请把台词/旁白移入相邻人物镜');
    }
  }
  // 视频生成模式枚举校验：非空且不在 VIDEO_MODES 内即拒绝（空串 = auto，走确定性推断兜底）
  if (args.mode != null && String(args.mode) && !VIDEO_MODES.includes(String(args.mode))) {
    throw new Error('mode 只能是 ' + VIDEO_MODES.join('/') + '（当前：' + args.mode + '）');
  }
  // 时长归一化后再落库：原先只用「裁剪后的值」做台词/时长校验，却把原值写进 DB ——
  // 校验与落库不是同一个数（-5、0、'8秒' 都能入库）。负时长会被原样传给 H3（seconds=-5），
  // 也会把本章总时长算成负数（背景音乐时长按总时长算），而字符串时长在 REAL 列里退化。
  if (args.duration != null) {
    const d = Number(args.duration);
    if (!Number.isFinite(d)) throw new Error('duration 必须是数字（秒）：' + args.duration);
    patch.duration = Math.min(SHOT_DURATION_MAX, Math.max(SHOT_DURATION_MIN, Math.trunc(d)));
  }
  // 若本次修改了台词或时长，同样做「台词字数 ≤ 时长×5」校验
  if (args.dialogue != null || args.duration != null) {
    // 时长缺省值与 db 层 / 外部写入 API 同一份（SHOT_DURATION_DEFAULT）：原先这里写死 8，
    // 与 SHOT_DURATION_DEFAULT=5 漂移 —— 历史行 duration 为空时，两条写入路径按不同的上限判台词。
    const dur = patch.duration != null ? patch.duration : (Number(shot.duration) > 0 ? Number(shot.duration) : SHOT_DURATION_DEFAULT);
    const chars = spokenDialogueChars(patch.dialogue != null ? patch.dialogue : (shot.dialogue || ''));
    if (chars && chars / dur > SHOT_DIALOGUE_MAX_RATE) {
      throw new Error('台词与时长不匹配：每秒最多 5.5 字，当前 ' + chars + ' 字 / ' + dur + ' 秒（上限 ' + Math.floor(dur * SHOT_DIALOGUE_MAX_RATE) + ' 字）超速，会被压缩成听不清的模糊声。请缩短台词或延长时长。');
    }
  }
  // 改了时间轴：分时段机位必须写朝向（与 set_storyboard 同口径，总导 12-15）
  const dirSm = args.sub_shots != null ? (shot.scene_ids || []).map((id) => sceneMasterForAsset(ctx.projectId, id)).find(Boolean) : null;
  if (dirSm) {
    const ci = camCellIssues(patch.sub_shots); const bad = ci.noDir.length || ci.noCam.length;
    const h = bad ? layoutHint(getSceneMaster(ctx.projectId, dirSm.scene_id)) : '';
    if (bad) throw new Error('第' + shot.idx + '镜分时段机位' + camIssueText(ci) + '：机位格写景别、机位位置、朝哪个方位，如「近景，江澈工位前方，朝南对着江澈」，车里写朝车头 / 车尾；黑场、Q版、屏幕插入特写和「同一机位」接上一段的不用写。' + (h ? '本地点方位：' + h : ''));
  }
  // 改了时间轴或时长：子分镜时间轴必须落在时长内（与 set_storyboard 同口径）
  if (args.sub_shots != null || args.duration != null) {
    const dur = patch.duration != null ? patch.duration : (Number(shot.duration) > 0 ? Number(shot.duration) : SHOT_DURATION_DEFAULT);
    const err = validateSubShots(dur, patch.sub_shots != null ? patch.sub_shots : shot.sub_shots);
    if (err) throw new Error(err + '：sub_shots 每段的起止秒数都要落在 0 到 duration 之内，请重排时间段或调整时长');
  }
  // 若本次修改了台词，校验说话人数 ≤ MAX_SPEAKERS_PER_SHOT（多人对话需拆镜）
  if (args.dialogue != null) {
    const speakers = dialogueSpeakerNames(patch.dialogue);
    if (speakers.length > MAX_SPEAKERS_PER_SHOT) {
      throw new Error('分镜对话人数过多：每个分镜最多 ' + MAX_SPEAKERS_PER_SHOT + ' 个说话人，请拆成多个分镜。当前说话人：' + speakers.join('、'));
    }
  }
  // 续轮12快 b：只拆分镜/剧本的文本任务里不许写提示词（EP6 Agent 用 update_shot 补写过）。
  if (ctx.renderDisabled && stageGuardsOn(ctx) && patch.video_prompt !== undefined && String(patch.video_prompt || '').trim()) {
    throw new Error('update_shot 被拒：分镜阶段不写 video_prompt，提示词由收尾的「提示词撰写」按 h3-prompt-writing 逐镜写（读规则 + ranges_ack）');
  }
  // T2 第3批（台词硬拦，草案）：本次改了 video_prompt 时，按「改后的 dialogue + 改后的提示词」查。
  if (patch.video_prompt !== undefined && String(patch.video_prompt || '').trim()) {
    assertDialogueInD({ ...shot, ...patch }, patch.video_prompt, 'update_shot ');
  }
  Shots.update(args.shot_id, patch);
  return '已更新分镜';
}

function shotImageAbsPaths(ctx, shot) {
  const assets = Assets.list(ctx.projectId);
  const byId = (id) => assets.find((x) => x.id === id);
  const ids = [...(shot.character_ids || []), ...(shot.scene_ids || []), ...(shot.prop_ids || []), ...(shot.costume_ids || [])];
  return ids.map(byId).filter(Boolean).map((a) => resolveProjectPath(ctx.projectId, a.image_path)).filter(Boolean);
}

const REF_PLACEHOLDER_RE = /__MINIMAX_H3_REF_\d+__/g;

// 基于用户反馈重写视频提示词。要求 LLM 输出「完整重写结果」，并做三项校验：
//   非空、未被截断（finish_reason !== 'length'）、保留原提示词里的全部 __MINIMAX_H3_REF_N__ 占位符。
// 任一不满足：用更严格的指令重试一次；仍不满足则抛错——绝不把半截/丢参考的结果覆盖进资产。
// （实测踩坑：长提示词被模型摘缩成一句，REF_2/REF_3 全丢，视频随后「对不上」。）
async function rewritePromptWithFeedback(ctx, basePrompt, feedback, imageAbsPaths) {
  // 本批禁用 LLM（渲染 job / 渲染阶段）：不允许在渲染过程中拉起 LLM 抢显存。
  // 反馈改写是「可选 LLM 步骤」，此时要求走纯 LLM 批次改写后再渲染。
  if (ctx.llmDisabled) {
    throw new Error('本批已禁用 LLM（渲染批次）：不能调用 LLM 改写提示词。请先用「仅 LLM 改写」批次改写，再渲染；或去掉反馈直接渲染。');
  }
  const buildMsgs = (strict) => {
    // 改写语言由设置项 llm.rewriteLanguage 决定（same=与原提示词一致 / zh / en）
    const lang = { same: '保持与原提示词相同的语言', zh: '用中文输出', en: '用英文输出' }[ctx.cfg.llm?.rewriteLanguage] || '保持与原提示词相同的语言';
    const sys = '你是视频提示词改写助手。基于原提示词与用户反馈，输出改写后的完整提示词（' + lang + '，保留 __MINIMAX_H3_REF_N__ 占位符与参考标签不变）。只输出提示词文本。'
      + '本项目镜内不生成配乐：原提示词里的配乐句（Background music: …、non_diegetic_music 的内容）改写时一律删掉，或写成 Background music: none. / non_diegetic_music: N/A；其他声音照留。'
      + (strict ? '必须完整保留原提示词的全部信息（镜头、画面、时间轴、声音（背景音乐除外）、结尾约束）与所有 __MINIMAX_H3_REF_N__ 占位符，不得缩写、不得只写开头。' : '')
      + '\n\n' + buildExpressionSwitchBlock(ctx.project);
    const msgs = [{ role: 'system', content: sys }];
    if (visionEnabled(ctx)) {
      const dataUrls = imagesFromPaths(imageAbsPaths, 9).map((i) => 'data:' + i.mimeType + ';base64,' + i.data);
      msgs.push(buildVisionUserMessage('原提示词：\n' + basePrompt + '\n\n反馈：' + feedback + '\n\n（附该分镜参考图，供改写参考）', dataUrls));
    } else {
      msgs.push({ role: 'user', content: '原提示词：\n' + basePrompt + '\n\n反馈：' + feedback });
    }
    return msgs;
  };
  const want = new Set(String(basePrompt).match(REF_PLACEHOLDER_RE) || []);
  // 改写最大输出 token 由设置项决定（默认 4000）：思考型模型的 reasoning 与正文共用该预算，
  // 预算不足时正文刚开头就被截断（改写只剩一两句、丢参考占位符）→ 视频画面对不上。
  const maxTokens = Math.max(256, Number(ctx.cfg.llm?.rewriteMaxTokens) || 4000);
  let reason = '未知原因';
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await brainChat(ctx.cfg, buildMsgs(attempt > 0), { temperature: attempt > 0 ? 0.4 : 0.6, maxTokens });
    const out = String(r.content || '').trim();
    if (!out) { reason = 'LLM 返回为空'; continue; }
    if (r.finishReason === 'length') { reason = 'LLM 输出被截断（达到长度上限）'; continue; }
    const got = new Set(out.match(REF_PLACEHOLDER_RE) || []);
    const missing = [...want].filter((x) => !got.has(x));
    if (missing.length) { reason = 'LLM 改写丢失参考占位符 ' + missing.join('、'); continue; }
    return out;
  }
  throw new Error('LLM 改写提示词不可用（' + reason + '），已保留原提示词。请重试。');
}

// 视频任务的显存释放计数已上移到 workflow-runner.maybeFreeComfy（runWorkflow 统一出口），
// 覆盖全部 ComfyUI 生成（文生图/图生图/换装/音色/视频），不再局限视频。

// 准备单个分镜的渲染参数：组装参考素材 + 计算提示词/工作流/分辨率等，不写状态、不提交渲染。
// render=false（仅 LLM 改写）时直接落库并返回 { done }；否则返回渲染所需的 prepared 对象。
export function shotHasImageBindings(shot) {
  if (!shot) return false;
  if (shot.reference_image_path) return true;
  const ids = [
    ...(Array.isArray(shot.character_ids) ? shot.character_ids : []),
    ...(Array.isArray(shot.scene_ids) ? shot.scene_ids : []),
    ...(Array.isArray(shot.prop_ids) ? shot.prop_ids : []),
    ...(Array.isArray(shot.costume_ids) ? shot.costume_ids : []),
    ...(Array.isArray(shot.age_ids) ? shot.age_ids : []),
  ];
  return ids.some(Boolean);
}

// 画外台词（心声/电话声等）：2026-11-22 起全部由 H3 直出，这里只用说明文字与画外音声源清单（集成 20261125：导入取两边并集，dev 侧 voiceSampleFor 仍在用）
import { offscreenPromptNote, onscreenDialogue, offscreenLines, offscreenLinesInPrompt, offscreenCheckMode, buildVoiceSourceManifest, writeVoiceSourceManifest, voiceSampleFor } from '../core/offscreen-lines.js';

/** 提示词任务按场落库用（plan_scene）：把一场的时刻装段写库，镜号从 idxBase+1 起，不作废别的镜。返回 set_storyboard 的结果文字。 */
export async function writeSceneSegments(ctx, { chapter, segment, idxBase }) {
  return hSetStoryboard(ctx, { chapter, segments: [segment] }, { idxBase });
}

export async function prepareShotForRender(ctx, shotId, { feedback, render = true } = {}) {
  let shot = Shots.get(shotId);
  if (!shot || shot.project_id !== ctx.projectId) throw new Error('分镜不存在');
  // 作废镜（重写分镜后的残留旧镜）不再渲染：批量生成本来就取不到它，这里挡住单镜直跑 / 重新生成。
  if (shot.status === 'obsolete') throw new Error('第' + shot.idx + '镜已作废（重写分镜后的残留旧镜），不再生成；确实要用请先恢复（DELETE /api/projects/:id/shots/:sid/retire）');
  // 改了就作废（需求定稿第四节 14）：站位、机位、绑定改过，提示词和首尾帧重出前不准出片
  if (render !== false && String(shot.plan_stale || '')) {
    let st = null; try { st = JSON.parse(shot.plan_stale); } catch { st = null; }
    if (st && st.at) throw Object.assign(new Error('第' + shot.idx + '镜的' + (st.what || []).join('、') + '改过，提示词和首尾帧要按新的重出（重写提示词后才能出片）'), { code: 'PLAN_STALE' });
  }
  // 提示词比分镜旧（12-14 29-33：重写画面时台词 6 句改 2 句，提示词没重写，出片照旧提示词多念 3 句）：画面、台词、时间轴、时长改在提示词写入之后，不出片
  if (render !== false && !(ctx && ctx.allowStalePrompt)) {
    let sf = []; try { sf = stalePromptFields(shot); } catch { sf = []; }
    if (sf.length) { const FN = { visual: '画面', dialogue: '台词', sub_shots: '时间轴', duration: '时长' }; throw Object.assign(new Error('第' + shot.idx + '镜的' + sf.map((x) => FN[x.field] || x.field).join('、') + '改在提示词写入之后，提示词过期，先按现行分镜重写提示词再出片'), { code: 'PROMPT_STALE', fields: sf.map((x) => x.field) }); }
  }
  if (render !== false) {
    let kr = null; try { kr = shot.keyframe_review ? JSON.parse(shot.keyframe_review) : null; } catch { kr = null; }
    if (kr && kr.stale && (shot.first_frame_source || shot.last_frame_source) && !['prev_shot', 'upload'].includes(shot.first_frame_source)) throw Object.assign(new Error('第' + shot.idx + '镜的首尾帧是按旧' + (kr.stale_why || '机位') + '出的，要重出首尾帧'), { code: 'PLAN_STALE' });
  }
  // 剧情里穿戴变化（提示词写明口罩已摘下、外套已脱）而绑的服装还带着：换绑到对应服装状态；没有就进缺图单建槽，本镜停在缺图（总导 12-12，12-28 口罩画到腿上）
  if (render !== false && shot.mode !== 'ui_insert') {
    const ws = applyWearStates(ctx.projectId, shot, { jobId: (ctx && ctx.jobId) || '' });
    if (ws.rebound.length) { shot = Shots.get(shotId); if (ctx.report) ctx.report({ phase: '服装状态', detail: '第' + shot.idx + '镜换绑服装状态：' + ws.rebound.map((r) => r.from + ' → ' + r.to).join('；') }); }
    if (ws.missing.length) {
      const why = '缺图：服装状态「' + ws.missing.join('」「') + '」还没出图（提示词写明此刻已摘下，原服装参考图还带着，已进缺图单）';
      const keep = shot.status === 'done' && shot.video_path;
      Shots.update(shot.id, { status: keep ? 'done' : 'pending', error: why });
      throw Object.assign(new Error('第' + shot.idx + '镜' + why), { code: 'WEAR_STATE_MISSING' });
    }
  }
  // 状态图按阶段换绑（J-015 第 6 条，总导 12-13）：画面写苗头却绑满身那张 → 换绑「（苗头阶段）」图；没有就进缺图单建槽，本镜停在缺图
  if (render !== false && shot.mode !== 'ui_insert') {
    const ss = applyStageStates(ctx.projectId, shot, { jobId: (ctx && ctx.jobId) || '' });
    if (ss.rebound.length) { shot = Shots.get(shotId); if (ctx.report) ctx.report({ phase: '状态阶段', detail: '第' + shot.idx + '镜按阶段换绑：' + ss.rebound.map((r) => r.from + ' → ' + r.to).join('；') }); }
    if (ss.missing.length) {
      const why = '缺图：阶段状态图「' + ss.missing.join('」「') + '」还没出图（画面写的阶段和绑的状态图不一样，已进缺图单）';
      const keep = shot.status === 'done' && shot.video_path;
      Shots.update(shot.id, { status: keep ? 'done' : 'pending', error: why });
      throw Object.assign(new Error('第' + shot.idx + '镜' + why), { code: 'STATE_STAGE_MISSING' });
    }
  }
  const assets = Assets.list(ctx.projectId);
  // 出片口缺绑检查（只读、不补绑）：真出片时逐镜上报缺项；系统设置开了「缺绑拦截」才对 A（缺场景）、B（真漏绑）拦这一镜。
  if (render !== false) {
    const bc = checkShotBindings(shot, { assets });
    if (bc.issues.length) {
      const line = bindingSummary(shot, bc.issues);
      logger.warn('binding-check: ' + line, { shot: shot.id });
      if (ctx.report) ctx.report({ phase: '缺绑检查', detail: line });
      const block = !!((ctx.cfg && ctx.cfg.generation) || {}).bindingCheckBlock;
      if (block && bc.blocking) throw Object.assign(new Error('缺绑拦截（A 缺场景 / B 真漏绑，请 Agent 用 PATCH /shots/:sid 补绑后再出片）：' + line), { code: 'BINDING_MISSING', issues: bc.issues });
    }
  }
  // 文生视频（mode='text'）不连接任何媒体节点：跳过参考素材组装（assembleShotReferences 会因
  // 「至少 1 张参考图」抛错），references 留空、不绑定 media_*。
  // 首尾帧（mode='first_last'）：使用用户在「插入自定义分镜」时上传的首帧+尾帧两张图 + 视频提示词跑 FL2VA。
  // 非文生/首尾帧路径：render=false（仅 LLM 改写提示词）走纯文本，upload=false 不上传参考文件，
  // 但仍解析参考标签供 fallbackVideoPrompt 生成 __MINIMAX_H3_REF_N__ 占位符。
  // 空 mode 不再按参考图数量推断为首尾帧/图生；只有显式 mode，或用户同时上传了首帧+尾帧，才走对应分支。
  // 空 mode 且没有任何图像绑定 → 视为文生（text），跳过 assembleShotReferences，避免「至少 1 张参考图」把 0 媒体拦住。
  const resolvedMode = resolveShotVideoMode(shot);
  const isText = resolvedMode === 'text' || (!resolvedMode && !shotHasImageBindings(shot));
  const isFirstLast = resolvedMode === 'first_last';
  const isImage = resolvedMode === 'image';
  // T2 第3批 v3（总导第3条）：台词门挪到任何参考素材上传之前——被拦的镜不留上传副作用。
  // 门只看 <d> 正文与 dialogue，跟上传后的文件名无关，所以这里先用「不上传」拿到的参考标签拼出最终提示词来查：
  //   有现成 video_prompt → 直接查（跟后面的兜底查的是同一稿，结果必然一样）；
  //   没有 → 拼兜底稿：标签与后面一致（首尾帧=首帧/尾帧、图生=参考图，仅真渲染时有；组装走 upload:false 只解析标签；文生=无）；
  //   有反馈 → 在这里改写（rewritePromptWithFeedback 只用本地图片路径，不依赖上传），改写稿后面直接复用，不调第二次 LLM。
  // 说话人硬拦（sc.blockMessage）、上传失败、子镜头时间轴错仍在原处、仍按原样整章停——本草案不改（见方案_v3 第3节）。
  let preGatedPrompt = shot.video_prompt || '';
  if (!preGatedPrompt) {
    const realRender = render !== false;
    const noDesc = { characterName: '', characterDesc: '', sceneDesc: '' };
    let dry;
    if (isText) dry = { references: [], ...noDesc };
    else if (isFirstLast) dry = { references: realRender ? [{ type: 'image', filename: '', label: '首帧' }, { type: 'image', filename: '', label: '尾帧' }] : [], ...noDesc };
    else if (isImage && shot.reference_image_path) dry = { references: realRender ? [{ type: 'image', filename: '', label: '参考图' }] : [], ...noDesc };
    else dry = await assembleShotReferences({ cfg: ctx.cfg, project: ctx.project, shot, assets, upload: false });
    preGatedPrompt = fallbackVideoPrompt({ references: dry.references, style: ctx.project.style, characterDesc: dry.characterDesc, sceneDesc: dry.sceneDesc, subShots: shot.sub_shots, camera: shot.camera, visual: shot.visual, dialogue: shot.dialogue, characterName: dry.characterName });
  }
  if (feedback) preGatedPrompt = await rewritePromptWithFeedback(ctx, preGatedPrompt, feedback, shotImageAbsPaths(ctx, shot));
  assertDialogueInD(shot, preGatedPrompt, '出片（上传前）');   // 被拦即抛 DIALOGUE_GATE：此刻还没有发生任何上传
  let references, characterName, characterDesc, sceneDesc, unmatchedSpeakers;
  if (isText) {
    ({ references, characterName, characterDesc, sceneDesc, unmatchedSpeakers } = { references: [], characterName: '', characterDesc: '', sceneDesc: '', unmatchedSpeakers: [] });
  } else if (isFirstLast) {
    ({ references, characterName, characterDesc, sceneDesc, unmatchedSpeakers } = { references: [], characterName: '', characterDesc: '', sceneDesc: '', unmatchedSpeakers: [] });
    if (render !== false) {
      const firstRel = shot.first_frame_path;
      const lastRel = shot.last_frame_path;
      if (!firstRel || !lastRel) throw new Error('首尾帧模式需要先上传首帧和尾帧两张图片（在「插入自定义分镜」时上传）');
      const firstName = await uploadTaskInput(ctx.cfg, resolveProjectPath(ctx.projectId, firstRel), 'ic_' + ctx.projectId.slice(0, 8) + '_frame_first_' + uid().slice(0, 8) + '.png');
      const lastName = await uploadTaskInput(ctx.cfg, resolveProjectPath(ctx.projectId, lastRel), 'ic_' + ctx.projectId.slice(0, 8) + '_frame_last_' + uid().slice(0, 8) + '.png');
      references = [
        { type: 'image', filename: firstName, label: '首帧' },
        { type: 'image', filename: lastName, label: '尾帧' },
      ];
    }
  } else if (isImage && shot.reference_image_path) {
    // 图生视频：使用用户在「插入自定义分镜」时上传的 1 张参考图
    ({ references, characterName, characterDesc, sceneDesc, unmatchedSpeakers } = { references: [], characterName: '', characterDesc: '', sceneDesc: '', unmatchedSpeakers: [] });
    if (render !== false) {
      const rel = shot.reference_image_path;
      const abs = resolveProjectPath(ctx.projectId, rel);
      if (!abs || !fs.existsSync(abs)) throw new Error('图生视频参考图不存在，请重新上传（在「插入自定义分镜」时上传）');
      const name = await uploadTaskInput(ctx.cfg, abs, 'ic_' + ctx.projectId.slice(0, 8) + '_img_' + uid().slice(0, 8) + '.png');
      references = [{ type: 'image', filename: name, label: '参考图' }];
    }
  } else {
    ({ references, characterName, characterDesc, sceneDesc, unmatchedSpeakers } = await assembleShotReferences({ cfg: ctx.cfg, project: ctx.project, shot, assets, upload: render !== false }));
  }
  // 对白说话人没匹配到本镜角色（如「李雷，韩梅梅：台词」这类一行多说话人标签）→ 音色被静默跳过，
  // 用户只会看到「这一镜没声音」。上报一条可读提示到运行日志，别让它无声无息。
  if (unmatchedSpeakers && unmatchedSpeakers.length) {
    ctx.report({ phase: '参考素材', detail: '对白说话人未匹配到本镜角色，音色不会被引用：' + unmatchedSpeakers.join('、') + '（每行台词只写一个说话人，多个说话人拆成多行/多镜）' });
  }
  // 出片前说话人/音色闸门（2026-11-18）：说话人与绑定角色名不完全一致 → 默认只告警；显式配置 generation.speakerCheck=block 才拦截；
  // 开口角色挂占位/缺失音色 → 告警不拦。只在真正渲染时生效（render=false 的仅改写提示词不受影响）。
  // 只对走「人物/场景参考组装」的分镜生效（文生、首尾帧、图生上传图不绑定角色音色）。
  const usedRefAssembly = !isText && !isFirstLast && !(isImage && shot.reference_image_path);
  if (render !== false && usedRefAssembly) {
    const boundChars = [...new Set(shot.character_ids || [])].map((id) => assets.find((a) => a.id === id)).filter(Boolean);
    const md5Of = (rel) => { try { const abs = resolveProjectPath(ctx.projectId, rel); return abs && fs.existsSync(abs) ? createHash('md5').update(fs.readFileSync(abs)).digest('hex') : null; } catch { return null; } };
    const sc = checkShotSpeakers({ shot, chars: boundChars, assets, cfg: ctx.cfg, md5Of });
    if (sc.warnMessage) { logger.warn(sc.warnMessage, { shot: shot.id }); ctx.report({ phase: '参考素材', detail: sc.warnMessage }); }
    if (sc.blockMessage) throw new Error(sc.blockMessage);
    if (sc.unmatched.length && sc.mode === 'warn') ctx.report({ phase: '参考素材', detail: '（仅告警）对白说话人与绑定角色不一致：' + sc.unmatched.join('、') });
  }
  const timeErr = validateSubShots(shot.duration, shot.sub_shots);
  if (timeErr) throw Object.assign(new Error(timeErr), { code: 'SUBSHOT_TIME_INVALID' });
  const base = shot.video_prompt || fallbackVideoPrompt({ references, style: ctx.project.style, characterDesc, sceneDesc, subShots: shot.sub_shots, camera: shot.camera, visual: shot.visual, dialogue: shot.dialogue, characterName });
  // v3：有反馈时直接用上传前已改写、已过门的那一稿（不再调第二次 LLM）；无反馈时 base 与上传前所查为同一稿。
  const prompt = feedback ? preGatedPrompt : base;
  // T2 第3批（TR-V15/TR-E05 台词硬拦，草案 v3）：出片前最后一道兜底，必须保留（正常不会在这里才拦——上传前已查过同一稿）。单镜重出（generateShotVideoUnlocked）
  // 和整章出片（generate_chapter_videos）都经这里；改写模式（render=false）也查，改写坏了不落库。
  // 拦下时抛 code=DIALOGUE_GATE 的错：单镜出片 → 这一镜不提交；整章出片 → 调用方只跳过这一镜，其余照出（见 generateChapterVideosUnlocked）。
  const dgr = assertDialogueInD(shot, prompt, '出片 ');
  if (dgr.warnings.length) ctx.report({ phase: '分镜提示词', detail: '（仅告警）第' + shot.idx + '镜：' + dgr.warnings.map((w) => w.msg).join('；') });
  // render=false：只做 LLM 改写提示词，不提交 ComfyUI（改写结果落库，供用户复核后再渲染）
  if (render === false) {
    if (!feedback) throw new Error('仅 LLM 改写模式需要反馈文字');
    Shots.update(shot.id, { video_prompt: prompt, error: '' });
    ctx.report({ phase: '分镜提示词', detail: 'LLM 改写完成（未渲染）分镜 ' + shot.idx });
    return { done: JSON.stringify({ shot_id: shot.id, idx: shot.idx, video_prompt: prompt, rendered: false }) };
  }
  // 片内配乐闸门（2026-11-18）：non_diegetic_music 不是 N/A、H3 分段缺该段、或分镜绑了 music 资产 → 默认只告警；
  // 显式配置 generation.musicCheck=block 才拦截，=off 关闭。只在真正渲染时生效。
  const mc = checkShotMusic({ prompt, shot, assets, cfg: ctx.cfg });
  if (mc.blockMessage) throw new Error(mc.blockMessage);
  if (mc.warnMessage) { logger.warn(mc.warnMessage, { shot: shot.id }); ctx.report({ phase: '分镜提示词', detail: mc.warnMessage }); }
  // 实际写入节点 2.mode：显式指定且在值域内则直用；若用户同时上传了首帧+尾帧则 first_last；
  // 否则走 inferVideoMode（默认 reference，0 媒体为 text）。不再把场景参考图推断成尾帧。
  const mode = resolvedMode || inferVideoMode(references);
  // 图生/首尾帧（image）只接受图片，不接受音/视频：否则媒体槽绑定与 mode=image 语义矛盾
  if (mode === 'image' && references.some((r) => r.type === 'audio' || r.type === 'video')) {
    throw new Error('image 模式（图生/首尾帧）只接受 0~2 张图片，不能携带音频/视频参考');
  }
  // 尺寸以项目当前设置为权威（项目改了 9:16 后，旧分镜快照里的 16:9 不应再生效，否则同章会混入不同尺寸）。
  const reso = ctx.project.video_resolution || shot.resolution || '480P';
  const ratio = ctx.project.video_aspect_ratio || shot.aspect_ratio || '16:9';
  // 按分辨率选工作流：>768P 用二次采样超分（首遍 768P + mode.scale），≤768P 用普通 r2v
  const { spec, scale, resolution: wfResolution } = getR2vSpecForResolution(ctx.cfg, reso, mode, references.filter((r) => r.type === 'image').length);
  // 单个分镜生成 N 条候选视频（设置 → generation.videosPerShot，默认 1），用不同 seed 各渲染一条，
  // 用户随后在分镜审查页勾选一条优质候选用于导出成片。N 上限 10 防误配置爆炸。
  const shotsN = Math.max(1, Math.min(10, Math.floor(Number(ctx.cfg?.generation?.videosPerShot) || 1)));
  // 画外台词（心声/OS、电话那头、广播、系统音、旁白）现行口径（2026-11-22）：和入画台词一样写进 <d> 由 H3 直出，
  // 〔合并版 v2，Andy 11-23 16:04：系统声、旁白照现行手册后期配，不写 <d>；上一句对系统声、旁白不适用〕
  // 心声/电话声的说话人拿本人音色参考（refs.js dialogueVoiceSpeakers）。旧口径（2026-11-18）在这里对「<d> 里有画外台词原话」
  // 告警/拦截（generation.offscreenCheck），与现行口径冲突，已去掉，配了也不再生效。
  // 画外音声源清单照旧写（<项目>/画外音声源/manifest_<章>.json），只作登记/核对，不再意味着「台词不进本段」。
  if (offscreenLines(shot.dialogue).length) {
    try {
      const chShots = Shots.list(ctx.projectId).filter((s) => s.chapter === shot.chapter);
      const file = writeVoiceSourceManifest(path.join(projectDir(ctx.projectId), '画外音声源'), buildVoiceSourceManifest({ chapter: shot.chapter, shots: chShots, assets }));
      ctx.report({ phase: '画外台词', detail: '画外台词由 H3 直出（不走后期）；已登记画外音声源清单：' + path.basename(file) });
    } catch (e) {
      logger.warn('画外音声源清单写入失败：' + e.message);
    }
  }
  return { shot, prompt, mode, spec, reso, ratio, scale, wfResolution, shotsN, references, prevStatus: shot.status, prevVideo: shot.video_path };
}

// ic27 首尾帧衔接：在**真正开始渲染这一镜之前**解析首/尾帧并上传到 ComfyUI，写进 prepared.keyframes。
// 不放进 prepareShotForRender：批量出片会先把整章 prepare 完再逐镜渲染，「承接上一镜」必须等上一镜出完、
// 选中候选落定之后再抽帧，否则拿到的是上一镜的旧候选。
// 工作流不支持锚定（RunningHub / AMD GGUF）→ 抛错，本镜失败并写清原因，不静默丢首帧。
export async function attachShotKeyframes(ctx, prepared) {
  prepared.keyframes = [];
  prepared.leadIn = 0;
  // 出片前站位预检（总导 11-28 ⑤，不占 GPU）：机位对站位表、提示词左右朝向对机位；能修的修，修不了的报出来，不拦
  try {
    const pc = precheckShot(ctx.projectId, Shots.get(prepared.shot.id) || prepared.shot, prepared.prompt, prepared.references);
    if (pc.prompt && pc.prompt !== prepared.prompt) prepared.prompt = pc.prompt;
    recordPrecheck(ctx.projectId, prepared.shot, pc);   // 没问题也记一行（12-04 跟进2：查不出这次跑没跑）
    if (pc.fixed.length || pc.open.length) {
      const line = '第' + prepared.shot.idx + '镜站位预检：' + [...pc.fixed.map((x) => '已修 ' + x), ...pc.open.map((x) => '待处理 ' + x)].join('；');
      logger.warn(line, { shot: prepared.shot.id }); ctx.report({ phase: '站位预检', detail: line.slice(0, 600) });
    }
  } catch (e) { logger.warn('第' + prepared.shot.idx + '镜站位预检出错（不拦出片）：' + e.message); }
  // 同场连续镜承接（总导 11-28 ④）：同一场、不硬切、机位相近，先把上一镜尾帧挂成本镜首帧
  try {
    // 以前出片时自动钉上的上一镜尾帧：本镜以「直接切」开头就摘掉（只清引用，图片文件留着）；人工标的衔接不动
    const cur = Shots.get(prepared.shot.id) || prepared.shot;
    if (cur.first_frame_source === 'prev_shot' && autoCutIn(cur)) { clearFrame(ctx.projectId, cur.id, 'first'); ctx.report({ phase: '首尾帧', detail: '第' + cur.idx + '镜以「直接切」开头，不钉上一镜尾帧' }); }
    // 承接的上一镜尾帧主语本镜没绑：以切镜开头的上面已摘掉；连续镜多半是人还在场、漏绑（全库 18 镜都是这样），只提醒不改衔接
    {
      const now = Shots.get(prepared.shot.id) || cur;
      if (now.first_frame_source === 'prev_shot') {
        const pv = now.first_frame_from_shot_id ? Shots.get(now.first_frame_from_shot_id) : prevShotOf(now, Shots.list(ctx.projectId));
        const who = tailStrangers(now, pv, (id) => (Assets.get(id) || {}).name);
        if (who.length) { const line = '第' + now.idx + '镜开头承接第' + pv.idx + '镜尾帧，那一帧拍的是' + who.join('、') + '，本镜没绑：人还在场就补绑，不在场就该改硬切'; logger.warn(line, { shot: now.id }); ctx.report({ phase: '首尾帧', detail: line }); }
      }
    }
    const d = await autoChainFirstFrame(ctx, Shots.get(prepared.shot.id) || prepared.shot);
    if (d.on) ctx.report({ phase: '首尾帧', detail: '第' + prepared.shot.idx + '镜承接上一镜尾帧：' + d.why });
  } catch (e) { logger.warn('第' + prepared.shot.idx + '镜自动承接没接上：' + e.message); }
  const frames = await resolveShotKeyframes(ctx.projectId, prepared.shot.id, {
    mode: prepared.mode,
    report: (detail) => { logger.warn('第' + prepared.shot.idx + '镜 ' + detail); ctx.report({ phase: '首尾帧', detail: '第' + prepared.shot.idx + '镜 ' + detail }); },
  });
  await attachLeadInClip(ctx, prepared);
  if (!prepared.leadIn) {
    const before = String(prepared.prompt || ''), cut = stripLeadInLine(before);
    if (cut !== before) { prepared.prompt = cut; ctx.report({ phase: '承接上一镜', detail: '第' + prepared.shot.idx + '镜不接上一镜尾帧，已去掉提示词里承接上一镜的那一句：' + leadInLineOf(before).slice(0, 300) }); }
  }
  if (!frames.length) return prepared;
  if (!prepared.spec || !prepared.spec.keyframes) {
    throw new Error('第' + prepared.shot.idx + '镜设置了首/尾帧，但当前视频工作流（' + (prepared.spec && prepared.spec.id) + '）不支持首/尾帧锚定；请用本地 MiniMax H3 出片，或清空本镜首帧槽位');
  }
  for (const f of frames) {
    const name = await uploadTaskInput(ctx.cfg, f.abs, 'ic_' + ctx.projectId.slice(0, 8) + '_kf' + (f.frame_idx === -1 ? 'last' : 'first') + '_' + uid().slice(0, 8) + '.png');
    prepared.keyframes.push({ filename: name, frame_idx: f.frame_idx, label: f.label, rel: f.rel });
  }
  // 首尾帧控制（总导 11-28）：尾帧来自机位落位、审过挂上的，补一句「一条连续运镜、不切不叠化」——
  // 实测首尾机位差得远或没这句时，模型会在两张关键帧之间变形 / 叠化。
  const kr = keyframeReviewOf(Shots.get(prepared.shot.id) || prepared.shot);
  if (kr && kr.applied && frames.some((f) => f.frame_idx === -1) && prepared.prompt && !/no cut and no dissolve/i.test(prepared.prompt)) {
    prepared.prompt = String(prepared.prompt).trimEnd() + '\nThe whole shot is one continuous camera move from the opening frame to the final keyframe, with no cut and no dissolve.';
  }
  // 首帧是机位底图：补一句锁定（机位不动、家具和后排同事跟首帧一样）
  const lock = plateLockLine(ctx.projectId, Shots.get(prepared.shot.id) || prepared.shot);
  if (lock && prepared.prompt && !prepared.prompt.includes('Opening-frame lock:')) prepared.prompt = String(prepared.prompt).trimEnd() + '\n' + lock;
  ctx.report({ phase: '首尾帧', detail: '第' + prepared.shot.idx + '镜锚定 ' + prepared.keyframes.map((k) => k.label + '（' + k.rel + '）').join('、') });
  return prepared;
}

// 承接上一镜 22 帧（lib/core/lead-in.js）：同场景、时间连续的相邻镜默认接（分镜可设接 / 不接）。
// 上一镜当前选中候选的最后 22 帧 + 同段音频抽成片段，上传到 ComfyUI，锚在本镜 frame_idx=0；本镜按「22 帧 + 正文」出。
// 自动模式下接不上（上一镜还没片、工作流不支持、图生视频）就不接并报一句；手动设了「接」的接不上就报错。
async function attachLeadInClip(ctx, prepared) {
  const shot = Shots.get(prepared.shot.id) || prepared.shot;
  // 上一镜含跨集：本镜是本章第一镜时取上一章最后一个未作废镜；同一地点按地点匹配（_MV 与普通场景图算同一地点）
  const lc = leadInContext(ctx.projectId, shot);
  const prev = lc.prev;
  const dec = lc.decision;
  if (!dec.on) return;
  // 自动承接只看写分镜的人标的衔接类型（连续＋无缝），不再有 leadInAuto 全局开关（Andy 12-05）
  const say = (detail) => { logger.warn('第' + shot.idx + '镜 ' + detail); ctx.report({ phase: '承接上一镜', detail: '第' + shot.idx + '镜 ' + detail }); };
  const fail = (why) => { if (dec.mode === 'manual') throw new Error('第' + shot.idx + '镜设了承接上一镜 22 帧，但' + why); say('不承接上一镜：' + why); };
  if (prepared.mode === 'image' || prepared.mode === 'first_last') return fail('本镜是' + (prepared.mode === 'image' ? '图生视频' : '首尾帧') + '模式');
  if (!prepared.spec || !prepared.spec.keyframes || !prepared.spec.keyframes.audioVae) return fail('当前视频工作流（' + (prepared.spec && prepared.spec.id) + '）不支持片段 + 声音锚定');
  const sel = ShotVideos.selectedForShot(prev.id);
  const vrel = (sel && sel.video_path) || prev.video_path || '';
  const vabs = vrel ? resolveProjectPath(ctx.projectId, vrel) : '';
  const prevName = (lc.cross ? prev.chapter : '') + '第' + prev.idx + '镜';
  // 跨集衔接首帧（总导 12-06）：上一集最后一个子镜头先出，本集第一个才能接——没出就等，不硬出断链的片
  if ((!vabs || !fs.existsSync(vabs)) && lc.cross) throw Object.assign(new Error('第' + shot.idx + '镜衔接上一集，上一集最后一镜（' + prevName + '）还没出片，先出那一镜'), { code: 'LEAD_IN_WAIT' });
  if (!vabs || !fs.existsSync(vabs)) return fail('上一镜（' + prevName + '）还没有可用的视频');
  // Fix 3（12-27）：上一镜当前选中候选存在未关闭的严重场景/硬伤类 clip-qa 失败时，禁止盲目承接其尾帧防污染扩散
  const poll = prevShotHardQaIssues(ctx.projectId, prev, { selected: sel });
  if (poll && poll.polluted) { say(poll.reason); return; }
  const h = createHash('md5').update(((sel && sel.id) || '') + '|' + vrel).digest('hex').slice(0, 10);
  const rel = 'frames/shot' + shot.idx + '_' + String(shot.id).slice(0, 8) + '_leadin_from_shot' + prev.idx + '_' + h + '.mov';
  const abs = resolveProjectPath(ctx.projectId, rel);
  if (!abs) return fail('片段输出路径越界');
  if (!(fs.existsSync(abs) && fs.statSync(abs).size > 0)) await extractTailClip(vabs, abs);
  const name = await uploadTaskInput(ctx.cfg, abs, 'ic_' + ctx.projectId.slice(0, 8) + '_leadin_' + uid().slice(0, 8) + '.mov');
  prepared.keyframes.push({ clip: name, frame_idx: 0, label: '承接上一镜（' + prevName + '）末 ' + LEAD_IN_FRAMES + ' 帧 + 声音', rel });
  prepared.leadIn = LEAD_IN_FRAMES;
  prepared.leadInFrom = currentVideoKey(prev);
  ctx.report({ phase: '承接上一镜', detail: '第' + shot.idx + '镜开头钉上一镜（' + prevName + '）末 ' + LEAD_IN_FRAMES + ' 帧 + 声音（' + (dec.mode === 'manual' ? '手动' : '自动：' + dec.reason) + '）；本镜按 ' + leadInRenderPlan(shot.duration || 5).totalFrames + ' 帧出，导出时剪掉开头 ' + LEAD_IN_FRAMES + ' 帧' });
}

// 渲染单个候选视频（候选 idx，追加模式下从旧候选之后续接），成功返回 { id, idx, video_path, seed }；失败抛错。
async function renderShotCandidate(ctx, prepared, idx, { skipBgQa = false } = {}) {
  const { shot, prompt, mode, spec, reso, ratio, references, scale, wfResolution } = prepared;
  const seed = randomSeed();
  const prefix = 'video/' + ctx.projectId.slice(0, 8) + '_shot' + shot.idx + '_' + uid().slice(0, 6);
  const wfParams = {
    positive_prompt: prompt,
    // 承接 22 帧的镜：总帧数 = 22 + 正文，对齐 17k+5（lead-in.js leadInRenderPlan）
    seconds: prepared.leadIn ? leadInRenderPlan(shot.duration || 5).seconds : (shot.duration || 5),
    aspect_ratio: ratio,
    resolution: wfResolution,
    mode,
    seed, filename_prefix: prefix, references,
  };
  if (Array.isArray(prepared.keyframes) && prepared.keyframes.length) wfParams.keyframes = prepared.keyframes;
  if (scale) wfParams.scale = scale;
  // 自定义分辨率：resolution 固定为 custom，宽高取自项目配置
  if (reso === 'custom') {
    wfParams.width = Number(ctx.project.video_width) || 1024;
    wfParams.height = Number(ctx.project.video_height) || 576;
  }
  const { outputs, prompt_id } = await retryWhenComfyBack(ctx, '第' + shot.idx + '镜', () => runWorkflow(ctx.cfg, spec, wfParams, { jobId: ctx.jobId, unitId: 'shot:' + shot.id + ':cand:' + idx, projectId: ctx.projectId, chapter: shot.chapter || '', subject: '第' + shot.idx + '镜', dedupeKey: 'shot:' + shot.id + ':cand:' + idx, timeoutMs: VID_TIMEOUT(ctx.cfg), isAborted: ctx.isAborted, onSubmitted: (pid) => Shots.update(shot.id, { prompt_id: pid }), onStatus: (s) => { if (s.kind === 'error') throw new Error(s.message); if (s.kind === 'waiting_release') ctx.report({ phase: '等待云端释放', detail: s.message }); } }));
  const vid = pickOutput(outputs, 'videos');
  if (!vid) throw new Error('视频工作流未返回视频文件');
  const ext = path.extname(vid.filename) || '.mp4';
  const relPath = 'shots/shot' + shot.idx + '_' + uid().slice(0, 8) + ext;
  await retryWhenComfyBack(ctx, '第' + shot.idx + '镜', () => downloadOutputTo(ctx, vid, relPath));
  // 出片质量闸门（第三批）：整段近纯色/灰场/噪点片判本候选失败，原片保留、不落库；在 ref-leak 之前，灰场不再被当「棚拍」收片。
  await clipQualityGate(ctx, shot, relPath, idx);
  // 参考图入画防护网：H3 偶尔把人物/服装/道具参考板在首尾直出几帧，检测到就另存裁后片落库（原片保留）。
  const finalRel = await refLeakGuard(ctx, shot, relPath, idx, { skipHead: !!prepared.leadIn, headOffset: Number(prepared.leadIn) || 0 });
  const sv = ShotVideos.create(ctx.projectId, shot.id, { idx, video_path: finalRel, seed, lead_in_frames: prepared.leadIn || 0, lead_in_from: prepared.leadIn ? (prepared.leadInFrom || '') : '' });
  // 片头旧底板短闪切自动安全裁切（EP5 #6/#20/#21/#29、EP8 #6/#25）：无承接帧且裁切区间无人声时，直接写入 trim_head_frames（无损可逆）
  if (!prepared.leadIn && ctx.cfg?.generation?.refLeakGuard !== false) {
    try {
      const hf = await detectStaticHeadFlash(resolveProjectPath(ctx.projectId, finalRel), {
        hasDialogue: !!String((shot.dialogue || '') + (shot.narration || '')).trim(),
      });
      if (hf && hf.found && !hf.hasSpeech) {
        ShotVideos.setTrimHead(sv.id, hf.frames);
        const msg = (shot.chapter ? shot.chapter + ' ' : '') + '第' + shot.idx + '镜：' + hf.reason + '，已自动标裁前 ' + hf.frames + ' 帧';
        logger.info(msg);
        try { ctx.report({ phase: '片头闪切', detail: msg }); } catch {}
      } else if (hf && hf.found && hf.hasSpeech) {
        const msg = (shot.chapter ? shot.chapter + ' ' : '') + '第' + shot.idx + '镜：' + hf.reason;
        logger.warn(msg);
        try { ctx.report({ phase: '片头闪切', detail: msg }); } catch {}
      }
    } catch { /* 检测异常不影响收片 */ }
  }
  Shots.update(shot.id, { seed, prompt_id: prompt_id || '' });
  // 出片后抽帧验收（总导 11-28 ⑥，含站位）：整章出片开启同步验收重抽时由外层统一跑，否则后台跑、只报不拦
  if (!skipBgQa) qaClipInBackground(ctx, Shots.get(shot.id) || shot, finalRel, sv.id, prepared.references);
  return { id: sv.id, idx, video_path: finalRel, seed };
}

// 出片质量闸门（lib/core/clip-quality.js）：CPU 均匀抽 5 帧算灰度标准差等，整段近纯色/灰场/噪点 → 抛错，
// 本候选按现有失败流程处理（全部候选都坏 → finalizeShot 把分镜标 failed，error 写清原因）；原片留在 shots/ 不删，
// 记录写 shots/<原名>_quality.json + 项目 logs/clip-quality.jsonl。检查本身出错默认放行（failOpen）。
// 关闭：config.generation.clipQuality = false；阈值：config.generation.clipQuality = { minStd, watchStd, samples, badFraction, noiseAdjRatio, failOpen }。
async function clipQualityGate(ctx, shot, relPath, idx) {
  const opts = resolveClipQualityOptions(ctx.cfg?.generation?.clipQuality);
  if (!opts.enabled) return;
  const label = (shot.chapter ? shot.chapter + ' ' : '') + '第' + shot.idx + '镜' + (idx ? ' 候选' + (idx + 1) : '');
  const allowBlackScreen = isExpectedBlackShot(shot);
  const { ok, record } = await guardClipQuality({
    projectDirAbs: projectDir(ctx.projectId), relPath, opts: { ...opts, allowBlackScreen },
    shotInfo: { label, shot_id: shot.id, chapter: shot.chapter || '', idx: shot.idx, cand: idx, job: ctx.jobId || '', seconds: shot.duration || 5 },
    log: (lv, msg) => {
      (lv === 'warn' ? logger.warn : logger.info)(msg);
      try { ctx.report({ phase: '出片质量', detail: msg }); } catch {}
    },
  });
  if (!ok) {
    const err = new Error('出片画面异常，判失败不收片：' + (record.reason || record.error || '质量检查未通过') + '；原片保留 ' + relPath + '（可重生成）');
    err.clipQuality = record;
    throw err;
  }
}

// 出片后检测首尾 1.5 秒内的参考图/灰棚/白底棚拍帧（lib/core/ref-leak.js）。
// - 命中且裁切区间没有人声：裁掉这几帧（音频同步裁），写 shots/<原名>_cut.mp4，落库用裁后片；原片不动。
// - 命中但会碰到人声 / 像棚拍却没有硬切：不裁，记「待人工复核」。
// - 记录：shots/<原名>_refleak.json（动刀/待复核/出错时）+ 项目 logs/ref-leak.jsonl（每镜一行）+ 运行日志。
// - 首尾帧模式（first_last）与图生视频（image）不检：首帧本来就是用户给的图。
// - 关闭：config.generation.refLeakGuard = false。任何异常都回退原片，不影响出片。
async function refLeakGuard(ctx, shot, relPath, idx, extraOpts = {}) {
  if (ctx.cfg?.generation?.refLeakGuard === false) return relPath;
  if (shot.mode === 'first_last' || shot.mode === 'image') return relPath;
  const pdir = projectDir(ctx.projectId);
  const srcRefs = shot.mode === 'text' ? [] : shotRefImagePaths(shot, Assets.list(ctx.projectId), (rel) => resolveProjectPath(ctx.projectId, rel));
  // 送 H3 的人物/道具参考图可能是裁切版（lib/core/videoref-crop.js）：裁切图也放进对比集，原图照旧保留。
  const refPaths = [...srcRefs, ...srcRefs.map((p) => videoRefCropFor(pdir, p)).filter(Boolean)];
  const label = (shot.chapter ? shot.chapter + ' ' : '') + '第' + shot.idx + '镜' + (idx ? ' 候选' + (idx + 1) : '');
  const { relPath: out, reject } = await guardShotVideo({
    projectDirAbs: pdir, relPath, refPaths,
    // 有台词/旁白文本才做人声保护（无台词镜头没有可剪断的对白）。
    opts: { hasDialogue: !!String((shot.dialogue || '') + (shot.narration || '')).trim(), ...extraOpts },
    shotInfo: { label, shot_id: shot.id, chapter: shot.chapter || '', idx: shot.idx, cand: idx, job: ctx.jobId || '' },
    log: (lv, msg) => {
      (lv === 'warn' ? logger.warn : logger.info)(msg);
      try { ctx.report({ phase: '参考图入画', detail: msg }); } catch {}
    },
  });
  if (reject && reject.length) throw new Error('参考图入画：' + label + ' ' + reject.map((r) => r.reason).join('；') + '（中间段不能裁），本候选作废');
  return out;
}

// 收尾一个分镜：有候选则确定导出用候选、标 done；无候选按取消/失败复位。
// 成功返回结果对象；无候选时抛错（中断或失败）。
function finalizeShot(ctx, prepared, created, { aborted, interrupted, lastErr, append = false, preferredId = '' }) {
  const { shot, prompt, prevStatus, prevVideo } = prepared;
  if (created.length) {
    created.sort((a, b) => a.idx - b.idx); // 并发完成顺序不定，按候选序取第一条保证「默认选第一条」
    // 追加候选：保留用户之前勾选的候选（若有），否则选新增的第一条；替换/首次：优先选 QA 择优结果，否则默认选第一条。
    const keepSelected = append ? ShotVideos.selectedForShot(shot.id) : null;
    const preferred = (!keepSelected && preferredId) ? created.find((c) => c && c.id === preferredId) : null;
    const first = keepSelected || preferred || created[0];
    ShotVideos.setSelected(shot.id, first.id);
    Shots.update(shot.id, { video_path: first.video_path, status: 'done', video_prompt_used: prompt, error: '', prompt_id: '' });
    // 11-28：本镜换了选中片，承接它的下一镜如果因此过期，出片进度和结果里写明（只提醒，不自动重出，占卡由出片的人定）
    let leadStale = [];
    try { leadStale = staleAfterSelect(ctx.projectId, Shots.get(shot.id)); } catch { /* 提醒失败不影响收尾 */ }
    if (leadStale.length && ctx.report) ctx.report({ phase: '承接过期', detail: staleLeadInText(leadStale) });
    return { shot_id: shot.id, idx: shot.idx, video_path: first.video_path, count: created.length, ...(leadStale.length ? { next_lead_in_stale: leadStale.map((x) => ({ chapter: x.chapter, idx: x.idx, shot_id: x.shot_id })) } : {}) };
  }
  if (aborted || interrupted) {
    if (prevStatus === 'done' && prevVideo) Shots.update(shot.id, { status: 'done', video_path: prevVideo, error: '' });
    else Shots.update(shot.id, { status: 'pending', video_path: prevVideo || '', error: '' });
  } else {
    Shots.update(shot.id, { status: 'failed', error: (lastErr && lastErr.message) ? lastErr.message : String(lastErr || '生成失败'), video_path: prevVideo || '' });
  }
  throw lastErr || new Error(interrupted ? '生成已中断' : '生成失败');
}

// 单个分镜生成 N 条候选（单镜工具 / 重生成入口）：串行渲染该镜的 N 条候选。
// append=true 时「追加为新候选」——保留旧候选、新候选 idx 续接，用于「生成候选」按钮；
// append=false（默认）时「替换整批候选」——清掉旧候选、idx 从 0 起。
async function generateShotVideo(ctx, shotId, opts = {}) {
  // ic23：单镜锁。同一镜已在生成（另一次单镜调用 / 批量循环正渲染到它 / 另一进程）时不重复提交渲染。
  // render=false 只写提示词、不出片，不需要锁。IC_DISABLE_CHAPTER_RENDER_LOCK=1 时回到原行为。
  if ((opts && opts.render === false) || renderLockDisabled()) return generateShotVideoUnlocked(ctx, shotId, opts);
  const s0 = Shots.get(shotId);
  const lk = tryAcquireRenderLock(shotRenderLockKey(shotId), renderLockMeta(ctx, { chapter: (s0 && s0.chapter) || '', shotIdx: s0 ? s0.idx : null, via: 'shot' }));
  if (!lk.ok) {
    const owner = (lk.state && lk.state.info) || {};
    ctx.report({ phase: '分镜视频', detail: '第' + (s0 ? s0.idx : '?') + '镜正在由另一执行者生成中，本次不重复提交' });
    return JSON.stringify({
      shot_id: shotId, idx: s0 ? s0.idx : null, skipped: true, in_progress: true, duplicate_suppressed: true,
      owner_job: owner.jobId || '', owner_via: owner.via || '', started_at: owner.startedAt ? new Date(owner.startedAt).toISOString() : '',
      note: '该镜正在由另一执行者生成中（单镜锁），本次没有重复提交渲染；等它出完再用 list_shots 看结果，不要重复调用。',
    });
  }
  try { return await generateShotVideoUnlocked(ctx, shotId, opts); } finally { lk.release(); }
}

// 屏幕插入镜（总导 12-04）：不走视频模型，本机 ffmpeg 用 UI 母版图（垫本镜场景图）做 1–2.5 秒推近片，声音取相邻镜原声做底；直接选用。
// 12-11：UI 母版要审过才出片——系统刚合成的、或绑着的母版还在待审，本镜停在「待审图」：不出片、不标失败、不重试，已有的旧片不动。
const paramsOfAsset = (a) => { const p = a && a.params; if (!p) return {}; if (typeof p === 'string') { try { return JSON.parse(p) || {}; } catch { return {}; } } return p; };
async function generateUiInsertShot(ctx, shot) {
  // 屏幕字 UI 母版自动合成（总导 12-06）：没绑对得上的母版时（字、数字以本镜必见为准），系统本机合成一张、建资产（待审）、绑上
  try {
    const c = ensureUiMaster(ctx.projectId, shot);
    if (c.composed) { shot = Shots.get(shot.id); ctx.report({ phase: '分镜视频', detail: '第' + shot.idx + '镜 自动合成 UI 母版「' + c.asset.name + '」（' + (UI_KIND_LABEL[c.kind] || c.kind) + '版式，待审）' + (c.reason ? '；原绑的不复用：' + c.reason : '') }); }
    else if (c.asset) shot = Shots.get(shot.id);
    else if (c.blocked) {
      // 出图工作台退回过同字同版式的合成母版：不重合成、不出片、不算失败，停在缺图等换版式或上传母版（12-11）
      Shots.update(shot.id, { status: 'pending', error: c.reason });
      ctx.report({ phase: '分镜视频', detail: '第' + shot.idx + '镜 ' + c.reason });
      return { shot_id: shot.id, idx: shot.idx, waiting_review: true, rejected: true, master: c.rejected ? c.rejected.name : '', master_id: c.rejected ? c.rejected.id : '', note: c.reason };
    }
  } catch (e) { Shots.update(shot.id, { status: 'failed', error: String((e && e.message) || e) }); throw e; }
  // 待审的系统合成母版先自动审（看图逐字＋折行＋版式承载物对本镜审片意见，12-12）：过了直接写回定稿接着出片，不过的留待审标红等人看
  let autoNote = '';
  { const m0 = uiMasterOfShot(shot, Assets.list(ctx.projectId));
    if (m0 && m0.image_path && !uiMasterReviewed(m0)) {
      let ar = { approved: false, problems: [] };
      // 自动审本身出错不让出片任务失败：落到下面「待审图」，等图续出接着（12-12 15-17）
      try { ar = await autoReviewUiMaster(ctx.projectId, m0.id, { cfg: ctx.cfg, shot }); } catch (e) { ar = { approved: false, problems: ['自动审出错：' + String((e && e.message) || e).slice(0, 120)] }; }
      if (ar.approved) ctx.report({ phase: '分镜视频', detail: '第' + shot.idx + '镜 UI 母版「' + m0.name + '」自动审过（屏幕字逐字对、折行合规、版式承载物对得上），写回定稿' });
      else if (ar.problems && ar.problems.length) autoNote = '；自动审没过：' + ar.problems.join('；');
    } }
  const master = uiMasterOfShot(shot, Assets.list(ctx.projectId));
  if (master && master.image_path && !uiMasterReviewed(master)) {
    const why = '待审图：UI 母版「' + master.name + '」' + (paramsOfAsset(master).ui_master && paramsOfAsset(master).ui_master.auto ? '是系统合成的，' : '') + '还没审过（资产出图 approve 判过才出片）' + autoNote;
    const keep = shot.status === 'done' && shot.video_path;
    Shots.update(shot.id, { status: keep ? 'done' : 'pending', error: why });
    ctx.report({ phase: '分镜视频', detail: '第' + shot.idx + '镜 ' + why + (keep ? '；旧片保留' : '') });
    return { shot_id: shot.id, idx: shot.idx, waiting_review: true, master: master.name, master_id: master.id, note: why };
  }
  const chShots = Shots.list(ctx.projectId).filter((s) => s.chapter === shot.chapter);
  Shots.update(shot.id, { status: 'generating', error: '' });
  try {
    const r = await makeUiInsertClip({ projectDirAbs: projectDir(ctx.projectId), shot, assets: Assets.list(ctx.projectId), chapterShots: chShots, resolvePath: (rel) => resolveProjectPath(ctx.projectId, rel), uid: () => uid().slice(0, 8) });
    ShotVideos.deleteByShot(shot.id);
    const sv = ShotVideos.create(ctx.projectId, shot.id, { idx: 0, video_path: r.rel, seed: 0 });
    ShotVideos.setSelected(shot.id, sv.id);
    const note = '屏幕插入镜：母版「' + r.master + '」，' + r.dur + ' 秒，' + r.bg + '，声音底子 ' + r.bed + (r.warn ? '；' + r.warn : '');
    Shots.update(shot.id, { video_path: r.rel, status: 'done', video_prompt_used: note, error: '', prompt_id: '' });
    ctx.report({ phase: '分镜视频', detail: '第' + shot.idx + '镜 ' + note });
    return { shot_id: shot.id, idx: shot.idx, video_path: r.rel, count: 1, ui_insert: true, bed: r.bed, bg: r.bg, ...(r.warn ? { warn: r.warn } : {}) };
  } catch (e) {
    Shots.update(shot.id, { status: 'failed', error: String((e && e.message) || e) });
    throw e;
  }
}

async function generateShotVideoUnlocked(ctx, shotId, { feedback, render = true, append = false } = {}) {
  { const s0 = Shots.get(shotId); if (s0 && isUiInsert(s0)) { if (render === false) return JSON.stringify({ shot_id: s0.id, idx: s0.idx, note: '屏幕插入镜不写提示词' }); return JSON.stringify(await generateUiInsertShot(ctx, s0)); } }
  // 开渲前资产检查（单镜，2026-11-17 Andy）：在 prepare 上传参考图之前，把本镜引用的 IC 生成图换成我方定稿；不挡出片。
  if (render !== false) {
    const s0 = Shots.get(shotId);
    const pc = s0 && s0.chapter ? runAssetPrecheck(ctx.projectId, s0.chapter, { trigger: 'render-shot', shotIds: [shotId], cfg: ctx.cfg }) : null;
    if (pc && (pc.error || (pc.summary && (pc.summary.replaced || pc.summary.listed)))) ctx.report({ phase: '开渲前资产检查', detail: '第' + s0.idx + '镜 ' + pc.line });
  }
  // 缺场景图自动补（总导 12-15）：绑了场景却一张场景图都送不出去 → 本地点自动建空场图出图行并绑到本地点每一镜，本镜按「缺图」等图（GPU 先跑别的）
  if (render !== false) {
    try {
      const { ensureScenePlates } = await import('../core/scene-plates.js');
      const sp = await ensureScenePlates(ctx.projectId, Shots.get(shotId), { cfg: ctx.cfg });
      if (sp && (sp.created.length || sp.bound.length)) ctx.report({ phase: '缺场景图自动补', detail: '「' + sp.place + '」' + (sp.created.length ? '新建空场图 ' + sp.created.map((c) => c.name).join('、') + '（资产工作台出图审图）；' : '') + '绑到 ' + sp.bound.length + ' 镜' });
    } catch (e) { logger.warn('缺场景图自动补失败（不挡出片）：' + ((e && e.message) || e)); }
  }
  const label = '第' + ((Shots.get(shotId) || {}).idx ?? '?') + '镜';
  // 已作废的镜不等，直接往下报错
  if (render !== false && Shots.get(shotId)?.status !== 'obsolete') await waitComfyFor(ctx, label);
  const prepared = await retryWhenComfyBack(ctx, label, () => prepareShotForRender(ctx, shotId, { feedback, render }));
  if (prepared.done) return prepared.done;
  const { shot, prompt, reso, ratio, shotsN } = prepared;
  // 依赖闸门（与 hGenerateChapterVideos 的 pendingShotAssets 同口径）：单镜直跑也不得在
  // 依赖资产（角色/场景/道具/服装/年龄）未生成完成时开渲染。否则 LLM Agent 会绕过
  // generate_chapter_videos 逐镜调用 generate_shot_video，导致「素材没生成完就出视频」。
  if (prepared.mode !== 'text') {
    const byId = new Map(Assets.list(ctx.projectId).map((a) => [a.id, a]));
    const pending = pendingShotAssets(ctx, shot, byId);
    if (pending.length) {
      // 记成「缺图」停因（12-12 5-23：只抛错不记，按意见重出当成没过、等图续出也接不上）：点名的资产出图审过后自动续出
      const names = pending.map((x) => String(x).replace(/·[^·]+$/, ''));
      const why = '缺图：资产「' + names.join('」「') + '」还没出图（依赖的资产未生成完成；出图审过后自动续出）';
      const keep = shot.status === 'done' && shot.video_path;
      Shots.update(shot.id, { status: keep ? 'done' : 'pending', error: why });
      throw Object.assign(new Error('分镜 ' + shot.idx + ' 依赖的资产尚未生成完成，请先生成资产图/服装再生成视频：' + pending.join('、')), { code: 'ASSETS_PENDING' });
    }
  }
  await retryWhenComfyBack(ctx, label, () => attachShotKeyframes(ctx, prepared));
  const baseIdx = append ? ShotVideos.listByShot(shot.id).length : 0;
  Shots.update(shot.id, { status: 'generating', video_prompt: prompt, seed: 0, resolution: reso, aspect_ratio: ratio, error: '', prompt_id: '' });
  ctx.report({ phase: '分镜视频', detail: (append ? '追加候选 ' : '生成分镜 ') + shot.idx + (feedback ? '（重生成）' : '') + (shotsN > 1 ? ' ×' + shotsN + ' 条候选' : '') });
  // 追加模式保留旧候选；替换模式清空旧候选（旧候选磁盘文件按现状自然遗留）
  if (!append) ShotVideos.deleteByShot(shot.id);
  const created = [];
  let aborted = false;
  let interrupted = false;
  let lastErr = null;
  for (let i = 0; i < shotsN; i++) {
    if (aborted || interrupted || (ctx.isAborted && ctx.isAborted())) { aborted = true; break; }
    try {
      created.push(await renderShotCandidate(ctx, prepared, baseIdx + i));
    } catch (e) {
      if (ctx.isAborted && ctx.isAborted()) { aborted = true; break; }
      if (e && e.interrupted) { interrupted = true; lastErr = e; break; }
      lastErr = e;
      ctx.report({ phase: '分镜视频', detail: '分镜 ' + shot.idx + ' 候选 ' + (i + 1) + '/' + shotsN + ' 失败：' + (e && e.message ? e.message : String(e)) });
    }
  }
  if (created.length) return JSON.stringify(finalizeShot(ctx, prepared, created, { aborted, interrupted, lastErr, append }));
  finalizeShot(ctx, prepared, created, { aborted, interrupted, lastErr, append }); // 无候选 → 抛错
}

async function hGenerateShotVideo(ctx, args) { return generateShotVideo(ctx, args.shot_id); }
async function hRegenerateShot(ctx, args) { return generateShotVideo(ctx, args.shot_id, { feedback: args.feedback, render: args.render !== false, append: !!args.append }); }

// 给分镜写视频提示词：按 h3-prompt-writing 技能规范，由 LLM 依据本镜画面/台词/参考素材
// 生成一条完整的 MiniMax H3 提示词（含 __MINIMAX_H3_REF_N__ 占位符），写回 shot.video_prompt。
// 主要用途：手工插入的自定义分镜不填提示词时，让 Agent 按技能自动补全。
const REF_PLACEHOLDER_RE_G = /__MINIMAX_H3_REF_\d+__/g;
async function writeShotVideoPrompt(ctx, shotId) {
  const shot = Shots.get(shotId);
  if (!shot || shot.project_id !== ctx.projectId) throw new Error('分镜不存在');
  // 屏幕字插入镜本机合成出片，不写提示词（总导 12-07：create 任务给 5 个插入镜补写了提示词）
  if (isUiInsert(shot)) throw new Error('第' + shot.idx + '镜是屏幕字插入镜（ui_insert），本机合成出片，不写视频提示词');
  if (ctx.llmDisabled) throw new Error('本批已禁用 LLM（渲染批次）：不能生成提示词。请在渲染之外的批次里生成。');
  const assets = Assets.list(ctx.projectId);
  // 只解析参考素材（不上传）：占位符必须与真正会绑定的媒体顺序一致，否则提示词里引用的
  // __MINIMAX_H3_REF_N__ 会和实际传入的图/音对不上。
  const isText = shot.mode === 'text';
  const { references, characterDesc, sceneDesc } = isText
    ? { references: [], characterDesc: '', sceneDesc: '' }
    : await assembleShotReferences({ cfg: ctx.cfg, project: ctx.project, shot, assets, upload: false });

  const skill = loadSkillWithResources('h3-prompt-writing');
  let skillText = skill ? renderSkillContent({ ...skill, references: [] }) : '';
  // 续轮6：规则书布局 → 系统提示 = SKILL.md（地图+基础）+ 本镜 required_ranges 的分册原文（与 brief 同一口径）。
  const ruleIdx = loadRuleIndex('h3-prompt-writing');
  if (skill && ruleIdx) {
    const rr = requiredRanges(ruleIdx, shot, ctx.project, { switches: expressionSwitchValues(ctx.project), extraIndexes: promptExtraIndexes() });
    if (rr.too_dense) throw new Error('分镜 ' + shot.idx + ' 需要的规则过多（' + rr.required_chars + ' 字 > ' + (ruleIdx.budget_chars || RULE_TEXT_LIMIT) + '）：请在分镜层把这一镜拆成两个 7–8 秒的镜头再写提示词');
    const vols = rr.required_ranges.map((s) => readSkillLines('h3-prompt-writing', s.start, s.end).text);
    for (const s of rr.extra_ranges || []) vols.push(readSkillLines(s.skill, s.start, s.end).text);
    if (vols.length) skillText = skillText + '\n\n【本镜需要的分册规则】\n\n' + vols.join('\n\n');
  }
  const refLines = references.map((r, i) => '__MINIMAX_H3_REF_' + (i + 1) + '__ = ' + (r.type === 'audio' ? '音色：' : '图片：') + (r.label || '参考素材'));
  const sys = [
    skillText,
    '你是视频提示词撰写助手：严格按上面的技能规范，为一条 MiniMax H3 分镜写「完整的视频提示词」。',
    '要求：只输出提示词正文，不要任何解释、标题或 Markdown 围栏；',
    '参考素材按给出的顺序编号，必须逐个用 __MINIMAX_H3_REF_N__ 引用，不得新造编号；',
    '参考图仅作角色/场景/道具的外观与风格参考（对应 <Subject>），禁止把参考图本身当作首帧/尾帧/关键帧（不要写 <Picture>），严禁在正文里写入“三视图/四视图/设定板/九宫格/道具板/多格/灰白棚拍底”等词以免视频模型反向画出参考板；参考图所代表的角色/场景/道具应自然融入真实场景画面。',
    '不要写任何画外字幕/水印/logo 要求。',
    '本项目镜内不生成配乐：non_diegetic_music 段一律写 N/A，正文和 overall_soundscape 里也不写背景音乐/配乐；自由文本格式不写「Background music: …」句（必须有这一栏时写 Background music: none.）；配乐在合成时按章节 BGM cue 表统一垫入。',
    buildExpressionSwitchBlock(ctx.project),
  ].filter(Boolean).join('\n\n');
  const user = [
    '项目风格：' + (ctx.project.style || '未指定'),
    '时长：' + (shot.duration || 5) + ' 秒',
    shot.scene_name ? '场景名：' + shot.scene_name : '',
    shot.camera ? '镜头：' + shot.camera : '',
    shot.visual ? '画面：' + shot.visual : '',
    // 全部台词（含心声/电话声）交给写提示词的模型，由 H3 直出（2026-11-22）
    shot.dialogue ? '台词：' + shot.dialogue : '',
    offscreenPromptNote(shot.dialogue),
    shot.sub_shots ? '子镜头时间轴：' + shot.sub_shots : '',
    characterDesc ? '角色一致性：' + characterDesc : '',
    sceneDesc ? '场景一致性：' + sceneDesc : '',
    refLines.length ? '参考素材（顺序固定）：\n' + refLines.join('\n') : '参考素材：无（纯文生视频，不要写任何 __MINIMAX_H3_REF_N__ 占位符）',
  ].filter(Boolean).join('\n');

  const maxTokens = Math.max(512, Number(ctx.cfg.llm?.rewriteMaxTokens) || 4000);
  const want = new Set(refLines.map((l) => l.split(' =')[0]));
  let reason = '未知原因';
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await brainChat(ctx.cfg, [{ role: 'system', content: sys }, { role: 'user', content: user }], {
      temperature: attempt > 0 ? 0.4 : 0.7,
      maxTokens,
    });
    const out = String(r.content || '').trim().replace(/^```[a-z]*\n?|```$/g, '').trim();
    if (!out) { reason = 'LLM 返回为空'; continue; }
    if (r.finishReason === 'length') { reason = 'LLM 输出被截断（达到长度上限）'; continue; }
    const got = new Set(out.match(REF_PLACEHOLDER_RE_G) || []);
    const missing = [...want].filter((x) => !got.has(x));
    if (missing.length) { reason = 'LLM 未引用参考占位符 ' + missing.join('、'); continue; }
    // T2 第3批（台词硬拦，草案）：台词没进 <d> 不落库，重试一次，仍不过就报错、提示词不改。
    const dg = checkDialogueInD(withNarration(shot.dialogue, shot.narration), out, shotVoiceText(shot));
    if (dg.errors.length) { reason = dg.errors.map((e) => e.code + ' ' + e.msg).join('；'); continue; }
    Shots.update(shot.id, { video_prompt: out, error: '' });
    ctx.report({ phase: '分镜提示词', detail: '已生成分镜 ' + shot.idx + ' 的视频提示词' });
    return JSON.stringify({ shot_id: shot.id, idx: shot.idx, video_prompt: out, refs: references.length });
  }
  throw new Error('生成视频提示词失败（' + reason + '），分镜 ' + shot.idx + ' 的提示词未改动。');
}
// 出片任务（type=create、不是只拆分镜）遇到本任务开始前就已按场分段（segment_no）的章：不重拆、不逐镜改写提示词。返回 null＝放行。
export function renderOnlyBlock(ctx, name, args) {
  if (ctx.renderDisabled || !ctx.jobId || !['set_storyboard', 'write_shot_video_prompt'].includes(name)) return null;
  let job = null; try { job = Jobs.get(ctx.jobId); } catch { job = null; }
  if (!job || job.type !== 'create' || (job.checkpoint && job.checkpoint.storyboardOnly)) return null;
  // 只看本任务开始前就有的分镜：本任务自己刚拆的（同一任务里分几次写）照旧可以改
  const since = Number(job.started_at || job.created_at || 0);
  const live = (title) => Shots.list(ctx.projectId).filter((s) => s.chapter === title && s.status !== 'obsolete' && (!since || Number(s.created_at || 0) <= since));
  if (name === 'set_storyboard') {
    const want = String((args && args.chapter) || ctx.chapter || '').trim();
    const ch = Chapters.list(ctx.projectId).find((c) => c.title === want || c.id === want);
    const titles = ch ? [ch.title] : [...new Set(((args && args.shots) || []).map((x) => x && x.chapter).filter(Boolean))];
    for (const t of titles) {
      const seg = live(t).filter((s) => Number(s.segment_no) > 0);
      if (seg.length) return { chapter: t, message: '「' + t + '」已按场分段（' + new Set(seg.map((s) => s.segment_no)).size + ' 场 ' + seg.length + ' 段），出片任务不重拆分镜：直接 list_shots 看现有分镜，generate_chapter_videos 出片。要重拆请另起「生成分镜」任务。' };
    }
    return null;
  }
  const shot = Shots.get(String((args && args.shot_id) || ''));
  if (shot && Number(shot.segment_no) > 0) return { chapter: shot.chapter, message: '第' + shot.idx + '镜是按场分段的分镜，出片任务不逐镜写提示词；缺提示词的镜用 report 报出来，交「提示词撰写」任务补，本任务不自己写。' };
  return null;
}

async function hWriteShotVideoPrompt(ctx, args) { return writeShotVideoPrompt(ctx, args.shot_id); }
// 镜头依赖判定：镜头引用的角色/场景/道具（含服装/年龄变体）必须**已经生成完成**，
// 该镜头才能进渲染队列。只统计「能解析到资产」的引用——悬空 id 不阻塞
// （参考图组装时会直接跳过它，阻塞一个永远补不上的依赖没有意义）。
export function pendingShotAssets(ctx, shot, byId) {
  const pending = [];
  const optionalImageIds = imageOptionalCharacterIds(ctx.projectId);
  const check = (ids, label) => {
    for (const id of ids || []) {
      const a = byId.get(id);
      if (!a) continue;
      if (a.category === 'character' && optionalImageIds.has(a.id)) continue;
      const done = a.status === 'done' && a.image_path && fs.existsSync(resolveProjectPath(ctx.projectId, a.image_path));
      if (!done) pending.push((a.name || a.id) + '·' + label);
    }
  };
  check(shot.character_ids, '角色');
  check(shot.scene_ids, '场景');
  check(shot.prop_ids, '道具');
  check(shot.costume_ids, '服装');
  check(shot.age_ids, '年龄');
  return pending;
}

// ── ic23：按章加锁（2026-11-17）────────────────────────────────────────────────
// 外部 Agent（Claude Code）对 stdio MCP 工具有 30 分钟空闲超时：批量生成 30 分钟没返回就判失败，模型立刻重调；
// 可上一次调用在 MCP 子进程里仍在跑，两三条批量循环并发 → 同一镜重复渲染。这里保证同一项目同一章同一时刻
// 只有一条批量循环：后来的调用不渲染，而是等已有那次（最多 chapterLockWaitMs）并返回它的结果；
// 等不完就返回 running=true + 进度。锁是跨进程的文件租约（lib/core/render-lock.js），持有者进程没了、
// 心跳停了都会被判死接管，重启时 ic21 的孤儿收尾也会顺手清掉。
// 放 globalThis：server.js 和 Next 路由各加载一份本模块，模块级状态各记各的会互相看不见（总导 12-13 排查，同类坑踩过两次）
const inflightChapterRuns = globalThis.__icInflightChapterRuns || (globalThis.__icInflightChapterRuns = new Map()); // 本进程内：锁键 -> { promise, force, owner }

function renderLockMeta(ctx, extra = {}) {
  return { jobId: ctx.jobId || '', projectId: ctx.projectId || '', ...extra };
}

// 等待上限：MCP 子进程里要小于 Claude Code 的 30 分钟空闲超时（默认 25 分钟），这样模型拿到的是一个
// 「还在跑 + 进度」的正常结果而不是超时；后端进程内（重生成任务/内置 Agent）默认等 6 小时。
export function chapterLockWaitMs(env = process.env) {
  const m = Number(env.IC_CHAPTER_LOCK_WAIT_MIN);
  if (m > 0) return m * 60 * 1000;
  return (env.IC_MCP_PROJECT_ID ? 25 : 360) * 60 * 1000;
}

// 已有那次的结果能不能当作本次的结果：force 的那次能覆盖非 force 请求；非 force 的那次覆盖不了 force 请求
// （用户要的是「全部重出」，等它跑完后本次自己再跑）。
function runCovers(runForce, wantForce) { return !!runForce || !wantForce; }

function sleepAbortable(ms, isAborted) {
  return new Promise((resolve, reject) => {
    const end = Date.now() + Math.max(0, ms);
    const tick = () => {
      if (isAborted && isAborted()) { reject(new Error('任务已停止（等待同章批量生成）')); return; }
      const left = end - Date.now();
      if (left <= 0) { resolve(); return; }
      setTimeout(tick, Math.min(1000, left));
    };
    tick();
  });
}

async function waitSettled(promise, ms, isAborted) {
  let settled = null;
  promise.then((value) => { settled = { state: 'fulfilled', value }; }, (error) => { settled = { state: 'rejected', error }; });
  const end = Date.now() + Math.max(0, ms);
  for (;;) {
    await new Promise((r) => setTimeout(r, settled ? 0 : Math.max(0, Math.min(200, end - Date.now()))));
    if (settled) return settled;
    if (isAborted && isAborted()) throw new Error('任务已停止（等待同章批量生成）');
    if (Date.now() >= end) return { state: 'timeout' };
  }
}

function chapterRunningResult(ctx, title, owner, waitedMs) {
  const shots = Shots.list(ctx.projectId).filter((s) => s.chapter === title);
  const c = { done: 0, generating: 0, failed: 0, pending: 0 };
  for (const s of shots) {
    if (s.status === 'done') c.done++;
    else if (s.status === 'generating') c.generating++;
    else if (s.status === 'failed') c.failed++;
    else c.pending++;
  }
  const startedAt = Number(owner && owner.startedAt) || 0;
  return JSON.stringify({
    chapter: title, total: shots.length, generated: 0, failed: 0, remaining: shots.length - c.done,
    running: true, duplicate_suppressed: true,
    in_progress: {
      owner_job: (owner && owner.jobId) || '', owner_pid: (owner && owner.pid) || 0,
      started_at: startedAt ? new Date(startedAt).toISOString() : '',
      elapsed_min: startedAt ? Math.round((Date.now() - startedAt) / 60000) : null,
      ...c,
    },
    waited_sec: Math.round(waitedMs / 1000),
    note: '本章批量生成仍在进行（另一次调用在跑）：本次没有重复提交渲染。不要 assemble_video；稍后再次调用 generate_chapter_videos（同章）会继续等待，跑完后返回结果。',
  });
}

function joinedChapterResult(text, owner, waitedMs) {
  let o;
  try { o = JSON.parse(text); } catch { o = { result: String(text || '') }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) o = { result: o };
  const note = '本次调用与同章正在进行的批量生成合并：没有重复渲染，以上是那一次的结果。';
  return JSON.stringify({
    ...o, joined: true, duplicate_suppressed: true, joined_job: (owner && owner.jobId) || '', waited_sec: Math.round(waitedMs / 1000),
    note: o.note ? (o.note + '；' + note) : note,
  });
}

async function hGenerateChapterVideos(ctx, args) {
  // chapter 与 set_chapter_music 统一走 chapterByRef：标题或 id 都认（get_project / list_chapters
  // 同时给出两者，模型传哪个都得对）。之前只按标题过滤分镜，模型传章节 id 时会静默返回
  // 「本章没有分镜」——一个看似正常的空结果，任务却什么都没做。
  const title = chapterByRef(ctx, args && args.chapter).title;
  if (renderLockDisabled()) return generateChapterVideosUnlocked(ctx, args, title);
  const force = !!(args && args.force);
  const key = chapterRenderLockKey(ctx.projectId, title);
  const t0 = Date.now();
  const deadline = t0 + chapterLockWaitMs();
  let told = false;
  const tell = (owner) => {
    if (told) return;
    told = true;
    ctx.report({ phase: '分镜视频', detail: title + ' 已有批量生成在跑（' + ((owner && owner.jobId) ? '任务 ' + String(owner.jobId).slice(0, 8) : '另一调用') + '），本次不重复渲染，等待它完成' });
  };
  for (;;) {
    if (ctx.isAborted && ctx.isAborted()) throw new Error('任务已停止（等待同章批量生成）');
    // ① 本进程内已有同章批量（MCP 子进程里超时重调就是这种）：直接等那个 Promise
    const local = inflightChapterRuns.get(key);
    if (local) {
      tell(local.owner);
      const r = await waitSettled(local.promise, deadline - Date.now(), ctx.isAborted);
      if (r.state === 'timeout') return chapterRunningResult(ctx, title, local.owner, Date.now() - t0);
      if (r.state === 'fulfilled' && runCovers(local.force, force)) return joinedChapterResult(r.value, local.owner, Date.now() - t0);
      if (inflightChapterRuns.get(key) === local) inflightChapterRuns.delete(key);
      continue; // 那次失败了，或覆盖不了本次（force）→ 自己拿锁再跑
    }
    // ② 跨进程文件锁
    const lk = tryAcquireRenderLock(key, renderLockMeta(ctx, { chapter: title, force, via: 'chapter-videos' }));
    if (lk.ok) {
      const owner = { jobId: ctx.jobId || '', pid: process.pid, startedAt: Date.now(), force };
      const promise = (async () => {
        let text;
        try { text = await generateChapterVideosUnlocked(ctx, args, title); } catch (e) { lk.release(); throw e; }
        lk.release({ text, force });
        return text;
      })();
      const entry = { promise, force, owner };
      inflightChapterRuns.set(key, entry);
      try { return await promise; } finally { if (inflightChapterRuns.get(key) === entry) inflightChapterRuns.delete(key); }
    }
    const owner = (lk.state && lk.state.info) || {};
    tell(owner);
    if (Date.now() >= deadline) return chapterRunningResult(ctx, title, owner, Date.now() - t0);
    await sleepAbortable(Math.min(2000, deadline - Date.now()), ctx.isAborted);
    // 持有者正常结束会留下结果：在本次调用之后结束、且能覆盖本次 → 直接用，不再空跑一遍
    if (!renderLockState(key).held) {
      const last = readRenderLockLast(key);
      if (last && Number(last.finishedAt) >= t0 && last.result && runCovers(last.result.force, force)) {
        return joinedChapterResult(last.result.text, { jobId: (last.meta && last.meta.jobId) || '' }, Date.now() - t0);
      }
    }
  }
}

// 软停止：只在「下一镜开始前」读标记。当前镜（含下载/入画检查）照常跑完并标 done。
// 升级 abortFlags 必须发生在 generate() 之外，否则 generate() 会向 ComfyUI 发 /interrupt。
function softStopRequested(ctx) {
  return !!(ctx.jobId && globalThis.__infiniteCreationSoftStopFlags && globalThis.__infiniteCreationSoftStopFlags.has(ctx.jobId));
}
/** 等待期间的停止：硬停止和「跑完当前镜再停」都算（此时没有镜在跑，不用等）。 */
function renderStopRequested(ctx) { return softStopRequested(ctx) || !!(ctx.isAborted && ctx.isAborted()); }
function waitComfyFor(ctx, subject) { return waitComfy(ctx.cfg, { isAborted: () => renderStopRequested(ctx), report: (p) => ctx.report(p), subject }); }
/** ComfyUI 没启动 / 中途停了：等它启动后把这一步重来，最多 2 次；别的错误照旧抛。 */
async function retryWhenComfyBack(ctx, subject, fn) {
  for (let n = 0; ; n++) {
    try { return await fn(); } catch (e) {
      if (!isComfyGone(e) || n >= 2 || renderStopRequested(ctx)) throw e;
      logger.warn(subject + '：ComfyUI 没了，等它启动后重来（第 ' + (n + 1) + ' 次）', { error: String(e.message || e).slice(0, 200) });
      await waitComfyFor(ctx, subject);
    }
  }
}
function honorSoftStop(ctx) {
  if (!softStopRequested(ctx)) return false;
  if (ctx.jobId) {
    const hard = (globalThis.__infiniteCreationAbortFlags = globalThis.__infiniteCreationAbortFlags || new Set());
    hard.add(ctx.jobId);
  }
  try { logger.info('软停止：当前镜已收尾，不再开下一镜，任务将标记为已取消', { jobId: ctx.jobId }); } catch {}
  return true;
}

async function generateChapterVideosUnlocked(ctx, args, title) {
  const force = !!(args && args.force);
  const lockOn = !renderLockDisabled();
  const skippedBusy = [];   // ic23：单镜锁被别人占着 → 本批不碰，留给它
  const skippedDone = [];   // ic23：开跑前被别的调用出完了 → 不再重复渲染
  const all = Shots.list(ctx.projectId).filter((s) => s.chapter === title);
  if (!all.length) return JSON.stringify({ chapter: title, total: 0, generated: 0, remaining: 0, note: '本章没有分镜' });
  // 未指定 force 时跳过「已出片且视频提示词未变过」的镜头；提示词被改写（如「仅 LLM 改写」）过就重渲染
  // ctx.redoShots：重启续接时中断在半路的那几镜（库里可能还挂着旧片），要重新出完
  const redo = ctx.redoShots instanceof Set ? ctx.redoShots : new Set();
  const target = force ? all : all.filter((s) => redo.has(s.id) || s.status !== 'done' || !s.video_path || (!isUiInsert(s) && (s.video_prompt_used || '') !== (s.video_prompt || '')));
  const runCount = target.length;

  // 开渲前资产检查（2026-11-17 Andy：IC 生成的图尽量不用，有我方定稿一律用我方的）。必须在下面一次性 prepare /
  // 上传参考图之前做：本章引用的 source=generated 资产，映射表或同名唯一的我方定稿 → 按 upload 路由做法换图；
  // 没有定稿的写进本章清单交资产管理，不挡出片。见 asset-precheck.js。
  const precheck = target.length ? runAssetPrecheck(ctx.projectId, title, { trigger: 'render', cfg: ctx.cfg }) : null;
  if (precheck && (precheck.error || (precheck.summary && precheck.summary.generated))) ctx.report({ phase: '开渲前资产检查', detail: precheck.line + (precheck.files ? '；清单 ' + precheck.files.md : '') });
  const precheckOut = precheck ? { asset_precheck: precheckBrief(precheck) } : {};

  // 依赖感知调度：先把「引用的资产都已完成」的镜头挑出来，其余等待。
  // 章节视频无论本地 ComfyUI 还是云端 RunningHub，都按 idx 升序**逐镜串行**（见下方 runOne），
  // 否则每个分镜都会在抢槽前就被标成 generating，界面看起来像全部并发生成、顺序也乱。
  const byId = new Map(Assets.list(ctx.projectId).map((a) => [a.id, a]));
  // 屏幕插入镜先在本机做掉（不占 GPU、不进出片队列），其余照常
  const uiInserts = [];
  for (const s of target.filter((x) => isUiInsert(x))) {
    if (ctx.isAborted && ctx.isAborted()) break;
    try { uiInserts.push(await generateUiInsertShot(ctx, s)); } catch (e) { uiInserts.push({ shot_id: s.id, idx: s.idx, error: String((e && e.message) || e) }); }
  }
  if (uiInserts.length) precheckOut.ui_inserts = uiInserts;
  const uiGenerated = uiInserts.filter((r) => r.video_path).length;
  const uiFailed = uiInserts.filter((r) => r.error).length;
  const uiWaiting = uiInserts.filter((r) => r.waiting_review).length;
  if (uiWaiting) precheckOut.ui_waiting_review = uiWaiting;
  const remainingNow = () => Shots.list(ctx.projectId).filter((s) => s.chapter === title && (s.status !== 'done' || !s.video_path)).length;
  // 先把误换绑的服装状态换回原服装（12-12 5-1：整章先查依赖资产，误建的「眼镜已摘下」槽没图就整镜暂缓，单镜出片口里的换回永远轮不到）
  const fresh = target.map((shot) => {
    if (isUiInsert(shot)) return shot;
    try { if (undoStaleWearStates(ctx.projectId, shot).length) return Shots.get(shot.id) || shot; } catch (e) { logger.warn('服装状态换回失败（不挡出片）：' + e.message); }
    return shot;
  });
  const byIdNow = new Map(Assets.list(ctx.projectId).map((a) => [a.id, a]));
  const readiness = fresh.filter((x) => !isUiInsert(x)).map((shot) => ({ shot, pending: pendingShotAssets(ctx, shot, byIdNow) }));
  const ready = readiness.filter((r) => r.pending.length === 0).map((r) => r.shot);
  const waiting = readiness.filter((r) => r.pending.length > 0);

  if (waiting.length) {
    const sample = waiting.slice(0, 3).map((r) => '第' + r.shot.idx + '镜←' + r.pending.join('/')).join('；');
    ctx.report({ phase: '分镜视频', detail: '暂缓 ' + waiting.length + ' 镜（依赖资产未完成）：' + sample + (waiting.length > 3 ? ' …' : '') });
  }
  if (!ready.length) {
    return JSON.stringify({
      chapter: title, total: all.length, generated: uiGenerated, failed: uiFailed,
      remaining: remainingNow(),
      deferred: waiting.length,
      note: waiting.length ? '待生成镜头的依赖资产未完成，请先补齐资产后再重试' : uiFailed ? '屏幕插入镜合成失败，详见 ui_inserts 中的错误' : uiWaiting ? uiWaiting + ' 个屏幕插入镜的 UI 母版待审图（审过再出，不算失败），详见 ui_inserts' : '本章可执行的镜头已处理完毕，以 remaining 和当前分镜状态为准',
      ...precheckOut,
    });
  }

  if (ctx.jobId) await noteSceneRefGaps({ id: ctx.jobId, projectId: ctx.projectId }, ready);

  // 本地 ComfyUI 没启动就先等着：下面要把参考图传过去，不等的话整章一开始就失败（总导 12-11）。
  // 放在资产检查、屏幕插入镜之后：不碰 ComfyUI 的活照做，有问题也能早报
  try { await waitComfyFor(ctx, title); } catch (e) {
    if (!renderStopRequested(ctx)) throw e;
    honorSoftStop(ctx);
    return JSON.stringify({ chapter: title, total: all.length, generated: uiGenerated, failed: uiFailed, remaining: remainingNow(), aborted: true, ...precheckOut });
  }

  // 1) 先为所有就绪分镜组装参考素材 / 提示词（prepare 只计算，不写状态、不提交渲染），
  //    这样候选渲染的「全局顺序」由下方队列决定，不受各镜参考图上传耗时影响。
  // T2 第3批 v2（总导 2026-11-23 定「这一镜跳过，其余照出」）：台词门拦下的镜只跳过——不标 generating、不删旧候选、
  // 保留原 status / video_path（已出片的镜继续用旧片），把原因追加进该镜 error（v3：不覆盖原 error，见下）并列入返回的 skipped_dialogue_gate；
  // 其余镜照常 prepare、照常出片。其它 prepare 错误（说话人、子镜头时间轴等）仍按原样整批停，本草案不改。
  const { prepared: preparedList, skipped: skippedDialogue } = await prepareEachSkippingDialogueGate(
    ready,
    (s) => retryWhenComfyBack(ctx, '第' + s.idx + '镜', () => prepareShotForRender(ctx, s.id, {})),
    {
      shouldStop: () => softStopRequested(ctx) || (ctx.isAborted && ctx.isAborted()),
      onSkip: (x) => {
        // v3（总导第2条）：不整段覆盖 error——原 error 原样保留，只追加/替换一行「［台词门］…」（同一镜反复跳过不叠加）；
        // 这一镜下次真正开始渲染时，原有逻辑会把 error 置空，这一行随之消失。不新增数据库列（见方案_v3 第2节）。
        const cur = Shots.get(x.shot_id);
        Shots.update(x.shot_id, { error: appendDialogueGateError(cur && cur.error, String(x.reason).slice(0, 1500)).slice(-4000) });
        ctx.report({ phase: '分镜视频', detail: '第' + x.idx + '镜跳过（台词没写进 <d>，' + x.missing.length + ' 句）：其余镜照出' });
      },
    },
  );
  if (!preparedList.length && skippedDialogue.length) {
    return JSON.stringify({
      chapter: title, total: all.length, generated: uiGenerated, failed: uiFailed,
      remaining: remainingNow(),
      skipped_dialogue_gate: skippedDialogue, dialogue_gate_version: DIALOGUE_GATE_VERSION,
      note: '本批就绪的 ' + skippedDialogue.length + ' 镜都被台词门拦下（对白/心声/电话声没写进 <d>；系统声、旁白不查），没有提交任何渲染；补齐 <d> 后重试',
      ...(waiting.length ? { deferred: waiting.length } : {}),
      ...precheckOut,
    });
  }

  // 2) 按分镜 idx 顺序逐镜生成：一个分镜的候选全部结束后，才开始下一镜。
  //    同一镜的候选可以并发（最多 limit 条），但不会让第 2 镜抢到第 1 镜前面。
  const limit = renderConcurrencyLimit(ctx.cfg);
  ctx.report({ phase: '分镜视频', detail: '按分镜顺序生成 ' + preparedList.length + '/' + runCount + ' 镜' + (skippedDialogue.length ? '（台词门跳过 ' + skippedDialogue.length + ' 镜）' : '') + '（每镜候选 ' + (preparedList[0]?.shotsN || 1) + '，并发 ' + limit + '）' });

  const started = new Set();        // 已标 generating 并清掉旧候选的分镜
  const okByShot = new Map();       // shotId -> [{id,idx,video_path,seed}]
  const errByShot = new Map();      // shotId -> [Error]
  const finalized = new Set();      // 已收尾的分镜
  const qaRetries = chapterQaRetryLimit(ctx.cfg);
  let ok = 0, fail = 0, aborted = false;

  // 收尾单个分镜：有候选 → done 并默认选第一条（或 QA 择优候选）；无候选 → 按取消/失败复位。
  const finalizeOne = (prepared, preferredId = '') => {
    const shot = prepared.shot;
    const created = (okByShot.get(shot.id) || []).sort((a, b) => a.idx - b.idx);
    const errs = errByShot.get(shot.id) || [];
    if (created.length) {
      finalizeShot(ctx, prepared, created, { aborted: false, interrupted: false, lastErr: errs[0] || null, preferredId });
      ok++;
      ctx.report({ phase: '分镜视频', detail: '已完成 ' + (ok + fail) + '/' + preparedList.length + ' 镜（成功 ' + ok + ' / 失败 ' + fail + '）' });
    } else if (aborted) {
      // 被停止/中断：只有真正进入过渲染（标过 generating）的分镜才复位；从未开始的分镜保持原状。
      if (started.has(shot.id)) {
        if (prepared.prevStatus === 'done' && prepared.prevVideo) Shots.update(shot.id, { status: 'done', video_path: prepared.prevVideo, error: '' });
        else Shots.update(shot.id, { status: 'pending', video_path: prepared.prevVideo || '', error: '' });
      }
    } else {
      fail++;
      Shots.update(shot.id, { status: 'failed', error: (errs[0] && errs[0].message) ? errs[0].message : '生成失败', video_path: prepared.prevVideo || '' });
      ctx.report({ phase: '分镜视频', detail: '第' + shot.idx + '镜失败：' + ((errs[0] && errs[0].message) || '生成失败') });
    }
  };

  for (const prepared of preparedList) {
    // 硬停止：原逻辑。软停止：只在下一镜开始前生效，让上一镜（含下载/入画检查）跑完；
    // 升级为 abortFlags 是为了工具返回后 Agent 不要继续 assemble_video。此时不在 generate() 内，不会 /interrupt。
    if (aborted || honorSoftStop(ctx) || (ctx.isAborted && ctx.isAborted())) { aborted = true; break; }
    try { await waitComfyFor(ctx, '第' + prepared.shot.idx + '镜'); } catch (e) { if (!renderStopRequested(ctx)) throw e; honorSoftStop(ctx); aborted = true; break; }
    const shot = prepared.shot;
    // ic23：同一镜不重复提交。①非 force 时开跑前再读一次：已被别的调用出完（done 且提示词没变）就跳过；
    // ②单镜锁被别的执行者占着（单镜重生成 / 另一进程）就跳过、留给它：不标 generating、不清候选、不记失败。
    let shotLock = null;
    if (lockOn) {
      const fresh = Shots.get(shot.id);
      if (!force && !redo.has(shot.id) && fresh && fresh.status === 'done' && (fresh.video_prompt_used || '') === (fresh.video_prompt || '')) {
        skippedDone.push(shot.idx);
        finalized.add(shot.id);
        continue;
      }
      const lk = tryAcquireRenderLock(shotRenderLockKey(shot.id), renderLockMeta(ctx, { chapter: title, shotIdx: shot.idx, via: 'chapter-videos' }));
      if (!lk.ok) {
        skippedBusy.push(shot.idx);
        finalized.add(shot.id);
        ctx.report({ phase: '分镜视频', detail: '第' + shot.idx + '镜正由另一执行者生成中，本批跳过（不重复提交）' });
        continue;
      }
      shotLock = lk;
    }
    try {
    started.add(shot.id);
    // 分镜进入渲染时才标 generating（并清掉上一版候选），「生成中」只落在真正在跑的分镜上。
    Shots.update(shot.id, { status: 'generating', video_prompt: prepared.prompt, seed: 0, resolution: prepared.reso, aspect_ratio: prepared.ratio, error: '', prompt_id: '' });
    ctx.report({ phase: '分镜视频', detail: '生成 ' + shot.idx + '/' + runCount + (prepared.shotsN > 1 ? '（×' + prepared.shotsN + ' 候选）' : '') });
    ShotVideos.deleteByShot(shot.id);

    const created = [];
    const errs = [];
    // ic27：上一镜刚在本批出完、选中候选已落定，这时才解析「承接上一镜」首帧。失败只让本镜失败，不停整批。
    let kfOk = true;
    try { await retryWhenComfyBack(ctx, '第' + shot.idx + '镜', () => attachShotKeyframes(ctx, prepared)); } catch (e) {
      kfOk = false;
      errs.push(e);
      ctx.report({ phase: '首尾帧', detail: '第' + shot.idx + '镜首/尾帧准备失败：' + (e && e.message ? e.message : String(e)) });
    }
    let next = kfOk ? 0 : prepared.shotsN;
    const useSyncQaRetry = qaRetries > 0;
    const worker = async () => {
      while (true) {
        const i = next++;
        if (i >= prepared.shotsN || aborted) break;
        if (ctx.isAborted && ctx.isAborted()) { aborted = true; break; }
        try {
          created.push(await renderShotCandidate(ctx, prepared, i, { skipBgQa: useSyncQaRetry }));
        } catch (e) {
          if (ctx.isAborted && ctx.isAborted()) { aborted = true; break; }
          if (e && e.interrupted) { aborted = true; break; }
          errs.push(e);
          ctx.report({ phase: '分镜视频', detail: '分镜 ' + shot.idx + ' 候选 ' + (i + 1) + '/' + prepared.shotsN + ' 失败：' + (e && e.message ? e.message : String(e)) });
        }
      }
    };
    // 同一镜的候选并行度不超过配置的渲染并发；不同分镜之间严格串行。
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, prepared.shotsN)) }, () => worker()));
    let finalCreated = created;
    let preferredId = '';
    let winnerQa = null;
    if (useSyncQaRetry && created.length && !aborted && !(ctx.isAborted && ctx.isAborted())) {
      const qaOut = await runChapterShotQaRetry({
        ctx,
        shot: Shots.get(shot.id) || shot,
        initialCreated: created,
        retries: qaRetries,
        renderMore: (moreIdx) => renderShotCandidate(ctx, prepared, moreIdx, { skipBgQa: true }),
        runQa: (cand) => qaClip(ctx, Shots.get(shot.id) || shot, cand.video_path, cand.id, prepared.references),
        isAborted: () => aborted || !!(ctx.isAborted && ctx.isAborted()),
      });
      finalCreated = qaOut.created;
      preferredId = (qaOut.winner && qaOut.winner.id) || '';
      winnerQa = qaOut.winnerQa || null;
    }
    okByShot.set(shot.id, finalCreated);
    errByShot.set(shot.id, errs);
    finalized.add(shot.id);
    finalizeOne(prepared, preferredId);
    if (winnerQa && preferredId) {
      try { noteQaFailures(ctx.projectId, Shots.get(shot.id) || shot, preferredId, winnerQa); } catch (e) { logger.warn('成片验收记审片意见失败：' + e.message); }
    }
    } finally { if (shotLock) shotLock.release(); }
    if (aborted || honorSoftStop(ctx)) { aborted = true; break; }
  }

  // 被停止/中断时，有分镜的候选没跑满（worker 提前 break），这里兜底收尾：
  // 有成功候选 → done；无成功候选且进入过渲染 → 复位；从未渲染 → 保持原状。
  for (const p of preparedList) {
    if (finalized.has(p.shot.id)) continue;
    finalized.add(p.shot.id);
    finalizeOne(p);
  }

  const remaining = remainingNow();
  const base = { chapter: title, total: all.length, generated: ok + uiGenerated, failed: fail + uiFailed, remaining, ...precheckOut };
  // ic27：本批重出了某镜，而下一镜已出片且首帧承接自它 → 下一镜首帧过期（不自动重出，避免意外占 GPU），只提示。
  try {
    const after = Shots.list(ctx.projectId);
    const exists = (rel) => { const a = resolveProjectPath(ctx.projectId, rel); return !!a && fs.existsSync(a); };
    const staleIdx = after.filter((s) => s.chapter === title && s.first_frame_source === 'prev_shot' && s.status === 'done' && firstFrameStatus(s, after, { exists }).stale).map((s) => s.idx);
    if (staleIdx.length) {
      base.first_frame_stale = staleIdx;
      ctx.report({ phase: '首尾帧', detail: '第' + staleIdx.join('、') + '镜已出片，但首帧承接的上一镜换了选中候选，首帧已过期；需要衔接请对这些镜重新生成候选' });
    }
  } catch (e) { logger.warn('首帧过期检查失败：' + e.message); }
  if (skippedBusy.length) { base.skipped_busy = skippedBusy; base.busy_note = '第' + skippedBusy.join('、') + '镜正由另一执行者生成中，本批没有重复提交；稍后再调用本工具会补齐'; }
  if (skippedDone.length) base.skipped_done = skippedDone;
  if (skippedDialogue.length) {
    base.skipped_dialogue_gate = skippedDialogue;
    base.dialogue_gate_version = DIALOGUE_GATE_VERSION;
    base.dialogue_gate_note = '第' + skippedDialogue.map((x) => x.idx).join('、') + '镜台词没写进 <d>，本批跳过（已出片的继续用旧片），其余照出；补齐 <d> 后再调用本工具会补出。本章不要合成（自动流程 stages.video 见此字段即停、不合成、不续章）';
  }
  if (aborted) return JSON.stringify({ ...base, aborted: true });
  if (waiting.length) return JSON.stringify({ ...base, deferred: waiting.length, note: '有 ' + waiting.length + ' 镜因依赖资产未完成而暂缓' });
  // 出片阶段结束（全部镜头出齐、没有失败/跳过）：让出视频槽位，下一章马上出片（总导 12-10）。
  // 本地 RIFE 插帧要用显卡，导出要插帧的项目不让（none / rife-comfyui 才让：ComfyUI 请求由 ComfyUI 自己排队）。
  if (ctx.jobId && remaining === 0 && !(fail + uiFailed) && !skippedDialogue.length && !skippedBusy.length) {
    try {
      const interp = interpModeOf(ctx.projectId);
      if (interp === 'none' || interp === 'rife-comfyui') {
        const j = Jobs.get(ctx.jobId);
        if (j && j.status === 'running' && !(j.checkpoint && j.checkpoint.renderDoneAt)) {
          markPostRender(ctx.jobId);
          Jobs.update(ctx.jobId, { checkpoint: { ...(j.checkpoint || {}), renderDoneAt: Date.now() } });
          base.gpu_released = '出片阶段结束，视频槽位让出给下一章；本任务后面的字幕对时、音轨核对改用 CPU';
          ctx.report({ phase: '出片结束', detail: base.gpu_released });
        }
      }
    } catch (e) { logger.warn('出片结束让出槽位失败（不影响本章）：' + e.message); }
  }
  return JSON.stringify(base);
}

async function hAssembleVideo(ctx, args) {
  // 只有显式传了 chapter 才按章合并（不传 = 整片合并，沿用原行为）；
  // 章节引用同样支持标题或 id —— 之前过滤分镜只按标题、找 BGM 却按「标题或 id」，
  // 传 id 时会报「章节没有已完成的分镜视频」，而该章其实有片子。
  const ch = (args && args.chapter) ? chapterByRef(ctx, args.chapter) : null;
  const chapter = ch ? ch.title : '';
  // 顺序：先章节 seq 再章内 idx（多章合并时按全局 idx 会交叉成「第1章第1镜、第2章第1镜…」）
  let done = Shots.listInNarrativeOrder(ctx.projectId).filter((s) => s.video_path && s.status === 'done');
  if (chapter) done = done.filter((s) => s.chapter === chapter);
  // T2 第3批 v6（总导 14:45 第1条、15:00、15:12 裁定，草案）：合成闸。Agent 直调 assemble_video、阶段任务 stages.video、换配乐重合成
  // hApplyChapterMusic 都走到这里；放在字幕识别、ffmpeg 合并、交付复制之前。① 被台词门跳过 → 拦；③ 没出完片的镜：按章 → 拦，
  // 整片 → 只提醒、没出完的章整章跳过不拼残片（done 换成 gateRes.assemble）；② 成片缺台词 → 只提醒。提醒写进度、<成片名>.合成闸提醒.json 和结果。
  if (ch) {
    const st = checkStaleForExport(Projects.get(ctx.projectId), ch, Shots.list(ctx.projectId).filter((s) => s.chapter === chapter));
    if (st.block) throw Object.assign(new Error(st.text), { code: 'STORYBOARD_STALE' });
    if (st.stale) ctx.report({ phase: '剧本已变、分镜过期', detail: chapter + '：' + st.text });
  }
  const gateRes = assertAssembleGate(Shots.list(ctx.projectId).filter((s) => !chapter || s.chapter === chapter), done, '合成（assemble_video）', { whole: !chapter });
  // v6：闸挪到「没有已完成的分镜」检查之前，整章都没出完时按章报 ③（stages.video 才能标「待补镜」）；原来的报错文字不变。
  done = gateRes.assemble;
  if (!done.length) throw new Error(chapter ? ('章节「' + chapter + '」没有已完成的分镜视频') : ('没有已完成的分镜视频' + (gateRes.pendingChapters.length ? '。' + pendingChaptersText(gateRes.pendingChapters) : '')));
  // Rule 22：enable_bgm 开启且按章合成时，拦截从未配乐（无 music_path、无 cues、非 silence）的章节
  if (ch) {
    const bgmCheck = checkChapterBgmReady(ctx.project, ch, { exists: (rel) => { const abs = resolveProjectPath(ctx.projectId, rel); return !!(abs && fs.existsSync(abs)); }, allowNoBgm: !!(args && args.allow_no_bgm === true) });
    if (!bgmCheck.ok) throw Object.assign(new Error(bgmCheck.reason), { code: bgmCheck.code, status: 409 });
  }
  if (gateRes.pendingChapters.length) ctx.report({ phase: '待补镜', detail: pendingChaptersText(gateRes.pendingChapters) });
  if (gateRes.warnings.length) ctx.report({ phase: '台词门提醒', detail: assembleGateWarnText(gateRes.warnings) });
  // 本章选用片没验收的镜：只提醒不拦（总导 12-12）
  if (args && args.chapter) { try { const { pendingClipQa } = await import('./clip-qa.js'); const pq = pendingClipQa(ctx.projectId, args.chapter); if (pq.length) ctx.report({ phase: '有镜未验收', detail: '第' + pq.map((x) => x.idx).join('、') + '镜的选用片还没过成片验收（只提醒）' }); } catch { /* 提醒失败不挡导出 */ } }
  { const nu = newerUnselected(done); if (nu.length) { ctx.report({ phase: '选用提醒', detail: newerUnselectedText(nu) }); logger.warn('合成：' + newerUnselectedText(nu)); } }
  try {
    const sr = sharedFirstFrameRuns(done, { trimOf: (s) => ShotVideos.leadInInfoOfShot(s).trim });
    const sw = sharedFirstFrameWarnText(sr);
    if (sw) { ctx.report({ phase: '首帧底图重复提醒', detail: sw }); logger.warn('合成：' + sw); }
  } catch { /* 提醒失败不挡导出 */ }
  // 作废镜已被 listInNarrativeOrder 排除；这里只数一下，写进结果，方便核对「合成用了几镜、跳过了几镜」。
  const obsoleteSkipped = Shots.list(ctx.projectId, { includeObsolete: true }).filter((s) => s.status === 'obsolete' && (!chapter || s.chapter === chapter)).length;
  // 承接过期（上一镜 / 上一集末镜换了选片或重出）：只提醒，照常合（剪掉的 22 帧本来就不进成片，接缝处可能不严丝合缝）
  try {
    const nar = Shots.listInNarrativeOrder(ctx.projectId); const as = Assets.list(ctx.projectId);
    const stale = done.map((s) => ({ s, lc: leadInContext(ctx.projectId, s, { narrative: nar, assets: as }) })).filter((x) => x.lc.stale);
    if (stale.length) ctx.report({ phase: '承接上一镜', detail: stale.map((x) => (x.s.chapter || '') + '第' + x.s.idx + '镜').join('、') + ' 开头承接的上一镜换了选片或重出了，接缝可能对不上；要无缝请重出这些镜' });
  } catch (e) { logger.warn('承接过期检查失败：' + e.message); }
  // 承接上一镜 22 帧的候选：先剪掉开头 22 帧再合（lead-in.js），字幕对时、配乐都按剪好的文件走
  let inputs = (await assemblyInputsFor(done, (rel) => resolveProjectPath(ctx.projectId, rel), (s) => ShotVideos.leadInOfShot(s))).filter(Boolean);
  const base = chapter ? slugify(ctx.project.name) + '_' + slugify(chapter) : slugify(ctx.project.name);
  const outRel = 'exports/' + base + '_' + uid().slice(0, 8) + '.mp4';
  const outAbs = resolveProjectPath(ctx.projectId, outRel);
  // 无台词镜里模型自带的人声：合成前去掉（silent-voice.js），原片不动
  inputs = (await devoiceSilentShots({ projectId: ctx.projectId, chapter, shots: done, inputs, exportRel: outRel, report: (d) => ctx.report({ phase: '无台词镜去人声', detail: d }) })).inputs;
  inputs = (await applyPanelOverlays({ projectId: ctx.projectId, chapter, shots: done, inputs, report: (d) => ctx.report({ phase: '光幕合成', detail: d }) })).inputs;
  if (chapter) await writeExportTimeline({ projectId: ctx.projectId, chapter, exportRel: outRel, shots: done, inputs, probe: probeVideoInfo });   // 成片时间线（总导 12-15）
  // 背景音乐：仅按章合并时，把该章已生成的 BGM 垫底混入
  let music;
  if (ch) {
    // 没有 cue 表时与原来一样（只认 music_path）；有 cue 表时带上各段曲目，mergeVideos 按 cue 切曲 / 撤乐。
    music = chapterMusicForMerge(ch, { getAsset: (id) => Assets.get(id), resolvePath: (rel) => resolveProjectPath(ctx.projectId, rel), exists: (p) => fs.existsSync(p) });
  }
  ctx.report({ phase: '导出', detail: '合并 ' + inputs.length + ' 段视频' + (music ? '（垫入背景音乐）' : '') });
  // 字幕：项目开启「自动添加字幕」时生成。文本只取镜头 dialogue 字段；
  // whisper 只用于对时，失败必须停下，不得回退 ASR / <d> / narration。
  // 字幕是烧进画面的，无法从成片里再去掉 → 同时单独合一份不带字幕的版本，供下载时二选一。
  let subtitles = '';
  if (ctx.project.enable_subtitles !== false) {
    const r = await resolveSubtitles({
      projectId: ctx.projectId,
      chapter,
      inputs,
      shots: done,
      isAborted: ctx.isAborted,
      onProgress: (d) => ctx.report({ phase: '字幕', detail: d }),
    });
    subtitles = r.srt;
    { const latin = String(subtitles || '').split(/\r?\n/).map(latinInChinese).filter(Boolean); if (latin.length) ctx.report({ phase: '字幕提醒', detail: '字幕里汉字夹小写字母 ' + latin.length + ' 处：' + latin.slice(0, 5).join('、') + '（台词栏要写成片实念的字）' }); }
    if (!subtitles) {
      ctx.report({ phase: '字幕', detail: 'dialogue 为空，成片不烧录字幕' });
    }
  }
  const noSubRel = outRel.replace(/(\.[^.]+)$/, '_nosub$1');
  const canvas = ((ctx.project && ctx.project.context) || {}).export_canvas === 'source' ? 'source' : '1080';
  await mergeVideos(inputs, outAbs, { music, isAborted: ctx.isAborted, subtitles, canvas });
  let srtRel = '';
  if (subtitles) {
    await mergeVideos(inputs, resolveProjectPath(ctx.projectId, noSubRel), { music, isAborted: ctx.isAborted, canvas });
    // 附带一份 SRT 字幕文件：不进成片列表，只作为「下载字幕」按钮的素材
    srtRel = outRel.replace(/\.[^.]+$/, '.srt');
    fs.writeFileSync(resolveProjectPath(ctx.projectId, srtRel), subtitles, 'utf8');
  }
  // v5/v6 合成闸提醒报告（② 缺台词的镜、整片跳过的章）：和 SRT 一样只是旁边的附件，不进成片列表；没有提醒时不写。
  let gateReportRel = '';
  if (assembleGateReportNeeded(gateRes)) {
    gateReportRel = outRel.replace(/\.[^.]+$/, '.合成闸提醒.json');
    fs.writeFileSync(resolveProjectPath(ctx.projectId, gateReportRel), JSON.stringify(assembleGateReport({ chapter, exportPath: outRel, warnings: gateRes.warnings, pendingChapters: gateRes.pendingChapters }), null, 1), 'utf8');
  }
  // 交付目录：按章成片写出成功后，若本项目启用了交付，就把主成片 export_path 复制成 EP<N>.mp4。
  // 帧率收尾（总导 11-26）：裁 1088→1080，按项目设置插到 30 帧（RIFE 用显卡，过 GPU 闸门）
  const fpsNotes = [];
  for (const rel of [outRel, subtitles ? noSubRel : ''].filter(Boolean)) {
    try { const f = await finalizeExport(ctx.projectId, resolveProjectPath(ctx.projectId, rel), { report: (p) => ctx.report(p), runGpu: (fn) => withGpuAccess(fn, { jobId: ctx.jobId, what: 'RIFE 插帧' }), isAborted: ctx.isAborted }); fpsNotes.push(f.note); }
    catch (e) { fpsNotes.push('帧率收尾失败（成片保持原样）：' + e.message); ctx.report({ phase: '插帧', detail: '失败：' + e.message }); }
  }
  // 只报错、不拦：deliverChapterExport 永不抛异常，失败只写日志 + 播报「交付失败」，合成结果照常返回。
  // 返回给模型的只有状态和 EP 号，不带本机路径。
  let delivery;
  if (ch) {
    const d = await deliverChapterExport({ projectId: ctx.projectId, chapterTitle: chapter, exportRel: outRel, source: 'assemble_video' });
    if (d.status === 'failed') ctx.report({ phase: '交付失败', detail: 'EP' + (d.ep == null ? '?' : d.ep) + '：' + (d.error || '未知错误') });
    else if (d.status === 'ok') ctx.report({ phase: '导出', detail: '已交付 EP' + d.ep + (d.result && d.result.unchanged ? '（内容未变）' : '') });
    if (d.status !== 'skipped' || d.ep != null) delivery = { status: d.status, ep: d.ep };
    // 清旧版（Andy 11-28）：本章插帧没失败、交付没失败，同一章更早的导出删掉只留这一版
    if (d.status !== 'failed' && !fpsNotes.some((n) => /失败|没跑成/.test(String(n)))) {
      try { const pr = pruneOlderChapterExports(ctx.projectId, outRel); if (pr.deleted.length) ctx.report({ phase: '导出', detail: '清掉同章旧导出 ' + pr.deleted.length + ' 个文件' }); } catch (e) { logger.warn('清旧导出失败：' + e.message); }
    }
  }
  return JSON.stringify({ export_path: outRel, fps: fpsNotes, shots: done.length, chapter: chapter || null, music: !!music, subtitled: !!subtitles, nosub_path: subtitles ? noSubRel : '', srt_path: srtRel, ...(obsoleteSkipped ? { obsolete_skipped: obsoleteSkipped } : {}), ...(delivery ? { delivery } : {}), ...(gateRes.warnings.length ? { dialogue_gate_warnings: gateRes.warnings.map((w) => ({ chapter: w.chapter, idx: w.idx, shot_id: w.shot_id })) } : {}), ...(gateRes.pendingChapters.length ? { pending_chapters: gateRes.pendingChapters.map((p) => ({ chapter: p.chapter, count: p.count, idx: p.shots.map((b) => b.idx) })) } : {}), ...(gateReportRel ? { dialogue_gate_report: gateReportRel } : {}) });
}

// ===== 成片后期（ic32）=====
// 心声配音：真合成走 clone_voice 同一个 tts_clone 工作流（synthesizeClone，经 withGpuAccess 过 GPU 闸门），
// 同一句 + 同一声线只合成一次（post/os_dub/<hash> 缓存）。IC_POST_TTS_MOCK=1 或 config.post.ttsMock=true 时
// 不调任何外部服务，生成一段 880Hz 提示音代替（开发实例 / 端到端测试用，便于实测位置）。
function postTtsMock(ctx) {
  return process.env.IC_POST_TTS_MOCK === '1' || !!(ctx.cfg && ctx.cfg.post && ctx.cfg.post.ttsMock);
}

function makePostSynthesizer(ctx) {
  const assets = Assets.list(ctx.projectId);
  const mock = postTtsMock(ctx);
  return async ({ speaker, text, winLen }) => {
    const vs = voiceSampleFor(speaker, assets);
    if (!vs || !vs.voice_ref) return null;
    const key = createHash('sha1').update(String(vs.voice_ref) + '\n' + String(text) + (mock ? '\nmock' : '')).digest('hex').slice(0, 16);
    const relBase = 'post/os_dub/' + key;
    for (const ext of ['.wav', '.flac', '.mp3']) {
      const abs = resolveProjectPath(ctx.projectId, relBase + ext);
      if (abs && fs.existsSync(abs) && fs.statSync(abs).size > 0) return abs;
    }
    if (mock) {
      const abs = resolveProjectPath(ctx.projectId, relBase + '.wav');
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const chars = String(text).replace(/[\s，。、,.!！?？…：:；;“”"']/g, '').length;
      const d = Math.max(0.8, Math.min(Number(winLen) || 3, chars / 4.5));
      await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=44100:duration=' + d.toFixed(3), '-af', 'volume=0.35', '-ac', '1', abs], { timeoutMs: 60_000 });
      return abs;
    }
    const refAbs = resolveProjectPath(ctx.projectId, vs.voice_ref);
    if (!refAbs || !fs.existsSync(refAbs)) return null;
    const rel = await synthesizeClone(ctx, { text, refAbs, filenamePrefix: 'post_os/' + key.slice(0, 8), targetRelPath: relBase });
    return resolveProjectPath(ctx.projectId, rel);
  };
}

async function hPostProduceChapter(ctx, args) {
  const ch = chapterByRef(ctx, args && args.chapter);
  const chapter = ch.title;
  const done = Shots.listInNarrativeOrder(ctx.projectId).filter((s) => s.video_path && s.status === 'done' && s.chapter === chapter);
  if (!done.length) throw new Error('章节「' + chapter + '」没有已完成的分镜视频');
  let inputs = await assemblyInputsFor(done, (rel) => resolveProjectPath(ctx.projectId, rel), (s) => ShotVideos.leadInOfShot(s));
  const missing = done.filter((s, i) => !inputs[i] || !fs.existsSync(inputs[i])).map((s) => s.idx);
  if (missing.length) throw new Error('第' + missing.join('、') + '镜的视频文件不存在');
  const project = Projects.get(ctx.projectId);
  const options = { ...readPostSettings(project), ...((args && typeof args.options === 'object' && args.options) || {}) };
  const music = chapterMusicForMerge(ch, { getAsset: (id) => Assets.get(id), resolvePath: (rel) => resolveProjectPath(ctx.projectId, rel), exists: (p) => fs.existsSync(p) });
  const base = slugify(project.name) + '_' + slugify(chapter) + '_后期_' + uid().slice(0, 8);
  const outRel = 'exports/' + base + '.mp4';
  const nosubRel = 'exports/' + base + '_nosub.mp4';
  const srtRel = 'exports/' + base + '.srt';
  const workRel = 'post/' + base;
  const workAbs = resolveProjectPath(ctx.projectId, workRel);
  inputs = (await devoiceSilentShots({ projectId: ctx.projectId, chapter, shots: done, inputs, exportRel: outRel, report: (d) => ctx.report({ phase: '无台词镜去人声', detail: d }) })).inputs;
  inputs = (await applyPanelOverlays({ projectId: ctx.projectId, chapter, shots: done, inputs, report: (d) => ctx.report({ phase: '光幕合成', detail: d }) })).inputs;
  if (chapter) await writeExportTimeline({ projectId: ctx.projectId, chapter, exportRel: outRel, shots: done, inputs, probe: probeVideoInfo });   // 成片时间线（总导 12-15）
  ctx.report({ phase: '后期', detail: chapter + '：' + done.length + ' 镜' });
  const r = await runChapterPost({
    inputs, shots: done, music, options,
    workDir: workAbs,
    outAbs: resolveProjectPath(ctx.projectId, outRel),
    nosubAbs: resolveProjectPath(ctx.projectId, nosubRel),
    srtAbs: resolveProjectPath(ctx.projectId, srtRel),
    synthesize: makePostSynthesizer(ctx),
    report: (p) => ctx.report(p),
    isAborted: ctx.isAborted,
  });
  const report = { chapter, export_path: outRel, shots: done.length, tts_mock: postTtsMock(ctx), created_at: new Date().toISOString(), ...r };
  fs.writeFileSync(path.join(workAbs, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  // 中间文件默认清掉（IC_POST_KEEP_WORK=1 保留，便于实测核对）
  if (process.env.IC_POST_KEEP_WORK !== '1') {
    for (const f of ['01_concat.mp4', '02_edited.mp4']) { try { fs.rmSync(path.join(workAbs, f), { force: true }); } catch {} }
  }
  const fpsNotes = [];
  for (const rel of [outRel, r.subtitle_cues ? nosubRel : ''].filter(Boolean)) {
    try { const f = await finalizeExport(ctx.projectId, resolveProjectPath(ctx.projectId, rel), { report: (p) => ctx.report(p), runGpu: (fn) => withGpuAccess(fn, { jobId: ctx.jobId, what: 'RIFE 插帧' }), isAborted: ctx.isAborted }); fpsNotes.push(f.note); }
    catch (e) { fpsNotes.push('帧率收尾失败（成片保持原样）：' + e.message); ctx.report({ phase: '插帧', detail: '失败：' + e.message }); }
  }
  let delivery;
  if (r.options.deliver) {
    const d = await deliverChapterExport({ projectId: ctx.projectId, chapterTitle: chapter, exportRel: outRel, source: 'post_produce_chapter' });
    if (d.status === 'failed') ctx.report({ phase: '交付失败', detail: 'EP' + (d.ep == null ? '?' : d.ep) + '：' + (d.error || '未知错误') });
    else if (d.status === 'ok') ctx.report({ phase: '后期', detail: '已交付 EP' + d.ep });
    delivery = { status: d.status, ep: d.ep, reason: d.reason || '' };
  }
  return JSON.stringify({
    export_path: outRel, fps: fpsNotes, srt_path: r.subtitle_cues ? srtRel : '', nosub_path: r.subtitle_cues ? nosubRel : '', report_path: workRel + '/report.json',
    shots: done.length, total_before: r.total_before, total_after: r.total_after, removed_sec: r.removed_sec,
    mute_windows: r.mute_windows.length, dubs: r.dubs.length, gaps_cut: r.gaps_cut.length, subtitle_cues: r.subtitle_cues, bgm: r.bgm,
    issues: r.issues, ...(delivery ? { delivery } : {}),
  });
}

function chapterByRef(ctx, ref) {
  const title = String(ref || ctx.chapter || '').trim();
  if (!title) throw new Error('请指定章节 chapter');
  const ch = Chapters.list(ctx.projectId).find((c) => c.title === title || c.id === title);
  if (!ch) throw new Error('章节不存在：' + title);
  return ch;
}

// ===== 康康合集曲库选曲（2026-11-16）=====
// 章节配乐从 kim-bgm\完整版 里按《康康合集-BGM情绪与使用指南》选：music_id 可以直接写曲目编号 / 曲名 / 文件名，
// 不要求 Agent 先拿到素材库资产 id。此前 apply_chapter_music 只认资产 uuid、set_chapter_music 又不校验，
// Agent 写了 "17-Groovy Hammond" 被原样存下，到应用时才报「背景音乐不存在」，成片没有垫乐。
// 素材库里没有这首时，把曲库文件复制进项目 assets/music/ 并登记为 music 资产；原曲只读不改。
// 映射表路径可用 IC_BGM_MAP 覆盖；文件缺失时 bgmLibrary() 返回 null，各处退回原行为。
const bgmCfg = () => { try { return loadConfig(); } catch { return {}; } };
const bgmMapPath = () => bgmMapFile({ root: ROOT, cfg: bgmCfg() });
export function bgmLibrary() { return loadBgmLibrary({ root: ROOT, cfg: bgmCfg() }); }

function musicAssetHasAudio(ctx, a) {
  if (!a || !a.audio_path) return false;
  try { const abs = resolveProjectPath(ctx.projectId, a.audio_path); return !!(abs && fs.existsSync(abs)); } catch { return false; }
}

// 曲库曲目 → 本项目 music 资产（已登记且音频在就复用；否则复制文件并登记）。
// 曲库原曲只读：项目里放硬链接（同一份数据，不占第二份空间；Andy 11-28「只登记路径，不复制文件」）。
// 硬链接做不了（跨盘等）时：allowCopy 才退回复制，否则抛错写明原因。
function linkLibraryFile(src, dst, { allowCopy = false } = {}) {
  try { fs.linkSync(src, dst); return 'link'; }
  catch (e) {
    if (!allowCopy) throw new Error('曲库文件做不了硬链接（' + e.message + '）：' + src);
    fs.copyFileSync(src, dst); return 'copy';
  }
}

function ensureLibraryMusicAsset(ctx, map, hit, { allowCopy = true, preferred = false } = {}) {
  const { track, file } = hit;
  const stem = file.asset_name || String(file.file).replace(/\.[^.]+$/, '');
  const existing = Assets.list(ctx.projectId, 'music').find((a) => (a.name === stem || a.name === file.file) && musicAssetHasAudio(ctx, a));
  if (existing) return existing;
  const src = libraryFileAbs(map, file);
  if (!src) throw new Error('曲库文件不存在：' + file.file + '（曲库目录 ' + map.library_dir + '）。请换一首，或让人工核对曲库。');
  const sha = sha256File(src);
  if (file.sha256 && sha !== file.sha256) throw new Error('曲库文件与映射表登记的不一致：' + file.file + '。为避免用错版本已停止，请人工核对曲库后重新生成映射表。');
  const ext = (path.extname(file.file) || '.mp3').toLowerCase();
  const rel = 'assets/music/kangkang_' + track.no + '_' + sha.slice(0, 8) + ext;
  const dst = resolveProjectPath(ctx.projectId, rel);
  if (!dst) throw new Error('无法定位项目音乐目录');
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  let need = true;
  try { need = fs.statSync(dst).size !== fs.statSync(src).size; } catch {}
  if (need) { try { fs.rmSync(dst, { force: true }); } catch {} linkLibraryFile(src, dst, { allowCopy }); }
  const id = upsertMusicAsset(ctx, stem, { audio_path: rel, description: (preferred ? '【首选】' : '') + trackDescription(track), max_duration: durationSeconds(file.duration), source: 'uploaded', status: 'done', error: '',
    params: { bgm_library: { no: track.no, file: file.file, preferred: !!preferred } } });
  return Assets.get(id);
}

// music_id 的统一解析：资产 id → 素材库同名 music 资产 → 康康合集曲库（编号 / 曲名 / 文件名）。
// 对不上直接抛带指引的错误（列出可选编号），让 Agent 当场改正，而不是把错的 id 存下来。
function resolveMusicRef(ctx, ref) {
  const raw = String(ref == null ? '' : ref).trim();
  if (!raw) throw new Error('背景音乐不存在：缺少 music_id');
  const byId = Assets.get(raw);
  if (byId && byId.project_id === ctx.projectId && byId.category === 'music') return { asset: byId, by: 'asset-id' };
  const byName = Assets.list(ctx.projectId, 'music').filter((a) => a.name === raw);
  if (byName.length === 1) return { asset: byName[0], by: 'asset-name' };
  const map = bgmLibrary();
  const hit = map ? matchLibraryTrack(map, raw) : null;
  if (hit && hit.ambiguous) throw new Error('「' + raw + '」同时对上多首：' + hit.ambiguous.map(trackLabel).join('、') + '。请把 music_id 写成两位编号。');
  if (hit) return { asset: ensureLibraryMusicAsset(ctx, map, hit), by: 'library:' + hit.by, track: hit.track, file: hit.file };
  throw new Error('背景音乐不存在：' + raw + '。' + (map
    ? 'music_id 请填康康合集曲目编号（两位数，如 "17"）、曲名或曲库文件名，也可填素材库 music 资产 id。可选曲目：' + libraryCatalogLine(map) + '。'
    : 'music_id 请填素材库 music 资产的 id 或名字（list_assets(category="music") 可查）。'));
}

// caption 里写了「选曲：17｜Groovy Hammond」却没传 music_id 时的兜底（编号与曲名必须同时对上，见 pickFromCaption）。
function pickLibraryFromCaption(ctx, caption) {
  const map = bgmLibrary();
  const hit = map ? pickFromCaption(map, caption) : null;
  if (!hit) return null;
  return { asset: ensureLibraryMusicAsset(ctx, map, hit), by: 'library:caption', track: hit.track, file: hit.file, ref: hit.track.no };
}

// 把选定的曲子绑定为章节背景音乐：music_path 指向音频，music_prompt 里记真实资产 id + Agent 原始写法。
// hAssembleVideo 只看 music_path，所以绑定后任何一次合成都会垫入。
function bindChapterMusic(ctx, ch, prompt, picked, ref) {
  if (!musicAssetHasAudio(ctx, picked.asset)) throw new Error('该背景音乐还没有音频文件：' + (picked.asset.name || picked.asset.id));
  const p = (prompt && typeof prompt === 'object') ? prompt : {};
  const payload = {
    caption: String(p.caption || ''), lyrics: String(p.lyrics || ''), duration: Number(p.duration) || 0,
    music_id: picked.asset.id, music_ref: String(ref || picked.asset.id), music_name: picked.asset.name,
  };
  // cue 表（set_chapter_music_cues）跟着章节走：换主曲不清掉已写好的 cue 表。
  let keepCues = Array.isArray(p.cues) ? p.cues : null;
  if (!keepCues) { try { const old = JSON.parse(ch.music_prompt || '{}'); if (old && Array.isArray(old.cues)) keepCues = old.cues; } catch {} }
  if (keepCues && keepCues.length) payload.cues = keepCues;
  if (picked.track) payload.library_track = trackLabel(picked.track);
  Chapters.update(ch.id, { music_prompt: JSON.stringify(payload), music_path: picked.asset.audio_path });
  return payload;
}

// 「静音」是合法选项（2026-11-18）：深情对话、生离死别、情绪逼近高潮，或指南里没有对应情绪时，本章不垫 BGM。
// 记成 music_id="silence"，清空 music_path（hAssembleVideo 只看 music_path，所以合成时不垫乐）；music_prompt 其余字段原样保留。
const SILENCE_MUSIC_IDS = new Set(['silence', '静音']);
export function isSilenceMusicId(v) { return SILENCE_MUSIC_IDS.has(String(v == null ? '' : v).trim().toLowerCase()); }
function bindChapterSilence(ch, caption) {
  let prev = {};
  try { prev = JSON.parse(ch.music_prompt || '{}') || {}; } catch {}
  if (typeof prev !== 'object' || Array.isArray(prev)) prev = {};
  const payload = { ...prev, caption: String(caption || ''), lyrics: '', duration: 0, music_id: 'silence', music_ref: 'silence', music_name: '静音' };
  delete payload.library_track;
  Chapters.update(ch.id, { music_prompt: JSON.stringify(payload), music_path: '' });
  return { chapter: ch.title, caption: payload.caption, music_id: 'silence', bound: true, silence: true, note: '已记下本章静音：合并成片时不垫 BGM，只留现场声和对白。不要再调用 generate_music。' };
}

async function hSetChapterMusic(ctx, args) {
  const ch = chapterByRef(ctx, args && args.chapter);
  const musicId = String((args && args.music_id) || '').trim();
  const caption = String((args && args.caption) || '').trim();
  const lyrics = String((args && args.lyrics) || '').trim();
  const duration = (args && args.duration != null) ? Number(args.duration) : 0;
  if (!caption && !musicId) throw new Error('请提供 music_id（康康合集曲目编号，如 "17"；或素材库 music 资产 id）或音乐风格描述 caption');
  // 2026-11-18：不设默认曲；选曲必须在 caption 里写明情绪类别和理由（含静音）。
  if (musicId && !caption) throw new Error('选曲必须写 caption：「情绪类别：<指南快速选曲里的类别>｜选曲：NN｜曲名（或「静音」）｜理由：…」');
  if (isSilenceMusicId(musicId)) return JSON.stringify(bindChapterSilence(ch, caption));
  const base = { caption, lyrics, duration };
  let picked = null;
  let ref = musicId;
  if (musicId) {
    picked = resolveMusicRef(ctx, musicId); // 对不上就抛错：不再把无效 music_id 原样存下
  } else {
    try { picked = pickLibraryFromCaption(ctx, caption); } catch { picked = null; }
    if (picked) ref = picked.ref;
  }
  if (!picked) {
    Chapters.update(ch.id, { music_prompt: JSON.stringify(base) });
    return JSON.stringify({ chapter: ch.title, caption, lyrics, duration });
  }
  const payload = bindChapterMusic(ctx, ch, base, picked, ref);
  return JSON.stringify({
    chapter: ch.title, caption, lyrics, duration,
    music_id: payload.music_id, music_name: payload.music_name, library_track: payload.library_track, music_path: picked.asset.audio_path,
    bound: true, note: '已选定并绑定为本章背景音乐，合并成片（assemble_video / 视频阶段）时自动垫入；不要再调用 generate_music 现场生成。',
  });
}

// 该章已选定曲目（music_prompt.music_id / music_ref，或 caption 里的「选曲：NN｜曲名」）→ 绑定并返回结果 JSON；
// 没有选定返回 null。写了 music_id 却解析不了 → 抛错（视频阶段会记成「背景音乐失败（不影响成片）」并带上原因）。
function bindSelectedMusicForChapter(ctx, args) {
  const ch = chapterByRef(ctx, args && args.chapter);
  let prompt = {};
  try { prompt = JSON.parse(ch.music_prompt || '{}') || {}; } catch {}
  if (typeof prompt !== 'object') prompt = {};
  // 选定静音：不绑定、不调用 MiniMax，也不从 caption 猜曲子。
  if (isSilenceMusicId(prompt.music_id)) {
    return JSON.stringify({ chapter: ch.title, silence: true, source: 'selected', generated: false, note: '本章已选定静音：不垫 BGM，只留现场声和对白；未调用 MiniMax。' });
  }
  const refs = [...new Set([prompt.music_id, prompt.music_ref].map((x) => String(x || '').trim()).filter(Boolean))];
  let picked = null; let ref = ''; let firstErr = null;
  for (const r of refs) {
    try { picked = resolveMusicRef(ctx, r); ref = String(prompt.music_ref || r); break; } catch (e) { firstErr = firstErr || e; }
  }
  if (!picked && refs.length) throw firstErr;
  if (!picked) {
    picked = pickLibraryFromCaption(ctx, prompt.caption);
    if (picked) ref = picked.ref;
  }
  if (!picked) return null;
  const payload = bindChapterMusic(ctx, ch, prompt, picked, ref);
  return JSON.stringify({
    chapter: ch.title, music_path: picked.asset.audio_path, asset_id: payload.music_id, music_name: payload.music_name, library_track: payload.library_track,
    source: 'selected', generated: false, note: '已按 set_chapter_music 选定的曲目绑定本章背景音乐，未调用 MiniMax；合并成片时自动垫入。',
  });
}

async function applyLibraryMusicForChapter(ctx, args) {
  // 走到这里 = 本章没有选定曲目（已选定的在 hGenerateMusic 开头就绑定了），也没明确要求生成。
  // Andy 11-28：默认走曲库，只在映射表 default_pool 里按本章情绪挑一首绑定；不调用 MiniMax。
  const ch = chapterByRef(ctx, args && args.chapter);
  if (ch.music_path) {
    try {
      const abs = resolveProjectPath(ctx.projectId, ch.music_path);
      if (abs && fs.existsSync(abs)) return JSON.stringify({ chapter: ch.title, music_path: ch.music_path, skipped: true, note: '本章已有背景音乐' });
    } catch {}
  }
  const map = bgmLibrary();
  if (!map) return JSON.stringify({ chapter: ch.title, skipped: true, note: '曲库映射表读不到（' + bgmMapPath() + '），本章没配乐。请人工核对映射表路径（IC_BGM_MAP / 设置 bgm.mapFile）。不会调用 MiniMax。' });
  const pick = await pickDefaultTrack({ map, chapter: ch, cfg: ctx.cfg, llmCfg: ctx.cfg && ctx.cfg.llm && ctx.cfg.llm.baseUrl ? ctx.cfg.llm : null });
  if (!pick) return JSON.stringify({ chapter: ch.title, skipped: true, note: '曲库里没有曲目，本章没配乐。不会调用 MiniMax。' });
  const picked = resolveMusicRef(ctx, pick.no);
  let prompt = {};
  try { prompt = JSON.parse(ch.music_prompt || '{}') || {}; } catch {}
  if (typeof prompt !== 'object' || Array.isArray(prompt)) prompt = {};
  const tr = picked.track || {};
  prompt.caption = prompt.caption || ('情绪类别：' + (tr.emotion || '') + '｜选曲：' + pick.no + '｜' + (tr.title || '') + '｜理由：' + (pick.preferred ? '首选曲目' : '首选都对不上，按指南从其余曲目') + '按本章情绪自动挑选（' + (pick.by === 'llm' ? 'LLM' : '关键词') + '）' + (pick.reason ? '：' + pick.reason : ''));
  const payload = bindChapterMusic(ctx, ch, prompt, picked, pick.no);
  return JSON.stringify({
    chapter: ch.title, music_path: picked.asset.audio_path, asset_id: payload.music_id, music_name: payload.music_name, library_track: payload.library_track,
    source: 'library-default', picked_by: pick.by, preferred: !!pick.preferred, reason: pick.reason || '', generated: false,
    note: '本章没有选定曲目：已按情绪从曲库' + (pick.preferred ? '首选' : '其余曲目') + '里挑了 ' + pick.no + ' ' + (tr.title || '') + ' 绑定为背景音乐，未调用 MiniMax。要换曲用 set_chapter_music；要新生成须明确 mode="generate"。',
  });
}

// 章节 cue 表（2026-11-18）：校验 → 逐条把曲目解析成素材库资产（与 set_chapter_music 同一套 resolveMusicRef）→ 存进 music_prompt.cues。
// 不改 music_path（主曲照旧）；合成时由 chapterMusicForMerge 读出、mergeVideos 执行。
async function hSetChapterMusicCues(ctx, args) {
  const ch = chapterByRef(ctx, args && args.chapter);
  if (!Array.isArray(args && args.cues)) throw new Error('请提供 cues 数组（传 [] 表示清空 cue 表）');
  const cues = normalizeCues(args.cues);
  let prompt = {};
  try { prompt = JSON.parse(ch.music_prompt || '{}') || {}; } catch {}
  if (typeof prompt !== 'object' || Array.isArray(prompt)) prompt = {};
  const stored = cues.map((c) => {
    if (c.music_id === CUE_SILENCE) { const { asset_id, music_name, ...rest } = c; return rest; }
    const picked = resolveMusicRef(ctx, c.music_id);
    if (!musicAssetHasAudio(ctx, picked.asset)) throw new Error('cue 曲目还没有音频文件：' + c.music_id);
    return { ...c, asset_id: picked.asset.id, music_name: picked.asset.name };
  });
  if (stored.length) prompt.cues = stored; else delete prompt.cues;
  // 乐句循环点（B_v2）：不传保留，传 [] 清空；"main"/"主曲" 指本章主曲。
  if (Array.isArray(args.loops)) {
    const loops = args.loops.map((l, i) => {
      const ref = String((l && l.music_id) || '').trim();
      if (!ref) throw new Error('loops 第 ' + (i + 1) + ' 条缺少 music_id');
      const norm = normalizeLoop(l, ref);
      if (/^(main|主曲)$/i.test(ref)) {
        if (!prompt.music_id) throw new Error('本章还没有主曲，不能登记主曲循环点');
        return { ...norm, asset_id: prompt.music_id, music_name: prompt.music_name || '' };
      }
      const picked = resolveMusicRef(ctx, ref);
      return { ...norm, asset_id: picked.asset.id, music_name: picked.asset.name };
    });
    if (loops.length) prompt.loops = loops; else delete prompt.loops;
  }
  Chapters.update(ch.id, { music_prompt: JSON.stringify(prompt) });
  const hasMain = !!ch.music_path;
  return JSON.stringify({
    chapter: ch.title, cues: stored.length, loops: Array.isArray(prompt.loops) ? prompt.loops.length : 0, main_track: hasMain ? (prompt.music_name || ch.music_path) : null,
    note: stored.length
      ? ('cue 表已保存，合并成片时执行。' + (hasMain ? 'cue 之外的时间放主曲，静音段/插入段后从断点接着放。' : '本章没有主曲：cue 之外的时间不垫 BGM。'))
      : '已清空 cue 表，合并成片时恢复整章一首。',
  });
}

async function hGenerateMusic(ctx, args) {
  // 已用 set_chapter_music 选定曲目：只绑定，不调用 MiniMax（与 enable_bgm 取值无关）。
  const bound = bindSelectedMusicForChapter(ctx, args);
  if (bound) return bound;
  // Andy 11-28：默认走曲库（默认名单按情绪选），不再按 enable_bgm 分流；只有明确 mode="generate" 才调 MiniMax 生成。
  if (String((args && args.mode) || '').toLowerCase() !== 'generate') {
    return applyLibraryMusicForChapter(ctx, args);
  }
  const ch = chapterByRef(ctx, args && args.chapter);
  let prompt = {};
  try { prompt = JSON.parse(ch.music_prompt || '{}'); } catch {}
  const caption = String(prompt.caption || '').trim()
    || ((ctx.project.style || '').trim() ? ctx.project.style + '，轻柔舒缓的背景音乐' : '轻柔舒缓的背景音乐');
  const lyrics = String(prompt.lyrics || '').trim();
  const promptKey = JSON.stringify({ caption, lyrics });
  // 幂等：已生成且提示词未变，直接跳过
  const existingAbs = ch.music_path ? resolveProjectPath(ctx.projectId, ch.music_path) : null;
  if ((ch.music_prompt_used || '') === promptKey && existingAbs && fs.existsSync(existingAbs)) {
    return JSON.stringify({ chapter: ch.title, music_path: ch.music_path, skipped: true });
  }
  const shots = Shots.list(ctx.projectId).filter((s) => s.chapter === ch.title);
  const total = shots.reduce((sum, s) => sum + (Number(s.duration) || 0), 0);
  if (total <= 0) return JSON.stringify({ chapter: ch.title, skipped: true, note: '本章没有分镜，无法确定背景音乐时长' });
  // 时长：优先 LLM 给的 duration，否则该章全部分镜 duration 之和（不封顶）
  const max_duration = Number(prompt.duration) > 0
    ? Math.max(1, Number(prompt.duration))
    : Math.max(1, Math.round(total * 10) / 10);

  const spec = getSpecForKind(ctx.cfg, 'music');
  const prefix = 'music/' + slugify(ctx.project.name) + '_' + slugify(ch.title) + '_' + uid().slice(0, 8);
  ctx.report({ phase: '背景音乐', detail: '生成背景音乐：' + ch.title });
  const { outputs } = await runWorkflow(ctx.cfg, spec, {
    caption, lyrics: lyrics || ' ', max_duration, seed: randomSeed(), filename_prefix: prefix,
  }, { timeoutMs: VID_TIMEOUT(ctx.cfg), isAborted: ctx.isAborted, jobId: ctx.jobId, projectId: ctx.projectId, chapter: ch.title, subject: ch.title + ' BGM', dedupeKey: 'music:' + ch.id, onStatus: (s) => { if (s.kind === 'error') throw new Error(s.message); } });
  const aud = pickOutput(outputs, 'audio');
  if (!aud) throw new Error('背景音乐工作流未返回音频');
  const ext = path.extname(aud.filename) || '.mp3';
  const relPath = 'assets/music/' + slugify(ctx.project.name) + '_' + slugify(ch.title) + '_' + uid().slice(0, 8) + ext;
  await downloadOutputTo(ctx, aud, relPath);
  Chapters.update(ch.id, { music_path: relPath, music_prompt_used: promptKey });
  // 自动生成的 BGM 也入库「背景音乐库」，便于用户预览/选择（同名复用，见 upsertMusicAsset）
  const assetId = upsertMusicAsset(ctx, ch.title + '背景音乐', { audio_path: relPath, prompt: caption, prompt_used: caption, lyrics, max_duration, source: 'generated', status: 'done' });
  return JSON.stringify({ chapter: ch.title, music_path: relPath, asset_id: assetId, duration: max_duration });
}

async function hGenerateMusicAsset(ctx, args) {
  const asset = (args && args.asset_id) ? Assets.get(args.asset_id) : null;
  if (!asset || asset.project_id !== ctx.projectId || asset.category !== 'music') throw new Error('背景音乐资产不存在');
  // 生成用文案：优先用 POST /music 按 music-caption-rewriter 技能预写好的结构化 caption/lyrics
  // （params.caption_rewrite，且其源描述仍与资产 prompt 一致）；否则退回资产自身字段。
  const rewrite = (asset.params && asset.params.caption_rewrite) || null;
  const rewriteOk = !!(rewrite && rewrite.caption && String(rewrite.source_caption || '') === String(asset.prompt || '').trim());
  const caption = String((rewriteOk ? rewrite.caption : asset.prompt) || '').trim();
  if (!caption) throw new Error('缺少音乐描述 caption');
  const lyrics = String((rewriteOk ? rewrite.lyrics : asset.lyrics) || '').trim();
  // 时长：优先资产里写好的 max_duration；否则按项目总视频时长（不封顶）；未生成视频时默认 60s
  const shots = Shots.list(ctx.projectId);
  const total = shots.reduce((sum, s) => sum + (Number(s.duration) || 0), 0);
  const max_duration = Number(asset.max_duration) > 0
    ? Math.max(1, Number(asset.max_duration))
    : (total > 0 ? Math.max(1, Math.round(total * 10) / 10) : 60);

  const spec = getSpecForKind(ctx.cfg, 'music');
  const prefix = 'music/' + slugify(asset.name) + '_' + uid().slice(0, 8);
  ctx.report({ phase: '背景音乐', detail: '生成背景音乐：' + asset.name });
  Assets.update(asset.id, { status: 'generating' });
  try {
    const { outputs } = await runWorkflow(ctx.cfg, spec, {
      caption, lyrics: lyrics || ' ', max_duration, seed: randomSeed(), filename_prefix: prefix,
    }, { timeoutMs: VID_TIMEOUT(ctx.cfg), isAborted: ctx.isAborted, jobId: ctx.jobId, projectId: ctx.projectId, chapter: '', subject: asset.name || asset.id, dedupeKey: 'music-asset:' + asset.id, onStatus: (s) => { if (s.kind === 'error') throw new Error(s.message); } });
    const aud = pickOutput(outputs, 'audio');
    if (!aud) throw new Error('背景音乐工作流未返回音频');
    const ext = path.extname(aud.filename) || '.mp3';
    const relPath = 'assets/music/' + slugify(asset.name) + '_' + uid().slice(0, 8) + ext;
    await downloadOutputTo(ctx, aud, relPath);
    Assets.update(asset.id, { audio_path: relPath, prompt_used: caption, source: 'generated', status: 'done', error: '' });
    return JSON.stringify({ asset_id: asset.id, name: asset.name, music_path: relPath, duration: max_duration });
  } catch (e) {
    // 失败/被停止时不能把**已有的音频**一起作废：重新生成前资产上那条 audio_path 仍是可用产物
    // （列表里还在播、用户还等着用它「应用到章节」），置成 failed 会让「应用到」直接消失。
    // 与分镜同口径：取消时保留已完成结果，只在确实没有音频时才标失败。
    const aborted = !!(ctx.isAborted && ctx.isAborted());
    if (aborted && asset.audio_path) Assets.update(asset.id, { status: 'done', error: e.message });
    else Assets.update(asset.id, { status: 'failed', error: e.message });
    throw e;
  }
}

// 简单模式页（视频生成 / 数字人）的独立视频资产生成：不走分镜流水线，直接以「上传的参考物料 +
// 模式」跑 r2v 工作流，产物落为 video 资产。数字人 = mode=digital_human（视觉参考 + 单条驱动音频）。
async function hGenerateVideoAsset(ctx, args) {
  const asset = (args && args.asset_id) ? Assets.get(args.asset_id) : null;
  if (!asset || asset.project_id !== ctx.projectId || asset.category !== 'video') throw new Error('视频资产不存在');
  const mode = String((args && args.mode) || 'reference');
  if (!VIDEO_MODES.includes(mode)) throw new Error('mode 只能是 ' + VIDEO_MODES.join('/') + '（当前：' + mode + '）');
  const prompt = String((args && args.prompt) || asset.prompt || '').trim();
  if (!prompt) throw new Error('缺少视频提示词 prompt');

  // 上传本地物料到渲染后端，得到 ComfyUI 认识的输入文件名（Native=本地名，RunningHub=平台 fileName）
  const refs = Array.isArray(args.references) ? args.references : [];
  const references = [];
  for (const r of refs) {
    const type = r.type === 'audio' || r.type === 'video' ? r.type : 'image';
    const rel = String(r.filename || r.path || '').trim();
    if (!rel) continue;
    const abs = resolveProjectPath(ctx.projectId, rel);
    if (!abs || !fs.existsSync(abs)) throw new Error('参考物料不存在：' + rel);
    const ext = path.extname(abs) || (type === 'audio' ? '.flac' : type === 'video' ? '.mp4' : '.png');
    const name = 'ic_' + ctx.projectId.slice(0, 8) + '_' + type + '_' + uid().slice(0, 8) + ext;
    const filename = await uploadTaskInput(ctx.cfg, abs, name);
    references.push({ type, filename, label: type });
  }

  // 模式与物料组合约束
  const images = references.filter((r) => r.type === 'image').length;
  const audios = references.filter((r) => r.type === 'audio').length;
  const videos = references.filter((r) => r.type === 'video').length;
  if (mode === 'image') {
    if (audios || videos) throw new Error('图生/首尾帧模式只能连接图片（当前混入了音频/视频）');
    if (images < 1 || images > 2) throw new Error('图生/首尾帧模式需 1–2 张图片（当前 ' + images + ' 张）');
  } else if (mode === 'reference') {
    if (images + videos < 1) throw new Error('参考生视频模式至少需要 1 张图片或 1 段视频');
    if (images > 9) throw new Error('参考图片最多 9 张（当前 ' + images + ' 张）');
    if (audios + videos > 3) throw new Error('参考音视频最多 3 段（当前 ' + (audios + videos) + ' 段）');
  } else if (mode === 'digital_human') {
    if (images !== 1) throw new Error('数字人模式需 1 张视觉参考（头像），当前 ' + images + ' 张');
    if (audios !== 1 || videos) throw new Error('数字人模式需且仅需 1 条驱动音频，当前音频 ' + audios + ' / 视频 ' + videos);
  }

  const reso = String((args && args.resolution) || '480P');
  const ratio = String((args && args.aspect_ratio) || '16:9');
  const seconds = Number(args && args.seconds) > 0 ? Number(args.seconds) : 5;
  const { spec, scale, resolution: wfResolution } = getR2vSpecForResolution(ctx.cfg, reso, mode, images);
  const prefix = 'video/' + slugify(asset.name) + '_' + uid().slice(0, 8);
  ctx.report({ phase: '视频生成', detail: '生成视频：' + asset.name + '（' + mode + '）' });
  Assets.update(asset.id, { status: 'generating', prompt });
  try {
    const wfParams = { positive_prompt: prompt, seconds, aspect_ratio: ratio, resolution: wfResolution, seed: randomSeed(), filename_prefix: prefix, references, mode };
    if (scale) wfParams.scale = scale;
    const { outputs } = await runWorkflow(ctx.cfg, spec, wfParams, { jobId: ctx.jobId, timeoutMs: VID_TIMEOUT(ctx.cfg), isAborted: ctx.isAborted, onStatus: (s) => { if (s.kind === 'error') throw new Error(s.message); } });
    const vid = pickOutput(outputs, 'videos');
    if (!vid) throw new Error('视频工作流未返回视频文件');
    const ext = path.extname(vid.filename) || '.mp4';
    const relPath = 'assets/videos/' + slugify(asset.name) + '_' + uid().slice(0, 8) + ext;
    await downloadOutputTo(ctx, vid, relPath);
    Assets.update(asset.id, { video_path: relPath, prompt_used: prompt, source: 'generated', status: 'done' });
    return JSON.stringify({ asset_id: asset.id, name: asset.name, video_path: relPath, mode });
  } catch (e) {
    const aborted = !!(ctx.isAborted && ctx.isAborted());
    if (aborted && asset.video_path) Assets.update(asset.id, { status: 'done' });
    else Assets.update(asset.id, { status: 'failed' });
    throw e;
  }
}

async function hApplyChapterMusic(ctx, args) {
  // music_id 认资产 id，也认康康合集曲目编号 / 曲名 / 文件名（见 resolveMusicRef）
  const musicRef = String((args && args.music_id) || '').trim();
  if (isSilenceMusicId(musicRef)) throw new Error('apply_chapter_music 不接受静音：静音章节请逐章调用 set_chapter_music(chapter, music_id="silence", caption=情绪类别与理由)。');
  const picked = resolveMusicRef(ctx, musicRef);
  const music = picked.asset;
  const musicId = music.id;
  if (!music.audio_path) throw new Error('该背景音乐还没有音频文件');
  const titles = (Array.isArray(args && args.chapters) ? args.chapters : []).filter(Boolean);
  if (!titles.length) throw new Error('请选择要应用的章节');
  const results = [];
  let aborted = false;
  for (const t of titles) {
    // 与 hGenerateChapterVideos 一致：停止后不再继续合并后续章节（每章合并都是一次数十秒的 ffmpeg）
    if (ctx.isAborted && ctx.isAborted()) { aborted = true; break; }
    const ch = Chapters.list(ctx.projectId).find((c) => c.title === t || c.id === t);
    if (!ch) { results.push({ chapter: t, error: '章节不存在' }); continue; }
    const shots = Shots.list(ctx.projectId).filter((s) => s.chapter === ch.title);
    // 2026-11-16 Andy：未全部出完片的章节不再报「尚未全部生成完成」失败，只绑定曲子（同 set_chapter_music），
    // 算成功；hAssembleVideo 只看 music_path，之后出片合成时自动垫入。已全部出完片的章节照旧绑定并重新合成。
    const allDone = shots.length > 0 && !shots.some((s) => s.status !== 'done' || !s.video_path);
    if (!allDone) {
      try {
        let prev0 = {};
        try { prev0 = JSON.parse(ch.music_prompt || '{}') || {}; } catch {}
        bindChapterMusic(ctx, ch, prev0, picked, musicRef);
        results.push({ chapter: ch.title, applied: true, bound_only: true, message: '已绑定，出片合成时自动垫入' });
      } catch (e) {
        results.push({ chapter: ch.title, error: '绑定背景音乐失败：' + e.message });
      }
      continue;
    }
    // 单章失败不能中断后续章节：这是批量动作，用户期望「能应用的都应用上，失败的列出来」。
    // 原先一次合并抛错会让后面所有章节都不再处理（前几章已改了 music_path，后面几章连碰都没碰）。
    try {
      // 同步 music_prompt 里的选曲记录：否则之后视频阶段的 generate_music 会按旧记录把曲子换回去
      let prev = {};
      try { prev = JSON.parse(ch.music_prompt || '{}') || {}; } catch {}
      bindChapterMusic(ctx, ch, prev, picked, musicRef);
      const r = await hAssembleVideo(ctx, { chapter: ch.title });
      results.push({ chapter: ch.title, applied: true, export_path: JSON.parse(r).export_path, message: '已绑定并重新合成成片' });
    } catch (e) {
      results.push({ chapter: ch.title, error: '已写入背景音乐，但合并成片失败：' + e.message });
    }
  }
  // 全失败不能静默返回结果：任务会被记成 done，前端弹「任务完成」、按钮提示「已重新合成成片」，
  // 而用户其实什么都没得到。逐章原因带进错误里（日志/任务详情仍能看到是哪一章、为什么）。
  // aborted 时不抛：用户主动停止属于「取消」，不是失败（与阶段任务的停止语义一致）。
  if (!aborted && results.length && results.every((r) => r.error)) {
    throw new Error('所有章节都未能应用背景音乐：' + results.map((r) => r.chapter + '（' + r.error + '）').join('；'));
  }
  const message = results.map((r) => r.chapter + '：' + (r.error || r.message || '')).join('；');
  return JSON.stringify({ music_id: musicId, message, results, aborted });
}

async function hListWorkflows() {
  return JSON.stringify(Workflows.list().map((w) => ({ id: w.id, name: w.name, kind: w.kind, sourceFile: w.sourceFile })));
}

// ================= opuscar（lemo-opuscar 代码电影）工具 =================
const OPUSCAR_LIB_ROOT = path.join(SKILLS_DIR, 'lemo-opuscar');
// 每条影片记录（视频资产）一个独立工作区 film/<assetId>：多条记录互不覆盖，
// 也让「继续修改」能读回自己上一版的页面代码。无 assetId 时回落到项目级 film/。
function opuscarFilmDir(ctx) {
  const rel = ctx.assetId ? 'film/' + ctx.assetId : 'film';
  return resolveProjectPath(ctx.projectId, rel);
}
function isInsideDir(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function hOpuscarInit(ctx) {
  if (!fs.existsSync(OPUSCAR_LIB_ROOT)) throw new Error('lemo-opuscar 技能库不存在：' + OPUSCAR_LIB_ROOT);
  const filmDir = opuscarFilmDir(ctx);
  if (!filmDir) throw new Error('影片工作区路径非法');
  fs.mkdirSync(filmDir, { recursive: true });
  return JSON.stringify({ lib_root: OPUSCAR_LIB_ROOT, film_dir: filmDir });
}

function opuscarShellTimeout(ctx) {
  // 视频渲染/合成耗时较长，给足超时（对齐 VID_TIMEOUT 语义），单条命令最长 30 分钟。
  return Number(ctx.cfg?.generation?.videoTimeoutMinutes) > 0
    ? Number(ctx.cfg.generation.videoTimeoutMinutes) * 60 * 1000
    : 30 * 60 * 1000;
}

async function hOpuscarShell(ctx, args) {
  const libRoot = OPUSCAR_LIB_ROOT;
  const filmDir = opuscarFilmDir(ctx);
  if (!filmDir) throw new Error('影片工作区路径非法');
  fs.mkdirSync(filmDir, { recursive: true });
  const cwd = args.cwd === 'film' ? filmDir : libRoot;
  const command = String(args.command || '').trim();
  if (!command) throw new Error('command 不能为空');
  if (command.includes('..')) throw new Error('命令含非法路径段 ".."');
  // 命令里出现的绝对路径必须落在 lib_root / film_dir 两个白名单根之内
  const absTokens = command.match(/(?:^|[\s"'=(])(\/[^\s"'=)]+)/g) || [];
  for (const tok of absTokens) {
    const p = tok.replace(/^[\s"'=(]+/, '');
    if (!isInsideDir(p, libRoot) && !isInsideDir(p, filmDir)) {
      throw new Error('命令引用了允许范围之外的绝对路径：' + p);
    }
  }
  const env = { ...process.env, LEMO_LIB: libRoot, LEMO_FILM: filmDir };
  // 用独立进程组执行，停止时整组 SIGKILL —— 只 kill 外层 /bin/sh 会留下 ffmpeg/node 子进程继续跑。
  return await new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let done = false;
    let timer = null;
    let abortTimer = null;
    const killGroup = (sig) => {
      try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* 进程已退出 */ } }
    };
    const finish = (payload, err) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (abortTimer) clearInterval(abortTimer);
      if (err) reject(err);
      else resolve(JSON.stringify(payload));
    };
    timer = setTimeout(() => {
      killGroup('SIGKILL');
      finish({ code: 124, stdout: stdout.slice(-4000), stderr: stderr.slice(-4000), error: '命令超时' });
    }, opuscarShellTimeout(ctx));
    abortTimer = setInterval(() => {
      if (ctx.isAborted && ctx.isAborted()) {
        killGroup('SIGKILL');
        finish(null, new Error('任务已停止'));
      }
    }, 400);
    child.stdout.on('data', (d) => { stdout += d; if (stdout.length > 8 * 1024 * 1024) stdout = stdout.slice(-4 * 1024 * 1024); });
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 8 * 1024 * 1024) stderr = stderr.slice(-4 * 1024 * 1024); });
    child.on('error', (e) => finish({ code: 1, stdout: '', stderr: '', error: String(e.message || e).slice(0, 500) }));
    child.on('close', (code, signal) => finish({
      code: code == null ? 1 : code,
      stdout: stdout.slice(-4000),
      stderr: stderr.slice(-4000),
      error: signal ? '命令被终止：' + signal : '',
    }));
  });
}

async function hOpuscarWriteFile(ctx, args) {
  const relPath = String(args.path || '').trim();
  if (!relPath) throw new Error('path 不能为空');
  const abs = resolveProjectPath(ctx.projectId, 'film/' + relPath);
  if (!abs) throw new Error('非法保存路径：' + relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, String(args.content ?? ''), 'utf8');
  return '已写入：' + relPath;
}

async function hOpuscarReadFile(ctx, args) {
  const relPath = String(args.path || '').trim();
  if (!relPath) throw new Error('path 不能为空');
  const libRoot = OPUSCAR_LIB_ROOT;
  const filmDir = opuscarFilmDir(ctx) || '';
  let abs = path.resolve(libRoot, relPath);
  if (!isInsideDir(abs, libRoot)) abs = path.resolve(filmDir, relPath);
  if (!isInsideDir(abs, libRoot) && !isInsideDir(abs, filmDir)) throw new Error('非法路径：' + relPath);
  if (!fs.existsSync(abs)) throw new Error('文件不存在：' + relPath);
  const content = fs.readFileSync(abs, 'utf8');
  return content.length > 120000 ? content.slice(0, 120000) + '…（截断）' : content;
}

async function hOpuscarSaveFilm(ctx, args) {
  const assetId = ctx.assetId;
  if (!assetId) throw new Error('未关联视频资产');
  const asset = Assets.get(assetId);
  if (!asset || asset.project_id !== ctx.projectId) throw new Error('视频资产不存在');
  const filmDir = opuscarFilmDir(ctx);
  if (!filmDir) throw new Error('影片工作区路径非法');
  const candidates = ['out/final.mp4', 'out/video.mp4', 'final.mp4', 'video.mp4'].map((p) => path.join(filmDir, p));
  const src = candidates.find((p) => fs.existsSync(p));
  if (!src) throw new Error('未找到成片文件（已查找 out/final.mp4、out/video.mp4、final.mp4、video.mp4）');
  const name = String(args.name || asset.name || 'film').trim();
  const rel = 'assets/videos/' + slugify(name || 'film') + '_' + uid().slice(0, 8) + '.mp4';
  const abs = resolveProjectPath(ctx.projectId, rel);
  if (!abs) throw new Error('非法输出路径');
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.copyFileSync(src, abs);
  Assets.update(assetId, { status: 'done', video_path: rel, name: name || asset.name });
  return '成片已保存：' + rel;
}

// —— 无限・卷轴 handler ——

function novelRel(relPath) {
  const s = String(relPath || '').trim().replace(/\\/g, '/');
  if (!s) throw new Error('path 不能为空');
  if (path.isAbsolute(s) || s.startsWith('/')) throw new Error('path 禁止绝对路径：' + relPath);
  if (s.includes('..')) throw new Error('path 禁止 ".." 段：' + relPath);
  return s;
}

async function hNovelInit(ctx) {
  ensureProjectDirs(ctx.projectId);
  const state = loadNovelState(ctx.projectId);
  const files = listNovelFiles(ctx.projectId);
  return JSON.stringify({
    project_name: ctx.project?.name || '',
    project_idea: ctx.project?.idea || '',
    files,
    has_outline: !!state.structure.outline,
    has_volumes: !!state.structure.volumes,
    has_chapters: !!state.structure.chapters,
    character_count: state.characters.length,
    volume_count: state.volumes.length,
    volumes: state.volumes.map((v) => ({ seq: v.seq, title: v.title, chapterFrom: v.chapterFrom, chapterTo: v.chapterTo })),
    memory_files: state.memory.map((m) => m.name),
  });
}

async function hNovelWriteFile(ctx, args) {
  const rp = novelRel(args.path);
  const abs = writeNovelFile(ctx.projectId, rp, String(args.content ?? ''));
  if (!abs) throw new Error('非法保存路径：' + args.path);
  return '已写入：' + rp;
}

async function hNovelReadFile(ctx, args) {
  const rp = novelRel(args.path);
  const content = readNovelFile(ctx.projectId, rp);
  if (content == null) throw new Error('非法读取路径：' + args.path);
  if (!content) return '';
  return content.length > 120000 ? content.slice(0, 120000) + '\n…（截断）' : content;
}

async function hNovelListFiles(ctx) {
  return JSON.stringify(listNovelFiles(ctx.projectId));
}

async function hNovelSaveCharacters(ctx, args) {
  const chars = args.characters;
  if (!Array.isArray(chars)) throw new Error('characters 必须是数组');
  const cleaned = chars.map((c, i) => ({
    id: String(c?.id ?? ''),
    name: String(c?.name ?? '').trim(),
    role: String(c?.role ?? '').trim(),
    description: String(c?.description ?? '').trim(),
    notes: c?.notes != null ? String(c.notes) : '',
  })).filter((c) => c.name || c.role || c.description);
  const existing = loadNovelState(ctx.projectId).characters;
  // 给新角色分配稳定 id（空 id 且 name 没重复）
  const seen = new Set(existing.map((c) => c.id).filter(Boolean));
  for (const c of cleaned) {
    if (!c.id) {
      c.id = uid().slice(0, 8);
      while (seen.has(c.id)) c.id = uid().slice(0, 8);
      seen.add(c.id);
    } else {
      seen.add(c.id);
    }
  }
  saveNovelState(ctx.projectId, { characters: cleaned });
  return JSON.stringify({ count: cleaned.length, names: cleaned.map((c) => c.name) });
}

async function hNovelGetCharacters(ctx) {
  const state = loadNovelState(ctx.projectId);
  return JSON.stringify(state.characters);
}

async function hNovelSaveVolumes(ctx, args) {
  const vols = args.volumes;
  if (!Array.isArray(vols)) throw new Error('volumes 必须是数组');
  const cleaned = vols.map((v, i) => ({
    id: String(v?.id ?? ''),
    seq: Number.isFinite(Number(v?.seq)) && Number(v?.seq) >= 1 ? Math.floor(Number(v.seq)) : i + 1,
    title: String(v?.title ?? '').trim(),
    outline: String(v?.outline ?? '').trim(),
    chapterFrom: Number.isFinite(Number(v?.chapterFrom)) ? Math.floor(Number(v.chapterFrom)) : 0,
    chapterTo: Number.isFinite(Number(v?.chapterTo)) ? Math.floor(Number(v.chapterTo)) : 0,
  })).filter((v) => v.title || v.outline || v.chapterFrom || v.chapterTo);
  saveNovelState(ctx.projectId, { volumes: cleaned });
  return JSON.stringify({ count: cleaned.length, volumes: cleaned.map((v) => ({ seq: v.seq, title: v.title, chapterFrom: v.chapterFrom, chapterTo: v.chapterTo })) });
}

async function hNovelGetVolumes(ctx) {
  const state = loadNovelState(ctx.projectId);
  return JSON.stringify(state.volumes);
}

async function hNovelGetMemory(ctx) {
  const state = loadNovelState(ctx.projectId);
  return JSON.stringify(state.memory.map((m) => ({ name: m.name, content: m.content })));
}

async function hNovelSaveMemory(ctx, args) {
  const raw = String(args.name || '').trim().replace(/\\/g, '/');
  if (!raw) throw new Error('name 不能为空');
  // 规范成 memory/<name>.md：去掉可能的 memory/ 前缀与 .md 后缀
  let name = raw.replace(/^memory\//i, '').replace(/\.md$/i, '');
  if (!name) throw new Error('name 非法');
  const rel = 'memory/' + name + '.md';
  const abs = writeNovelFile(ctx.projectId, rel, String(args.content ?? ''));
  if (!abs) throw new Error('非法记忆路径：' + name);
  return '已更新记忆：' + rel;
}

async function hNovelListChapters(ctx) {
  const list = Chapters.list(ctx.projectId).map((c) => ({
    title: c.title || '',
    seq: c.seq || 0,
    volume: c.volume ?? 1,
    outline: c.outline || '',
    wordCount: String(c.novel || '').length,
    hasContent: !!String(c.novel || '').trim(),
  }));
  return JSON.stringify(list);
}

async function hNovelSaveChapter(ctx, args) {
  const title = String(args.title || '').trim();
  if (!title) throw new Error('章节标题不能为空');
  const volume = Number.isFinite(Number(args.volume)) && Number(args.volume) >= 1 ? Math.floor(Number(args.volume)) : 1;
  const outline = String(args.outline ?? '');
  // 只有显式传了非空 content 才写正文：避免「只更新章纲」时把已写正文清空
  const content = args.content !== undefined ? String(args.content ?? '') : undefined;
  const hasContent = content !== undefined && content.length > 0;
  const existing = Chapters.list(ctx.projectId).find((c) => c.title === title);
  if (existing) {
    const patch = {};
    if (hasContent) patch.novel = content;
    if (args.volume !== undefined) patch.volume = volume;
    if (args.outline !== undefined) patch.outline = outline;
    if (Object.keys(patch).length) Chapters.update(existing.id, patch);
    return JSON.stringify({ title, updated: true, volume, wordCount: (patch.novel ?? existing.novel ?? '').length });
  }
  const c = Chapters.create(ctx.projectId, { title, novel: hasContent ? content : '', volume, outline });
  return JSON.stringify({ title: c.title, created: true, volume, wordCount: String(c.novel || '').length });
}

const HANDLERS = {
  get_project: hGetProject,
  save_context: hSaveContext,
  skill: hLoadSkill,
  skill_lines: hSkillLines,
  report_rule_gap: hReportRuleGap,
  skill_reference: hSkillReference,
  report: hReport,
  list_chapters: hListChapters,
  get_chapter: hGetChapter,
  set_chapter_script: hSetChapterScript,
  patch_chapter_script: hPatchChapterScript,
  set_link_states: hSetLinkStates,
  list_assets: hListAssets,
  create_asset: hCreateAsset,
  update_asset: hUpdateAsset,
  generate_asset_image: hGenerateAssetImage,
  edit_asset_image: hEditAssetImage,
  change_outfit: hChangeOutfit,
  design_outfits: hDesignOutfits,
  change_age: hChangeAge,
  design_ages: hDesignAges,
  view_asset: hViewAsset,
  view_shot_references: hViewShotReferences,
  view_project_references: hViewProjectReferences,
  web_search: hWebSearch,
  download_reference_image: hDownloadReferenceImage,
  register_voice: hRegisterVoice,
  design_voice: hDesignVoice,
  generate_assets_batch: hGenerateAssetsBatch,
  generate_asset_from_reference: hGenerateAssetFromReference,
  set_storyboard: hSetStoryboard,
  list_shots: hListShots,
  update_shot: hUpdateShot,
  generate_shot_video: hGenerateShotVideo,
  regenerate_shot: hRegenerateShot,
  write_shot_video_prompt: hWriteShotVideoPrompt,
  generate_chapter_videos: hGenerateChapterVideos,
  assemble_video: hAssembleVideo,
  post_produce_chapter: hPostProduceChapter,
  set_chapter_music: hSetChapterMusic,
  set_chapter_music_cues: hSetChapterMusicCues,
  generate_music: hGenerateMusic,
  generate_music_asset: hGenerateMusicAsset,
  generate_video_asset: hGenerateVideoAsset,
  clone_voice: hCloneVoice,
  generate_digital_human: hGenerateDigitalHuman,
  apply_chapter_music: hApplyChapterMusic,
  list_workflows: hListWorkflows,
  opuscar_init: hOpuscarInit,
  opuscar_shell: hOpuscarShell,
  opuscar_write_file: hOpuscarWriteFile,
  opuscar_read_file: hOpuscarReadFile,
  opuscar_save_film: hOpuscarSaveFilm,
  novel_init: hNovelInit,
  novel_write_file: hNovelWriteFile,
  novel_read_file: hNovelReadFile,
  novel_list_files: hNovelListFiles,
  novel_save_characters: hNovelSaveCharacters,
  novel_get_characters: hNovelGetCharacters,
  novel_list_chapters: hNovelListChapters,
  novel_save_chapter: hNovelSaveChapter,
  novel_save_volumes: hNovelSaveVolumes,
  novel_get_volumes: hNovelGetVolumes,
  novel_get_memory: hNovelGetMemory,
  novel_save_memory: hNovelSaveMemory,
};

export async function runTool(ctx, name, args) {
  // 运行时安全守卫：扫描工具参数，命中危险命令/危险参数即拦截该次调用（不终止任务）。
  const g = guardToolCall(name, args || {});
  if (g.blocked) {
    const msg = '[安全拦截] 工具 ' + name + ' 命中危险规则 ' + g.rule + '（' + g.severity + '）：' + g.message;
    logger.warn('guard: ' + msg, { name, rule: g.rule, severity: g.severity });
    if (ctx.report) ctx.report({ phase: '安全拦截', detail: msg });
    return JSON.stringify({ blocked: true, tool: name, rule: g.rule, severity: g.severity, message: g.message });
  }
  // 封闭参数校验：拒绝未在工具 schema 中声明的顶层参数字段（未知字段=硬错误，不静默丢弃）。
  const allowedKeys = ALLOWED_ARG_KEYS.get(name);
  if (allowedKeys) {
    const unknown = Object.keys(args || {}).filter((k) => !allowedKeys.has(k));
    if (unknown.length) {
      const msg = '[安全拦截] 工具 ' + name + ' 含未声明参数：' + unknown.join(', ');
      logger.warn('guard: ' + msg, { name, unknown });
      if (ctx.report) ctx.report({ phase: '安全拦截', detail: msg });
      return JSON.stringify({ blocked: true, tool: name, rule: 'unknown-args', message: '未声明的参数字段：' + unknown.join(', ') });
    }
  }
  const h = HANDLERS[name];
  if (!h) throw new Error('未知工具：' + name);
  // 只跑 LLM 的阶段：渲染工具一律跳过。这里刻意「返回」而不是抛错——
  // 抛错会让 Agent 把同一个必然失败的调用反复重试，白烧 token 且跑不到收尾。
  // 例外：regenerate_shot 的 render=false 是纯 LLM 改写提示词（不提交 ComfyUI），LLM 阶段放行。
  const llmOnlyCall = name === 'regenerate_shot' && args && args.render === false;
  if (ctx.renderDisabled && RENDER_TOOLS.has(name) && !llmOnlyCall) {
    const reason = '渲染需另起一批（ComfyUI 与 LLM 抢显存，本阶段不启动 ComfyUI）';
    logger.warn('stage: 跳过渲染工具', { name });
    if (ctx.report) ctx.report({ phase: '渲染已跳过', detail: name + '：' + reason });
    return JSON.stringify({ skipped: true, tool: name, reason });
  }
  // 出片任务只出片（总导 12-10：第11章 create 任务 184076bf 没看现有分镜就 set_storyboard，把提示词撰写按场装好的 25 段换成 19 镜、
  // 再走 write_shot_video_prompt 逐镜写）：出片任务（create、不是只拆分镜）遇到本章已有分镜，不重拆；已按场分段的镜不逐镜补写提示词
  // （缺的交「提示词撰写」任务）。本章还没有分镜的照旧拆。
  const renderOnly = renderOnlyBlock(ctx, name, args);
  if (renderOnly) {
    logger.warn('stage: 出片任务不重拆分镜 / 不逐镜写提示词', { name, chapter: renderOnly.chapter });
    if (ctx.report) ctx.report({ phase: '已拦截', detail: name + '：' + renderOnly.message });
    return JSON.stringify({ blocked: true, tool: name, rule: 'render-job-keeps-storyboard', message: renderOnly.message });
  }
  // 资产由 Muse 出图（系统设置「资产出图方式」= muse，或项目 asset_mode=gap-list）：IC 不生图、不改图、不换装。
  // 返回 skipped（不抛错，免得 Agent 反复重试）；缺的图由资产检查记进缺件单。音色（design_voice）不受影响。
  if (MUSE_IMAGE_TOOLS.has(name) && gapListOn(ctx.projectId)) {
    const reason = '本项目资产由 Muse 在 IC 外出图（系统设置「资产出图方式」），IC 不生图；缺的图会记进缺件单';
    logger.warn('stage: Muse 出图模式跳过生图工具', { name });
    if (ctx.report) ctx.report({ phase: '生图已跳过', detail: name + '：' + reason });
    return JSON.stringify({ skipped: true, tool: name, reason });
  }
  // 缺件单模式（asset_mode=gap-list）的只做分镜任务：IC 不建人物/场景/道具/服装/年龄/音色资产（资产由资产管理统一制作入库）。
  // 原先 create_asset 不在 RENDER_TOOLS 里，空资产建出来后会被自动资产任务拿去出图。返回 skipped（不抛错，免得 Agent 反复重试），
  // 并把名字记进本章需求，下一次资产检查会列进缺件单。
  if (ctx.renderDisabled && name === 'create_asset' && GAP_BLOCKED_CREATE_CATEGORIES.has(String((args && args.category) || '')) && gapListOn(ctx.projectId)) {
    const nm = String((args && args.name) || '').trim();
    recordAgentAssetRequest(ctx.projectId, ctx.chapter ? targetChapterTitle(ctx) : '', { category: args.category, name: nm });
    const reason = '本项目资产由资产管理统一制作入库，IC 不新建资产；「' + nm + '」已记入本章缺件单。分镜照常写这个名字即可';
    logger.warn('stage: 缺件单模式拦截 create_asset', { name: nm, category: args.category });
    if (ctx.report) ctx.report({ phase: '资产已记缺件', detail: nm + '：' + reason });
    return JSON.stringify({ skipped: true, tool: name, reason });
  }
  // 只跑文本的 job 里不许执行任意 shell（双队列：它和出片并行，shell 可能拉起 python/ffmpeg/curl 8189 占显卡）。
  // 见 GPU调用点清单.md 第 2.3 节。opuscar_shell 只属于「无限・秩影」任务，分镜任务本来就用不到。
  if (ctx.renderDisabled && name === 'opuscar_shell') {
    const reason = '只拆分镜的任务不执行 shell 命令（可能占用显卡）';
    logger.warn('stage: 拒绝 shell 工具', { name });
    if (ctx.report) ctx.report({ phase: '渲染已跳过', detail: name + '：' + reason });
    return JSON.stringify({ skipped: true, tool: name, reason });
  }
  // 续轮12快 f（EP6 重拆核查）：分镜/剧本文本任务默认不动配乐；项目 context.storyboard_allow_music=true 才放行。
  if (ctx.renderDisabled && STAGE_MUSIC_TOOLS.has(name) && stageGuardsOn(ctx) && !stageMusicAllowed(ctx) && !(ctx.musicScore && name !== 'apply_chapter_music')) { // 章节配乐任务（music-score）放行写主曲/cue 表
    const reason = '分镜/剧本任务默认不改章节配乐（项目 context.storyboard_allow_music 未开启）';
    if (ctx.report) ctx.report({ phase: '已跳过', detail: name + '：' + reason });
    return JSON.stringify({ skipped: true, tool: name, reason });
  }
  logger.debug('agent tool', { name, args });
  // 配乐/合成工具：只记录调用，不拦截、不改返回。MCP 入口（HTTP 入口在对应 route 里记）。
  if (name === 'set_chapter_music' || name === 'set_chapter_music_cues' || name === 'assemble_video') {
    const chapter = String((args && args.chapter) || (ctx && ctx.chapter) || '');
    logSubmitRequest(ctx && ctx.req, {
      route: 'MCP ' + name,
      projectId: ctx && ctx.projectId,
      chapter,
      jobId: ctx && ctx.jobId,
      caller: 'MCP',
    });
  }
  // 内置 Agent 的内容写入同样进变更日志（source=agent:<tool>），与 UI / 外部 harness 一致
  return await withWriteContext('agent:' + name, () => h(ctx, args || {}), ctx && ctx.jobId ? { job_id: ctx.jobId } : null);
}

/**
 * 把曲库（映射表里全部曲目 / 文件）登记成本项目的 music 资产（Andy 11-28：背景音乐页要能看到、能试听、能「应用到」章节）。
 * 只做硬链接，不复制；首选（配置 bgm.preferred）在描述前标【首选】、params.bgm_library.preferred=true。已登记的复用。
 * 返回 { added, existed, failed:[{file, error}], preferred:[编号] }。
 */
export function importBgmLibrary(projectId) {
  const map = bgmLibrary();
  if (!map) throw new Error('曲库映射表读不到：' + bgmMapPath());
  const pref = new Set(preferredNos(bgmCfg()));
  const ctx = { projectId };
  const before = new Set(Assets.list(projectId, 'music').map((a) => a.id));
  const out = { added: 0, existed: 0, failed: [], preferred: [...pref] };
  for (const track of map.tracks || []) {
    for (const file of track.files || []) {
      try {
        const a = ensureLibraryMusicAsset(ctx, map, { track, file }, { allowCopy: false, preferred: pref.has(String(track.no)) });
        if (before.has(a.id)) out.existed++; else out.added++;
      } catch (e) { out.failed.push({ file: file.file, error: e.message }); }
    }
  }
  return out;
}
