import { isOffscreenPersonLine, onscreenDialogue, offscreenLines, offscreenVoiceLines, offscreenKindLabel } from './offscreen-lines.js';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { normalizeName, styleWithAnchor } from '../shared/index.js';
import { renderStageRules } from './lessons.js';

// —— 剧本生成 ——
export function buildScriptMessages({ idea, novel, style }) {
  const source = novel?.trim()
    ? '以下是用户提供的小说文本：\n' + novel.trim()
    : '以下是用户提供的故事想法：\n' + (idea?.trim() || '（无）');
  const styleLine = style?.trim() ? '画面风格：' + styleWithAnchor(style) + '。所有视觉元素（角色、场景、道具）需统一遵循此风格。' : '';
  const system = [
    '你是一名专业的漫剧（动态漫画/有声漫画）编剧与分镜师。',
    '根据用户提供的小说文本或故事想法，创作一部适合制作成漫剧的完整剧本。',
    styleLine,
    '只输出严格合法的 JSON，结构如下（字段名不可更改）：',
    JSON.stringify({
      title: '剧名',
      logline: '一句话梗概',
      characters: [{ name: '角色名', appearance: '外貌、服装、气质等视觉描述，用于文生图', voice: '声音特征描述，用于配音参考' }],
      scenes: [{ name: '场景名', description: '场景环境、光线、风格描述，用于文生图' }],
      props: [{ name: '道具名', description: '道具外观描述，用于文生图' }],
      storyboard: [{ shot: 1, scenes: ['场景名'], duration: 12, characters: ['角色名'], props: ['道具名'], sub_shots: '0-3秒（近景、近距离、正前方平视、缓推）：画面内容描述（人物边走边说）；运镜：缓推；背景声音描述；台词：人物名+台词。3-7秒（中景、中距离、正前方平视、跟拍）：画面内容描述；背景声音描述；台词：人物名+台词。7-12秒（全景、远距离、俯视、缓推）：画面内容描述；背景声音描述；台词：人物名+台词。' }],
    }, null, 2),
    '要求：',
    '- characters 1~5 个，每个都有 appearance 和 voice；',
    '- scenes 1~5 个；',
    '- storyboard 里的每个分镜就是一个「场景（主分镜/长镜头）」：尽量少拆分镜，把同一场景里连续的动作/对话/走位合并进一个长镜头，duration 建议 按内容定（说完做完就切，最长 15 秒，不为凑满拉长），避免 3~5 秒的短镜头碎剪；',
    '- 每个主分镜的 characters 可包含多个角色、scenes 可包含 1~2 个场景、props 可包含多个道具（用名称数组表示）；',
    '- 每个主分镜用 sub_shots 描述「子分镜时间轴」：把整个场景按时间连续拆成多个子分镜（如 0-3秒、3-7秒、7-12秒），子分镜时间首尾相接、各子分镜时长之和等于该主分镜 duration；每个子分镜写清括号内的镜头描述（景别/距离/角度/机位）、画面内容、运镜、背景声音、台词（人物名+台词）；',
    '- 台词口语化，适合配音，不出现动作标注；用标点（叹号/问号/省略号）与短句断句体现情绪和语速变化，不要把「愤怒地/语速快」等情绪标签写进台词正文；',
    '- 只输出 JSON，不要任何多余文字或解释。',
  ].join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: source },
  ];
}

// —— 章节剧本生成 / 改写 ——
// 输出「可分镜的中文剧本文本」：场次 + 动作 + 台词 + 旁白，不输出 JSON。
const SCRIPT_SOURCE_LIMIT = 12000;
const SCRIPT_DEFAULT_INSTRUCTION = '在不改变剧情走向与结局的前提下润色剧本，强化节奏与台词口语化，使每个场次都能直接拆分镜。';

function clipScriptSource(text, limit = SCRIPT_SOURCE_LIMIT) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return '';
  return s.length > limit ? s.slice(0, limit) + '\n……（已截断，仅保留前 ' + limit + ' 字）' : s;
}

