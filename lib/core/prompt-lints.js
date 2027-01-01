// 存稿检查（总导 12-14「规则有了但没落到检查」第一批）：B-002、E-014、E-008、E-012。
// 每个函数只读提示词文本（E-008 另读本镜参考素材），返回问题列表；空数组＝过。由 save_shot_video_prompt 退回。
export { propScaleMissing } from './prop-scale.js';
import { parseDialogue } from './offscreen-lines.js';

const D_RE = /<d>([\s\S]*?)<\/d>/g;

/** E-012：<d> 里念出来的数字写汉字，不写阿拉伯数字、百分号、货币符号。返回含这些字符的台词。 */
export function digitsInDialogue(text) {
  const out = [];
  for (const m of String(text || '').matchAll(D_RE)) {
    const body = m[1].replace(/^\s*\[[^\]]*\]\s*/, '');
    if (/[0-9０-９%％¥￥$€£]/.test(body)) out.push(body.trim().slice(0, 40));
  }
  return out;
}

/** E-012 时间专项：<d> 内含阿拉伯时间数字（如 16:52 / 18:26）会被 TTS 逐位误读；画面描述保留 HH:MM，<d> 须改中文口语读法。 */
export function timeDigitsInDialogue(text) {
  const out = [];
  for (const m of String(text || '').matchAll(D_RE)) {
    const body = m[1].replace(/^\s*\[[^\]]*\]\s*/, '');
    const hit = body.match(/\b\d{1,2}\s*[:：]\s*\d{2}\b/);
    if (hit) out.push(hit[0].replace(/\s+/g, ''));
  }
  return [...new Set(out)];
}

