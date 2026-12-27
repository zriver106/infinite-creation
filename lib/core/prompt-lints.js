// 存稿检查（总导 12-14「规则有了但没落到检查」第一批）：B-002、E-014、E-008、E-012。
// 每个函数只读提示词文本（E-008 另读本镜参考素材），返回问题列表；空数组＝过。由 save_shot_video_prompt 退回。
export { propScaleMissing } from './prop-scale.js';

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

// E-014 禁用的音高、音色词（rising / trembling / flat 是语调，可用；tinny 是听筒，可用）
const PITCH_RE = /\b(low-pitched|(?:low|deep|high|sharp) (?:voice|pitch|tone|register)|deep-voiced|high-pitched|husky|raspy|gravelly|throaty|bright|young (?:male|female|man's|woman's) voice)\b|低沉|沙哑|尖细/i;
/** E-014：<d> 前（同一句里、说话人 ID 之后）不写音高、音色词。系统声固定句（D-002）除外。返回命中的词。 */
export function pitchWordsBeforeDialogue(text) {
  const raw = String(text || '');
  const out = [];
  for (const m of raw.matchAll(D_RE)) {
    const before = raw.slice(0, m.index);
    const start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('\n'), before.lastIndexOf('</d>'), before.lastIndexOf(': '));
    const clause = before.slice(start + 1);
    if (/\bsystem\b/i.test(clause)) continue;   // D-002 系统声固定句
    const w = clause.match(PITCH_RE);
    if (w) out.push(w[0].toLowerCase());
  }
  return [...new Set(out)];
}

/**
 * B-002：(Sx) 按本镜开口顺序编号：第一句台词的说话人是 S1，之后新出现的声音依次 S2、S3；
 * 音色句 `… voice (Sk)` 的 k 要在台词里用过。返回问题描述。
 */
export function speakerIdProblems(text) {
  const raw = String(text || '');
  const out = [];
  const order = [];
  for (const m of raw.matchAll(D_RE)) {
    const before = raw.slice(Math.max(0, m.index - 400), m.index);
    const ids = [...before.matchAll(/\(S(\d+)\)/g)];
    if (!ids.length) continue;
    const id = Number(ids[ids.length - 1][1]);
    if (!order.includes(id)) order.push(id);
  }
  order.forEach((id, i) => { if (id !== i + 1) out.push('第 ' + (i + 1) + ' 个开口的声音写成了 (S' + id + ')，应为 (S' + (i + 1) + ')'); });
  const used = new Set(order);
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