export function buildChapterScriptMessages({ chapterTitle, novel, idea, style, script, instruction, mode }) {
  const rewrite = mode === 'rewrite';
  const styleLine = style?.trim() ? '画面风格：' + styleWithAnchor(style) + '。' : '';
  const system = [
    '你是一名专业的中文漫剧编剧，负责把小说/故事写成可直接拆分成镜头的章节剧本。',
    styleLine,
    '输出格式（必须严格遵守）：',
    '1. 按场次组织，每场以「【第N场｜时间｜地点】」开头；',
    '2. 每场依次写：出场人物、场景与动作描述、台词（写成「人物名：台词」）、必要的旁白；',
    '3. 台词口语化、可直接配音；用标点（叹号/问号/省略号）体现情绪与语速，不写「愤怒地/语速快」等情绪标签；',
    '4. 场次与剧情要完整覆盖原文，不省略关键情节；人物名、地名、关键道具名保持原文一致；',
    '5. 只输出剧本正文，不要输出 JSON、Markdown 表格、标题解释或任何多余说明。',
    // IC规则同步第3步（2026-11-23）：剧本接口不走技能，直接附 ic-lessons【剧本】阶段（含待测）
    renderStageRules(['剧本']),
  ].filter(Boolean).join('\n');

  const parts = ['章节：' + (chapterTitle || '（未命名）')];
  if (rewrite) {
    parts.push('修改要求：' + (String(instruction || '').trim() || SCRIPT_DEFAULT_INSTRUCTION));
    parts.push('以下是需要改写的现有剧本：\n' + clipScriptSource(script));
    if (clipScriptSource(novel)) parts.push('以下是本章小说原文（仅作剧情与人物参考）：\n' + clipScriptSource(novel));
    parts.push('请输出改写后的完整剧本正文（不是修改说明）。');
  } else if (clipScriptSource(novel)) {
    parts.push('以下是本章小说原文，请据此写完整剧本：\n' + clipScriptSource(novel));
    parts.push('请输出完整剧本正文。');
  } else {
    parts.push('以下是故事想法，请据此展开写完整剧本：\n' + (String(idea || '').trim() || '（无）'));
    parts.push('请输出完整剧本正文。');
  }

  return [
    { role: 'system', content: system },
    { role: 'user', content: parts.join('\n\n') },
  ];
}

const QWEN_IMAGE_GUIDE = [
  '1. 结构化优于叙事化：按「主体 → 环境/背景 → 光照/材质/色调/视角等细节」分类描述，避免流水账长句；',
  '2. 描述优先级：先写主体核心特征，再写环境设定，最后补充细节（材质、光影、色调、镜头视角）；',
  '3. 简洁胜于冗长：1~3 句话最佳，去掉冗余修饰；',
  '4. 明确镜头视角：特写/中景/全景、正面/侧面/背面、平视/俯视/仰视等要写清楚；',
  '5. 允许保留与主体相关的真实文字（招牌、书名、包装标签、屏幕文案、道具品牌名/logo 等），并写清文字内容与位置；不要出现与画面无关的字幕条、水印、签名或乱码；',
  '6. 必须输出负向提示词 negative_prompt：通用排除 blurry, low quality, pixelated, distorted, watermark, oversaturated, artificial, plastic-looking；人物类额外排除 extra fingers, deformed hands, mutated hands, fused fingers, plastic skin, over-smoothed。',
].join('\n');

let _guideCache = null;
function loadQwenGuide() {
  if (_guideCache !== null) return _guideCache;
  try {
    const raw = fs.readFileSync(path.join(ROOT, 'Qwen-Image-2512_提示词实战指南.md'), 'utf8');
    _guideCache = raw.split('\n').filter((l) => !l.trimStart().startsWith('![Image](') && !l.trimStart().startsWith('>') && !l.trimStart().startsWith('### 5.2')).join('\n').trim();
    if (!_guideCache) _guideCache = '';
  } catch { _guideCache = ''; }
  return _guideCache;
}

// 没设风格时的兜底（总导 11-26 对照：去掉「精美二次元/国漫插画风格」，资产图一律照片级写实）
export const PHOTO_STYLE_FALLBACK = '照片级写实（photorealistic, real-world materials and natural lighting）';