// E-014 禁用的音高、音色词（rising / trembling / flat 是语调，可用；tinny 是听筒，可用）
const PITCH_RE = /\b(low-pitched|(?:low|deep|high|sharp) (?:voice|pitch|tone|register)|deep-voiced|high-pitched|husky|raspy|gravelly|throaty|bright|young (?:male|female|man's|woman's) voice)\b|低沉|沙哑|尖细/i;
// Rule 19C（EP13 #24/#25/#30）：压低嗓音描写会让 H3 把 F0 骤降 80–100Hz，把明亮配角拉塌成低音男主声区
const VOICE_DROP_RE = /\b(?:lowers?\s+(?:his|her|their)\s+voice|lowered\s+voice|voice\s+drops?)\b/gi;
const BRIGHT_VOICE_DESC_RE = /明亮|清脆|中高音|高亢|清亮|热情/;
const SOFT_COLLAPSE_RE = /\b(?:voice\s+hushed|hushed|softer|subdued|sheepish\s*,\s*trailing\s+off)\b/i;
const SOUND_LINE_SKIP_RE = /^\s*(?:overall_soundscape|non_diegetic_music|sound|audio|ambient|room\s*tone)\s*[:：]/i;
const isDefSectionLine = (line) => /^\s*(?:subject_definitions|retention_analysis)\s*[:：]/i.test(line);
/** E-014：<d> 前（同一句里、说话人 ID 之后）不写音高、音色词；有 <d> 时另拦 lowers his/her voice 等压低嗓音词，并校验明亮声线禁写 hushed/softer/subdued/sheepish trailing off。系统声固定句（D-002）除外。返回命中的词。 */
export function pitchWordsBeforeDialogue(text, { speakerVoices = null, namesEn = null } = {}) {
  const raw = String(text || '');
  const out = [];
  const dMatches = [...raw.matchAll(D_RE)];
  const brightSpeakers = (Array.isArray(speakerVoices) ? speakerVoices : [])
    .filter((sv) => sv && BRIGHT_VOICE_DESC_RE.test(String(sv.voice_desc || '')))
    .map((sv) => {
      const zh = String(sv.speaker || '').split(/[·・（(]/)[0].trim();
      const en = (namesEn && (namesEn[zh] || namesEn[sv.speaker])) || sv.en || '';
      return { zh, en: String(en || '').trim().toLowerCase() };
    });
  for (const m of dMatches) {
    const before = raw.slice(0, m.index);
    const start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('\n'), before.lastIndexOf('</d>'), before.lastIndexOf(': '));
    const clause = before.slice(start + 1);
    if (/\bsystem\b/i.test(clause)) continue;   // D-002 系统声固定句
    const w = clause.match(PITCH_RE);
    if (w) out.push(w[0].toLowerCase());
    for (const vm of clause.matchAll(VOICE_DROP_RE)) out.push(vm[0].toLowerCase());
    if (brightSpeakers.length) {
      const lineStart = before.lastIndexOf('\n') + 1;
      const lineBefore = before.slice(lineStart);
      if (!SOUND_LINE_SKIP_RE.test(lineBefore)) {
        const hitBright = brightSpeakers.length === 1 && (!Array.isArray(speakerVoices) || speakerVoices.length === 1)
          || brightSpeakers.some((bs) => (bs.zh && lineBefore.includes(bs.zh)) || (bs.en && new RegExp('\\b' + bs.en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(lineBefore)));
        if (hitBright) {
          const prevEnd = Math.max(0, start);
          const prevStart = Math.max(before.lastIndexOf('\n', prevEnd - 1) + 1, before.lastIndexOf('. ', Math.max(0, prevEnd - 2)) + 1);
          const scanWindow = (clause + ' ' + before.slice(prevStart, prevEnd)).replace(/__MINIMAX_H3_REF_\d+__/g, ' ');
          const sm = scanWindow.match(SOFT_COLLAPSE_RE);
          if (sm) out.push(sm[0].toLowerCase() + '（明亮声线禁压低）');
        }
      }
    }
  }
  if (dMatches.length) {
    let inDefs = false;
    for (const line of raw.split(/\r?\n/)) {
      if (isDefSectionLine(line)) { inDefs = true; continue; }
      if (inDefs && /^\s*(?:summary|detailed_description|shot_breakdown|\[Shot|overall_soundscape)\b/i.test(line)) inDefs = false;
      if (inDefs || SOUND_LINE_SKIP_RE.test(line) || /\bsystem\b/i.test(line)) continue;
      const stripped = line.replace(D_RE, ' ');
      for (const vm of stripped.matchAll(VOICE_DROP_RE)) out.push(vm[0].toLowerCase());
    }
  }
  return [...new Set(out)];
}

function dialogueSpeakerCount(dialogue) {
  const names = new Set();
  for (const line of String(dialogue || '').split(/\r?\n/)) {
    const m = line.match(/^\s*([^：:（(\n]{1,16})(?:\s*[（(][^）)]*[）)])?\s*[：:]/);
    if (m && m[1].trim()) names.add(m[1].trim());
  }
  return names.size;
}

/**
 * B-002：(Sx) 按本镜开口顺序编号：第一句台词的说话人是 S1，之后新出现的声音依次 S2、S3；
 * 多说话人/多台词镜强制每条 <d> 前及 subject_definitions 音色句显式标注 (Sx)，防男女串音与声线漂移；
 * 音色句 `… voice (Sk)` 的 k 要在台词里用过。返回问题描述。
 */
export function speakerIdProblems(text, { dialogue = '' } = {}) {
  const raw = String(text || '');
  const out = [];
  const order = [];
  const dMatches = [...raw.matchAll(D_RE)];
  const voiceDefMatches = [...raw.matchAll(/__MINIMAX_H3_REF_\d+__ is [^.\n]{0,80}?voice[^\n.]*/gi)]
    .filter((vm) => !/\b(?:does not use|not used|unused)\b/i.test(vm[0]));
  const isMulti = dMatches.length >= 2 || voiceDefMatches.length >= 2 || dialogueSpeakerCount(dialogue) >= 2;
  let prevEnd = 0;
  dMatches.forEach((m, idx) => {
    const lookStart = Math.max(prevEnd, m.index - 400);
    const before = raw.slice(lookStart, m.index);
    prevEnd = m.index + m[0].length;
    const ids = [...before.matchAll(/\(S(\d+)\)/g)];
    if (!ids.length) {
      if (isMulti) {
        out.push('多说话人/多台词镜第 ' + (idx + 1) + ' 条 <d> 前缺少显式声纹标签 (Sx)（易致男女串音或声线漂移，须在 subject_definitions 与每条 <d> 前标注 (S1)/(S2)）');
      }
      return;
    }
    const id = Number(ids[ids.length - 1][1]);
    if (!order.includes(id)) order.push(id);
  });
  order.forEach((id, i) => { if (id !== i + 1) out.push('第 ' + (i + 1) + ' 个开口的声音写成了 (S' + id + ')，应为 (S' + (i + 1) + ')'); });
  const used = new Set(order);
  if (voiceDefMatches.length >= 2) {
    for (const vm of voiceDefMatches) {
      if (!/\(S\d+\)/.test(vm[0])) {
        out.push('多音色参考镜 subject_definitions 音色句缺少显式声纹标签 (Sx)：「' + vm[0].slice(0, 60).trim() + '」');
      }
    }
  }
  for (const m of raw.matchAll(/__MINIMAX_H3_REF_\d+__ is [^.\n]{0,80}?voice[^.\n]{0,40}?\(S(\d+)\)/g)) {
    if (order.length && !used.has(Number(m[1]))) out.push('音色句用了 (S' + m[1] + ')，台词里没有这个编号');
  }
  return [...new Set(out)];
}

const zhName = (label) => String(label || '').replace(/的声音[\s\S]*$/, '').split(/[（(·：:\s]/)[0].trim();
/** 提示词里把第 n 个参考当音色用的地方（只认明确写法）：`REF_n is X's voice`、`REF_n is the voice of`、`in the voice of REF_n`、`Voice of X: REF_n`、`REF_n, voice reference`。 */
export function voiceUsesOf(text, n) {
  const R = '__MINIMAX_H3_REF_' + n + '__';
  const pats = [
    R + ' is [^.\\n]{0,60}?[\'’]s voice\\b(?!-)',
    R + ' is (?:the )?voice (?:of|for)\\b',
    'in the voice of ' + R,
    '\\bvoice of [^:\\n]{1,40}: ' + R,
    R + ',? (?:is )?(?:a |the )?voice reference\\b',
    R + ' is [^.\\n]{0,40}\\bvoice reference\\b',
    '\\bvoice referenced from ' + R,
  ];
  return pats.reduce((a, p) => a + [...String(text || '').matchAll(new RegExp(p, 'gi'))].length, 0);
}
/**
 * E-008：音色参考编号按 IC 装配顺序。存稿时对照本镜参考素材（顺序＝占位符编号）：
 * 图片参考不能当音色用；每个音色参考至少当音色用一次。返回问题描述。
 */
export function voiceRefProblems(text, references = []) {
  const out = [];
  references.forEach((r, i) => {
    if (!r) return;
    const uses = voiceUsesOf(text, i + 1);
    if (r.type !== 'audio' && uses) out.push('__MINIMAX_H3_REF_' + (i + 1) + '__ 是图片（' + zhName(r.label) + '），不能当音色写');
    if (r.type === 'audio' && !uses) out.push('__MINIMAX_H3_REF_' + (i + 1) + '__ 是' + zhName(r.label) + '的声音，提示词没有当音色用（写 `__MINIMAX_H3_REF_' + (i + 1) + '__ is <名字>\'s voice (Sx)`）');
  });
  return out;
}

// 存稿检查第二批（总导 12-14，人数／服装抽样 20 条里写稿问题的两类）

const ALONE_RE = /(画面?里|画中|镜头里|画内)?(没有别人|再无旁人|空无一人|没有其他人|没有第二个人)/;
const CROWD_RE = /\b(passers?-by|passersby|pedestrians?|shoppers?|diners?|customers?|crowds?|colleagues|onlookers?|bystanders?|other (?:people|guests|patrons)|extras)\b/gi;
const NEG_BEFORE = /\b(no|without|nor|not|never|empty of|free of|zero)\b[^.;]{0,24}$/i;
/** A：分镜写「没有别人」，提示词却写了路人、食客、同事这类背景人。返回命中的词。 */
export function crowdInAloneShot(storyboard, text) {
  if (!ALONE_RE.test(String(storyboard || ''))) return [];
  const raw = String(text || ''); const out = [];
  for (const m of raw.matchAll(CROWD_RE)) {
    if (NEG_BEFORE.test(raw.slice(Math.max(0, m.index - 60), m.index))) continue;
    out.push(m[0].toLowerCase());
  }
  return [...new Set(out)];
}

const OUTER_ZH = /(外套|西装上衣|西服上衣|夹克|大衣|风衣|皮衣|开衫)/;
const OUTER_NEG = /(无|不穿|没穿|不带|没有)[^，。；、]{0,8}(外套|西装上衣|西服上衣|夹克|大衣|风衣|皮衣|开衫)/g;
const OUTER_OFF_ZH = /(搭在|挂在|拿在|拎着|抱着|叠好|放在)[^，。；]{0,6}(外套|西装|夹克|大衣|风衣)|(外套|西装|夹克|大衣|风衣)[^，。；]{0,6}(搭在|挂在|拿在|放在|脱)/;
const OFF_EN = /\b(jacket|coat|blazer|overcoat|cardigan)\b[^.;]{0,50}?\b(laid|lying|lies|carried|carries|hung|hangs|hanging|folded|tucked under|slung over (?:his|her) (?:arm|forearm)|draped over (?:his|her|the) (?:arm|forearm|armrest|chair|back of)|over (?:his|her) (?:arm|forearm)|over the (?:armrest|back of|chair)|in (?:his|her) hand|taken off|off and)\b/gi;
const STORY_CHANGE = /(脱|穿上|穿回|披上|套上|换上)/;
/**
 * C：服装资产写着穿外衣（外套、西装上衣、夹克……），提示词却写成搭着、挂着、拿在手里、脱下。
 * 分镜里本镜有脱、穿、披、换的动作就放过（前后状态本来不一样）；资产自己写外衣搭着、拿着的也放过。
 * costumes：本镜绑的服装资产 [{ name, description }]。返回命中句片段。
 */
export function outerwearOffVsAsset(text, costumes = [], storyboard = '') {
  if (STORY_CHANGE.test(String(storyboard || ''))) return [];
  const worn = (costumes || []).some((c) => {
    const d = String((c && c.description) || '').replace(OUTER_NEG, '');
    return OUTER_ZH.test(d) && !OUTER_OFF_ZH.test(d);
  });
  if (!worn) return [];
  return [...String(text || '').matchAll(OFF_EN)].map((m) => m[0].slice(0, 70));
}

/**
 * C 往前一步（总导 12-14：第 14 章分镜写「西装外套搭在左胳膊上」，原著和服装资产都是穿着）：
 * 画面（visual、sub_shots）写外衣搭着、拿着、脱下，本镜又没有脱、穿、披、换的动作，而本镜服装资产写外衣穿着 → 返回命中的片段。
 */
const OUTER_OFF_STORY = /(搭在|挂在|拿在|拎着|抱着|攥着|夹着|叠好|放在|脱下的|脱掉的)[^，。；｜]{0,8}(外套|西装|夹克|大衣|风衣|皮衣|开衫)|(外套|西装|夹克|大衣|风衣|皮衣|开衫)[^，。；｜]{0,6}(搭在|挂在|拿在|放在|叠在|担在)/g;
const STORY_ACTION = /(脱下|脱掉|脱了|脱去|穿上|穿回|披上|套上|换上|解下)/;
export function outerwearOffInStoryboard(storyboard, costumes = []) {
  const t = String(storyboard || '');
  if (STORY_ACTION.test(t)) return [];
  const worn = (costumes || []).some((c) => { const d = String((c && c.description) || '').replace(OUTER_NEG, ''); return OUTER_ZH.test(d) && !OUTER_OFF_ZH.test(d); });
  if (!worn) return [];
  return [...new Set([...t.matchAll(OUTER_OFF_STORY)].map((m) => m[0]))];
}

/**
 * 画里一人却把旁人写在画框边上（12-14 画边露人一类：15 镜抽样 10 镜是提示词写了「just off screen-right」这类，
 * 模型照位置把人画到画边；全项目带「画里一人」的选用片，有这类句子的画边入画 12%，只写 behind the camera 的 2%）。
 * 分镜分时段有「画里一人」时，提示词不许用「紧挨画框外」的说法给别人定位：不在画里的人写在机位后面（behind the camera），或不写位置。
 */
const NEAR_FRAME_RE = /\bjust (?:off|outside|past|beyond)[ -](?:the |this |that )?(?:screen|frame|framing|shot)(?:[ -](?:left|right|edge))?|\bjust past the (?:left |right )?frame edge|\bbeyond the (?:left|right) (?:frame )?edge|\bout of frame (?:at|to|on) (?:the )?screen[ -]?(?:left|right)|\bat the (?:left|right) (?:frame )?edge of (?:the )?frame/gi;
export function nearFrameNeighbor(storyboard, text) {
  if (!/画里一人/.test(String(storyboard || ''))) return [];
  return [...new Set([...String(text || '').matchAll(NEAR_FRAME_RE)].map((m) => m[0]))];
}

// Batch 2：同工装多人镜，检查 subject_definitions 里每位同工装角色是否写清脸发/体型区分词（防 EP10 同工装撞脸）
const UNIFORM_TAG_RE = /(工装|制服|工作服|职业装|校服|护士服|保安服|服务员|前台|导购|销售|经理西装|深色西装|黑色西装|白衬衫)/;
const FACE_HAIR_EN_RE = /\b(hair|bangs|fringe|ponytail|bob|bun|braid|curly|wavy|straight|buzz|crew cut|swept[- ]back|parted|glasses|spectacles|oval|round|angular|jaw|cheek|slim|slender|petite|tall|plump|stocky|broad[- ]shouldered|mustache|beard|stubble|wrinkle|early|mid|late|twenties|thirties|forties|fifties|\d0s)\b/i;

/**
 * 同工装多人镜脸发区分检查：仅当本镜 ≥2 位绑定角色穿着同类工装/制服时生效。
 * 传 references 时只检查其中「人物图」占位符（彻底避开场景/道具/站位图）；不传时退回排除非人物关键词。
 * 返回缺少脸/发/体型区分描述的角色提示；空数组 = 通过。
 */
const NON_CHAR_DEF_RE = /\b(?:voice|scene|room|background|office|hall|shop|showroom|store|prop|layout|reference sheet only|empty photo|photo of|blocking|diagram|furniture|audi|sedan|car|phone|paper|form|flyer|stabilizer|place of|location|multi-view|overview|counter|desk|table|window|door)\b/i;

export function sameUniformFaceDistinction(text, boundCostumes = [], references = null) {
  const list = (boundCostumes || []).filter((c) => c && c.character && UNIFORM_TAG_RE.test(String(c.costume_name || '') + ' ' + String(c.description || '')));
  if (list.length < 2) return [];
  const groups = new Map();
  for (const c of list) {
    const m = (String(c.costume_name || '') + ' ' + String(c.description || '')).match(UNIFORM_TAG_RE);
    const k = m ? m[1] : 'uniform';
    if (!groups.has(k)) groups.set(k, []);
    if (!groups.get(k).some((x) => x.character === c.character)) groups.get(k).push(c);
  }
  const shared = [...groups.values()].filter((g) => g.length >= 2);
  if (!shared.length) return [];
  const uniformNames = new Set(shared.flat().map((c) => c.character));
  // 若有 references，精确定位穿同类工装的人物 REF 编号
  let targetRefNums = null;
  if (Array.isArray(references) && references.length) {
    targetRefNums = new Set();
    references.forEach((r, idx) => {
      if (!r || r.type !== 'image') return;
      const lab = String(r.label || '');
      if ([...uniformNames].some((nm) => lab.startsWith(nm + '（') || lab.startsWith(nm + '(') || lab === nm)) {
        targetRefNums.add(idx + 1);
      }
    });
    if (targetRefNums.size < 2) return [];
  }
  const raw = String(text || '');
  const cut = raw.search(/\b(?:detailed_description|shot_breakdown|\[Shot\s*1\])\b/i);
  const head = cut > 0 ? raw.slice(0, cut) : raw.slice(0, Math.min(raw.length, 2400));
  const defMatches = [...head.matchAll(/__MINIMAX_H3_REF_(\d+)__\s+is\s+[^\n]+/gi)];
  const charDefs = defMatches.filter((m) => {
    const refNum = Number(m[1]);
    if (targetRefNums) return targetRefNums.has(refNum);
    return !NON_CHAR_DEF_RE.test(m[0].slice(0, 120));
  }).map((m) => m[0]);
  if (charDefs.length < 2) return [];
  const lack = charDefs.filter((l) => !FACE_HAIR_EN_RE.test(l));
  if (!lack.length) return [];
  return lack.map((l) => l.slice(0, 72).trim());
}

// Batch 3（idx 7 实片诊断）：分镜写苦笑/硬挤笑/僵笑/笑容泄掉/尬笑等克制情绪时，禁止提示词写未否定的 smile/grin/beam（防 H3 演成灿烂大笑）
const AWKWARD_SMILE_SB_RE = /(?:苦笑|硬挤|挤出[^，。；\n]{0,4}笑|僵笑|笑容?[^，。；\n]{0,6}泄掉|尬笑|勉强[^，。；\n]{0,4}笑|冷笑)/;
const SMILE_EN_RE = /\b(smile|smiles|smiling|grin|grins|grinning|beam|beaming)\b/gi;
const SMILE_NEG_BEFORE_RE = /\b(?:no|not|without|never|barely|stops?|drop|drops|dropping|fade|fades|fading|vanish|vanishes|wipe|wipes|lose|loses|drained|gone|forgets?)\b[^.;,\n]{0,22}$/i;
const SMILE_FADE_AFTER_RE = /^\s+(?:fades?|fading|drops?|dropping|vanishes?|dies|dying|melts?\s+away|disappears?|collapses?|slips?\s+away|falls?\s+away|gone|drains?)\b/i;

export function awkwardSmileInPrompt(storyboard, text) {
  if (!AWKWARD_SMILE_SB_RE.test(String(storyboard || ''))) return [];
  const clean = String(text || '').replace(/<d>[\s\S]*?<\/d>/g, ' ');
  const out = [];
  for (const m of clean.matchAll(SMILE_EN_RE)) {
    const before = clean.slice(Math.max(0, m.index - 28), m.index);
    const after = clean.slice(m.index + m[0].length, m.index + m[0].length + 22);
    if (SMILE_NEG_BEFORE_RE.test(before) || SMILE_FADE_AFTER_RE.test(after)) continue;
    out.push(m[0].toLowerCase());
  }
  return [...new Set(out)];
}

// Batch 3（idx 5 实片诊断）：机位底图镜已由首帧像素与 plate.background 锁死背景同事，严禁写 FX-009 整群定色句或私造底图之外的新路人衣着清单
const PLATE_PALETTE_INVENT_RE = /\ball (?:the )?other (?:colleagues|guests|diners|customers|onlookers|people|workers|staff|employees) wear\b[^.\n]{0,120}/gi;
const INVENTED_OUTFIT_RE = /\b(?:brown|camel|cream|wine[- ]red|burgundy|olive|khaki|mustard|maroon|purple|violet|orange|yellow|pink|coral|teal|turquoise)\s+(?:knit\s+)?(?:sweater|blouse|polo|cardigan|jacket|hoodie|vest|shirt|tee|t-shirt|top)\b/gi;

export function plateInventedCrowd(text, plate) {
  if (!plate) return [];
  const clean = String(text || '').replace(/<d>[\s\S]*?<\/d>/g, ' ');
  const hits = [...clean.matchAll(PLATE_PALETTE_INVENT_RE)].map((m) => m[0].trim().slice(0, 100));
  if (hits.length) return hits;
  // 若非整群句，但编造了 ≥3 套彩色陌生人衣着（且明显超出 plate.background 中描述的几人），也提醒删掉
  const bgCount = Math.max(1, String(plate.background || '').split(/[；;，,、]/).filter((x) => /衣|衫|裙|外套|卫衣|毛衣|夹克|西装|T恤|Polo/i.test(x)).length);
  const outfits = [...new Set([...clean.matchAll(INVENTED_OUTFIT_RE)].map((m) => m[0].toLowerCase()))];
  if (outfits.length >= Math.max(3, bgCount + 2)) {
    return ['底图镜疑私造额外路人衣着：' + outfits.slice(0, 4).join(' / ')];
  }
  return [];
}

// Fix 4（EP23 #1 代驾绑了角色却在 video_prompt 零描述无 REF，导致 H3 克隆双主角）：
// 检查 shot.character_ids 已绑定的非纯画外有名人物，若 video_prompt 里既无对应参考图占位符、又无其名字/身份描述，报漏写。
const ROLE_EN_SYNONYMS = [
  [/代驾|司机|驾驶员/, /\b(?:designated\s+driver|chauffeur|driver)\b/i],
  [/保安|门卫/, /\b(?:security\s+guard|guard|doorman)\b/i],
  [/店员|导购|服务员|收银|前台|销售/, /\b(?:clerk|attendant|waiter|waitress|cashier|receptionist|sales(?:person|woman|man)|staff|employee)\b/i],
  [/男同事/, /\b(?:male\s+colleague|male\s+coworker)\b/i],
  [/女同事/, /\b(?:female\s+colleague|female\s+coworker)\b/i],
  [/老板|经理|主管|店长/, /\b(?:boss|manager|supervisor|director|owner)\b/i],
  [/民警|警察|交警/, /\b(?:police|officer|cop)\b/i],
  [/医生|大夫/, /\b(?:doctor|physician)\b/i],
  [/护士/, /\b(?:nurse)\b/i],
  [/骑手|外卖/, /\b(?:delivery\s+(?:rider|driver|man)|courier|rider)\b/i],
  [/换锁|开锁|维修|师傅/, /\b(?:locksmith|technician|repairman|worker|master)\b/i],
  [/买家|顾客|客户/, /\b(?:buyer|customer|client|shopper)\b/i],
  [/路人|围观|旁人/, /\b(?:passerby|bystander|pedestrian|onlooker|crowd|stranger|man|woman)\b/i],
  [/客服/, /\b(?:customer\s+service|representative|operator|caller)\b/i],
  [/童年|幼年|少年/, /\b(?:young|boy|child|kid)\b/i],
];
const OFFSCREEN_SB_HINT_RE = /(?:画外|画面外|画框外|不在画|不入画|镜头后|机位后|裁在画外|离场|已离开|电话那头|听筒里|传来.{0,10}声音|心声|语音|微信)/;

export function missingBoundCharactersInPrompt(text, shot, assets = [], references = [], namesEn = null) {
  if (!shot || !Array.isArray(shot.character_ids) || !shot.character_ids.length) return [];
  const clean = String(text || '').replace(/<d>[\s\S]*?<\/d>/g, ' ');
  if (!clean.trim()) return [];
  const byId = new Map((assets || []).filter(Boolean).map((a) => [a.id, a]));
  const sb = [shot.visual || '', typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots || '')].join('\n');
  const dlg = String(shot.dialogue || '');
  const out = [];
  for (const cid of [...new Set(shot.character_ids)]) {
    const c = byId.get(cid);
    if (!c || c.category !== 'character' || !c.name) continue;
    const baseName = String(c.name).split(/[·・]/)[0].trim();
    if (!baseName || /^(?:系统|旁白)$/.test(baseName)) continue;
    // 若分镜仅将其作为画外声或明确写明不在画里，放行
    const mentionedInSb = sb.includes(baseName);
    if (mentionedInSb) {
      const clauses = sb.split(/[。；;！？\n]/).filter((cl) => cl.includes(baseName));
      if (clauses.length && clauses.every((cl) => OFFSCREEN_SB_HINT_RE.test(cl))) continue;
    } else {
      // 未在 visual/sub_shots 出现：若是纯画外台词（电话/心声/画外/短信）或单人特写则放行
      const esc = baseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const offVoiceOnly = new RegExp(esc + '\\s*[（(](?:电话|心声|OS|画外|语音|短信|消息|广播)[）)]').test(dlg);
      if (offVoiceOnly) continue;
      if (/单人|特写|画里(?:只有)?一人/.test(String(shot.camera || ''))) continue;
    }
    // 1) 检查该角色对应的图片 REF 占位符是否出现在提示词中
    let hasRefInPrompt = false;
    (references || []).forEach((r, i) => {
      if (!r || r.type !== 'image') return;
      const lab = String(r.label || '');
      if (lab === baseName || lab.startsWith(baseName + '（') || lab.startsWith(baseName + '(') || lab.startsWith(baseName + '·') || lab.startsWith(baseName + ' ')) {
        if (clean.includes('__MINIMAX_H3_REF_' + (i + 1) + '__')) hasRefInPrompt = true;
      }
    });
    if (hasRefInPrompt) continue;
    // 2) 检查中文名 / 译名表英文名 / 通用职业英文名是否出现
    if (clean.includes(baseName)) continue;
    const enName = namesEn && (namesEn[baseName] || namesEn[c.name]);
    if (enName && new RegExp('\\b' + String(enName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(clean)) continue;
    const syn = ROLE_EN_SYNONYMS.find(([zhRe]) => zhRe.test(baseName));
    if (syn && syn[1].test(clean)) continue;
    out.push('已绑定人物「' + baseName + '」在提示词中既无参考图占位符也无外观/身份描述（易致模型克隆主角）；请补齐该人物外貌与站位，若不入画请写明 behind the camera / off-screen');
  }
  return out;
}

// Fix 5A（EP09 #21–#23、EP12 #32 右舵翻车）：车外侧拍 / 车内左舵几何自相矛盾机检
const RHD_EXPLICIT_RE = /\b(?:right[- ]hand[- ]drive|rhd|steering wheel on the right[- ]hand side of the car)\b|右舵|右侧驾驶座/i;
const EXT_FACE_RIGHT_RE = /(?:front\s+of\s+the\s+car\s+(?:faces?|points?|pointing|toward)\s+screen[- ]right|car\s+(?:faces?|facing|pointed|pointing)\s+screen[- ]right|hood\s+(?:at|on|toward)\s+screen[- ]right|screen[- ]left\s+is\s+the\s+rear[^.\n]{0,60}screen[- ]right\s+is\s+the\s+front)/i;
const NEAR_SIDE_WHEEL_RE = /(?:driver(?:'s)?\s+(?:side|door|window|seat)\s+(?:is\s+)?(?:nearest|closest|facing\s+the\s+camera)|steering\s+wheel\s+(?:is\s+)?(?:on\s+the\s+near\s+side|closest\s+to\s+the\s+camera|nearest\s+the\s+camera|in\s+front\s+of\s+(?:him|her|the\s+driver)\s+on\s+screen[- ]right))/i;
const REAR_TO_FRONT_RE = /(?:from\s+the\s+(?:back|rear)\s+seat\s+looking\s+forward|from\s+behind\s+the\s+front\s+seats?\s+looking\s+forward|rear[- ]seat\s+view\s+looking\s+forward)/i;
const WHEEL_SCREEN_RIGHT_RE = /steering\s+wheel\s+(?:is\s+)?(?:on|at)\s+screen[- ]right/i;
const RHD_GEAR_RE = /(?:driver\s+(?:on|at)\s+the\s+right[^.\n]{0,60}(?:gear\s*shift|center\s+console)\s+on\s+(?:his|her)\s+left|(?:gear\s*shift|gear\s*lever)\s+(?:is\s+)?on\s+(?:the\s+driver's|his|her)\s+left)/i;

export function lhdGeometryContradiction(text) {
  const clean = String(text || '').replace(/<d>[\s\S]*?<\/d>/g, ' ');
  const out = [];
  if (RHD_EXPLICIT_RE.test(clean)) out.push('提示词出现右舵写法（国内左舵严禁右舵）');
  if (EXT_FACE_RIGHT_RE.test(clean) && NEAR_SIDE_WHEEL_RE.test(clean)) {
    out.push('车外侧拍车头朝画面右时近侧是副驾门，严禁在近侧画方向盘或写主驾门在近侧（FX-014 左舵换算冲突）');
  }
  if (REAR_TO_FRONT_RE.test(clean) && WHEEL_SCREEN_RIGHT_RE.test(clean)) {
    out.push('后座朝前拍国内左舵方向盘应在画面左（screen-left），提示词写成了 screen-right（FX-014）');
  }
  if (RHD_GEAR_RE.test(clean)) {
    out.push('国内左舵中控档杆应在驾驶员右侧，提示词写成了驾驶员左侧（右舵构图，FX-014）');
  }
  return out;
}

// Fix 5B（EP29 #39 浴巾低机位走光过审风险）：浴室/浴巾场景禁止贴地/低机位拍两腿之间
const BATH_TOWEL_CTX_RE = /(?:浴巾|淋浴|浴室|洗澡|bath\s+towel|towel\s+wrapped\s+around|in\s+the\s+bathroom|shower\s+room|after\s+a\s+shower)/i;
const LOW_ANGLE_CROTCH_RE = /\b(?:low[- ]angle|floor[- ]level|ground[- ]level|worm'?s[- ]eye|from\s+the\s+(?:tile\s+)?floor\s+looking\s+up|camera\s+(?:low\s+)?on\s+the\s+(?:tile\s+)?floor|between\s+(?:his|her)\s+(?:legs|knees|thighs)|gap\s+between\s+(?:his|her)\s+legs)\b/i;

export function bathLowAngleRisk(storyboard, text) {
  const sb = String(storyboard || '');
  const clean = String(text || '').replace(/<d>[\s\S]*?<\/d>/g, ' ');
  if (!BATH_TOWEL_CTX_RE.test(sb) && !BATH_TOWEL_CTX_RE.test(clean)) return [];
  const hits = [...new Set([...clean.matchAll(new RegExp(LOW_ANGLE_CROTCH_RE.source, 'gi'))].map((m) => m[0]))];
  if (!hits.length) return [];
  return ['浴室/浴巾场景禁贴地或低机位拍两腿之间（命中：' + hits.slice(0, 3).join(' / ') + '）；FX-020 要求机位高于膝盖或采用腰以上中近景/侧面视角，确保浴巾严密遮盖胯部无走光风险'];
}

// ── 2026-12-30 系统性 6 类实证规则 lint ──

const OFFSCREEN_DEF_RE = /\b(?:never appears?|not in frame|stays? behind the camera|stays? off[- ]?screen|out of frame for the whole shot|off[- ]?screen only)\b/i;
const DEF_LOOK_DETAIL_RE = /\b(?:t-?shirt|shirt|trousers|pants|shorts|skirt|dress|jacket|coat|suit|hoodie|sweater|blouse|shoes?|heels?|sneakers?|long hair|short hair|ponytail|bangs|fringe|buzz cut|crew cut|curly|wavy|glasses|spectacles)\b/i;
const NEG_ANATOMY_RE = /\b(?:four smaller toes|finger[- ]like sleeves|extra (?:fingers?|toes?|limbs?|arms?|hands?|legs?|heads?)|six fingers?|missing fingers?|deformed hands?|mutated limbs?)\b/gi;
const SLIDING_DOOR_RE = /\b(?:automatic\s+)?sliding\s+glass\s+doors?\b/gi;
// 规则 12（EP29 #11 / EP26 #25 / EP16 #2）：负向动作/电信铃声/关门禁语（反向诱发静音大张嘴、真实电信铃声、大门自关砸响）
const ZERO_MOUTH_BEFORE_RE = /\b(?:zero|no)\s+(?:mouth|lip)\s+(?:opening|movement|motion)\b[^.\n]{0,40}\bbefore\s+\d+(?:\.\d+)?\s*s\b/gi;
const NEG_RING_CHIME_RE = /\b(?:no|zero|without|never)\b[^.;,:)\n]{0,36}\b(?:ringing(?:\s+tone)?|ringtone|dial\s+tone|connecting\s+(?:chimes?|tones?)|(?:phone\s+)?chimes?)\b/gi;
const NEG_DOOR_CLOSE_RE = /\b(?:no|zero|without|never|doesn'?t|does\s+not)\b[^.;,:)\n]{0,36}\b(?:(?:door|doors|gate|gates|leaf|leaves)\s+(?:slams?|slamming|closes?|closing|move\s+or\s+close)|door\s+slam)\b|\b(?:door|doors|gate|gates|leaf|leaves)\b[^.;,:)\n]{0,16}\b(?:never|doesn'?t|does\s+not)\s+(?:move\s+or\s+)?(?:slams?|closes?)\b/gi;

/**
 * 反“粉红大象”正向描述检查（FX-039，走 pinkAsked 退一次提醒）：
 * ① subject_definitions 里写明画外/不出镜的角色却仍详写衣着外貌（会把角色召唤进背景）；
 * ② 枚举畸形解剖细节（`never a second <Name>` 已降为非阻断 warn_craft，避免老稿返修批量回退）；
 * ③ 写 `automatic sliding glass doors`（易穿门），应正向写固定开启状态（如 hinged glass double doors latched wide open at 90 degrees）；
 * ④ 规则 12：`zero/no mouth opening/movement before X.Xs`、`no ringing/connecting chimes`、负向 `door slam/closes` 须改为正向静态描述。
 */
export function pinkElephantRisks(text) {
  const clean = String(text || '').replace(/<d>[\s\S]*?<\/d>/g, ' ');
  if (!clean.trim()) return [];
  const out = [];
  const bodyCut = clean.search(/\b(?:detailed_description|shot_breakdown|\[Shot\s*1\])\b/i);
  const head = bodyCut > 0 ? clean.slice(0, bodyCut) : clean.slice(0, Math.min(clean.length, 2400));
  for (const line of head.split(/\r?\n/)) {
    if (!/__MINIMAX_H3_REF_\d+__/i.test(line)) continue;
    if (OFFSCREEN_DEF_RE.test(line) && DEF_LOOK_DETAIL_RE.test(line)) {
      out.push('反粉红大象：subject_definitions 里标注不出镜/画外角色却仍详写其衣着外貌（「' + line.trim().slice(0, 68) + '」），会把画外角色召唤进画面；请删除外观衣着描写（也不绑其图片参考）');
    }
  }
  const negHits = [...new Set([...clean.matchAll(NEG_ANATOMY_RE)].map((m) => m[0]))];
  if (negHits.length) {
    out.push('反粉红大象：禁止枚举负向畸形解剖细节（' + negHits.slice(0, 3).join(' / ') + '）；请改为正向完整人体清晰描述');
  }
  const doorHits = [...new Set([...clean.matchAll(SLIDING_DOOR_RE)].map((m) => m[0]))];
  if (doorHits.length) {
    out.push('反粉红大象：出现「' + doorHits[0] + '」（易导致人物穿门）；请改为正向固定开启描述，如 hinged glass double doors latched wide open at 90 degrees');
  }
  const mouthHits = [...new Set([...clean.matchAll(ZERO_MOUTH_BEFORE_RE)].map((m) => m[0].trim()))];
  if (mouthHits.length) {
    out.push('反粉红大象：出现「' + mouthHits[0] + '」（会反向诱发静音提前大张嘴并推迟起音）；请改为正向静态闭唇描写，如 lips resting naturally together and still');
  }
  const ringHits = [...new Set([...clean.matchAll(NEG_RING_CHIME_RE)].map((m) => m[0].trim()))];
  if (ringHits.length) {
    out.push('反粉红大象：出现「' + ringHits[0] + '」（会反向刷出真实 480+440Hz 电信铃声）；请改为纯正向静谧环境音，如 quiet serene room tone');
  }
  const dCloseHits = [...new Set([...clean.matchAll(NEG_DOOR_CLOSE_RE)].map((m) => m[0].trim()))];
  if (dCloseHits.length) {
    out.push('反粉红大象：出现「' + dCloseHits[0] + '」（会反向诱发大门自关砸出巨响）；请改为正向静态描述，如 both double door leaves rest completely still and wide open');
  }
  return out;
}

const SINGLE_PROP_ACTION_RE = /(?:单根|一根|单条|一条|一块|一枚|一张|落袋|塞进口袋|放进口袋|放进裤兜|装进口袋|揣进口袋|掏出|递出)/;
const MULTI_PROP_PLURAL_RE = /(?:两|三|四|五|多|几|堆|排|摞|一排|一堆|好几)/;
const MULTI_OBJ_ASSET_RE = /(?:2\s*[×xX*]\s*2|四格|四条|四块|多条|多块|特写拼图|拼板)/;
const NON_HAND_MULTI_PROP_RE = /(?:Q版|奥迪|轿车|汽车|SUV|面包车|出租车|公交)/i;

/** 资产绑定防呆（FX-039）：单件投放/入袋镜误绑 2×2/多物体特写拼图道具参考（易砍头或一分二）。 */
export function multiViewPropOnSingleShot(storyboard, props = []) {
  const sb = String(storyboard || '');
  if (!SINGLE_PROP_ACTION_RE.test(sb)) return [];
  const clauses = sb.split(/[。；;！？\n]/).filter((c) => SINGLE_PROP_ACTION_RE.test(c));
  if (!clauses.some((c) => !MULTI_PROP_PLURAL_RE.test(c))) return [];
  const out = [];
  for (const p of props || []) {
    if (!p || (p.category && p.category !== 'prop')) continue;
    const name = String(p.name || p.id || '');
    if (NON_HAND_MULTI_PROP_RE.test(name)) continue;
    const blob = name + ' ' + String(p.description || '');
    if (MULTI_OBJ_ASSET_RE.test(blob)) {
      out.push('单件投放/入袋镜绑定了多物体/多视角特写道具「' + name + '」（易致画面裁切或物体一分二），建议解绑或换用单件干净参考图');
    }
  }
  return out;
}

const ASSET_YOUNG_RE = /(?:20\s*出头|二十出头|二十多岁|20\s*多岁|二十来岁|年轻|青年|少年)/;
const ASSET_BALD_NO_HAT_RE = /(?:光头|寸头|秃头|不戴帽|无帽|没戴帽)/;
const PROMPT_OLD_RE = /\b(?:middle[- ]aged|late\s+40s|mid[- ]40s|early\s+50s|mid[- ]50s|late\s+50s|50s|fifty|elderly|old\s+man|old\s+woman|grey[- ]haired|gray[- ]haired)\b/i;
const PROMPT_HAT_LONGHAIR_RE = /\b(?:wearing\s+a\s+(?:cap|hat)|capped|baseball\s+cap|security\s+cap|long\s+hair|shoulder[- ]length\s+hair|thick\s+hair)\b/i;

/** 资产属性防漂移（FX-039）：禁止提示词改写角色参考图既定的年轻/中年年龄或光头无帽/长发戴帽属性。 */
export function charAttrDriftInPrompt(text, shot, assets = [], references = []) {
  if (!shot || !Array.isArray(shot.character_ids) || !shot.character_ids.length) return [];
  const clean = String(text || '').replace(/<d>[\s\S]*?<\/d>/g, ' ');
  const bodyCut = clean.search(/\b(?:detailed_description|shot_breakdown|\[Shot\s*1\])\b/i);
  const head = bodyCut > 0 ? clean.slice(0, bodyCut) : clean.slice(0, Math.min(clean.length, 2400));
  const byId = new Map((assets || []).filter(Boolean).map((a) => [a.id, a]));
  const out = [];
  for (const cid of [...new Set(shot.character_ids)]) {
    const c = byId.get(cid);
    if (!c || c.category !== 'character' || !c.name) continue;
    const baseName = String(c.name).split(/[·・]/)[0].trim();
    const desc = String(c.description || '');
    const defLines = [];
    (references || []).forEach((r, i) => {
      if (!r || r.type !== 'image') return;
      const lab = String(r.label || '');
      if (lab === baseName || lab.startsWith(baseName + '（') || lab.startsWith(baseName + '(') || lab.startsWith(baseName + '·') || lab.startsWith(baseName + ' ')) {
        const m = head.match(new RegExp('__MINIMAX_H3_REF_' + (i + 1) + '__\\s+is\\s+[^\\n]+', 'i'));
        if (m) defLines.push(m[0]);
      }
    });
    if (!defLines.length) continue;
    const joined = defLines.join(' ');
    if (ASSET_YOUNG_RE.test(desc) && PROMPT_OLD_RE.test(joined)) {
      out.push('角色「' + baseName + '」参考资产为年轻/青年设定，但 subject_definitions 写成了中年/老年（「' + joined.match(PROMPT_OLD_RE)[0] + '」），易克隆错角');
    }
    if (ASSET_BALD_NO_HAT_RE.test(desc)) {
      const hm = joined.match(PROMPT_HAT_LONGHAIR_RE);
      if (hm) {
        out.push('角色「' + baseName + '」参考资产为光头/寸头或无帽设定，但 subject_definitions 写成了「' + hm[0] + '」，易克隆戴帽/长发他人');
      }
    }
  }
  return out;
}

const SUBSEC_SPEAK_RE = /\b(?:at\s+\d+\.\d+\s*s\b[^.\n]{0,40}\b(?:begins?\s+speaking|starts?\s+speaking|speaks?|says?|replies?|asks?|talks?)|(?:brief\s+)?0?\.\d+\s*s\s+(?:composed\s+)?pause)\b/gi;
const TIME_WIN_LINE_RE = /(?:^|\n)\s*(\d+(?:\.\d+)?)\s*[-–~]\s*(\d+(?:\.\d+)?)\s*s\b[^\n]*:(.*)/g;
const WIDE_INTRO_RE = /\b(?:wide(?:\s+shot)?|establishing|full\s+shot|panoramic|plaza|corridor|street|lobby)\b/i;
// Rule 19B（EP18 #15/#16/#21/#22）：避免匹配裤子 pants（仅匹配 panting / he pants / pants heavily）
const BREATH_GASP_RE = /\b(?:breathing\s+hard|breathes?\s+heavily|panting|(?:he|she|they)\s+pants|pants\s+(?:hard|heavily|softly|sharply|for\s+(?:breath|air))|gasps?|gasping|huffs?|huffing|draws?\s+a\s+(?:slow\s+|deep\s+|sharp\s+)?breath)\b/gi;
const SILENCE_MARK_RE = /\b(?:no\s+dialogue|nobody\s+speaks?|silence\b|silent\b|without\s+(?:a\s+)?(?:sound|word|dialogue)|no\s+sound|no\s+words?|no\s+speech)\b/i;
const WIN_OR_SHOT_LINE_RE = /^\s*(?:\[Shot\s+\d+\]|\d+(?:\.\d+)?\s*[-–~]\s*\d+(?:\.\d+)?\s*s\b|\d+(?:\.\d+)?\s*s\s*[:：]|Final\s+frame\b)/i;
const PRE_NEG_RE = /(?:never|not|no\s+longer|without|doesn'?t|don'?t|didn'?t|won'?t|\bno)\b[^:.;,\n]{0,18}$/i;

function matchUnnegated(text, re) {
  const hits = [];
  const src = String(text || '');
  re.lastIndex = 0;
  for (const m of src.matchAll(re)) {
    const before = src.slice(Math.max(0, m.index - 32), m.index);
    const clauseBefore = before.slice(Math.max(before.lastIndexOf(':'), before.lastIndexOf('.'), before.lastIndexOf(';'), before.lastIndexOf(','), before.lastIndexOf('\n')) + 1);
    if (PRE_NEG_RE.test(clauseBefore)) continue;
    hits.push(m[0].trim());
  }
  return hits;
}

/**
 * H3 音画节拍与口型同步物理定律检查（H1-007 / E-016）：
 * ① 禁止子秒级开口时间戳与句中短停顿（易致 0.5–1.0s 静音空张嘴）；
 * ② 双人/多说话人对话镜禁开头 2–3s 静默全景建场（易被拖长到 4–7s 抢词）；
 * ③ 对白镜尾部禁留 >2.0s 静态空白（易引发句中死静音与尾字贴片尾）；
 * ④ 规则 19B：对白镜静默段或台词邻近窗口禁写吸气/喘气（draws a slow breath / breathing hard / huffs 等）。
 */
export function h3LipSyncTimingRisks(text, { duration = 0, isTwoSpeaker = false, dialogue = '' } = {}) {
  const raw = String(text || '');
  const noD = raw.replace(/<d>[\s\S]*?<\/d>/g, ' ');
  const out = [];
  const subHits = [...new Set([...noD.matchAll(SUBSEC_SPEAK_RE)].map((m) => m[0].trim()))];
  if (subHits.length) {
    out.push('H3 口型律：出现子秒级开口时间戳或句中短停顿（「' + subHits.slice(0, 2).join(' / ') + '」），易制造 0.5–1.0s 静音空张嘴；请改整秒段并去掉硬停顿');
  }
  const wins = [...raw.matchAll(TIME_WIN_LINE_RE)].map((m) => ({ start: Number(m[1]), end: Number(m[2]), body: m[3], hasD: /<d>/.test(m[3]) }));
  const dWins = wins.filter((w) => w.hasD);
  const multi = isTwoSpeaker || dialogueSpeakerCount(dialogue) >= 2 || new Set([...raw.matchAll(/\(S(\d+)\)/g)].map((m) => m[1])).size >= 2;
  if (multi && wins.length && wins[0].start === 0 && wins[0].end >= 2 && !wins[0].hasD && WIDE_INTRO_RE.test(wins[0].body)) {
    out.push('H3 口型律：多说话人对白镜开头 0-' + wins[0].end + 's 塞了静默全景建场，H3 易拖长到 4–7s 导致画外抢词；建议直接入戏或用纵深双人构图');
  }
  if (dWins.length) {
    const lastD = dWins[dWins.length - 1];
    const total = Number(duration) || (wins.length ? Math.max(...wins.map((w) => w.end)) : 0);
    if (total > 0 && total - lastD.end > 2.0) {
      out.push('H3 口型律：对白镜最后一句 <d> 结束于 ' + lastD.end + 's，尾部留空 ' + (total - lastD.end).toFixed(1) + 's（>2.0s），H3 易在句中塞死静音并拖延尾字；建议收紧镜长或补足有效动作/台词');
    }
  }
  // 规则 9c（EP14 #14）：10s 内双人短对白（<=50 汉字）拆成多处近景硬切易致 0.6–0.9s 干张嘴或切点错位
  const totalDur = Number(duration) || (wins.length ? Math.max(...wins.map((w) => w.end)) : 0);
  if (multi && totalDur > 0 && totalDur <= 10) {
    const hanText = [...raw.matchAll(D_RE)]
      .map((m) => m[1].replace(/^\s*\[[^\]]*\]\s*/, ''))
      .join('')
      .replace(/[^\u4e00-\u9fff]/g, '');
    const hasHardCut = /\bhard\s+cuts?\b|\bcuts?\s+to\b|\[Shot\s*[2-9]\]/i.test(noD);
    const hasCloseUp = /\b(?:close[- ]?ups?|medium\s+close[- ]?ups?|MCU|CU)\b/i.test(noD);
    if (hanText.length > 0 && hanText.length <= 50 && hasHardCut && hasCloseUp) {
      out.push('H3 口型律：10s 内双人短对白（' + hanText.length + '字）拆成近景硬切易产生 0.6–0.9s 干张嘴或切点错位；建议优先改用单镜双人固定中景（0 内部切点）');
    }
  }
  // 规则 19B（E-016，EP18 #15/#16/#21/#22）：对白镜静默前戏/句间/尾静音段禁写吸气/喘气诱发提前干张嘴
  if (/<d>[\s\S]*?<\/d>/.test(raw)) {
    const breathHits = [];
    let inDefs = false;
    for (const line of raw.split(/\r?\n/)) {
      if (isDefSectionLine(line)) { inDefs = true; continue; }
      if (inDefs && /^\s*(?:summary|detailed_description|shot_breakdown|\[Shot|overall_soundscape)\b/i.test(line)) inDefs = false;
      if (inDefs || SOUND_LINE_SKIP_RE.test(line)) continue;
      if (!/<d>/.test(line)) {
        if (WIN_OR_SHOT_LINE_RE.test(line) || SILENCE_MARK_RE.test(line)) {
          breathHits.push(...matchUnnegated(line, BREATH_GASP_RE));
        }
      } else {
        const chunks = line.split(/<d>[\s\S]*?<\/d>/);
        for (const chunk of chunks) {
          if (SILENCE_MARK_RE.test(chunk)) {
            breathHits.push(...matchUnnegated(chunk, BREATH_GASP_RE));
          } else {
            for (const sent of chunk.split(/(?<=[.!?。！？])\s+/)) {
              if (SILENCE_MARK_RE.test(sent)) breathHits.push(...matchUnnegated(sent, BREATH_GASP_RE));
            }
          }
        }
      }
    }
    const uniqBreath = [...new Set(breathHits)];
    if (uniqBreath.length) {
      out.push('E-016：静默段或台词邻近窗口写了吸气/喘气（「' + uniqBreath.slice(0, 3).join(' / ') + '」），易诱发 H3 提前 0.8–0.9s 张嘴干说或尾段不闭口；请改用 lips pressed shut，台词前静默不写吸气，同说话人连续短句尽量合并进更少 <d>、去掉人为 ≥0.8s 句间无声窗');
    }
  }
  return out;
}

// Rule 19A（E-015，EP18 #23/#25）：无台词镜或无 <d> 静音窗口禁写张嘴/欲言又止（防 1.4–2.9s 连续无声说话口型）
const SILENT_MOUTH_OPEN_RE = /\b(?:mouth\s+(?:hangs?|opens?|drops?|falls?)\s+(?:half[- ]?)?open|mouth\s+open\s+but\s+can'?t\s+(?:get\s+a\s+word|speak|say)|(?:as\s+if|about|tries?|trying)\s+to\s+(?:retort|speak|say|reply|answer|protest|interject)|opens?\s+(?:it|his\s+mouth|her\s+mouth)\s+again|lips?\s+part(?:s|ed|ing)?(?:\s+(?:halfway|slightly|open))?|mouth\s+(?:moves?|twitches?\s+open|works?\s+silently)|silent(?:ly)?\s+(?:mouths?|speaks?|retorts?))\b/gi;
export function silentMouthOpenRisks(text) {
  const raw = String(text || '');
  if (!raw.trim()) return [];
  const hasAnyD = /<d>[\s\S]*?<\/d>/.test(raw);
  const hits = [];
  if (!hasAnyD) {
    for (const line of raw.split(/\r?\n/)) {
      if (SOUND_LINE_SKIP_RE.test(line)) continue;
      hits.push(...matchUnnegated(line, SILENT_MOUTH_OPEN_RE));
    }
  } else {
    for (const line of raw.split(/\r?\n/)) {
      if (SOUND_LINE_SKIP_RE.test(line)) continue;
      if (!/<d>/.test(line)) {
        if (WIN_OR_SHOT_LINE_RE.test(line) || SILENCE_MARK_RE.test(line)) {
          hits.push(...matchUnnegated(line, SILENT_MOUTH_OPEN_RE));
        }
      } else {
        for (const chunk of line.split(/<d>[\s\S]*?<\/d>/)) {
          for (const sent of chunk.split(/(?<=[.!?。！？])\s+/)) {
            if (SILENCE_MARK_RE.test(sent)) {
              hits.push(...matchUnnegated(sent, SILENT_MOUTH_OPEN_RE));
            }
          }
        }
      }
    }
  }
  return [...new Set(hits)];
}

// Rule 19D（H1-008，EP13 #16/#17/#33/#34）：单说话人镜禁先切非说话人单人再切说话人开口；双说话人长镜禁堆 >=4 个 [Shot N]
// 严格区分大小写：人名必须是首字母大写的专有名词（杜绝 only part of the / only water / Jiang Che is 这类误抓）
const SOLO_FRAME_PERSON_RE = /\b[Oo]nly\s+(?:(?:one|1)\s+(?:named\s+)?person\s+(?:is\s+)?in(?:\s+(?:the\s+)?frame|\s+the\s+foreground)\s*[:：]\s*([A-Z][a-z]+(?:[ -][A-Z][a-z]+){0,1})|([A-Z][a-z]+(?:[ -][A-Z][a-z]+){0,1})\s+(?:is\s+)?(?:in(?:\s+the)?\s+frame|in\s+the\s+foreground|on\s+screen))/g;
const SOLO_SKIP_WORDS = new Set(['one', 'two', 'three', 'four', 'five', 'the', 'he', 'she', 'they', 'this', 'that', 'his', 'her', 'their', 'a', 'an', 'male', 'female', 'in', 'only', 'named', 'person', 'people', 'someone', 'anyone', 'speaker', 'listener', 'camera', 'static', 'empty', 'once', 'when', 'while', 'then', 'still', 'just', 'after', 'before', 'during', 'with', 'from', 'voice', 'opening', 'final', 'frame', 'shot', 'close', 'medium', 'wide', 'eyes', 'mouth', 'lips', 'hands', 'hand', 'side', 'left', 'right', 'screen', 'foreground', 'background', 'sound', 'music', 'dialogue', 'silence', 'briefly', 'slightly', 'calmly', 'quietly', 'softly', 'slowly', 'lightly', 'barely', 'partly', 'already', 'really', 'never']);
const SPEAKER_BEFORE_S1_RE = /\b([A-Z][A-Za-z]+(?:[ -][A-Z][A-Za-z]+){0,2})\s*\(S1\)/g;

export function speakerCutLipSwapRisks(text, { dialogue = '', duration = 0, namesEn = null } = {}) {
  const raw = String(text || '');
  const out = [];
  const dMatches = [...raw.matchAll(D_RE)];
  if (!dMatches.length) return out;
  const dlgSpkSet = new Set();
  for (const line of String(dialogue || '').split(/\r?\n/)) {
    const m = line.match(/^\s*([^：:（(\n]{1,16})(?:\s*[（(][^）)]*[）)])?\s*[：:]/);
    if (m && m[1].trim() && !/^(?:旁白|系统)$/.test(m[1].trim())) dlgSpkSet.add(m[1].trim());
  }
  const sIds = new Set([...raw.matchAll(/\(S(\d+)\)/g)].map((m) => m[1]));
  const isSingleSpeaker = dlgSpkSet.size === 1 || (dlgSpkSet.size === 0 && sIds.size === 1);

  if (isSingleSpeaker) {
    const speakerEn = new Set();
    for (const zh of dlgSpkSet) {
      const baseZh = zh.split(/[·・]/)[0].trim();
      const en = namesEn && (namesEn[zh] || namesEn[baseZh]);
      if (en) speakerEn.add(String(en).trim().toLowerCase());
    }
    for (const sm of raw.matchAll(SPEAKER_BEFORE_S1_RE)) {
      const cand = sm[1].trim();
      const firstWord = cand.split(/[ -]/)[0].toLowerCase();
      if (!SOLO_SKIP_WORDS.has(firstWord)) speakerEn.add(cand.toLowerCase());
    }
    if (speakerEn.size) {
      const lines = raw.split(/\r?\n/);
      const laterShotHasD = lines.some((l) => /^\s*\[Shot\s*[2-9]\d*\]/i.test(l) && /<d>/.test(l));
      if (laterShotHasD) {
        const introLines = lines.filter((l) => /^\s*(?:Opening\s+frame\b|\[Shot\s*1\])/i.test(l) && !/<d>/.test(l));
        const otherHits = [];
        for (const l of introLines) {
          for (const m of l.matchAll(SOLO_FRAME_PERSON_RE)) {
            const name = (m[1] || m[2] || '').trim();
            if (!name) continue;
            const lower = name.toLowerCase();
            if (SOLO_SKIP_WORDS.has(lower.split(/[ -]/)[0])) continue;
            if (![...speakerEn].some((sp) => sp === lower || sp.includes(lower) || lower.includes(sp))) {
              otherHits.push(name);
            }
          }
        }
        if (otherHits.length) {
          const spLabel = [...dlgSpkSet][0] || [...speakerEn][0];
          out.push('H1-008：单说话人镜（仅「' + spLabel + '」开口）在 Opening frame / [Shot 1] 先切了非说话人「' + [...new Set(otherHits)].join('、') + '」单人画面，随后才切到说话人开口；H3 极易延迟或跳过切镜导致非说话人替他动嘴并串音色。请从 0s 直接起说话人（或用听者严格闭唇的双人构图）');
        }
      }
    }
  }

  // 场景二：双说话人长镜（>=10s 且 >=4 个 [Shot N]）易致切点延迟与 S1→S2 声线塌陷
  const multi = dlgSpkSet.size >= 2 || sIds.size >= 2;
  const wins = [...raw.matchAll(TIME_WIN_LINE_RE)].map((m) => Number(m[2]));
  const totalDur = Number(duration) || (wins.length ? Math.max(...wins) : 0);
  const shotNums = new Set([...raw.matchAll(/^\s*\[Shot\s+(\d+)\]/gm)].map((m) => m[1]));
  if (multi && totalDur >= 10 && shotNums.size >= 4) {
    out.push('H1-008：双说话人长镜（' + totalDur + 's）内部塞了 ' + shotNums.size + ' 个 [Shot]，易致切点延迟与 S1→S2 声线粘连塌陷；建议精简至 ≤2 个核心子镜，并在 S1 结束与 S2 开口间留出 ≥2s 干净静音间隔');
  }
  return [...new Set(out)];
}

// Rule 7（EP03 #28）：禁止在 subject_definitions 手写无 __MINIMAX_H3_REF_N__ 绑定的具名角色描述（防 H3 凭空捏脸替换女主/配角）
const DEF_HEADER_SKIP_RE = /^(?:subject_definitions|summary|detailed_description|overall_soundscape|non_diegetic_music|retention_analysis|shot_breakdown|audio|sound|style|camera|space|lighting|mood|note|notes|rule|rules|crowd|props?|setting|location|background|continuity|opening|final|environment|frame|reference|references|music|dialogue|silence|ambient|off[- ]?screen|room|hall|lobby|office|kitchen|corridor|street|plaza|car|vehicle|desk|table|chair|wall|window|door|ceiling|floor|scene|wardrobe|costume|outfit|exterior|interior|lighting|weather|time|blocking|extras|onlookers|bystanders|colleagues|diners|customers|guests|crowd lock|space lock)$/i;
const DEF_OFFSCREEN_OK_RE = /\b(?:never appears?|not in frame|stays? behind the camera|stays? off[- ]?screen|out of frame|off[- ]?screen only|not visible)\b/i;
const DEF_PERSON_CUE_RE = /\b(?:shirt|t-?shirt|dress|skirt|trousers|pants|shorts|jacket|coat|suit|top|blouse|sweater|hoodie|vest|shoes?|heels?|hair|ponytail|bob|bangs|buzz|glasses|standing|stands|seated|sits|sitting|holding|holds|beside|at [^.\n]{0,20}'s side|woman|man|girl|boy|young|middle[- ]aged|elderly|clerk|guard|manager|driver|officer)\b/i;
const DEF_VOICE_LINE_RE = /(?:'s\s+voice\b|\bvoice\s+reference\b|\bvoice\s*\(S\d+\))/i;

export function unboundNamedCharInDefs(text, shot = null, assets = [], _references = [], namesEn = null) {
  const raw = String(text || '');
  const mStart = raw.search(/\bsubject_definitions\s*:/i);
  if (mStart < 0) return [];
  const rest = raw.slice(mStart + 'subject_definitions:'.length);
  const mEnd = rest.search(/\n\s*(?:summary|detailed_description|shot_breakdown|overall_soundscape|non_diegetic_music|```)/i);
  const block = mEnd >= 0 ? rest.slice(0, mEnd) : rest.slice(0, 2400);

  const byId = new Map((assets || []).filter(Boolean).map((a) => [a.id, a]));
  const boundIds = new Set(Array.isArray(shot && shot.character_ids) ? shot.character_ids : []);
  const boundNames = new Set();
  for (const id of boundIds) {
    const a = byId.get(id);
    if (!a || a.category !== 'character' || !a.name) continue;
    const bn = String(a.name).split(/[·・]/)[0].trim();
    if (!bn) continue;
    boundNames.add(bn);
    const en = namesEn && (namesEn[bn] || namesEn[a.name]);
    if (en) boundNames.add(String(en).trim().toLowerCase());
  }
  const unboundPairs = [];
  const seenBase = new Set();
  for (const a of assets || []) {
    if (!a || a.category !== 'character' || !a.name || boundIds.has(a.id)) continue;
    const bn = String(a.name).split(/[·・]/)[0].trim();
    if (!bn || bn.length < 2 || /^(?:系统|旁白)$/.test(bn) || boundNames.has(bn) || seenBase.has(bn)) continue;
    seenBase.add(bn);
    const en = namesEn && (namesEn[bn] || namesEn[a.name]);
    unboundPairs.push({ zh: bn, en: en ? String(en).trim() : '' });
  }

  const out = [];
  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^[-*#]/.test(line) || DEF_OFFSCREEN_OK_RE.test(line) || DEF_VOICE_LINE_RE.test(line)) continue;
    if (/^__MINIMAX_H3_REF_\d+__/.test(line)) continue;
    const m = line.match(/^([A-Z][A-Za-z]+(?:[ -][A-Z][A-Za-z]+){0,2}|[\u4e00-\u9fff]{2,6})\s*[:：]\s*(.+)$/);
    if (m) {
      const label = m[1].trim();
      if (!DEF_HEADER_SKIP_RE.test(label) && DEF_PERSON_CUE_RE.test(m[2])) {
        out.push('subject_definitions 出现无 REF 绑定的手写角色「' + label + '」（易致模型凭空捏脸替换原角色）；请先补绑 character_ids 注入参考图，或改为该角色完全不出画（FX-039）');
        continue;
      }
    }
    for (const u of unboundPairs) {
      const hitZh = line.includes(u.zh);
      const hitEn = u.en && new RegExp('\\b' + u.en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(line);
      if (hitZh || hitEn) {
        out.push('subject_definitions 出现未绑定 character_ids 的已建档角色「' + (u.en ? u.zh + '/' + u.en : u.zh) + '」（「' + line.slice(0, 60) + '」）；请先补绑并引用其 __MINIMAX_H3_REF_N__，或移出画面（FX-039）');
        break;
      }
    }
  }
  return [...new Set(out)];
}

// Rule 20C（E-017）：多人镜（>=2 人在画）严禁写 mutters/under his breath/to himself 让角色当众出声自言自语
const MULTI_SELF_TALK_EN_RE = /\b(?:(?:mutters?|muttering|murmurs?|murmuring|mumbles?|mumbling)(?:\s+(?:softly|quietly|low|under\s+(?:his|her|their)\s+breath|to\s+(?:himself|herself|themselves)))?|under\s+(?:his|her|their)\s+breath|(?:softly|quietly|low|half)\s+to\s+(?:himself|herself|themselves)|(?:says?|speaks?|talks?|whispers?)\s+(?:softly\s+|quietly\s+|low\s+)?to\s+(?:himself|herself|themselves))\b/gi;
// 严格区分大小写：只排除明确对着某具名听者（首字母大写且非 himself/herself/themselves）或贴耳私语
const WHISPER_TO_LISTENER_RE = /\b(?:[Ww]hispers?\s+(?:into|in|to)\s+(?:(?:his|her|their)\s+ear|[A-Z][a-z]+)|[Ll]eans?\s+in\s+to\s+whisper\s+to\s+[A-Z][a-z]+|[Ss]peaking\s+quietly\s+to\s+[A-Z][a-z]+|[Ss]ays?\s+(?:softly|quietly)\s+to\s+[A-Z][a-z]+|[Mm]utters?\s+(?:softly\s+|quietly\s+)?to\s+(?!(?:himself|herself|themselves)\b)[A-Z][a-z]+)/;

export function multiPersonSelfTalkRisks(text, { boundCharCount = 0 } = {}) {
  const raw = String(text || '');
  if (Number(boundCharCount) < 2) return [];
  const hits = [];
  for (const m of raw.matchAll(D_RE)) {
    const before = raw.slice(0, m.index);
    const start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('\n'), before.lastIndexOf('</d>'));
    const clause = before.slice(start + 1);
    if (/\b(?:inner[- ]monologue|inner\s+voice|narrates?|system|into\s+the\s+phone|phone\s+call)\b/i.test(clause)) continue;
    if (WHISPER_TO_LISTENER_RE.test(clause)) continue;
    const ms = [...clause.matchAll(MULTI_SELF_TALK_EN_RE)].map((x) => x[0].trim());
    if (ms.length) hits.push(...ms);
  }
  return [...new Set(hits)];
}

// Rule 20C（C-006）：dialogue 含真正 OS/心声行（排除短信/微信/语音消息）时，提示词必须写 inner-monologue voice + narrates + 显式闭唇约束
const OS_VOICE_RE = /\b(?:inner[- ]monologue\s+voice|inner\s+voice[- ]?over)\b/i;
const OS_NARRATE_RE = /\bnarrates?\b/i;
const OS_CLOSED_LIP_RE = /\b(?:lips?\s+(?:stay|remain|rest|are|keep|kept)\s+(?:(?:pressed|sealed|clamped)\s+)?(?:naturally\s+|tightly\s+|firmly\s+|completely\s+)?(?:closed|shut|together|sealed)|(?:lips?|mouth)\s+(?:pressed|sealed|clamped)\s+(?:tightly\s+|firmly\s+)?(?:shut|closed|together)|lips?\s+(?:never|do\s+not|does\s+not)\s+(?:open|move|part)|does\s+not\s+mouth|lips?\s+(?:tightly\s+)?closed)\b/i;
const MSG_MARKER_RE = /^(?:短信|消息|微信|语音消息)$/;

// Rule 24A：多人同框 OS 镜若只锁心声本人闭嘴、未做他人出画隔离或全员闭唇锁，H3 极易把 <d> 劫持到同框他人嘴上（EP03 #22 韩子骁替江澈动嘴）
const OS_MULTI_IN_FRAME_RE = /\b(?:exactly\s+[2-9]\s+named\s+people|two[- ]shot|three[- ]shot|four[- ]shot|(?:bystanders?|onlookers?)\b[^.\n]{0,40}\b(?:in\s+(?:the\s+)?frame|visible))\b/i;
const OS_ALL_CLOSED_LIP_RE = /\b(?:every\s+(?:person|one|visible\s+(?:person|face|character)|other\s+person)\s+(?:visible\s+)?(?:in\s+(?:the\s+)?frame|on\s+screen)?|everyone\s+(?:visible\s+)?(?:in\s+(?:the\s+)?frame|on\s+screen)?|all\s+(?:visible\s+)?(?:people|persons|characters|faces|others)(?:\s+(?:in\s+(?:the\s+)?frame|on\s+screen))?|both\s+(?:characters|people|men|women|of\s+them))\b[^.\n;]{0,60}\b(?:lips?|mouths?|jaws?)\b[^.\n;]{0,45}\b(?:closed|shut|sealed|zero\s+mouth|no\s+mouth|never\s+(?:open|move|part)|still)\b/i;
const OS_SOLO_ISOLATION_RE = /\b(?:only\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s+(?:is\s+)?(?:in\s+(?:the\s+)?frame|visible)|solo\s+(?:close[- ]up|medium\s+close[- ]up|shot)|(?:everyone|anyone|others?)\s+else\s+(?:is|are|stays?)\s+(?:out\s+of\s+frame|off[- ]?screen|behind\s+the\s+camera|only\s+from\s+behind)|backs?\s+to\s+the\s+camera|no\s+other\s+(?:face|mouth|person)\s+(?:is\s+)?(?:visible|in\s+(?:the\s+)?frame))\b/;

export function osClosedLipRisks(text, { dialogue = '', boundCharCount = 0 } = {}) {
  const osLines = parseDialogue(dialogue).filter((d) => d && d.kind === 'os' && !MSG_MARKER_RE.test(String(d.marker || '')));
  if (!osLines.length) return [];
  const raw = String(text || '');
  const noD = raw.replace(D_RE, ' ');
  const out = [];
  if (!OS_VOICE_RE.test(noD) || !OS_NARRATE_RE.test(noD)) {
    out.push('OS/心声句缺少 inner-monologue voice + narrates 固定写法（严禁把 OS 写成 says/speaks/mutters <d>）');
  }
  if (!OS_CLOSED_LIP_RE.test(noD)) {
    out.push('OS/心声镜缺少显式闭唇约束（如 lips stay closed / pressed tightly shut / does not mouth）');
  }
  const multiInFrame = Number(boundCharCount) >= 2 || OS_MULTI_IN_FRAME_RE.test(noD);
  if (multiInFrame && !OS_ALL_CLOSED_LIP_RE.test(noD) && !OS_SOLO_ISOLATION_RE.test(noD)) {
    out.push('多人 OS/心声镜缺少他人出画隔离或全员闭唇锁（H3 易将 <d> 劫持到同框另一人嘴上）；请切/推至仅心声本人的单人近景，或显式写明 every person visible in frame keeps their lips tightly closed with zero mouth or jaw movement');
  }
  return out;
}

// Rule 21B（FX-027）：有对人说话对白（非纯 OS/旁白/系统、非直播/自拍/视频通话/监控门铃）时，
// 严禁把说话人的脸/视线引向镜头（face is turned toward the camera / looking toward the camera / staring into the lens）
const CAMERA_ADDRESS_EXEMPT_RE = /视频通话|直播|自拍(?:视角|镜头|模式|视频)?|对着手机自拍|猫眼|门铃|监控|对着(?:手机)?镜头|对镜头说|直视镜头说话|采访镜头|\b(?:video\s+call|livestream|live\s+stream|doorbell(?:\s+camera)?|peephole|webcam|surveillance(?:\s+camera)?|security\s+camera|selfie\b(?!\s*[-\s]?\s*stick)|to\s+the\s+camera\s+audience|interview\s+to\s+(?:the\s+)?camera)\b/i;
const CAMERA_STARE_RE = /\b(?:(?:face|head)\s+(?:is(?:\s+turned)?|remains?|stays?|turned)\s+(?:straight\s+|directly\s+)?toward(?:s)?\s+the\s+camera|keeping\s+(?:his|her|their)\s+(?:face|head)\s+(?:straight\s+|directly\s+)?toward(?:s)?\s+the\s+camera|turns?\s+(?:his|her|their)\s+(?:face|head)\s+(?:straight\s+|directly\s+)?toward(?:s)?\s+the\s+camera|turned\s+(?:straight\s+|directly\s+)?toward(?:s)?\s+the\s+camera|(?:face|head|chin|eyes|gaze)[^.\n;—–()]{0,60}?\b(?:turned|turns|swings|angled|pointing)\b[^.\n;—–()]{0,45}?\b(?:toward|towards|to)\s+the\s+camera|(?:face|head)[^.\n;—–()]{0,30}?\b(?:three-quarter|3\/4|front|frontal)\s+(?:to|toward|towards)\s+the\s+camera|looking\s+(?:straight\s+|directly\s+)?(?:toward|into|at)\s+the\s+camera(?:\s+lens)?|looks?\s+(?:straight\s+|directly\s+)?into\s+the\s+camera(?:\s+lens)?|stares?\s+(?:straight\s+|directly\s+)?(?:into|at)\s+the\s+camera(?:\s+lens)?|eyes?\s+(?:turned|fixed|locked)\s+(?:straight\s+|directly\s+)?(?:toward|on|into|at)\s+the\s+camera(?:\s+lens)?)\b/gi;
const CAMERA_FACING_DLG_RE = /\bfacing\s+(?:straight\s+at\s+|directly\s+at\s+)?the\s+camera\b/gi;
// Rule 21D：严禁手持/举起/展示道具正面怼向镜头（直播带货式展示），排除合法的手机背面朝镜头（back of the phone）
const CAMERA_PROP_SHOW_RE = /\b(?:hold(?:s|ing)?|show(?:s|ing)?|rais(?:e|es|ing)|lift(?:s|ing)|thrust(?:s|ing)?|shov(?:e|es|ing)|present(?:s|ing)?|display(?:s|ing)?|brandish(?:es|ing)?|flash(?:es|ing)?)\s+(?:up\s+)?(?:the|a|an|his|her|their|this|that)\s+(?!camera\b|frame\b|lens\b|shot\b|gaze\b|eyes\b|smile\b|breath\b|voice\b|back\s+of\b)[^.\n;—–()]{0,35}?\b(?:toward|towards|directly\s+(?:to|at)|straight\s+(?:to|at)|in\s+front\s+of|to|at)\s+the\s+camera(?:\s+lens)?\b/gi;
const NEG_CAMERA_BEFORE_RE = /\b(?:never|not|neither|none|nobody|no\s+one|nor|don't|doesn't|does\s+not|do\s+not|without|avoid|stop(?:s|ped)?\s+from)(?:\s+(?:of\s+them|ever|once|even|also|just|again)){0,3}\s*$/i;
const NEG_INLINE_BEFORE_CAM_RE = /\b(?:never|not|neither|none|nobody|no\s+one|nor|don't|doesn't|does\s+not|do\s+not|without|avoid)\b[^.\n]{0,20}\b(?:toward|towards|to|into|at)\s+the\s+camera(?:\s+lens)?$/i;
const NON_ADDRESSED_DLG_KINDS = new Set(['os', 'narration', 'system', 'broadcast', 'phone']);

function hasNegationBefore(str, idx) {
  const before = str.slice(Math.max(0, idx - 50), idx);
  return NEG_CAMERA_BEFORE_RE.test(before);
}

export function cameraStareInDialogueRisks(text, { dialogue = '', visual = '', subShots = '' } = {}) {
  const raw = String(text || '');
  if (!raw.trim()) return [];
  const ctxText = [visual, typeof subShots === 'string' ? subShots : JSON.stringify(subShots || '')].join('\n');
  if (CAMERA_ADDRESS_EXEMPT_RE.test(ctxText) || CAMERA_ADDRESS_EXEMPT_RE.test(raw)) return [];

  const noD = raw.replace(D_RE, ' ');
  const hits = [];
  // Rule 21D：无论有无台词，均拦截非豁免场景下「举/展示道具怼向镜头」写法
  for (const pm of noD.matchAll(CAMERA_PROP_SHOW_RE)) {
    if (hasNegationBefore(noD, pm.index) || NEG_INLINE_BEFORE_CAM_RE.test(pm[0])) continue;
    const camPos = pm[0].search(/\b(?:toward|towards|directly|straight|in\s+front|to|at)\s+(?:to\s+|at\s+|of\s+)?the\s+camera/i);
    if (camPos >= 0 && hasNegationBefore(noD, pm.index + camPos)) continue;
    if (/\b(?:phone|smartphone)'?s?\s+back\b|\bback\s+of\s+(?:the\s+|his\s+|her\s+)?(?:phone|smartphone)\b/i.test(pm[0])) continue;
    hits.push(pm[0].trim());
  }

  const hasD = D_RE.test(raw);
  D_RE.lastIndex = 0;
  if (!hasD) return [...new Set(hits)];
  // 若提供了分镜台词，排除纯 OS/旁白/系统/广播/电话独白镜（保留所有开口对白及独白/自言自语）
  if (String(dialogue || '').trim()) {
    const parsed = parseDialogue(dialogue);
    if (parsed.length && parsed.every((d) => d && NON_ADDRESSED_DLG_KINDS.has(d.kind))) return [...new Set(hits)];
  }
  for (const m of noD.matchAll(CAMERA_STARE_RE)) {
    if (hasNegationBefore(noD, m.index) || NEG_INLINE_BEFORE_CAM_RE.test(m[0])) continue;
    const camPos = m[0].search(/\b(?:toward|towards|to|into|at)\s+the\s+camera/i);
    if (camPos >= 0 && hasNegationBefore(noD, m.index + camPos)) continue;
    hits.push(m[0].trim());
  }
  // facing the camera 仅在紧邻 <d> 的对白句内拦截，避免误伤 Space 段的合法机位朝向交代
  for (const dm of raw.matchAll(D_RE)) {
    const before = raw.slice(0, dm.index);
    const start = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('</d>'));
    const clause = before.slice(start + 1);
    if (/\b(?:inner[- ]monologue|inner\s+voice|narrates?|system)\b/i.test(clause)) continue;
    for (const fm of clause.matchAll(CAMERA_FACING_DLG_RE)) {
      if (hasNegationBefore(clause, fm.index)) continue;
      hits.push(fm[0].trim());
    }
  }
  return [...new Set(hits)];
}

// Rule 25C（FX-004 #3）：同场台面陈设段（Table:/Desk:/Counter:/Props:）抽取与连续性防漏检
const SURFACE_PROPS_PARA_RE = /^[ \t]*((?:Table|Desk|Counter|Props|On the (?:table|desk|counter|coffee table|dining table|head table|conference table|nightstand))\s*:[ \t]*([^\n]+))/im;
const SOUNDSCAPE_TAIL_RE = /\boverall_soundscape\s*:[\s\S]*$/i;
const SURFACE_ITEM_FAMILIES = [
  ['hob', /\b(?:induction\s+(?:hob|plate|cooker)|hob|stovetop|burner|hot\s*plate)\b/i],
  ['pot', /\b(?:soup\s+pot|hot\s*pot|pots?|saucepan)\b/i],
  ['plate', /\bplates?\b/i],
  ['dish', /\b(?:dish(?:es)?|saucers?)\b/i],
  ['sauce', /\b(?:dipping[- ]sauce|soy\s+sauce|sauces?|condiments?|vinegar)\b/i],
  ['bowl', /\bbowls?\b/i],
  ['cup', /\b(?:cups?|mugs?|teacups?)\b/i],
  ['glass', /\b(?:wine\s+glass(?:es)?|drinking\s+glass(?:es)?|tumblers?|glasses\s+(?:of|on|with))\b/i],
  ['bottle', /\bbottles?\b/i],
  ['utensil', /\b(?:chopsticks|cutlery|utensils?|forks?|spoons?|tongs)\b/i],
  ['tray', /\btrays?\b/i],
  ['napkin', /\b(?:napkins?|tissues?|tissue\s+box)\b/i],
  ['teapot', /\b(?:teapot|kettle|pitcher|carafe)\b/i],
  ['turntable', /\b(?:turntable|lazy\s+susan)\b/i],
  ['paperwork', /\b(?:files?|folders?|contracts?|documents?|blueprints?|binders?)\b/i],
  ['laptop', /\b(?:laptops?|computers?|monitors?|keyboards?)\b/i],
  ['notebook', /\b(?:notebooks?|notepads?|ledgers?)\b/i],
];
const SURFACE_VISIBLE_RE = /\b(?:table|tables|desk|counter|tabletop|coffee\s+table|dining\s+table|head\s+table|conference\s+table|nightstand)\b/i;
const SURFACE_REMOVED_RE = /\b(?:cleared|clear(?:s|ed|ing)?\s+(?:the\s+)?(?:table|desk|plates|dishes)|removed|taken\s+away|packed\s+up|wiped\s+clean|put\s+away|tidied|carried\s+away|swept\s+away)\b|收走|端走|撤走|拿走|收起|清空|收拾/i;
const SURFACE_TIGHT_CU_RE = /\b(?:extreme\s+close[- ]up|tight\s+close[- ]up|close[- ]up\s+on\s+(?:his|her|the)\s+(?:face|eyes|lips|hand|phone|screen)|only\s+(?:his|her)\s+(?:right\s+|left\s+)?hand\b)/i;
const SURFACE_WIDE_MED_RE = /\b(?:medium\s+shot|medium\s+two[- ]shot|two[- ]shot|wide\s+shot|full\s+shot|establishing|cut\s+to\s+a\s+medium|waist\s+up|chest\s+up)\b/i;

export function extractSurfacePropsParagraph(text) {
  const m = String(text || '').match(SURFACE_PROPS_PARA_RE);
  return m ? m[1].trim() : '';
}

export function surfacePropsFamiliesOf(text) {
  let body = String(text || '').replace(D_RE, ' ').replace(SOUNDSCAPE_TAIL_RE, ' ');
  // 电磁炉 "induction plate" 归入 hob 族，避免误计为餐盘 plate
  body = body.replace(/\binduction\s+plates?\b/gi, 'induction hob');
  const out = [];
  for (const [name, rx] of SURFACE_ITEM_FAMILIES) {
    if (rx.test(body)) out.push(name);
  }
  return out;
}

export function surfacePropsContinuityRisks(prompt, anchorSurfaceParagraph) {
  const anchorText = typeof anchorSurfaceParagraph === 'object' && anchorSurfaceParagraph
    ? String(anchorSurfaceParagraph.paragraph || '')
    : String(anchorSurfaceParagraph || '');
  const anchorFamilies = surfacePropsFamiliesOf(anchorText);
  if (anchorFamilies.length < 2) return [];

  const body = String(prompt || '').replace(D_RE, ' ').replace(SOUNDSCAPE_TAIL_RE, ' ');
  if (!body.trim() || !SURFACE_VISIBLE_RE.test(body)) return [];
  if (SURFACE_REMOVED_RE.test(body)) return [];
  if (SURFACE_TIGHT_CU_RE.test(body) && !SURFACE_WIDE_MED_RE.test(body)) return [];

  const hasPara = !!extractSurfacePropsParagraph(body);
  const curSet = new Set(surfacePropsFamiliesOf(body));
  const missing = anchorFamilies.filter((f) => !curSet.has(f));
  const ratio = missing.length / anchorFamilies.length;
  if (missing.length >= 2 && ratio >= 0.4) {
    const pct = Math.round(ratio * 100);
    return [
      (hasPara ? '台面段漏项' : '缺失独立 Table:/Desk:/Counter:/Props: 台面段') +
      '，相对同场前镜漏掉了 ' + missing.length + '/' + anchorFamilies.length + '（' + pct + '%）类台面陈设：' +
      missing.join(', ') +
      '。请照 brief.surface_props_paragraph 原样延续台面固定物件与位置（若剧本确实收走/撤掉，请写明 removed/cleared 过程）（FX-004 / Rule 25）',
    ];
  }
  return [];
}

// Rule 20B：dialogue 为纯 OS/心声（排除短信/消息/微信/语音消息）时，visual 不得写开口自语/压嗓念叨等矛盾动作
const OS_VISUAL_SPEAK_RE = /(?:压着(?:嗓子|声音)[^。；\n]{0,12}(?:问|说|念叨?|念出(?:来)?|嘀咕|自言自语|自语)|(?:小声|低声)(?:嘀咕|念叨|念出(?:来)?|自言自语|自语|自嘲|吐槽|补了一句)|自言自语|嘴里(?:小声|低声)?嘀咕|冲[^。；\n]{0,6}开口说)/g;
const OS_VISUAL_NEG_BEFORE_RE = /(?:没|不|未|绝不|没有|并没|不要|禁止)\s*$/;

export function osVisualContradictionRisks(dialogue, visual) {
  const osLines = parseDialogue(dialogue);
  if (!osLines.length) return [];
  const allOs = osLines.every((d) => d && d.kind === 'os' && !MSG_MARKER_RE.test(String(d.marker || '')));
  if (!allOs) return [];
  const vis = String(visual || '');
  if (!vis.trim()) return [];
  const hits = [];
  for (const m of vis.matchAll(OS_VISUAL_SPEAK_RE)) {
    const before = vis.slice(Math.max(0, m.index - 4), m.index);
    if (OS_VISUAL_NEG_BEFORE_RE.test(before)) continue;
    hits.push(m[0].trim());
  }
  return [...new Set(hits)];
}

// Rule 26C-1：检查 shot.character_ids 中已绑定但本镜 visual/dialogue/narration/sub_shots/blocking 完全未提及的角色（防硬塞瞬移刷人）
// 已按 5 章 181 镜实测降噪：排除单人代词镜、电话/视频连线对端音色绑定、以及修饰语简称/复数合称（如 支架青年 / 两个青年）
const NON_PHYSICAL_CHAR_RE = /^(?:系统|旁白|画外|广播|提示音|音效|解说|新闻|语音消息|群演)$|^(?:系统|旁白|广播|提示音)(?:音|声|女声|男声)?$/;
const SINGLE_CHAR_PRONOUN_RE = /他|她|主角/;
const PHONE_CALL_CTX_RE = /电话|来电|通话|接通|接听|挂断|视频通话|铃声|手机贴[在到][^，。；\n]{0,4}耳|贴[回在到][^，。；\n]{0,3}耳|夹在[^，。；\n]{0,4}耳/;
const GENERIC_ROLE_TAIL_RE = /(青年|男生|女生|男人|女人|同事|客人|保安|民警|警察|服务员|店员|同学|老头|老人|大爷|大妈)$/;
const LEAD_VERB_RE = /^([拎拿提穿戴抱端举撑扛扶牵])/;

function charMatchTokens(asset) {
  const rawName = typeof asset === 'string' ? asset : String((asset && asset.name) || '');
  const base = rawName.split(/[·・]/)[0].trim();
  if (!base || NON_PHYSICAL_CHAR_RE.test(base)) return { base: '', tokens: [], roleTail: '' };
  const tokens = new Set([base]);
  const noDe = base.replace(/的/g, '');
  if (noDe.length >= 2) tokens.add(noDe);
  const deM = base.match(/^([拎拿提穿戴抱端举撑扛扶牵])?(.{2,8})的(.{1,4})$/);
  if (deM) {
    const verb = deM[1] || '';
    const mod = deM[2] || '';
    const head = deM[3] || '';
    if (mod + head) tokens.add(mod + head);
    // 支持省略修饰词前段（如 拿手机支架的青年 → 支架青年 / 拿支架青年）
    if (mod.length >= 3) {
      const modTail = mod.slice(-2);
      tokens.add(modTail + head);
      if (verb) tokens.add(verb + modTail + head);
    } else if (verb && mod && head) {
      tokens.add(verb + mod + head);
    }
  } else if (LEAD_VERB_RE.test(base) && base.length >= 4) {
    tokens.add(base.replace(LEAD_VERB_RE, ''));
  }
  const aliases = asset && typeof asset === 'object' ? asset.aliases : null;
  if (Array.isArray(aliases)) {
    for (const al of aliases) { const s = String(al || '').trim(); if (s.length >= 2) tokens.add(s); }
  } else if (typeof aliases === 'string' && aliases.trim()) {
    for (const al of aliases.split(/[,，、;；]/)) { const s = al.trim(); if (s.length >= 2) tokens.add(s); }
  }
  const rm = base.match(GENERIC_ROLE_TAIL_RE);
  return { base, tokens: [...tokens].filter((t) => t.length >= 2), roleTail: rm ? rm[1] : '' };
}

export function unmentionedBoundCharacters(shot, boundCharAssets) {
  if (!shot || !Array.isArray(boundCharAssets) || !boundCharAssets.length) return [];
  const sub = typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots || '');
  const hay = [shot.visual, shot.dialogue, shot.narration, sub, shot.blocking, shot.scene_blocking]
    .map((x) => String(x || ''))
    .join('\n');
  const physical = [];
  const seen = new Set();
  for (const a of boundCharAssets) {
    if (a && typeof a === 'object' && a.category && a.category !== 'character') continue;
    const info = charMatchTokens(a);
    if (!info.base || !info.tokens.length || seen.has(info.base)) continue;
    seen.add(info.base);
    physical.push({ ...info, id: a && typeof a === 'object' ? String(a.id || '') : '' });
  }
  if (!physical.length) return [];
  // 1) 单人代词镜跳过（消除 EP12 #32 等只写「他/她/主角」的误报）
  if (physical.length === 1 && SINGLE_CHAR_PRONOUN_RE.test(hay)) return [];

  const audioIds = (() => {
    const raw = shot.audio_ids;
    if (Array.isArray(raw)) return new Set(raw.filter(Boolean).map(String));
    if (typeof raw === 'string' && raw.trim()) { try { const a = JSON.parse(raw); return new Set(Array.isArray(a) ? a.map(String) : []); } catch { return new Set(); } }
    return new Set();
  })();
  const isPhoneCall = PHONE_CALL_CTX_RE.test(hay);
  const mentionedFlags = physical.map((p) => {
    if (p.tokens.some((t) => hay.includes(t))) return true;
    // 3) 复数/群体泛称覆盖（如 两个青年 / 两位青年 / 小弟 / 同伴）
    if (p.roleTail && new RegExp('(?:两个|两位|两名|俩|几个|几位|几名)' + p.roleTail + '|(?:小弟|同伴)').test(hay)) return true;
    return false;
  });
  const anyMentioned = mentionedFlags.some(Boolean);
  const out = [];
  for (let i = 0; i < physical.length; i++) {
    if (mentionedFlags[i]) continue;
    const p = physical[i];
    // 2) 电话/语音连线对端（双人通话已提及在场方，或 audio_ids 挂了声音且在接听电话）跳过误报
    if (isPhoneCall && ((physical.length === 2 && anyMentioned) || (p.id && audioIds.has(p.id)))) continue;
    out.push(p.base);
  }
  return out;
}