export function buildAssetPromptMessages({ type, name, description, scriptSummary, style }) {
  const typeLabel = { character: '角色/人物', scene: '场景', prop: '道具' }[type] || '对象';
  const typeRule = type === 'character'
    ? '- 这是一张「角色设定三视图」：必须同时包含 ①左侧 1/3 的人物上半身脸部特写（头肩/胸部以上的近景，突出五官、发型、神态、气质）②右侧 2/3 从头到脚的完整全身三视图（正面、侧面、背面三个视角，头顶到脚尖完整入画、不得裁切），同一角色外貌/服装/配色完全一致，简洁浅色背景，横向布局；'
    : type === 'scene'
      ? '- 这是场景环境图：突出环境氛围、空间透视、光线与风格，画面完整可作背景；'
      : '- 这是道具图：白色背景（纯白底），画面中只出现该道具本身，不要出现人物、场景或其他无关元素；道具自带的真实文字/标签/包装说明/品牌 logo 必须保留，并在提示词里写清具体内容与位置；只描述道具的形状/材质/细节等特征；';
  const guideText = loadQwenGuide() || QWEN_IMAGE_GUIDE;
  const user = [
    '请为一个漫剧项目里的' + typeLabel + '编写文生图提示词。',
    '类型：' + typeLabel,
    '名称：' + name,
    '设定描述：' + (description || '（无，请根据名称与剧本自行合理发挥）'),
    '剧本摘要：' + (scriptSummary || '（无）'),
    '要求：',
    typeRule,
    '- 画面风格：' + (styleWithAnchor(style, type) || PHOTO_STYLE_FALLBACK) + '（保持与项目整体风格一致）；',
    '- 严格参考系统提示词中的《Qwen-Image-2512 提示词实战指南》编写：结构化分类描述（主体→环境→细节）、简洁（80~150 字）、明确镜头视角；',
    '- 同时给出负向提示词 negative_prompt；',
    '- 纯中文，prompt 直接可喂给文生图模型；',
    '- 只输出 JSON：{"prompt":"...","negative_prompt":"..."}。',
  ].join('\n');
  return [
    { role: 'system', content: '你是一名专业的 AI 绘画提示词专家，擅长为 Qwen-Image-2512 文生图模型编写高质量中文提示词。\n\n以下是《Qwen-Image-2512 提示词实战指南》，你必须严格参考其中的原则来编写提示词：\n\n<Qwen-Image-2512 实战指南>\n' + guideText + '\n</Qwen-Image-2512 实战指南>\n\n只输出 JSON：{"prompt":"...","negative_prompt":"..."}。' },
    { role: 'user', content: user },
  ];
}

export function fallbackAssetPrompt({ type, name, description, style }) {
  const s = styleWithAnchor(style, type) || PHOTO_STYLE_FALLBACK;
  const d = description?.trim() || '';
  // 文字策略：允许保留与主体相关的真实文字（招牌/书名/包装标签/品牌 logo 等），
  // 只排除与画面无关的字幕条、水印、签名——产品道具的包装文字不能再被抹掉。
  const textRule = '；允许出现与主体相关的真实文字（招牌、书名、包装标签、品牌名/logo 等），写清文字内容与位置，不要出现与画面无关的字幕条、水印、签名或乱码';
  const commonNeg = 'blurry, low quality, pixelated, watermark';
  if (type === 'character') {
    return {
      prompt: '角色设定三视图：' + name + (d ? '，' + d : '') + '；左侧1/3 人物上半身脸部特写（头肩/胸部以上，突出五官/发型/神态/气质）；右侧2/3 从头到脚的完整全身三视图（正面、侧面、背面），头顶到脚尖完整入画、不得裁切；外貌与服装配色完全一致；简洁浅色背景，横向布局' + textRule + '；画面风格：' + s,
      negative_prompt: commonNeg + ', extra fingers, deformed hands, mutated hands, fused fingers, plastic skin, over-smoothed',
    };
  }
  if (type === 'scene') {
    return {
      prompt: '场景：' + name + (d ? '，' + d : '') + '；突出环境氛围、空间透视、光线与风格，画面完整可作背景' + textRule + '；画面风格：' + s,
      negative_prompt: commonNeg + ', oversaturated, artificial, plastic-looking',
    };
  }
  return {
    prompt: '道具：' + name + (d ? '，' + d : '') + '；纯白背景，画面中只出现该道具本身，无人物、无其它无关元素；道具自带的文字/标签/包装说明/品牌 logo 必须保留并写清内容' + textRule + '；突出形状、材质、细节；画面风格：' + s,
    negative_prompt: commonNeg + ', person, extra elements',
  };
}

// Qwen-Image 2.1 / Krea2 文生图「人物素材」的固定构图约束：
// 白底 + 左侧 1/3 面部特写 + 右侧 2/3 全身三视图，多视角比例严格一致。
export const CHARACTER_T2I_LAYOUT_CONSTRAINT = '左侧1/3 区域为人物上半身脸部特写（头肩/胸部以上的近景，突出五官、发型、神态与气质），右侧 2/3 区域整齐排布角色3张从头到脚的完整全身三视图，包含正面、侧面及背面三个维度的全身站姿，头顶到脚尖完整入画、不得裁切。背景为纯白色背景。人物身材比例好。\n视觉对齐：所有角度的比例必须严格一致，确保角色身高、五官位置、服装褶皱等人物形态在不同视角下完美契合。';

export function buildStoryboardMessages(script, style) {
  const styleLine = style?.trim() ? '画面风格：' + styleWithAnchor(style) + '。' : '';
  return [
    { role: 'system', content: '你是一名漫剧分镜师。根据剧本，输出分镜列表 JSON：{"storyboard":[{"shot":1,"scenes":["场景名"],"duration":12,"characters":["角色名"],"props":["道具名"],"sub_shots":"0-3秒（近景、近距离、正前方平视、缓推）：画面内容（人物边走边说）；运镜：缓推；背景声音；台词：人物名+台词。..."}]}。每个分镜就是一个场景（主分镜/长镜头），尽量少拆分镜、把同一场景连续动作合并，duration 建议 按内容定（说完做完就切，最长 15 秒，不为凑满拉长）；characters/scenes/props 用名称数组；sub_shots 是把整个场景按时间连续拆成多个子分镜的画面提示词，子分镜时间首尾相接、时长之和等于 duration。台词口语化，用标点（叹号/问号/省略号）体现情绪与语速节奏，不要把情绪标签写进台词正文。' + styleLine + '只输出 JSON。' },
    { role: 'user', content: '剧本如下：\n' + JSON.stringify(script, null, 2) },
  ];
}

// —— MiniMax H3 视频提示词（兜底）——
// 仅在 LLM 尚未通过 h3-prompt-writing 技能写出 shot.video_prompt 时使用的最小兜底：
// 按 H3 规范用 __MINIMAX_H3_REF_N__ 逐个引用参考素材，注入风格/角色/场景一致性描述。
/** 清理送入视频模型的文本里易诱发参考板泄露的版式/棚拍词（保留真实人物外貌、服装、场景描述）。 */
export function stripSheetTermsForVideoPrompt(text) {
  return String(text || '')
    .replace(/[（(][^）)]*(?:三视图|四视图|面部特写|正[、, ]*侧[、, ]*背|比例一致|纯白底|纯白色背景|浅灰底|纯浅灰背景|白底或浅灰底)[^）)]*[）)]/g, '')
    .replace(/(?:人物|角色|服装)?(?:三视图|四视图|设定板|设定卡|多格拼版|九宫格|道具板)(?:[：:；;，,、。]|\s)*/g, '')
    .replace(/(?:纯白底|纯白色背景|纯浅灰背景|白底或浅灰底|灰白棚拍背景|不要画成多格)/g, '')
    .replace(/[；;，,]{2,}/g, '，')
    .replace(/^\s*[；;，,]\s*|\s*[；;，,]\s*$/g, '')
    .trim();
}

export function fallbackVideoPrompt({ references, style, characterDesc, sceneDesc, subShots, camera, visual, dialogue, characterName }) {
  const parts = [];
  if (style) parts.push('画面风格：' + styleWithAnchor(style));
  (references || []).forEach((ref, i) => {
    parts.push('__MINIMAX_H3_REF_' + (i + 1) + '__' + stripSheetTermsForVideoPrompt(ref.label || '参考'));
  });
  const safeCharDesc = stripSheetTermsForVideoPrompt(characterDesc);
  if (safeCharDesc) parts.push('角色保持一致：' + safeCharDesc);
  if (sceneDesc) parts.push('场景保持一致：' + sceneDesc);
  if (subShots) parts.push('分镜时间轴：' + subShots);
  else {
    if (camera) parts.push('镜头：' + camera);
    if (visual) parts.push(visual);
    // 全部台词由 H3 直出（2026-11-22）：入画台词照旧；画外台词（心声/OS、电话那头、广播、系统音、旁白）也写进来，
    // 标明是哪种画外声、入画人物闭嘴（offscreen-lines.js）。
    const said = onscreenDialogue(dialogue);
    if (said) parts.push((characterName || '角色') + '根据台词标点自然流露情绪、语速随句意起伏地说出“' + said + '”');
    for (const l of offscreenLines(dialogue)) {
      if (!l.text) continue;
      if (l.kind === 'os') parts.push(l.speaker + '的心声（画外内心独白，用' + l.speaker + '本人的声音；画面中的人闭着嘴不说话）：“' + l.text + '”');
      else if (l.kind === 'phone') parts.push('电话那头' + l.speaker + '的声音（从听筒里传出，用' + l.speaker + '本人的声音；接电话的人闭嘴听）：“' + l.text + '”');
      else parts.push(offscreenKindLabel(l.kind) + '（画外声，画面中的人不开口）：“' + l.text + '”');
    }
  }
  parts.push('参考图仅作人物外貌、穿着、道具与场景外观参考，必须自然融入真实拍摄场景；禁止出现多格拼图、纯色棚拍背景、文字、字幕、水印、logo、标语');
  return parts.join('，');
}

// —— 对白说话人解析与参考音频约束 ——
// 单个分镜最多允许的说话人数量（≥3 人对话必须拆成多个分镜）
export const MAX_SPEAKERS_PER_SHOT = 2;
// 单个分镜参考素材中最多允许的音频段数（MiniMax H3 节点 maxAudioVideo 上限）
export const MAX_AUDIO_REFS = 3;

// 从对白字符串中提取所有说话人名字：每行「人物：台词」，取第一个全/半角冒号前的人名，
// 剥离舞台提示括号（如「林默（站在路口）」）与句尾标点；无冒号行（画面/旁白描述）跳过。
// 只列「入画说话人」：角色的画外台词（「江澈（OS）：」「苏晴（电话）：」「江澈OS：」「电话里的王总：」，见 offscreen-lines.js）
// 整行跳过。用于单镜入画说话人上限（MAX_SPEAKERS_PER_SHOT）、说话人↔本镜绑定角色检查。
// 音色参考不要用它（会漏掉心声/电话声的说话人，2026-11-22 第1–10集共同根因）——用下面的 dialogueVoiceSpeakers。
export function dialogueSpeakerNames(dialogue) {
  if (!dialogue) return [];
  const names = new Set();
  for (const line of String(dialogue).split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    if (isOffscreenPersonLine(t)) continue;
    const m = t.match(/^(.+?)[：:]/);
    if (!m) continue;
    const name = m[1]
      .replace(/[(（][^()（）]*[)）]/g, '')   // 剥离舞台提示（站在路口）/(望着远处)
      .replace(/[，。、,;；!！?？.·]+$/g, '') // 剥离句尾标点
      .trim();
    if (name) names.add(name);
  }
  return [...names];
}

// 要拿音色参考的说话人（refs.js、speaker-check.js 用）：入画说话人（dialogueSpeakerNames）+ 角色的画外说话人
//（心声/OS、电话那头，按台词出现顺序；与入画说话人同名的去重——同一人一个声线）。
// 注意：这里的列表顺序不是音频参考顺序——refs.js 对本镜角色按 character_ids 顺序送音色，只有本镜外的画外说话人才按本列表顺序。
// 返回 [{ name, kind }]，kind：null=入画，'os'/'phone'=画外。旁白/广播/系统音不在画外部分（不配角色音色，走分镜绑定的 audios）。
export function dialogueVoiceSpeakers(dialogue) {
  const out = dialogueSpeakerNames(dialogue).map((name) => ({ name, kind: null }));
  const seen = new Set(out.map((s) => normalizeName(s.name)));
  for (const l of offscreenVoiceLines(dialogue)) {
    const key = normalizeName(l.speaker);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ name: l.speaker, kind: l.kind });
  }
  return out;
}

// 解析子分镜时间轴里最大的「结束秒数」（同时支持「0-5秒」与「0-5s」，Batch 2 修复原先漏匹配 s 单位的漏洞）
const SUBSHOT_RANGE_RE = /(\d+(?:\.\d+)?)\s*[-~—–至到]\s*(\d+(?:\.\d+)?)\s*(?:秒|s(?![a-zA-Z]))/gi;
export function parseSubShotRanges(text) {
  if (!text) return [];
  const out = [];
  let m;
  SUBSHOT_RANGE_RE.lastIndex = 0;
  while ((m = SUBSHOT_RANGE_RE.exec(String(text))) !== null) {
    out.push({ start: parseFloat(m[1]), end: parseFloat(m[2]), raw: m[0] });
  }
  return out;
}

export function parseSubShotEndSeconds(text) {
  const ranges = parseSubShotRanges(text);
  if (!ranges.length) return null;
  return ranges.reduce((mx, r) => (mx === null || r.end > mx ? r.end : mx), null);
}

export function validateSubShots(duration, subShots) {
  const ranges = parseSubShotRanges(subShots);
  if (!ranges.length) return null;
  for (const r of ranges) {
    if (!(r.end > r.start)) return '子分镜时间段起止无效（' + r.raw + '）：结束秒数必须大于开始秒数';
  }
  const maxEnd = ranges.reduce((mx, r) => (r.end > mx ? r.end : mx), 0);
  const dur = parseFloat(duration) || 0;
  if (maxEnd > dur + 0.05) {
    return '子分镜提示词的时间（' + maxEnd + ' 秒）超过了总时长（' + dur + ' 秒）';
  }
  return null;
}
