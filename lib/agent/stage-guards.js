// 续轮12快（2026-11-24，总导 00:15/00:17）：剧本/分镜阶段的硬检。
// 起因：EP6 重拆核查（job a80f63fa）——分镜 Agent 没读 sd-storyboard-engine / adapt-rules、在 set_storyboard 里顺手写了
// video_prompt（收尾因「提示词已齐」跳过提示词撰写，ranges_ack/save_ack 机制没跑）、27 镜 costume_ids 全空、
// 台词「小舅子」写成「小舒子」、剧本里没有的心声也进了分镜、Agent 自己编参考编号、顺手改了本章配乐。
// 本文件只放纯函数和会话状态，tools.js 在对应工具里调用。
import { mergedScreenInserts } from '../core/shot-split.js';
import { screenInsertOn } from '../core/screen-insert-switch.js';
import { parseDialogue } from '../core/offscreen-lines.js';
import { inCostumeBase } from './binding-check.js';
import { locationForName } from '../core/locations.js';
import { screenPlaceholderOf } from '../core/ui-master-compose.js';
import { numbersOf, numberTokensOf, masterNumbersWithin, uiMasterFit, nameContentOf } from '../core/ui-master-fit.js';
import { includesNumberAware, parseCnValue } from '../core/number-reading.js';
import { bubbleSpecsOfChapter } from '../core/panel-overlay.js';

// 剧本、分镜两个写入工具要求本任务里先真读过的规则书（skill(name) 成功返回过）。
export const STAGE_REQUIRED_SKILLS = {
  set_chapter_script: ['script-rules'],
  patch_chapter_script: ['script-rules'],
  set_storyboard: ['h3-prompt-writing|script-rules'],
};

// 分镜/剧本阶段默认不许动的配乐工具（EP6 Agent 顺手把第6章配乐换了）。项目 context.storyboard_allow_music=true 时放行。
export const STAGE_MUSIC_TOOLS = new Set(['set_chapter_music', 'set_chapter_music_cues', 'apply_chapter_music']);

/** 新硬检是否生效：任务里（有 jobId）一律生效；没有任务的单测/脚本调用可用 IC_STAGE_GUARDS=1 打开。 */
export function stageGuardsOn(ctx) {
  if (process.env.IC_STAGE_GUARDS === '0') return false;
  return !!(ctx && ctx.jobId) || process.env.IC_STAGE_GUARDS === '1';
}

/** skill(name) 成功返回后记一笔：本任务真读过这本规则书（= 实际返回给 Agent 的内容，返回前已过 40,000 字上限检查）。 */
export function noteSkillServed(ctx, name, meta = {}) {
  if (!ctx) return;
  if (!ctx.skillsServed) ctx.skillsServed = new Map();
  ctx.skillsServed.set(String(name), { ts: Date.now(), ...meta });
}

/** 写剧本/分镜前：本任务没读过的规则书 → 拒绝。 */
export function assertStageSkills(ctx, tool) {
  if (!stageGuardsOn(ctx)) return;
  const need = STAGE_REQUIRED_SKILLS[tool] || [];
  const served = (ctx && ctx.skillsServed) || new Map();
  const missing = need.filter((n) => !n.split('|').some((x) => served.has(x)));
  if (missing.length) {
    throw new Error(tool + ' 被拒：本任务还没读规则书 ' + missing.map((n) => 'skill(name="' + n + '")').join('、')
      + '。先调用它们读地图+基础规则（分册按地图用 skill_lines 读），再写。');
  }
}

// 台词比对用的归一：只去空白和引号（「」“”""『』''），标点、字一律保留——错一个字就对不上。
const norm = (s) => String(s == null ? '' : s).replace(/[\s　]+/g, '').replace(/[「」『』“”"'‘’]/g, '');

/**
 * 分镜台词/心声逐句对剧本原句：每一行「说话人：台词」的台词正文，必须原样出现在本章剧本里。
 * 返回 { errors:[{line, text, why}] }。剧本为空时，凡有台词的分镜一律报错（没有原句可对）。
 */
export function checkDialogueAgainstScript(dialogue, script) {
  const errors = [];
  const lines = parseDialogue(dialogue);
  if (!lines.length) return { errors };
  const ns = norm(script);
  if (!ns) {
    errors.push({ line: String(dialogue).slice(0, 60), text: '', why: '本章还没有剧本，台词没有原句可对；先 get_chapter 确认剧本，剧本为空时先写剧本' });
    return { errors };
  }
  for (const l of lines) {
    const t = norm(l.text);
    if (!t) continue;
    if (ns.includes(t)) continue;
    // 一行里可能把剧本相邻的两句拼在一起（中间去掉了说话人）：按句末标点切开，每一小句都得在剧本里
    const parts = String(l.text).split(/(?<=[。！？!?…])/).map(norm).filter(Boolean);
    const bad = parts.filter((p) => !ns.includes(p));
    if (parts.length > 1 && !bad.length) continue;
    errors.push({ line: l.raw.trim().slice(0, 80), text: (bad[0] || t).slice(0, 60), why: '剧本里找不到这句原话（错字、改写、增删字或剧本里没有的句子都不行）' });
  }
  return { errors };
}

/** 有出场人物但一件服装都没绑 → 错误文本；否则 ''。
 * 2026-11-25（主会话 seq1923，规则 A-006/J-007「缺图不等图」）：
 *  - 在基础形象豁免段（项目 context.costume_base）里的人物不算缺服装；
 *  - 单人镜缺服装不拒整批，只由 collectMissingBindingWarnings 报警告；
 *  - 多人镜里有豁免段外的人物、又一件服装都没绑，照旧整批拒绝。 */
export function costumeBindingError(sb, characterIds, costumeIds, { costumeBase = [], chapter } = {}) {
  const chars = Array.isArray(characterIds) ? characterIds : [];
  const cost = Array.isArray(costumeIds) ? costumeIds : [];
  if (!chars.length || cost.length) return '';
  const shot = { chapter: chapter != null ? chapter : sb.chapter, idx: sb.idx };
  const need = chars.filter((id) => !inCostumeBase(costumeBase, id, shot));
  if (!need.length || chars.length === 1) return '';
  return '第' + sb.idx + '镜有出场人物（' + (sb.characters || []).join('、') + '）但 costumes 为空：每个有人物的镜头都要按剧情绑定该人物当前那套服装资产（list_assets 看 costume 类）；缺服装资产的人物先在 costume_base 登记走基础形象，并列进缺图单交 am';
}

// ---------------- 剧本阶段（2026-11-26 Andy「怎么这么多旁白」「v2 3204 字剧本到 v3 才一千多」「剧本生成有问题啊 大问题」） ----------------

/** skill_lines 成功返回后记一笔：本任务读到了哪些分册段（「技能:段号」）。 */
export function noteSkillLinesServed(ctx, name, sections) {
  if (!ctx) return;
  if (!ctx.skillSectionsServed) ctx.skillSectionsServed = new Set();
  for (const id of sections || []) ctx.skillSectionsServed.add(String(name) + ':' + id);
}

/**
 * 写剧本前要先读的规则：adapt-rules、sd-storyboard-engine 两本（地图+基础）；项目开了任一表现开关时，再加 adapt-rules 的 H2（表现手段）分册。
 * @param {object} ctx  @param {object} switches 项目表现开关值 @param {object|null} adaptIndex adapt-rules 规则书索引
 * @returns {string[]} 还没读的，每项一句「怎么读」
 */
/** skill_reference 成功返回后记一笔（「技能:参考文件」→ 时间）。 */
export function noteSkillRefServed(ctx, name, ref) {
  if (!ctx) return;
  if (!ctx.skillRefsServed) ctx.skillRefsServed = new Map();
  ctx.skillRefsServed.set(String(name) + ':' + String(ref), Date.now());
}
/** set_chapter_script 存盘后记一笔：下一章开写前要再读一遍剧本样稿（一章一个写剧本回合）。 */
export function noteScriptSaved(ctx, title) {
  if (!ctx) return;
  ctx.lastScriptSavedAt = Date.now();
  if (title) { if (!ctx.scriptSavedTitles) ctx.scriptSavedTitles = new Set(); ctx.scriptSavedTitles.add(String(title)); }
}
export const SCRIPT_SAMPLE_REF = '剧本样稿.md';
// adapt R-008：叙述转换方法，本任务读过一次就行（样稿是每章开写前都要再读）
export const SCRIPT_METHOD_REF = '叙述转换方法.md';
// adapt R-009：心理戏呈现手法，本任务读过一次就行（12-04 对照同原著真人改编 80 集）
export const SCRIPT_PRESENT_REF = '心理戏呈现手法.md';
export const OS_CHAPTER_MAX = 6;
export const OS_PER_SCENE_MAX = 2;
export const OS_LINE_MAX = 15;
export const OS_RATIO_MAX = 0.10;
// R-009 / Rule 20：多人同场/公共场合严禁把私密想法、吐槽、算账或系统秘密写成出声自语/嘀咕/念叨/对光幕说，必须走（OS）闭口心声
export const SELF_TALK_RE = /^\s*[^\[［【#|：:\s]{1,12}[（(][^）)]*(自语|嘀咕|自言自语|喃喃|念叨|低声念|小声念|嘴里念|对光幕|对着光幕|冲着光幕|对系统)[^）)]*[）)]\s*[：:]/;
const SELF_TALK_HINT_RE = /自言自语|低声自语|小声自语|压着声音自语|放低声音自语|小声嘀咕|嘴里嘀咕|嘀咕|喃喃|念叨|低声念|小声念|嘴里念|小声自嘲|小声吐槽|对光幕|对着光幕|冲着光幕|对系统/;
const BYSTANDER_RE = /旁人|同事|销售|路人|围观|同学|服务员|经理|中介|前台|宾客|食客|众人|店员|老板|大爷|大妈|老人|顾客|乘客|司机|保安|客服/;
const SYSTEM_SECRET_RE = /交易系统|光幕|面板|累计交易|冷却时间|祛病丸|洗筋伐髓丹|换黄金|(?:系统|交易|光幕|面板).{0,10}权限升|权限升.{0,10}(?:交易|系统|丹|物品)|系统[，,、… ]*(?:系统|你|这|是不是|真|假|怎么|打开)/;

/** Rule 20A：识别场内有多人在场（排除系统/旁白/广播/电话）时仍写成出声自语/嘀咕/念叨或当众念系统秘密的台词行。 */
export function detectMultiPersonSelfTalk(lines, chapterSpeakers = [], head = '') {
  const NOT_LISTENER = /^(系统|旁白|广播|画外音|情绪|氛围|音乐|音效|备注|说明|光线|时间|地点|在场|出场人物|服装|道具|站位|场头锁定)$/;
  const out = [];
  const people = new Set();
  let hasBystander = false;
  for (const l of lines || []) {
    if (LOCK_LINE.test(l) || PICTURE_RE.test(l)) {
      if (BYSTANDER_RE.test(l)) hasBystander = true;
      const m = l.match(/(?:在场|出场人物)\s*\**\s*[：:]\s*(.+)/);
      if (m) {
        for (const n of m[1].replace(/\*+/g, '').split(/[、，,；;\s]+/)) {
          const nm = cleanName(n);
          if (nm && nm !== '无' && !NOT_LISTENER.test(nm)) people.add(nm);
        }
      }
      if (PICTURE_RE.test(l)) {
        for (const n of chapterSpeakers || []) {
          if (n.length >= 2 && !NOT_LISTENER.test(n) && l.includes(n)) people.add(n);
        }
      }
      continue;
    }
    if (BRACKET_LINE.test(l)) continue;
    const d = parseDialogue(l)[0];
    if (d && d.speaker && d.kind !== 'os' && d.kind !== 'phone' && d.kind !== 'system' && d.kind !== 'narration' && d.kind !== 'broadcast') {
      const sp = cleanName(d.speaker);
      if (sp && !NOT_LISTENER.test(sp)) people.add(sp);
    }
  }
  if (people.size < 2 && !hasBystander) return out;
  let lastPic = '';
  for (const l of lines || []) {
    if (!l.trim() || LOCK_LINE.test(l)) continue;
    if (PICTURE_RE.test(l)) { lastPic = l; continue; }
    if (BRACKET_LINE.test(l)) continue;
    const d = parseDialogue(l)[0];
    if (!d || !d.speaker) continue;
    if (d.kind === 'os' || d.kind === 'system' || d.kind === 'narration' || d.kind === 'broadcast' || d.kind === 'phone') {
      lastPic = '';
      continue;
    }
    const sp = cleanName(d.speaker);
    const isSelfMark = SELF_TALK_RE.test(l) || SELF_TALK_HINT_RE.test(lastPic);
    const isSysSecret = SYSTEM_SECRET_RE.test(String(d.text || ''));
    if (isSelfMark || isSysSecret) {
      out.push({
        code: 'MULTI_PERSON_SELF_TALK',
        detail: (head ? head + '：' : '') + sp + '「' + String(d.text || '').slice(0, 24) + '」——有人在场（≥2 人）时严禁把私密想法、内心吐槽、算账或系统秘密写成出声自语/嘀咕/念叨，必须改写成 ' + sp + '（OS）：... 闭口心声（或纯动作外化/删掉）；只有彻底独处（画面与场内无任何旁人）才允许极少数自然短自语。',
      });
    }
    lastPic = '';
  }
  return out;
}
// MONOLOGUE_RUN（总导 12-05）：不按写法列举，按「有没有人回应」判。校准：第 1–30 章现行稿、第 24 章光幕段、第 30 章长独白版、第 1/8 章第 1 轮自语稿
export const MONOLOGUE_MIN_CHARS = 40;
const BRACKET_LINE = /^\s*[【\[［(（#|>*\-]/;
const LOCK_LINE = /^[\s*\-•]*\**\s*(场头锁定|地点|时段|在场|服装|站位|道具|出场人物)/;
const cleanName = (s) => String(s || '').replace(/[（(][^）)]*[）)]/g, '').trim();
/** 全章说话人（排除画面、衔接、场头这类带冒号的非台词行）。 */
export function speakersOf(script) {
  const set = new Set();
  for (const l of String(script || '').split(/\r?\n/)) { if (BRACKET_LINE.test(l) || LOCK_LINE.test(l)) continue; const d = parseDialogue(l)[0]; if (d && d.speaker) set.add(cleanName(d.speaker)); }
  return set;
}
/** 一场里的独白段。在场 = 本场开口的人（心声除外）＋画面行里写到的全章说话人；系统、旁白、广播不算听者。 */
export function monologueRunsOfScene(lines, chapterSpeakers) {
  const NOT_LISTENER = /^(系统|旁白|广播)$/;
  const spk = lines.filter((l) => !BRACKET_LINE.test(l) && !LOCK_LINE.test(l)).map((l) => parseDialogue(l)[0]).filter((d) => d && d.speaker && d.kind !== 'os').map((d) => cleanName(d.speaker));
  const seen = [...(chapterSpeakers || [])].filter((n) => n.length >= 2 && lines.some((l) => PICTURE_RE.test(l) && l.includes(n)));
  const people = [...new Set([...spk, ...seen])].filter((n) => !NOT_LISTENER.test(n));
  const out = []; let who = ''; let run = 0; let chars = 0; let obj = 0; let first = '';
  const flush = () => {
    const alone = who && !people.some((p) => p !== who);
    if (who && chars >= MONOLOGUE_MIN_CHARS && ((run >= 2 && alone) || (run >= 3 && obj >= 1))) out.push({ who, run, chars, alone, first });
    who = ''; run = 0; chars = 0; obj = 0; first = '';
  };
  for (const l of lines) {
    if (!l.trim() || LOCK_LINE.test(l)) continue;
    if (PICTURE_RE.test(l) || /^\s*[\[［]\s*音效/.test(l)) {
      if (who && (/来电|接起|铃声|挂断|通话/.test(l) || people.some((p) => p !== who && l.includes(p)))) flush();
      continue;
    }
    if (BRACKET_LINE.test(l)) continue;
    const d = parseDialogue(l)[0]; if (!d || !d.speaker) continue;
    const sp = cleanName(d.speaker);
    const text = String(d.text || '').replace(/[〔\[［【][^〕\]］】]*[〕\]］】]/g, '').replace(/[\s，,。.！!？?…、；;：:「」『』“”"'‘’—\-]/g, '');
    const m = String(l).match(/^[^：:]*[（(]([^）)]*)[）)]/); const tgt = m && (m[1].match(/(?:对着|冲着|朝着)([^，,、\s）)]+)/) || [])[1];
    const isObj = !!tgt && !people.some((p) => tgt.includes(p));
    if (sp === who) { run++; chars += text.length; if (isObj) obj++; } else { flush(); who = sp; run = 1; chars = text.length; obj = isObj ? 1 : 0; first = String(d.text || '').slice(0, 16); }
  }
  flush();
  return out;
}
export const SELF_TALK_SCENE_MAX = 1;
export const SELF_TALK_CHAPTER_MAX = 3;
// R-004 第 5 条篇幅、R-008 表演说明、R-010 必见（12-04 第 1–10 章重测）
export const SCRIPT_LEN_RATIO_MAX = 2.5;
export const PICTURE_LINES_MAX = 60;
/** 整集估时上限（秒）：画面行每条 2 秒＋台词每 4 字 1 秒（W-002 第 6 条；是下限，实拍更长） */
export const EPISODE_EST_MAX_SEC = 180;
export const PERF_NOTE_MAX = 40;
export const MUST_MAX = 4;
export const MUST_CHARS_MAX = 16;
// R-009 第 6 条：原著里的决定、动机句（带这些词、去标点后 ≥8 字），在观众看得见听得见的剧本部分（场次正文，去掉场头锁定、表演说明、衔接、转换说明）
// 字二元组覆盖率 < 0.15 算没落点（画面行常换说法，0.3 会把压短后用闪回、动作交代的版本误报成 8/9）；一章 ≥3 处才报（12-05 校准：删光版第 30 章 6/9 报，压短版 2/9、长独白版 0/9 不报，其余 29 章每章 ≤2）
export const MOTIVE_RE = /(决定|打算|想好了|下定决心|索性|干脆|还不如|与其|不如|选择权|选择|这条路|宁可|宁愿|不再|再也不|绝不|一定要|发誓|既然|继承|衣钵|两头空|不想|不愿|放弃)/;
export const MOTIVE_MISS_MIN = 3;
export function motiveMissing(script, novel, { minCover = 0.15 } = {}) {
  const P = /[\s　，,。.！!？?…、；;：:「」『』“”"'‘’—\-（）()【】\[\]〔〕《》]/g;
  const lines = String(script || '').split(/\r?\n/);
  const si = lines.findIndex((l) => /【第\s*\d+\s*场/.test(l));
  const vis = (si >= 0 ? lines.slice(si) : lines).filter((l) => !/^\s*[【\[［]\s*(表演说明|转换说明|衔接)/.test(l) && !/^[\s*\-•]*\**\s*(场头锁定|地点|时段光线|在场|服装|站位|道具)/.test(l)).join('').replace(P, '');
  const sents = String(novel || '').split(/[。！？!?\n]+/).map((x) => x.trim()).filter((x) => x.replace(P, '').length >= 8 && MOTIVE_RE.test(x));
  const miss = [];
  for (const s of sents) {
    const t = s.replace(P, '');
    let hit = 0; let n = 0;
    for (let i = 0; i + 2 <= t.length; i++) { n++; if (vis.includes(t.slice(i, i + 2))) hit++; }
    if (n && hit / n < minCover) miss.push(s.slice(0, 30));
  }
  return { total: sents.length, miss };
}

/** 写剧本前还没读的规则书（总导 12-06：写剧本只读 script-rules）。 */
export function scriptReadMissing(ctx) {
  const served = (ctx && ctx.skillsServed) || new Map();
  return STAGE_REQUIRED_SKILLS.set_chapter_script.filter((n) => !served.has(n)).map((n) => 'skill(name="' + n + '")');
}

const PERF_NOTE_RE = /^\s*[【\[［]\s*表演说明\s*[：:]/;
const NARR_RE = /^\s*旁白\s*[（(]?[^：:]{0,8}[）)]?\s*[：:]\s*(.*)$/;
const SCENE_RE = /^\s*(?:#+\s*)?【第[^】]*场/;
const LOCK_ITEMS = ['地点', '在场', '服装', '站位'];
const PICTURE_RE = /^\s*[\[［【]\s*画面\s*[：:]/;
const QUOTE_RE = /[“"「]([^”"」\n]{4,})[”"」]/g;
// 引号前 12 字内有这些词＝心里的话，不是说出口的台词（R-009 第 5 条：不算必须保留）
const INNER_QUOTE_BEFORE = /(心想|心道|暗想|暗道|暗骂|心里|心中|内心|腹诽|嘀咕|寻思|心说|默念|想道|想着)[^。！？\n]{0,6}[：:，,]?\s*$/;
const NUM_RE = /[0-9０-９零〇一二两三四五六七八九十百千万亿.%％]/g;
const normQ = (s) => String(s || '').replace(/[\s　]+/g, '').replace(/[，,。.！!？?…、；;：:「」『』“”"'‘’—\-]/g, '');

/**
 * 剧本存盘检查（只报不拦；口径照 adapt R-002–R-008，总导 11-28 剧本精简）：旁白每场>1句或>20字 / 心声第三人称 / 某场心声超过 1 句（R-009）、连续 3 句以上心声 / 某场没有 [画面：] 行 /
 * 原著引号台词漏了 / 剧本比原著短 / 没有本章节拍表 / 场头锁定（第 1 场写全四项；其余场认「同第N场；变化：…」，地点和引用那场不同要写全）/
 * 衔接缺或写成多行 / 章末没写【转换说明】（软提示）。不再要求叙述转换表。
 * @returns {{ code:string, detail:string }[]}
 */
// ── 12-19 逻辑防丢检查（只提醒 warn，不硬拦）：NOVEL_NUM_MISSING / SCRIPT_PINYIN_SLANG / MUST_SEEN_DROPPED ──
// ① 原著关键数值在剧本（台词/必见/画面）缺失提醒：只抽强剧情量纲的具体数字，排除虚数（一个/一下/一次/一点/两步等）和章节号
const NOVEL_KEY_NUM_RE = /(?<![0-9０-９])(?:[¥￥]\s*\d+(?:,\d{3})*(?:\.\d+)?|\d+(?:,\d{3})*(?:\.\d+)?\s*(?:元|块钱?|万元|万块|亿元|亿|千元|千块|百元|百块|公斤|千克|克|斤|吨|公里|米|次|倍|%|％|岁|点半?)|\d{1,2}:\d{2}|[零〇一二两三四五六七八九十百千万亿]{2,}\s*(?:元|块钱?|万元|万块|亿元|亿|公斤|千克|克|斤|吨|公里|米|次|倍|岁|点半?)|[二两三四五六七八九]\s*(?:万元|万块|亿元|亿|千元|千块|百元|百块|块钱?|元))/g;
const NOVEL_VAGUE_NUM_RE = /^(?:一[次天年月号米分块元点]|二[次天块元]|两[次天年月米分块元]|三[次天年分]|十[分米]|百[分]|千[万]|万[分一]|几[十百千万]?|一两|两三|三五|五六|七八|八九|半[天年小时分钟]?)$/;
const NOVEL_CHAPTER_NO_RE = /第\s*[0-9一二两三四五六七八九十百千万]+\s*[章节回场集]/;
const NUM_CORE_RE = /\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十百千万亿]+/;

function numNumericVal(token) {
  const m = String(token || '').match(NUM_CORE_RE);
  if (!m) return null;
  const s = m[0].replace(/,/g, '');
  if (/^\d/.test(s)) {
    let v = Number(s);
    if (!Number.isFinite(v)) return null;
    if (/亿/.test(token)) v *= 1e8;
    else if (/万/.test(token)) v *= 1e4;
    else if (/千/.test(token)) v *= 1e3;
    else if (/百/.test(token)) v *= 1e2;
    return v;
  }
  const base = parseCnValue(s);
  if (base == null) return null;
  // 处理「五万」「八百」后已包含单位的情况（parseCnValue 已算），若 token 紧跟外置单位如「十万」也已在 s 内
  return base;
}

function collectNumericValues(text) {
  const vals = new Set();
  const norm = String(text || '').replace(/,/g, '');
  for (const m of norm.matchAll(/\d+(?:\.\d+)?(?:\s*[万亿千百])?|[零〇一二两三四五六七八九十百千万亿]+/g)) {
    const v = numNumericVal(m[0]);
    if (v != null && v > 0) vals.add(v);
  }
  return vals;
}

/** 提取原著里的强剧情数值（金额/大数/时间点/明确次数重量），比对剧本（含阿拉伯与口语汉字等价）。返回缺失项列表。 */
export function novelNumbersMissing(script, novel) {
  const nv = String(novel || '');
  const sc = String(script || '');
  if (!nv.trim() || !sc.trim()) return [];
  const scNorm = sc.replace(/,/g, '');
  const scVals = collectNumericValues(scNorm);
  const seen = new Set();
  const miss = [];
  for (const m of nv.matchAll(NOVEL_KEY_NUM_RE)) {
    const raw = m[0].trim();
    const pre = nv.slice(Math.max(0, m.index - 4), m.index + raw.length + 2);
    if (NOVEL_CHAPTER_NO_RE.test(pre)) continue;
    const compact = raw.replace(/\s+/g, '');
    if (NOVEL_VAGUE_NUM_RE.test(compact)) continue;
    const val = numNumericVal(compact);
    const isMoney = /[¥￥元块万亿]/.test(compact);
    const isTime = /:\d{2}|点半?$/.test(compact);
    const isWeight = /(?:公斤|千克|克|斤|吨)/.test(compact);
    if (!isMoney && !isTime && !isWeight && (val == null || val < 10)) continue;
    if (val != null && val <= 3 && !isMoney && !isTime) continue;
    // 排除原著纯修辞约数（十来米/几十米/上百元/好几万/大约/左右）
    const ctxWin = nv.slice(Math.max(0, m.index - 2), m.index + raw.length + 2);
    if (/(?:[十百千万]来|几[十百千万]|上[百千万]|好几|大约|约莫|左右|[0-9零一二两三四五六七八九十百千万]多[元块米次天年])/.test(ctxWin)) continue;
    const key = (isTime ? 'T:' + compact : 'V:' + (val != null ? val : compact));
    if (seen.has(key)) continue;
    seen.add(key);
    const plain = compact.replace(/,/g, '').replace(/[¥￥]/g, '');
    let ok = includesNumberAware(scNorm, plain) || (val != null && scVals.has(val));
    // 金额去角分零头容错（如 230万 ↔ 2,310,000 / 2300000；或 1.5元 跳过太小零钱）
    if (!ok && isMoney && val != null && val < 5) continue;
    if (!ok && /^\d{1,2}:00$/.test(plain)) {
      const hh = Number(plain.split(':')[0]);
      ok = includesNumberAware(scNorm, hh + '点') || scNorm.includes(plain);
    }
    if (!ok && /^\d{1,2}:30$/.test(plain)) {
      const hh = Number(plain.split(':')[0]);
      ok = includesNumberAware(scNorm, hh + '点半') || includesNumberAware(scNorm, hh + '点三十');
    }
    if (!ok) miss.push(compact);
  }
  return miss;
}

// ② 台词中夹杂异常拼音/谐音缩写（如 我cy / 卧c / tm / sb），放行合法英文缩写（UI/PPT/VIP/OK 等）
const SAFE_EN_TOKENS = new Set([
  'ui', 'ppt', 'vip', 'ok', 'app', 'ceo', 'cfo', 'cto', 'coo', 'hr', 'pr', 'kpi', 'okr', 'gps', 'tv', 'ktv', 'led', 'lcd',
  'dna', 'atm', 'suv', 'mpv', 'pos', 'sms', 'os', 'pov', 'bgm', 'vfx', 'cg', 'ai', 'id', 'it', 'pdf', 'qq', 'wx', 'pk', 'ko',
  'dj', 'mc', 'ip', 'vr', 'ar', '3d', '2d', '4s', '5g', '4g', 'wifi', 'iphone', 'ipad', 'wechat', 'excel', 'word', 'boss',
  'logo', 'vs', 'mv', 'cv', 'em', 'pc', 'mac', 'usb', 'sim', 'qr', 'api', 'icu', 'kt', 'vip', 'diy', 'sos', 'phd', 'mba',
  'ml', 'kg', 'km', 'cm', 'mm', 'mg', 'gb', 'mb', 'tb', 'fps', 'hz', 'db', 'p', 'q', 's', 'm', 'l', 'xl', 'xxl', 'a', 'b', 'c', 'd',
]);
const MODEL_CODE_RE = /^[A-Z]{1,3}\d{1,3}[A-Z]?$/;
const KNOWN_PINYIN_SLANG_RE = /(?:我cy|卧c|尼玛|tmd|nmsl|cnm|rnm)/gi;

/** 剧本台词里夹杂异常拼音/谐音缩写（放行合法英文缩写、车型编号、Q版等）。返回命中的片段。 */
export function pinyinSlangInScript(script) {
  const out = [];
  for (const rawLine of String(script || '').split(/\r?\n/)) {
    const l = rawLine.trim();
    if (!l || BRACKET_LINE.test(l) || LOCK_LINE.test(l) || PICTURE_RE.test(l)) continue;
    const d = parseDialogue(l)[0];
    if (!d || !d.text) continue;
    const body = String(d.text).replace(/[〔\[［【][^〕\]］】]*[〕\]］】]/g, '');
    for (const m of body.matchAll(KNOWN_PINYIN_SLANG_RE)) out.push(m[0]);
    // 汉字紧邻小写英文字母（1–4位），非全大写缩写且不在白名单
    for (const m of body.matchAll(/(?:[一-龥]([a-z]{1,4})(?![a-zA-Z0-9])|(?<![a-zA-Z0-9])([a-z]{1,4})[一-龥])/g)) {
      const tok = m[1] || m[2];
      if (!tok || SAFE_EN_TOKENS.has(tok.toLowerCase()) || MODEL_CODE_RE.test(tok)) continue;
      // 放行合法英文词如 ok/app/wifi 等已在白名单；单个常见字母如 x/y 仅在带汉字紧连且小写时检，过滤单字母单位 s/m/g/a/b/c/d
      if (tok.length === 1 && !/^(?:c)$/i.test(tok)) continue;
      out.push(m[0]);
    }
  }
  return [...new Set(out)];
}

// ③ 剧本【必见】在有效分镜（非 obsolete）全章落点核对（修嵌套【必见：【…】【…】】被第一个】截断的问题，同时核台词/画面/叠字/数字等价）
export function extractMustSeenItems(script) {
  const out = [];
  for (const line of String(script || '').split(/\r?\n/)) {
    const m = line.match(/[【\[［]\s*必见\s*[：:]\s*(.+?)\s*[】\]］]\s*$/);
    if (!m) continue;
    const body = m[1].trim();
    const inner = [...body.matchAll(/【([^【】]+)】/g)].map((x) => x[1].trim()).filter(Boolean);
    if (inner.length) {
      // 跳过纯操作按钮（取消交易/立即交易）——按钮可能由面板补齐
      for (const it of inner) {
        if (/^(?:取消|确定|确认|同意|拒绝|接受|放弃|领取|返回|继续|立刻|立即|马上|是|否)[一-龥]{0,4}$/.test(it)) continue;
        out.push(it);
      }
    } else if (body) {
      out.push(body);
    }
  }
  return [...new Set(out)];
}

export function mustSeenDropped(script, shots, { includeBubbles = true } = {}) {
  const items = extractMustSeenItems(script);
  if (!items.length) return [];
  const norm = (s) => String(s || '').replace(/[\s　，,。.！!？?…、；;：:「」『』“”"'‘’—\-·¥￥\/（）()]/g, '');
  const stripFunc = (s) => norm(s).replace(/[的了着过那这颗只个]/g, '');
  const bigr = (s) => { const m = new Map(); for (let i = 0; i + 1 < s.length; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const cover = (a, b) => { if (!b) return 0; if (b.length < 2) return a.includes(b) ? 1 : 0; const A = bigr(a); const B = bigr(b); let h = 0; let n = 0; for (const [g, c] of B) { n += c; h += Math.min(c, A.get(g) || 0); } return n ? h / n : 0; };
  const live = (shots || []).filter((s) => s && s.status !== 'obsolete');
  // 侧边信息气泡已承接的必见算有效落点（避免删插入镜转轻量侧边气泡后误报丢失）
  const bubbleNorms = new Set();
  if (includeBubbles && live.length) {
    try {
      for (const spec of bubbleSpecsOfChapter(shots, undefined, { script }).values()) {
        for (const it of spec.items || []) bubbleNorms.add(norm(it));
      }
    } catch { /* 不影响主逻辑 */ }
  }
  // 去掉 sub_shots 的分镜时间轴标记（0-3s / 11-15s），防止「11:00」「¥8」被分镜秒数误放行
  const stripAxis = (t) => String(t || '').replace(/\d+(?:\.\d+)?\s*[-~—–]\s*\d+(?:\.\d+)?\s*s/gi, ' ');
  const rawAll = live.map((s) => [s.visual, stripAxis(typeof s.sub_shots === 'string' ? s.sub_shots : JSON.stringify(s.sub_shots || '')), s.dialogue, s.narration].join(' ')).join('\n');
  const rawNoComma = rawAll.replace(/,/g, '');
  const normAll = norm(rawAll);
  const funcAll = stripFunc(rawAll);
  const shotVals = collectNumericValues(rawNoComma);
  const numHit = (rawTok) => {
    const t = String(rawTok || '').replace(/,/g, '').replace(/^[+\-−¥￥]+/, '').replace(/\.00$/, '');
    if (!t) return false;
    if (includesNumberAware(rawNoComma, t)) return true;
    const v = numNumericVal(t);
    return v != null && v > 0 && shotVals.has(v);
  };
  const dropped = [];
  for (const item of items) {
    if (bubbleNorms.has(norm(item))) continue;
    // 时间点如 11:00 / 14:52：严格按时间点查（11:00 / 十一点 / 11点），不拆成裸数字去撞别的数
    const tmExact = item.match(/^(\d{1,2}):(\d{2})$/);
    if (tmExact) {
      const hh = Number(tmExact[1]); const mm = tmExact[2];
      const hit = rawNoComma.includes(item)
        || (mm === '00' && includesNumberAware(rawNoComma, hh + '点'))
        || (mm === '30' && (includesNumberAware(rawNoComma, hh + '点半') || includesNumberAware(rawNoComma, hh + '点三十')));
      if (!hit) dropped.push(item);
      continue;
    }
    const cleanItem = item.replace(/^[^：:]{1,8}[：:]\s*/, '').trim() || item;
    if (cover(normAll, norm(item)) >= 0.5 || cover(normAll, norm(cleanItem)) >= 0.5 || cover(funcAll, stripFunc(cleanItem)) >= 0.5) continue;
    if (includesNumberAware(rawNoComma, item.replace(/,/g, '')) || includesNumberAware(rawNoComma, cleanItem.replace(/,/g, ''))) continue;
    // 含明确核心数值的必见（如「399元/位」「扣款成功 -550,000.00」「余额 4,7xx（四百七十多万）」）：
    // 若核心数值命中，且若带有2字以上非通用实体词（如「肥肠盖浇饭」）也至少命中一个，才算有落点（防「¥8」被别处的数字8误放行）
    const itemNums = [...item.replace(/,/g, '').matchAll(/(?:\d+(?:\.\d+)?(?:\s*[万亿千百])?|[零〇一二两三四五六七八九十百千万亿]{2,})/g)].map((m) => m[0]);
    const entityWords = item.replace(/[0-9０-９.,，。:：+\-−¥￥\/（）()xX\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 2 && !/^(?:元|块|位|万|亿|余额|到账|入账|扣款|成功|转账|金额|合计|今日|当前|累计|交易|次数|单价|均价|月供|首付|期限|全款|已付|结清|提前|多万|四百七十多万|市中心|通话|分钟|公里)$/.test(w));
    const entityOk = !entityWords.length || entityWords.some((w) => cover(normAll, norm(w)) >= 0.5);
    if (itemNums.length && itemNums.some(numHit) && entityOk) continue;
    // 含占位符的约数必见（如 4,7xx,xxx（四百七十多万））：看括号内或中文前导数是否落在有效分镜
    if (/x{2,}/i.test(item)) {
      const approx = item.match(/[一二两三四五六七八九十百千万亿]{2,}/);
      if (approx) {
        const av = parseCnValue(approx[0].replace(/多$/, ''));
        if (av != null && [...shotVals].some((v) => v >= av && v < av * 1.15)) continue;
      }
    }
    // 来电显示（「某某 来电」）：手机响/震动且台词喊出该名字也算落点
    const callM = item.match(/^([^\s「」]{1,6})\s*来电$/);
    if (callM && normAll.includes(callM[1]) && /(?:手机|来电|响|震|接起|喂)/.test(rawAll)) continue;
    // 带价格的短语（如「肥肠盖浇饭 ¥8」）：物品名和数字分别都在有效分镜里才算落点
    const parts = item.split(/\s+/).filter(Boolean);
    if (parts.length >= 2 && parts.every((p) => cover(normAll, norm(p)) >= 0.6 || numHit(p))) continue;
    dropped.push(item);
  }
  return dropped;
}

export function checkScriptDraft(script, novel, { narrationMaxChars = 20, locations = null } = {}) {
  const out = [];
  // 【表演说明：…】行给制作看、成片不出现：不当画面行、台词、心声计数（adapt R-008）
  const rawScript = String(script || '');
  script = rawScript.split(/\r?\n/).filter((l) => !PERF_NOTE_RE.test(l)).join('\n');
  const lines = String(script || '').split(/\r?\n/);
  // 按场切
  const scenes = []; let cur = { head: '（开场前）', lines: [] };
  for (const l of lines) { if (SCENE_RE.test(l)) { if (cur.lines.length || scenes.length) scenes.push(cur); cur = { head: l.trim().slice(0, 30), lines: [] }; } else cur.lines.push(l); }
  scenes.push(cur);
  const realScenes = scenes.filter((s) => s.lines.some((l) => l.trim()));
  let osTotal = 0;
  let selfTotal = 0;
  const chapterSpeakers = speakersOf(script);
  let narrTotal = 0;
  const sceneHeads = realScenes.filter((s) => SCENE_RE.test(s.head));
  const placeOf = (s) => { for (const l of s.lines) { const m = l.match(/^[\s*\-•]*\**\s*地点\s*\**\s*[：:]\s*\**\s*(.+)$/); if (m) { const v = m[1].replace(/\*+/g, '').trim(); if (v && !/^同/.test(v)) return v; } } return ''; };
  const sceneNo = (s) => { const m = s.head.match(/第\s*(\d+)\s*场/); return m ? Number(m[1]) : 0; };
  for (const s of realScenes) {
    const narr = s.lines.map((l) => l.match(NARR_RE)).filter(Boolean);
    narrTotal += narr.length;
    if (narr.length > 1) out.push({ code: 'NARRATION_MANY', detail: s.head + '：旁白 ' + narr.length + ' 句（每场最多 1 句）' });
    for (const m of narr) { const t = m[1].trim(); if (t.length > narrationMaxChars) out.push({ code: 'NARRATION_LONG', detail: s.head + '：旁白 ' + t.length + ' 字超过 ' + narrationMaxChars + ' 字：「' + t.slice(0, 24) + '…」' }); }
    if (SCENE_RE.test(s.head) && !s.lines.some((l) => PICTURE_RE.test(l))) out.push({ code: 'NO_PICTURE_LINE', detail: s.head + '：没有 [画面：…] 行（动作、表情、走位写进 [画面：]，不配音）' });
    // R-004 第 7 条：一条 [画面：] 只写一个时刻——超过 80 字或 4 个以上「，」就提示拆行（景别、站位描述里的一两个逗号不算）
    for (const l of s.lines) {
      if (!PICTURE_RE.test(l)) continue;
      const body = l.replace(/^\s*[\[［【]\s*画面\s*[：:]/, '').replace(/[\]］】]\s*$/, '').trim();
      const commas = (body.match(/[，,]/g) || []).length;
      if (body.length > 80 || commas >= 4) out.push({ code: 'PICTURE_LONG', detail: s.head + '：一条画面行 ' + body.length + ' 字、' + (commas + 1) + ' 个动作，拆成几行（一条只写一个时刻）：「' + body.slice(0, 24) + '…」' });
    }
    // R-006：每场先写场头锁定（地点 / 在场 / 服装 / 站位）
    if (SCENE_RE.test(s.head)) {
      const body = s.lines.join('\n');
      // 「场头锁定：同第 1 场，……都不变」这种整体沿用上一场的写法算齐
      const sameM = body.match(/场头锁定[^\n]{0,8}同(第\s*(\d+)\s*场|上一?场|前一?场)/);
      const first = sceneHeads[0] === s;
      // 本章第 1 场必须写全四项，不认「同第N场」
      const sameAs = !!sameM && !first;
      if (sameM && first) out.push({ code: 'NO_SCENE_LOCK', detail: s.head + '：本章第 1 场要写全场头锁定（地点、在场、服装、站位），不能写「同第N场」' });
      // 引用了别的场，但这一场写的地点和那场不同：要写全
      if (sameAs) {
        const here = placeOf(s);
        const refNo = sameM[2] ? Number(sameM[2]) : sceneNo(s) - 1;
        const ref = sceneHeads.find((x) => sceneNo(x) === refNo);
        const there = ref ? placeOf(ref) : '';
        if (here && there && here !== there) out.push({ code: 'NO_SCENE_LOCK', detail: s.head + '：地点「' + here.slice(0, 20) + '」和第 ' + refNo + ' 场「' + there.slice(0, 20) + '」不同，场头锁定要写全，不能写「同第' + refNo + '场」' });
      }
      // 一行里把几项合着写（「地点、时段光线、在场、服装、站位：同第 1 场」）：冒号前列到的项都算有
      const labels = body.split('\n').map((l) => { const m = l.match(/^[\s*\-•]*([^：:\n]{1,40})[：:]/); return m ? m[1] : ''; }).join('|');
      const lack = sameAs ? [] : LOCK_ITEMS.filter((k) => !labels.includes(k));
      // 四项都写到了就算齐（不要求一定写「场头锁定」四个字）；一项都没有 → 没写场头锁定
      if (lack.length && !(sameM && first)) out.push({ code: 'NO_SCENE_LOCK', detail: s.head + '：' + (lack.length < LOCK_ITEMS.length || /场头锁定/.test(body) ? '场头锁定缺 ' + lack.join('、') : '没有场头锁定（地点、在场、服装、站位）') });
    }
    // R-004 / R-005：心声少用——同一场连续 3 句以上心声（中间没有画面行或台词）就报
    let run = 0; let maxRun = 0;
    for (const l of s.lines) {
      if (!l.trim()) continue;
      const d = parseDialogue(l)[0];
      if (d && d.kind === 'os') { run++; maxRun = Math.max(maxRun, run); } else run = 0;
    }
    if (maxRun >= 3) out.push({ code: 'OS_RUN', detail: s.head + '：连续 ' + maxRun + ' 句心声（心声少用，能用镜头讲的用镜头）' });
    // R-009（Andy 12-04「太多心声了」）：每场最多 1 句心声
    const osN = s.lines.map((l) => parseDialogue(l)[0]).filter((d) => d && d.kind === 'os').length;
    osTotal += osN;
    // R-009 第 3 条（12-04 第 1–10 章重测：心声被改成「低声自语」照念，一章最多 15 句）：自语每场最多 1 句
    const stN = s.lines.filter((l) => SELF_TALK_RE.test(l)).length;
    selfTotal += stN;
    if (SCENE_RE.test(s.head) && stN > SELF_TALK_SCENE_MAX) out.push({ code: 'SELF_TALK_PER_SCENE', detail: s.head + '：低声自语 ' + stN + ' 句，每场最多 ' + SELF_TALK_SCENE_MAX + ' 句（R-009 第 3 条：自语只是一个人时一句短牢骚或狠话；算账、回忆、交代信息不用自语；有人在场就对那个人说，或者删掉）' });
    // 总导 12-05 MONOLOGUE_RUN（心声 → 对着照片 → 对着光幕，第三次换皮独白；不再按写法列举）：同一场同一人连着说、中间没有任何人或系统开口回应，
    // 而且 ①这一场画面里没有别的人在（只剩系统、旁白），连说 ≥2 句；或 ②标注写明「对着/冲着」的对象不是在场的人，连说 ≥3 句；合计 ≥40 字就报
    if (SCENE_RE.test(s.head)) for (const r of monologueRunsOfScene(s.lines, chapterSpeakers)) out.push({ code: 'MONOLOGUE_RUN', detail: s.head + '：' + r.who + ' 连说 ' + r.run + ' 句、约 ' + r.chars + ' 字，中间没有人或系统回应（' + (r.alone ? '画面里没有别人' : '对着不是在场的人的对象') + '）：「' + r.first + '…」（R-009 第 3、6 条：这是换了形式的心声；保留最关键的一两句，其余靠闪回、动作、道具、旁人交代）' });
    if (SCENE_RE.test(s.head)) out.push(...detectMultiPersonSelfTalk(s.lines, chapterSpeakers, s.head));
    if (SCENE_RE.test(s.head) && osN > OS_PER_SCENE_MAX) out.push({ code: 'OS_PER_SCENE', detail: s.head + '：心声 ' + osN + ' 句，每场最多 ' + OS_PER_SCENE_MAX + ' 句（Rule 20）：只留当面不能说出口的私密心理/系统秘密，其余改动作或反应' });
  }
  // R-004 第 9 条：每场结尾写【衔接→第N+1场】，末场写【衔接→下一章】
  const sceneOnly = realScenes.filter((s) => SCENE_RE.test(s.head));
  sceneOnly.forEach((s, i) => {
    const last = i === sceneOnly.length - 1;
    const t = s.lines.join('\n');
    if (last && !/【\s*衔接\s*[→\->]+\s*下一章/.test(t)) out.push({ code: 'NO_TRANSITION', detail: s.head + '：末场没有【衔接→下一章】（切前、方式、切后、声音）' });
    if (!last && !/【\s*衔接\s*[→\->]+/.test(t)) out.push({ code: 'NO_TRANSITION', detail: s.head + '：结尾没有【衔接→第N场】（切前、方式、切后、声音）' });
    const ls = s.lines.map((l) => l.trim()).filter(Boolean);
    const ti = ls.findIndex((l) => /【\s*衔接\s*[→\->]+/.test(l));
    if (ti >= 0 && (!/】/.test(ls[ti]) || /^[\s*\-•]*(切前|方式|切后|声音)\s*[：:]/.test(ls[ti + 1] || ''))) out.push({ code: 'NO_TRANSITION', detail: s.head + '：衔接写成了多行，压成一行：【衔接→…】切前｜方式｜切后｜声音' });
  });
  // J-004 / J-010 第 2a 条：场头锁定的「地点」要用地点表里的名字（地点表为空时不报）
  if (locations && (locations.rows || []).length) {
    for (const s of sceneOnly) {
      for (const l of s.lines) {
        const m = l.match(/^[\s*\-•]*\**\s*地点\s*\**\s*[：:]\s*\**\s*(.+)$/);
        if (!m) continue;
        const v = m[1].replace(/\*+/g, '').trim();
        if (!v || /^同(第\s*\d+\s*场|上一?场|前一?场)/.test(v)) continue;
        if (!locationForName(locations, v)) out.push({ code: 'LOCATION_UNKNOWN', detail: s.head + '：场头锁定的地点「' + v.slice(0, 30) + '」不在地点表里（用地点表里的地点名；新地点先登记进地点表）' });
      }
    }
  }
  // R-005：动笔前先写本章节拍表
  if (!/节拍表/.test(String(script || ''))) out.push({ code: 'NO_BEAT_TABLE', detail: '没有本章节拍表（R-005：动笔前先按原著写节拍表）' });
  // R-008（总导 11-28 剧本精简）：不再写叙述转换表；章末写一两行【转换说明】，没写时软提示
  if (!/【\s*转换说明/.test(String(script || ''))) out.push({ code: 'NO_CONVERSION_NOTE', detail: '章末没写【转换说明】（一两行：原著里作者直接告诉读者的内容，这章怎么转成了画面、台词或心声）' });
  // 心声第三人称
  for (const l of parseDialogue(script)) {
    if (l.kind !== 'os') continue;
    const t = String(l.text || ''); const who = String(l.speaker || '').trim();
    // 只认明确的第三人称：用自己的名字称呼自己，或「他/她 + 心想/觉得/暗想/心里」这种叙述口吻（「她说……」说的是别人，不算）
    const third = (who.length >= 2 && t.includes(who)) || /(^|[。！？，\s])[他她](心想|觉得|暗想|暗道|心里|心中|想着)/.test(t);
    if (third) out.push({ code: 'OS_THIRD_PERSON', detail: who + '（心声）用了第三人称：「' + t.slice(0, 30) + '」（心声是本人心里的话，用「我」）' });
  }
  // 原著引号台词漏了
  const ns = normQ(script);
  const missing = [];
  // 模糊比对：数字两种写法（200 / 两百）都去掉；一句拆成几行、中间插了说话人也认——按 6 字窗口，七成以上在剧本里就算有
  // R-004 粗口写谐音（卧槽→我cy，配音念我去）：比对前两边统一成同一个记号，谐音替换算原句在（12-04 ic迭代 第 1 章基线反馈）
  const SWEAR = (t) => t.replace(/卧槽|我靠|我草|我艹|我cy|我去/gi, '〇');
  const nsNoNum = SWEAR(ns.replace(NUM_RE, ''));
  const present = (q) => { const x = SWEAR(q.replace(NUM_RE, '')); if (x.length < 6) return nsNoNum.includes(x); let hit = 0; let n = 0; for (let i = 0; i + 6 <= x.length; i += 3) { n++; if (nsNoNum.includes(x.slice(i, i + 6))) hit++; } return hit / n >= 0.7; };
  const novelStr = String(novel || '');
  for (const m of novelStr.matchAll(QUOTE_RE)) {
    if (INNER_QUOTE_BEFORE.test(novelStr.slice(Math.max(0, m.index - 12), m.index))) continue;   // 心里的引号话不要求照搬
    const q = normQ(m[1]); if (q.length >= 4 && !present(q)) missing.push(m[1].slice(0, 30));
  }
  if (missing.length) out.push({ code: 'NOVEL_LINE_MISSING', detail: '原著引号台词 ' + missing.length + ' 句在剧本里找不到原句（漏了的补上；改写过的核对是不是 R 段允许的改法）：' + missing.slice(0, 5).map((x) => '「' + x + '」').join('') + (missing.length > 5 ? '…' : '') });
  // 剧本比原著短
  const sc = String(script || '').replace(/\s+/g, '').length; const nc = String(novel || '').replace(/\s+/g, '').length;
  if (nc && sc < nc) out.push({ code: 'SCRIPT_SHORTER', detail: '剧本 ' + sc + ' 字，比原著 ' + nc + ' 字短：原著的画面和心理不要压缩掉，写进 [画面：] 和镜头（表情、推近、插入、反应镜头），不写成心声' });
  // R-009（Andy 12-04「心声多了就和看小说一样了」；同原著真人改编 80 集心声占 3%）：全章最多 3 句、每句 ≤15 字、心声字数 ≤ 全章台词字数 5%（台词不足 200 字的短稿不算占比）
  const osLines = parseDialogue(script).filter((d) => d.kind === 'os');
  const plain = (t) => String(t || '').replace(/[\s，,。.！!？?…、；;：:「」『』“”"'‘’—\-【】\[\]〔〕]/g, '');
  if (osTotal > OS_CHAPTER_MAX) out.push({ code: 'OS_TOTAL', detail: '全章心声 ' + osTotal + ' 句，最多 ' + OS_CHAPTER_MAX + ' 句（R-009：心理按《心理戏呈现手法》选拍法拍出来——对在场的人说出口、出声跟系统说、独处出声自语、反应镜头、道具特写＋反应、旁人点破）' });
  if (selfTotal > SELF_TALK_CHAPTER_MAX) out.push({ code: 'SELF_TALK_TOTAL', detail: '全章低声自语 ' + selfTotal + ' 句，最多 ' + SELF_TALK_CHAPTER_MAX + ' 句（R-009 第 3 条：自语不是换了名字的心声；能对人说的对人说，能演的演，其余删）' });
  for (const l of String(script || '').split(/\r?\n/)) {
    const m = l.match(SELF_TALK_RE); if (!m) continue;
    const t = plain(l.slice(m[0].length).replace(/[〔\[［【][^〕\]］】]*[〕\]］】]/g, ''));
    if (t.length > OS_LINE_MAX) out.push({ code: 'SELF_TALK_LONG', detail: '低声自语 ' + t.length + ' 字，每句不超过 ' + OS_LINE_MAX + ' 字：「' + t.slice(0, 20) + '…」（R-009 第 3 条）' });
  }
  for (const d of osLines) {
    const t = plain(String(d.text || '').replace(/[〔\[［【][^〕\]］】]*[〕\]］】]/g, ''));
    if (t.length > OS_LINE_MAX) out.push({ code: 'OS_LONG', detail: (d.speaker || '') + '（心声）' + t.length + ' 字，每句不超过 ' + OS_LINE_MAX + ' 字：「' + t.slice(0, 20) + '…」（R-009：压短，或改成对人说出口）' });
  }
  {
    const all = parseDialogue(script).filter((d) => d.speaker && (d.kind === null || d.kind === 'os' || d.kind === 'phone'));
    const allC = all.reduce((x, d) => x + plain(d.text).length, 0);
    const osC = osLines.reduce((x, d) => x + plain(d.text).length, 0);
    if (allC >= 200 && osC / allC > OS_RATIO_MAX) out.push({ code: 'OS_RATIO', detail: '心声 ' + osC + ' 字，占全章台词 ' + allC + ' 字的 ' + Math.round((osC / allC) * 100) + '%，超过 ' + Math.round(OS_RATIO_MAX * 100) + '%（R-009）' });
  }
  // R-004 第 5 条篇幅（12-04 第 1–10 章重测：剧本是原著 3.5–4 倍、画面行 76–127，成片约 4 分钟；对照片约 135 秒一章）
  {
    const s0 = String(script || '');
    const si = s0.search(/【第\s*\d+\s*场/);
    const body = (si >= 0 ? s0.slice(si) : s0).split(/\r?\n/).filter((l) => !/^[\s*\-•]*\**\s*(场头锁定|地点|时段光线|在场|服装|站位|道具)/.test(l)).join('');
    const bc = body.replace(/\s+/g, '').length; const nc2 = String(novel || '').replace(/\s+/g, '').length;
    if (nc2 >= 500 && bc > nc2 * SCRIPT_LEN_RATIO_MAX) out.push({ code: 'SCRIPT_LONG', detail: '正文 ' + bc + ' 字，是原著 ' + nc2 + ' 字的 ' + (bc / nc2).toFixed(1) + ' 倍，超过 ' + SCRIPT_LEN_RATIO_MAX + ' 倍（R-004 第 5 条：每章约 2 分钟；过渡不单独成场，压进【衔接】或一个插入镜头）' });
    const picN = s0.split(/\r?\n/).filter((l) => PICTURE_RE.test(l)).length;
    if (picN > PICTURE_LINES_MAX) out.push({ code: 'PICTURE_MANY', detail: '画面行 ' + picN + ' 条，超过 ' + PICTURE_LINES_MAX + ' 条（R-004 第 5 条：约 2 秒一条，一章约 2 分钟；光幕再出现只拍变化的一行）' });
    const perf = rawScript.split(/\r?\n/).filter((l) => PERF_NOTE_RE.test(l)).map((l) => l.replace(PERF_NOTE_RE, '').replace(/[】\]］]\s*$/, '').trim()).filter((t) => t.length > PERF_NOTE_MAX);
    if (perf.length) out.push({ code: 'PERF_NOTE_LONG', detail: '表演说明 ' + perf.length + ' 条超过 ' + PERF_NOTE_MAX + ' 字（R-008：只写一句落点动作，不复述原著心理；观众必须知道的因果落到画面或台词）：「' + perf[0].slice(0, 20) + '…」' });
    const must = [...s0.matchAll(/[\[［【]\s*必见\s*[：:]\s*([^\]］】\n]+)[\]］】]/g)].map((m) => m[1].trim());
    if (must.length > MUST_MAX) out.push({ code: 'MUST_MANY', detail: '【必见】' + must.length + ' 条，一章 1–' + MUST_MAX + ' 条（R-010：同一信息只插一次，能合并的合并）' });
    const vague = must.filter((x) => /照母版|待定|另定|见母版/.test(x) || screenPlaceholderOf(x) || x.replace(/[\s，,；;、]/g, '').length > MUST_CHARS_MAX);
    if (vague.length) out.push({ code: 'MUST_VAGUE', detail: '【必见】要写死具体数字、每条不超过 ' + MUST_CHARS_MAX + ' 字（R-010）：' + vague.slice(0, 3).map((x) => '「' + x.slice(0, 16) + '」').join('') });
  }
  // R-009 第 6 条（总导 12-05；第 30 章心声清零后把「继承衣钵、选择权、两头空、这条路自己走」全删了）：原著的决定、动机句在观众看得见听得见的部分没有落点
  {
    const mm = motiveMissing(rawScript, novel);
    if (mm.miss.length >= MOTIVE_MISS_MIN) out.push({ code: 'MOTIVE_MISSING', detail: '原著里 ' + mm.miss.length + ' 处决定、动机在画面行和台词里都找不到落点（表演说明、节拍表不算，观众看不见）：' + mm.miss.slice(0, 4).map((x) => '「' + x + '」').join('') + '（R-009 第 6 条：说给在场的人或打电话说 → 动作道具＋反应镜头 → 一句心声）' });
  }
  // R-011 贴原著：【增补】每章最多两处
  const adds = (String(script || '').match(/【\s*增补/g) || []).length;
  if (adds > 2) out.push({ code: 'ADDITION_MANY', detail: '标了【增补】' + adds + ' 处，每章最多两处（R-011：原著没有的事件、台词、场次只用于转场和交代）' });
  // R-009 第 7 条（P2）：心声复述本场画面行已经交代的东西（光幕字、手里的东西）
  for (const s of realScenes) {
    const pic = s.lines.filter((l) => PICTURE_RE.test(l)).join('').replace(/[\s，,。.！!？?…、；;：:「」『』“”"'‘’—\-【】\[\]]/g, '');
    for (const l of s.lines) {
      const d = parseDialogue(l)[0]; if (!d || d.kind !== 'os') continue;
      const t = String(d.text || '').replace(/[\s，,。.！!？?…、；;：:「」『』“”"'‘’—\-]/g, '');
      if (t.length < 6) continue;
      let hit = 0; let n = 0; for (let i = 0; i + 2 <= t.length; i++) { n++; if (pic.includes(t.slice(i, i + 2))) hit++; }
      if (n && hit / n >= 0.6) out.push({ code: 'OS_REPEATS_PICTURE', detail: s.head + '：心声「' + t.slice(0, 16) + '」复述了画面里已经有的内容（R-009 第 7 条：画面交代过的不再念）' });
    }
  }
  // R-005（12-04 EP1–30 审查 P1）：节拍表每拍要有「原著画面要素」一栏（第 5 栏）
  {
    const s0 = String(script || ''); const bi = s0.indexOf('节拍表'); const si = s0.search(/【第\s*\d+\s*场/);
    const beat = bi >= 0 ? s0.slice(bi, si > bi ? si : undefined) : '';
    const rows = beat.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^\|\s*\d+\s*\|/.test(l) || /^拍\s*\d+\s*｜/.test(l));
    const short = rows.filter((l) => (l.startsWith('|') ? l.replace(/^\||\|$/g, '').split('|').filter((c) => c.trim()).length : l.split('｜').filter((c) => c.trim()).length) < 5);
    if (rows.length && short.length) out.push({ code: 'BEAT_NO_VISUALS', detail: '节拍表 ' + short.length + ' 拍没写「原著画面要素」（R-005：每拍写原著里看得见的动作或细节 1–3 个，画面行逐个拍出来）' });
  }
  if (narrTotal && realScenes.length && narrTotal > realScenes.length) out.push({ code: 'NARRATION_TOTAL', detail: '全章旁白 ' + narrTotal + ' 句，多于场数 ' + realScenes.length });
  const missNums = novelNumbersMissing(script, novel);
  if (missNums.length) out.push({ code: 'NOVEL_NUM_MISSING', detail: '原著关键数值在剧本里未找到落点（只提醒，核对是否遗漏金额/时间/关键数量）：' + missNums.slice(0, 6).map((x) => '「' + x + '」').join('') });
  const slang = pinyinSlangInScript(script);
  if (slang.length) out.push({ code: 'SCRIPT_PINYIN_SLANG', detail: '台词里混入异常拼音/谐音缩写（写成片实念汉字，不夹缩写）：' + slang.slice(0, 5).map((x) => '「' + x + '」').join('') });
  return out;
}

/**
 * 分镜存盘提示（只报不拦；总导 12-04，EP1–30 审查）：
 *   S-025：剧本里每条 [必见：…] 在本章分镜 visual / sub_shots 里要找得到（字二元组覆盖 ≥0.6）；
 *   R-009：整章心声时长（心声字数 ÷ 4.5 字/秒）不超过分镜总时长的 5%（12-04 由 10% 收紧）。
 * @returns {string[]}
 */
/**
 * 分镜里出现、剧本里没写到的有名人物、道具、地点（总导 12-06：拆镜靠剧本，防它照原著加东西）。只报不拦。
 * 人物：资产名或别名在剧本里出现就算；道具：名字「·」前那段或它的末两字出现就算（「江澈的手机」认「手机」）；屏幕、UI 母版类不查；地点：场头地点。
 */
export function storyboardNotInScript(script, shots, assets) {
  const sc = String(script || '');
  if (!sc.trim()) return [];
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  const pend = (s) => { try { return s.pending_names ? JSON.parse(s.pending_names) : {}; } catch { return {}; } };
  const inScript = (names) => names.some((n) => n && n.length >= 2 && sc.includes(n));
  const people = new Map(); const props = new Map(); const places = new Map();
  for (const s of shots || []) {
    const p = pend(s);
    for (const id of s.character_ids || []) { const a = byId.get(id); if (a && !/^(系统|旁白)$/.test(a.name)) (people.get(a.name) || people.set(a.name, { names: [a.name, ...((a.params && a.params.aliases) || [])], idx: [] }).get(a.name)).idx.push(s.idx); }
    for (const n of p['人物'] || []) (people.get(n) || people.set(n, { names: [n], idx: [] }).get(n)).idx.push(s.idx);
    const propNames = [...(s.prop_ids || []).map((id) => byId.get(id)).filter(Boolean).map((a) => ({ name: a.name, aliases: (a.params && a.params.aliases) || [] })), ...(p['道具'] || []).map((n) => ({ name: n, aliases: [] }))];
    for (const a of propNames) {
      if (/屏幕|UI母版|母版|光幕/.test(a.name)) continue;
      const core = a.name.split(/[·・]/)[0];
      (props.get(a.name) || props.set(a.name, { names: [core, core.slice(-2), ...a.aliases], idx: [] }).get(a.name)).idx.push(s.idx);
    }
    const place = String(s.scene_name || '').replace(/^【|】$/g, '').split(/[｜|]/).pop().trim();
    if (place) (places.get(place) || places.set(place, { names: [place, place.split(/[·・]/)[0]], idx: [] }).get(place)).idx.push(s.idx);
  }
  const out = [];
  const add = (label, m) => { for (const [n, v] of m) if (!inScript(v.names)) out.push(label + '「' + n + '」剧本里没有（子镜头 ' + [...new Set(v.idx)].slice(0, 6).join('、') + '）：照剧本拆，剧本要加就先回去改剧本'); };
  add('人物', people); add('道具', props); add('地点', places);
  return out;
}

export function storyboardScriptNotes(script, shots) {
  const notes = [];
  const norm = (s) => String(s || '').replace(/[\s　，,。.！!？?…、；;：:「」『』“”"'‘’—\-·]/g, '');
  const bigr = (s) => { const m = new Map(); for (let i = 0; i + 1 < s.length; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const cover = (a, b) => { if (!b) return 0; if (b.length < 2) return a.includes(b) ? 1 : 0; const A = bigr(a); const B = bigr(b); let h = 0; let n = 0; for (const [g, c] of B) { n += c; h += Math.min(c, A.get(g) || 0); } return n ? h / n : 0; };
  const list = (shots || []).filter((s) => s && s.status !== 'obsolete');
  const text = norm(list.map((s) => String(s.visual || '') + String(typeof s.sub_shots === 'string' ? s.sub_shots : JSON.stringify(s.sub_shots || ''))).join(''));
  const droppedMust = mustSeenDropped(script, shots);
  if (droppedMust.length) notes.push('MUST_SEEN_DROPPED：剧本【必见】在全章有效分镜的画面、台词与叠字里都找不到落点（检查是否因删插入镜/特写把关键信息丢光）：' + droppedMust.slice(0, 6).map((x) => '「' + x.slice(0, 24) + '」').join(''));
  const total = list.reduce((a, s) => a + (Number(s.duration) || 0), 0);
  const osChars = list.reduce((a, s) => a + parseDialogue(s.dialogue || '').filter((d) => d.kind === 'os').reduce((x, d) => x + norm(d.text).length, 0), 0);
  const osSec = osChars / 4.5;
  if (total > 0 && osSec / total > OS_RATIO_MAX) notes.push('整章心声约 ' + Math.round(osSec) + ' 秒，占分镜总时长 ' + Math.round(total) + ' 秒的 ' + Math.round((osSec / total) * 100) + '%，超过 ' + Math.round(OS_RATIO_MAX * 100) + '%（R-009：心理按《心理戏呈现手法》拍出来）');
  return notes;
}

/**
 * 第二批（总导 12-04，EP1–30 审查 P7/P8/P9/P3/P10）分镜存盘提示，只报不拦。shots 为本章未作废镜（按 idx），assets 为项目资产。
 *   P7 同一场里同一人的服装绑定换了、这两镜又没写换装 → 报；
 *   P8 同一场里绑了同一地点的两张不同场景图（状态图），这两镜又没写状态变化（覆膜、开灯、天黑…）→ 报；
 *   P9 剧本场头「道具」里的东西在 ≥2 镜画面里出现、却没有同名道具资产 → 报（立资产）；
 *   P10 入画台词估计超过 10 秒、sub_shots 却只有一段（没切反应镜或景别）→ 报；
 *   P3 心声镜 visual 和 sub_shots 里没有任何动作或运镜 → 报。
 */
export function storyboardContinuityNotes(script, shots, assets) {
  const notes = [];
  const list = (shots || []).filter((s) => s && s.status !== 'obsolete').sort((a, b) => a.idx - b.idx);
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  const nameOf = (id) => (byId.get(id) || {}).name || id;
  const txt = (s) => String(s.visual || '') + ' ' + String(typeof s.sub_shots === 'string' ? s.sub_shots : JSON.stringify(s.sub_shots || ''));
  const CHANGE = /换上|换了|换好|脱下|脱掉|穿上|披上|换装|换衣|洗完澡|更衣|受伤|挨了|被打|流血|淋湿|弄脏/;
  const STATE = /撕掉|揭开|覆膜|去膜|开灯|关灯|天黑|入夜|黄昏|天亮|收拾|上菜|撤|摆好|布置|装修|打扫|砸|翻倒/;
  const sceneKey = (s) => String(s.scene_name || '').replace(/[（(][^）)]*[）)]/g, '').trim();
  // P7 服装：本人在两镜都绑了服装（按服装资产 parent_id 认人），同一场里换了，两镜都没写换装
  const ownerOf = (cid) => { const a = byId.get(cid); return a ? (a.parent_id || a.params?.character_id || '') : ''; };
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1]; const b = list[i];
    if (!sceneKey(a) || sceneKey(a) !== sceneKey(b)) continue;
    const ca = new Map(); for (const c of a.costume_ids || []) { const o = ownerOf(c); if (o) ca.set(o, c); }
    for (const c of b.costume_ids || []) { const o = ownerOf(c); if (o && ca.has(o) && ca.get(o) !== c && !CHANGE.test(txt(a) + txt(b))) notes.push('第' + a.idx + '→' + b.idx + '镜同一场里「' + nameOf(o) + '」的服装从「' + nameOf(ca.get(o)) + '」换成「' + nameOf(c) + '」，没写换装（S-008：服装按剧情日继承）'); }
    // P8 场景状态：同一场两镜绑了同一地点（同根）的不同场景图
    const root = (id) => { const x = byId.get(id); return x ? (x.parent_id || x.id) : id; };
    const sa = new Map((a.scene_ids || []).map((id) => [root(id), id]));
    for (const id of b.scene_ids || []) { const r = root(id); if (sa.has(r) && sa.get(r) !== id && !STATE.test(txt(a) + txt(b))) notes.push('第' + a.idx + '→' + b.idx + '镜同一场换了场景图（「' + nameOf(sa.get(r)) + '」→「' + nameOf(id) + '」），没写场景状态变化（J-014：同场同一状态只绑同一张图）'); }
  }
  // P9 道具：场头「道具：」里列的东西，≥2 镜画面出现却没有同名道具资产
  const propNames = new Set((assets || []).filter((x) => x.category === 'prop').map((x) => String(x.name || '')));
  const listed = new Set();
  for (const m of String(script || '').matchAll(/道具\s*\**\s*[：:]\s*([^\n]+)/g)) for (const p of m[1].split(/[、，,；;。]/)) { const n = p.replace(/[（(][^）)]*[）)]/g, '').replace(/^.*?(手里|桌上|桌面|拿着|放着)/, '').replace(/[0-9一二两三四五六七八九十]+[只个张块台辆份杯]/g, '').trim(); if (n.length >= 2 && n.length <= 8) listed.add(n); }
  const needAsset = [...listed].filter((n) => list.filter((s) => txt(s).includes(n)).length >= 2 && ![...propNames].some((pn) => pn.includes(n) || n.includes(pn)));
  if (needAsset.length) notes.push('这些道具在 2 镜以上出现，还没有道具资产（S-010 第 2 条：出现两次就立资产，绑上再出片）：' + needAsset.slice(0, 8).join('、'));
  // P10 长台词一套机位 / P3 心声镜不动
  const MOVE = /推|拉|摇|跟拍|跟着|横移|升|降|切到|切至|反应|反打|转身|起身|走过|走到|走进|走向|走出|走来|走去|边走|站起|坐下|抬|低头|伸手|拿起|放下|掏出|攥|捏|翻|看向|扭头|回头/;
  for (const s of list) {
    const lines = parseDialogue(s.dialogue || '');
    const on = lines.filter((d) => !d.kind).reduce((x, d) => x + String(d.text || '').replace(/[\s，,。.！!？?…、]/g, '').length, 0);
    const segs = (String(typeof s.sub_shots === 'string' ? s.sub_shots : '').match(/\d+(?:\.\d+)?\s*[-~—–至到]\s*\d+(?:\.\d+)?\s*秒/g) || []).length;
    if (on / 4.5 > 10 && segs < 2) notes.push('第' + s.idx + '镜入画台词约 ' + Math.round(on / 4.5) + ' 秒，sub_shots 只有一段（S-027：超过 10 秒的台词段要切听者反应镜头或换景别）');
    if (lines.some((d) => d.kind === 'os') && !MOVE.test(txt(s))) notes.push('第' + s.idx + '镜是心声镜，画面里没有动作也没有运镜（C-001 第 9 条：心声期间人要做原著里的动作，或机位有变化）');
    // P4：没有人声、6 秒以上、画面里没有动作和运镜 → 静止空镜（删了心声却没补画面，常见于返修）
    if (!lines.length && !String(s.narration || '').trim() && (Number(s.duration) || 0) >= 6 && !MOVE.test(txt(s))) notes.push('第' + s.idx + '镜 ' + s.duration + ' 秒没有人声，画面里也没有动作或运镜（R-009 第 7 条：删心声要同时把画面改成动作或反应，不留静止空镜）');
    // Rule 20B：多人在画（排除系统/旁白/广播）却将自语/嘀咕/系统秘密写成入画开口台词 → 提示改（OS）闭口心声
    if (s.mode !== 'ui_insert') {
      const humanCount = new Set(
        (s.character_ids || [])
          .filter((id) => !/^(系统|旁白|广播|画外音)/.test(String((byId.get(id) || {}).name || '')))
      ).size;
      if (humanCount >= 2) {
        const spokenLines = lines.filter((d) => !d.kind && d.speaker && !/^(系统|旁白|广播|画外音)/.test(cleanName(d.speaker)));
        const uniqSpeakers = new Set(spokenLines.map((d) => cleanName(d.speaker)));
        for (const d of spokenLines) {
          const isReadAloud = /[（(][^）)]*(?:念|读)[^）)]*[）)]\s*[：:]/.test(d.raw);
          const isBracketSelf = SELF_TALK_RE.test(d.raw);
          const isVisSelf = !isReadAloud && uniqSpeakers.size === 1 && SELF_TALK_HINT_RE.test(txt(s));
          const isSysSecret = SYSTEM_SECRET_RE.test(String(d.text || ''));
          if (isBracketSelf || isVisSelf || isSysSecret) {
            notes.push('第' + s.idx + '镜 MULTI_PERSON_ALOUD_MONOLOGUE：多人在画（' + humanCount + ' 人）却将「' + cleanName(d.speaker) + '：' + String(d.text || '').slice(0, 20) + '」写成出声自语/当众念系统秘密，请改为 ' + cleanName(d.speaker) + '（OS）：... 闭口心声（遵循 C-001）');
          }
        }
      }
    }
  }
  // P12：有台词的配角要立人物资产（不靠群演句临时生成，否则和主角串脸）
  const charNames = (assets || []).filter((a) => a.category === 'character').map((a) => String(a.name || ''));
  const NON_ROLE = /^(系统|旁白|广播|画外音|众人|群众|同事们?|路人)/;
  const noAsset = new Set();
  for (const s of list) for (const d of parseDialogue(s.dialogue || '')) {
    const n = String(d.speaker || '').replace(/[（(][^）)]*[）)]/g, '').trim();
    if (n && !NON_ROLE.test(n) && !charNames.some((c) => c === n || c.startsWith(n + '·') || c.includes(n))) noAsset.add(n);
  }
  if (noAsset.size) notes.push('这些有台词的人还没有人物资产（J-003：有台词的配角都要立人物资产并绑上，防串脸）：' + [...noAsset].slice(0, 8).join('、'));
  // S-026 取景（总导 12-05；改编测试 4-8 七人同框，台词错给了江澈）：有入画台词的镜，画里有名人物（绑定的人物，减去只在电话、画外出声的）不超过 3 个
  for (const n of speakCrowdShots(list, byId)) notes.push('第' + n.idx + '镜有台词，画里绑了 ' + n.count + ' 个有名人物（' + n.names.slice(0, 7).join('、') + '），超过 ' + SPEAK_CROWD_MAX + ' 个：收成近景、换机位让其他人出画；多于 3 人只用于没人开口的全景');
  // 屏幕必见要拆成屏幕插入镜（adapt-rules S 必见第 5 条）：普通镜子段里写「插入手机 / 屏幕……」的模型画不出字（总导 12-12 5-24）。
  // 只报：分镜可用镜头「拆出屏幕插入镜」（split 接口 screen_insert）拆开，插入镜本机用 UI 母版合成
  if (screenInsertOn()) for (const n of mergedScreenInserts(list)) notes.push('第' + n.idx + '镜把屏幕插入写成了子段（' + n.text.slice(0, 30) + '…）：屏幕上要看清的字要拆成单独的屏幕插入镜（mode ui_insert，本机用 UI 母版合成字），不和人物戏放在同一镜' + (n.parsed ? '' : '；这一镜子分镜时间轴格式不对，要先改分镜才能自动拆'));
  // Batch 3（idx 1 实片诊断）：纯黑场/纯声音开场与实景合拼在一镜时只报 warn，提醒独立拆成单镜（S-001 第 17 条）
  for (const s of list) {
    if (s.mode === 'ui_insert') continue;
    const sub = String(typeof s.sub_shots === 'string' ? s.sub_shots : '');
    if (!/(?:黑场|纯黑画面|无画面)/.test(sub)) continue;
    const segs = sub.split(/\r?\n|[；;]\s*(?=\d+(?:\.\d+)?\s*[-~—–至到]\s*\d+(?:\.\d+)?\s*(?:s|秒))/i).map((x) => x.trim()).filter(Boolean);
    const hasBlackSeg = segs.some((g) => /(?:黑场|纯黑画面|无画面)/.test(g));
    const hasLiveSeg = segs.some((g) => !/^(?:\d+(?:\.\d+)?\s*[-~—–至到]\s*\d+(?:\.\d+)?\s*(?:s|秒)[：:]?\s*)?黑场[。，,｜|]/.test(g) && /(?:黑场切入|切入|中景|中近景|近景|全景|特写|工位|办公室|大厅|房间|走廊|街道|车内|店内)/.test(g) && !/无画面/.test(g));
    if (hasBlackSeg && hasLiveSeg) {
      notes.push('BLACK_MERGED_WITH_LIVE：第' + s.idx + '镜把纯黑场与实景画面合拼在同一镜（S-001 第 17 条：纯黑场/纯声音开场须独立拆成单镜，避免视频模型带实景参考忽略黑场，并让首个实景镜可直接绑定场景底图）');
    }
  }
  return notes;
}

export const SPEAK_CROWD_MAX = 3;
/** S-026 取景：有入画台词、画里有名人物超过 3 个的镜。画里 = character_ids 减去只以电话、画外、心声出声的人。 */
export function speakCrowdShots(shots, byId) {
  const out = [];
  for (const s of (shots || [])) {
    if (!s || s.status === 'obsolete' || s.mode === 'ui_insert') continue;
    const lines = parseDialogue(s.dialogue || '');
    if (!lines.some((d) => !d.kind && d.speaker && !/^(系统|旁白|广播)/.test(d.speaker))) continue;
    const offOnly = new Set(lines.filter((d) => d.kind && d.kind !== 'os').map((d) => d.speaker));
    let ids = s.character_ids; if (typeof ids === 'string') { try { ids = JSON.parse(ids || '[]'); } catch { ids = []; } }
    const names = (ids || []).map((id) => (byId && byId.get(id) && byId.get(id).name) || id).filter((nm) => !offOnly.has(nm));
    if (names.length > SPEAK_CROWD_MAX) out.push({ idx: s.idx, count: names.length, names });
  }
  return out;
}

/**
 * 分镜 visual 里的工位编号对站位表（总导 12-04：第1章镜5 visual 写「男同事…WS-R3-W2」，站位表男同事是 R3-E2，出片照了 visual，
 * 男同事坐到了女同事的位置）。站位表是人物位置的唯一来源：visual 里「人名…工位号」和站位表本镜这个人的工位号不一样，就报出来，
 * 给出按站位表改的写法。只报不拦。blockingDoc 是 blocking/<章>.json。
 */
export function storyboardSeatNotes(blockingDoc, shots) {
  const notes = [];
  if (!blockingDoc || !Array.isArray(blockingDoc.scenes)) return notes;
  const SEAT = /(?:WS-)?(R\d+-[EW]\d+)/g;
  const seatOf = (s) => { const m = /(?:WS-)?(R\d+-[EW]\d+)/.exec(String(s || '')); return m ? m[1] : ''; };
  for (const s of (shots || []).filter((x) => x && x.status !== 'obsolete').sort((a, b) => a.idx - b.idx)) {
    const idx = Number(s.idx);
    const here = [];
    for (const sc of blockingDoc.scenes) {
      if (!Array.isArray(sc.shots) || idx < sc.shots[0] || idx > sc.shots[1]) continue;
      for (const p of sc.people || []) if (!p.shots || (idx >= p.shots[0] && idx <= p.shots[1])) { const seat = seatOf(p.note) || seatOf(p.seat); if (seat && p.role) here.push({ role: p.role, seat }); }
    }
    if (!here.length) continue;
    const v = String(s.visual || '');
    const bad = [];
    for (const m of v.matchAll(SEAT)) {
      const before = v.slice(Math.max(0, m.index - 30), m.index);
      // 工位号前面最近出现的那个站位表里的人
      let who = null; let at = -1;
      for (const h of here) { const i = before.lastIndexOf(h.role); if (i > at) { at = i; who = h; } }
      if (who && who.seat !== m[1] && !bad.some((b) => b.role === who.role)) bad.push({ role: who.role, wrote: m[1], want: who.seat });
    }
    if (bad.length) notes.push('镜' + s.idx + ' visual 的工位和站位表不一致：' + bad.map((b) => b.role + ' 写成 ' + b.wrote + '，站位表是 ' + b.want).join('；') + '（以站位表为准，改 visual 的工位号和左右）');
  }
  return notes;
}

// 屏幕字没有 UI 母版（总导 12-04：测试项目第2章镜23 写「插入手机短信（手机界面母版）」和【必见：到账 七十七万九千】，
// 项目里没有这张母版、本镜只绑了手机本体，出片模型自己画短信，字是乱码）。
// 「手机短信」对「江澈的手机·屏幕·银行到账短信·正视UI母版」：名字的二字组一半以上出现在资产名里就算同一张（站位 12-04 入库的母版名字更长）
function nameLike(want, have) { const w = String(want || '').replace(/[页图屏]$/, ''); const h = String(have || ''); if (!w || !h) return false; if (h.includes(w)) return true; const bg = []; for (let i = 0; i < w.length - 1; i++) bg.push(w.slice(i, i + 2)); return bg.length > 0 && bg.filter((b) => h.includes(b)).length / bg.length >= 0.5; }
const UI_ASSET_RE = /UI\s*母版|界面|光幕|屏幕/;
const SCREEN_RE = /手机|屏|短信|App|APP|app|界面|光幕|余额|转账|到账|弹窗|消息/;
// Batch 2 防误建手机 UI 母版：纯实物/动作【必见】与仅握持/揣兜手机动作不触发 UI 母版缺口
const SCREEN_DISPLAY_RE = /屏幕|显示|界面|光幕|短信|来电|App|APP|app|余额|转账|到账|付款|支付|扣款|收款|弹窗|聊天框|消息气泡|相册|锁屏|列表|订单|外卖|网页|浏览器|母版|(?:看|盯|划开|点开|刷|翻)(?:着|了)?手机/;
const NON_UI_MUST_RE = /^(?:[^屏幕界面短信余额转账到账付款支付来电]*?(?:掌心|手掌|手里|手腕|后槽牙|血痰|伤口|伤疤|淤青|红肿|指甲印|发来的视频|举杯碰|三副碗筷|攥着手机的手|手指压|眼神|表情|背影|脸颊|嘴角|衣领|脚印|车轮|瓷砖|小坑|裂纹|纸杯|玫瑰|金砖|金条|钥匙|方向盘|方案红批注)[^屏幕界面短信余额转账到账付款支付来电]*)$/;
const stripPhoneHoldAction = (s) => String(s || '').replace(/(?:拿起|掏出|拿出|摸出|收起|放回|放下|揣进|装进|塞进|扣下|扣在|握着|攥着|拿着|举起|递给|递过|拍在|晃了晃|按灭|锁上)[^，。；\n]{0,8}手机/g, '');
/**
 * 镜头写了「…母版」，或【必见】落在屏幕/手机/光幕上，却没绑名字像 UI 母版的资产 → 返回缺口。
 * 每条：{ idx, shot_id, wants:[{ name, text, existing? }] }；name 取「插入<X>（…母版）」里的 X，取不到用「第N镜屏幕」；
 * existing 是项目里已有、名字对得上但没绑的母版资产名（这种只要改绑，不进缺图单）。
 */
export function uiMasterGaps(shots, assets) {
  const out = [];
  const list = (assets || []).filter(Boolean);
  const byId = new Map(list.map((a) => [a.id, a]));
  const uiAssets = list.filter((a) => UI_ASSET_RE.test(String(a.name || '')));
  for (const s of (shots || []).filter((x) => x && x.status !== 'obsolete')) {
    const t = String(s.visual || '') + '\n' + (typeof s.sub_shots === 'string' ? s.sub_shots : JSON.stringify(s.sub_shots || ''));
    const must = [...t.matchAll(/【\s*必见\s*[：:]\s*([^】]+)】/g)].map((m) => m[1].trim());
    const screenMust = must.filter((m) => !NON_UI_MUST_RE.test(m));
    const tNoHold = stripPhoneHoldAction(t);
    const wantsMaster = /母版/.test(t) || (screenMust.length > 0 && (screenMust.some((m) => SCREEN_DISPLAY_RE.test(m)) || SCREEN_DISPLAY_RE.test(tNoHold)));
    if (!wantsMaster) continue;
    const bound = ['character_ids', 'costume_ids', 'prop_ids', 'scene_ids'].flatMap((k) => (Array.isArray(s[k]) ? s[k] : (() => { try { return JSON.parse(s[k] || '[]'); } catch { return []; } })())).map((id) => byId.get(id)).filter(Boolean);
    const boundUi = bound.filter((a) => UI_ASSET_RE.test(String(a.name || '')));
    // 绑了母版：数字、金额以本镜为准（12-11 第10章镜3 复用了第3章「付款成功 398.00」去演扣款五十五万）。对得上就不报；对不上按缺图报。
    // 屏幕插入镜由出片时自动合成兜底，这里只管 H3 镜（母版当参考图）。
    let mismatch = null;
    if (boundUi.length) {
      if (s.mode === 'ui_insert') continue;
      const bad = boundUi.map((a) => ({ a, f: uiMasterFit(s, a, { mustText: must.join(' ') }) })).filter((x) => !x.f.ok);
      if (bad.length < boundUi.length) continue;
      mismatch = { name: bad[0].a.name, why: bad[0].f.why.join('；') };
    }
    // 已有母版按名字认同一张之前，先比数字：本镜要的数字和母版名、说明里的显示值不一致就不算同一张
    const sameNums = (want, a) => { const n = numbersOf(want); return !n.size || masterNumbersWithin(n, a); };
    const sentenceAt = (i) => t.slice(i, (t.indexOf('。', i) + 1 || t.length + 1) - 1);
    const wants = [];
    for (const m of t.matchAll(/插入([^（(：:，,。；;\n【]{2,20}?)[（(][^）)]*母版[^）)]*[）)]\s*[：:]?\s*((?:【[^】]*】\s*)*)/g)) {
      const name = m[1].trim(); if (wants.some((w) => w.name === name)) continue;
      const text = m[2].replace(/【\s*必见[^】]*】/g, '').trim();
      const ex = uiAssets.find((a) => nameLike(name, a.name) && sameNums(sentenceAt(m.index), a) && (!mismatch || a.name !== mismatch.name));
      wants.push({ name, text, sentence: sentenceAt(m.index), ...(ex ? { existing: ex.name } : {}) });
    }
    // 「插入手机付款成功页：398.00，屏幕数字按UI母版」这种写法
    if (!wants.length) for (const m of t.matchAll(/插入([^（(：:，,。；;\n【]{2,20}?)[：:]([^。\n]*)/g)) {
      const name = m[1].trim(); if (wants.some((w) => w.name === name) || !(/母版/.test(m[2]) || SCREEN_RE.test(name))) continue;
      const text = m[2].replace(/[，,]?[^，,]*母版[^，,]*/g, '').trim();
      const ex = uiAssets.find((a) => nameLike(name, a.name) && sameNums(sentenceAt(m.index), a) && (!mismatch || a.name !== mismatch.name));
      wants.push({ name, text, sentence: sentenceAt(m.index), ...(ex ? { existing: ex.name } : {}) });
    }
    // 绑错数字的：新母版沿用原母版的内容名，带上本镜的数字
    if (!wants.length) wants.push(mismatch ? { name: nameContentOf(mismatch.name) || '第' + s.idx + '镜屏幕', text: must.join('；') || t.split(/[。\n]/).find((c) => numbersOf(c).size) || '' } : { name: '第' + s.idx + '镜屏幕', text: must.join('；') });
    if (mismatch) for (const w of wants) w.mismatch = mismatch;
    // 缺图单里的资产名按「谁的手机·屏幕·内容·正视UI母版」起（站位 12-05：「第29镜屏幕·UI 母版」看不出内容、还会重名）
    const owner = (bound.find((a) => a.category === 'character' && !/^系统/.test(String(a.name || ''))) || {}).name || (mismatch ? ((/^(.+?)的(?:手机|电脑|平板)/.exec(mismatch.name) || [])[1] || '') : '');
    for (const w of wants) if (!w.existing) w.full = uiMasterName({ owner, text: t, name: w.name, must, idx: s.idx, shown: w.sentence || [must.join(' '), w.text].join(' ') });
    out.push({ idx: s.idx, shot_id: s.id, must, wants, ...(mismatch ? { mismatch } : {}) });
  }
  return out;
}
/** UI 母版资产名：谁的手机·屏幕·内容·正视UI母版。内容取「插入X」的 X（去掉开头的设备词），没有就取【必见】第一条的前 12 个字，再没有才用镜号。
 *  带数字的母版名字里写上显示值（12-11：名字按二字组认同一张，不带金额会把 398.00 的付款页认成五十五万的扣款页）。 */
export function uiMasterName({ owner = '', text = '', name = '', must = [], idx = 0, shown = '' } = {}) {
  const device = /电脑|显示器|笔记本/.test(text) && !/手机/.test(text) ? '电脑' : /平板/.test(text) ? '平板' : '手机';
  let content = /^第\d+镜屏幕$/.test(name) ? '' : String(name || '').replace(/^(手机|电脑|平板)(屏幕|界面)?/, '').trim();
  if (!content && must.length) content = String(must[0]).replace(/[\s，,。：:；;！!？?「」“”"'（）()]/g, '').slice(0, 12);
  if (!content) content = '第' + idx + '镜内容';
  // 显示值：同一个数只取一种写法，大的（金额）在前，最多两个
  const byVal = new Map();
  for (const tok of numberTokensOf(shown || must.join(' '))) { const v = [...numbersOf(tok)][0]; if (v && !byVal.has(v)) byVal.set(v, tok); }
  const nums = [...byVal.entries()].sort((a, b) => Number(b[0]) - Number(a[0])).map((e) => e[1]).filter((x) => !content.includes(x)).slice(0, 2);
  if (nums.length) content += '·' + nums.join('/');
  return (owner ? owner + '的' : '') + device + '·屏幕·' + content + '·正视UI母版';
}
/** uiMasterGaps → 存盘提示文字 */
export function uiMasterNotes(gaps) {
  return (gaps || []).map((g) => '镜' + g.idx + (g.mismatch ? ' 绑的 UI 母版「' + g.mismatch.name + '」和本镜对不上（' + g.mismatch.why + '），不复用：' : ' 写了屏幕/母版内容却没绑 UI 母版：') + g.wants.map((w) => w.existing ? '「' + w.name + '」已有「' + w.existing + '」，绑上' : '缺「' + (w.full || w.name + '·UI 母版') + '」，已进缺图单').join('；') + '（不绑母版，出片模型会自己画字，读不出来）');
}

// ---- 编剧规则书（script-rules）格式的存盘检查（总导 12-06）：只报不拦，一句话说清问题和改法 ----
const W_SCENE_RE = /^\s*【\s*第\s*\d+\s*场[^】]*】\s*$/;
const W_LINE_OK = [
  /^\s*【\s*第\s*\d+\s*场/, /^\s*(在场|服装|道具|情绪)\s*[：:]/, /^\s*【\s*表演说明\s*[：:]/, /^\s*【\s*表现\s*[：:]/, /^\s*[\[［]\s*画面\s*[：:]/, /^\s*【\s*必见\s*[：:]/, /^\s*【\s*打脸\s*】\s*$/, /^\s*【\s*衔接\s*[→>\-]/,
  /^\s*[^\s：:【】\[\]［］]{1,12}(?:[（(][^）)]{0,8}[）)])?\s*[：:]\s*\S/,
];
const W_CAMERA_RE = /特写|近景|远景|中景|全景|仰拍|俯拍|推近|拉远|推镜|拉镜|摇镜|跟拍|运镜|景别|机位|镜头|座位号|第\s*[一二三四五六七八九十\d]+\s*排/;
// 「X：」里 X 是这些词＝说明或标签行，不是台词
const W_LABEL_RE = /节拍|说明|转换|站位|光线|锁定|镜头|表演|备注|注意|理由|景别|机位|时段|地点|场景|道具|要点|目的|自检/;
const W_HEAD_ITEMS = ['在场', '服装', '道具', '情绪'];
const W_NARRATION_MAX = 2;
const W_NARR_LINE = /^\s*(?:[^：:\s]{0,12}[（(]\s*旁白\s*[）)]|旁白\s*[（(]?[^：:]{0,8}[）)]?)\s*[：:]/;

/** 剧本里旁白出现的处数：连着的旁白行（中间只有空行）算一处。 */
export function narrationSpots(script) {
  let n = 0; let inRun = false;
  for (const l of String(script || '').split(/\r?\n/)) {
    if (!l.trim()) continue;
    if (W_NARR_LINE.test(l)) { if (!inRun) n++; inRun = true; } else inRun = false;
  }
  return n;
}

/** 原著本章出现（名字或别名）、剧本里一次都没出现的角色和地点。people/places: [{ name, aliases }]。 */
export function missingNames(script, novel, people = [], places = []) {
  const s = String(script || ''); const nv = String(novel || '');
  if (!nv.trim()) return [];
  const out = []; const seen = new Set();
  for (const e of [...(people || []), ...(places || [])]) {
    const names = [e && e.name, ...((e && e.aliases) || [])].map((x) => String(x || '').trim()).filter((x) => x.length >= 2);
    if (!names.length || seen.has(names[0])) continue;
    seen.add(names[0]);
    if (names.some((x) => nv.includes(x)) && !names.some((x) => s.includes(x))) out.push(names[0]);
  }
  return out;
}
const W_OS_MAX = 6;

/** @returns {{ code:string, detail:string }[]} */
/** 【必见】屏幕字和前后画面行的屏幕状态矛盾（暗屏、锁屏）或落在回忆里没写成回忆插入镜。 */
export function mustScreenConflicts(script) {
  // 12-12 第22章样稿：「屏幕暗着，她盯着黑屏」后面紧跟【必见：「江澈 来电」】——画面说暗屏，必见又要屏幕字，模型出一块带字的暗屏或乱画。
  // 必见前后的画面行写了暗屏、锁屏、屏幕朝下，又没写亮起、来电，就是矛盾；前后是回忆、想起，屏幕字要写成回忆插入镜。
  const MUST_LINE = /[\[［【]\s*必见\s*[：:]/;
  const ls0 = String(script || '').split(/\r?\n/);
  const conflicts = [];
  ls0.forEach((l, i) => {
    if (!MUST_LINE.test(l)) return;
    const near = [ls0[i - 1] || '', ls0[i - 2] || '', ls0[i + 1] || '', ls0[i + 2] || ''].filter((x) => PICTURE_RE.test(x)).join(' ');   // 只看画面行（「某某（回忆，画外）」这类台词行不算屏幕状态）
    const dark = /暗着|暗屏|黑屏|熄屏|锁屏|屏幕(?:没亮|不亮|朝下|扣着|背对)/.test(near) && !/亮起|亮了|点亮|弹出|跳出|来电显示|屏幕上(?:是|显示|写着)/.test(near);
    const memory = /回忆|想起|当年|那时候/.test(near) && !/回忆插入|插入：/.test(l + near);
    if (dark || memory) conflicts.push('「' + l.replace(/^.*?必见\s*[：:]\s*/, '').replace(/[\]］】]\s*$/, '').slice(0, 16) + '」' + (dark ? '前后写了暗屏/锁屏' : '在回忆里'));
  });
  return conflicts.length ? [{ code: 'MUST_SCREEN_CONFLICT', detail: '【必见】屏幕字和同一处画面的屏幕状态对不上：' + conflicts.slice(0, 3).join('；') + '。暗屏、锁屏就不要必见字；要让观众看到屏幕内容，画面行先写屏幕亮起显示什么；回忆里的屏幕内容单独写一行回忆插入镜（[画面：回忆插入：…]），不和现在的暗屏混在同一处（W-002 第 8 条）' }] : [];
}

export function checkScriptW(script, { locations = null, novel = '', people = [], places = [], prevScripts = [] } = {}) {
  const out = [];
  const text = String(script || '');
  const lines = text.split(/\r?\n/);
  const scenes = []; let cur = null;
  for (const l of lines) {
    if (/^\s*【\s*第\s*\d+\s*场/.test(l)) { cur = { head: l.trim(), lines: [] }; scenes.push(cur); continue; }
    if (cur) cur.lines.push(l);
  }
  if (!scenes.length) out.push({ code: 'NO_SCENE', detail: '没有场头，每场用【第N场｜时段｜地点】开头' });
  const extra = []; const cam = [];
  for (const l of lines) {
    const t = l.trim(); if (!t || /^```/.test(t)) continue;
    const sp = (t.match(/^([^：:]{1,14})[：:]/) || [])[1] || '';
    if (!W_LINE_OK.some((re) => re.test(t)) || (!/^【/.test(t) && !W_HEAD_ITEMS.includes(sp.trim()) && W_LABEL_RE.test(sp))) extra.push(t.slice(0, 24));
    else if (W_CAMERA_RE.test(t) && !/^\s*【\s*(第|表现)/.test(t)) cam.push(t.slice(0, 24));
  }
  { const picN = lines.filter((l) => PICTURE_RE.test(l)).length; const dc = parseDialogue(text).filter((d) => d.speaker && !/^[\[［【]/.test(d.speaker) && !W_HEAD_ITEMS.includes(d.speaker)).reduce((x, d) => x + String(d.text || "").replace(/[\s，。！？、…—「」“”《》：；,.!?]/g, "").length, 0); const est = Math.round(picN * 2 + dc / 4);
    if (est > EPISODE_EST_MAX_SEC) out.push({ code: 'EPISODE_LONG', detail: '估时约 ' + est + ' 秒（画面行 ' + picN + ' 条×2 秒＋台词 ' + dc + ' 字÷4），超过 3 分钟（W-002 第 6 条，这是下限、实拍更长）：先砍过程戏，重拍不砍' }); }
  if (extra.length) out.push({ code: 'EXTRA_LINES', detail: extra.length + ' 行是说明或标签，删掉：「' + extra.slice(0, 3).join('」「') + '」' });
  if (cam.length) out.push({ code: 'CAMERA_WORDS', detail: cam.length + ' 行写了镜头语言或座位，改成看得见的动作和反应：「' + cam.slice(0, 3).join('」「') + '」' });
  let osTotal = 0;
  scenes.forEach((s, i) => {
    const head = s.head.slice(0, 30);
    if (/⇄|↔/.test(s.head) || (s.head.split(/[｜|]/)[2] || '').split(/[、\/／]/).filter((x) => x.trim()).length > 1) out.push({ code: 'TWO_PLACES', detail: head + '：一场写了两个地点，拆成两场' });
    const has = (re) => s.lines.some((l) => re.test(l));
    const lack = W_HEAD_ITEMS.filter((k) => !has(new RegExp('^\\s*' + k + '\\s*[：:]')));
    if (lack.length) out.push({ code: 'HEAD_LACK', detail: head + '：缺「' + lack.join('」「') + '」行' });
    if (!has(/^\s*[\[［]\s*画面\s*[：:]/)) out.push({ code: 'NO_PICTURE_LINE', detail: head + '：没有 [画面：] 行' });
    for (const l of s.lines) {
      const d = parseDialogue(l)[0];
      if (!d || d.kind !== 'os') continue;
      osTotal++;
      const t = String(d.text || '').replace(/[\s，,。.！!？?…、；;：:「」“”"'—\-]/g, '');
      if (t.length > 15) out.push({ code: 'OS_LONG', detail: head + '：心声 ' + t.length + ' 字，压到 15 字以内或改成说出口' });
    }
    const last = i === scenes.length - 1;
    const tail = s.lines.join('\n');
    if (last && !/【\s*衔接\s*[→>\-]+\s*下一(集|章)/.test(tail)) out.push({ code: 'NO_TRANSITION', detail: head + '：末场结尾写【衔接→下一集】' });
    if (!last && !/【\s*衔接\s*[→>\-]+/.test(tail)) out.push({ code: 'NO_TRANSITION', detail: head + '：结尾写【衔接→第N场】' });
    if (locations && (locations.rows || []).length) {
      const place = (s.head.replace(/[【】]/g, '').split(/[｜|]/)[2] || '').trim();
      if (place && !locationForName(locations, place)) out.push({ code: 'LOCATION_UNKNOWN', detail: head + '：地点「' + place.slice(0, 20) + '」不在地点表里，用表里的名字' });
    }
  });
  if (osTotal > W_OS_MAX) out.push({ code: 'OS_TOTAL', detail: '心声 ' + osTotal + ' 句，最多 ' + W_OS_MAX + ' 句：改成说出口、动作或反应' });
  const wSpeakers = [...speakersOf(text)];
  for (const s of scenes) out.push(...detectMultiPersonSelfTalk(s.lines, wSpeakers, s.head.slice(0, 30)));
  // 旁白：本章加前 9 章合计超过 2 处就提示（一处 = 连着的旁白行）
  const here = narrationSpots(text);
  const before = (prevScripts || []).slice(-9).reduce((n, t) => n + narrationSpots(t), 0);
  if (here && here + before > W_NARRATION_MAX) out.push({ code: 'NARRATION_TOTAL', detail: '旁白本章 ' + here + ' 处、前 9 章 ' + before + ' 处，10 集内最多 ' + W_NARRATION_MAX + ' 处：改成画面或台词交代' });
  // 完整性：原著本章出现、剧本里一次都没出现的有名角色和地点
  const gone = missingNames(text, novel, people, places);
  if (gone.length) out.push({ code: 'NAMES_GONE', detail: '这些角色或地点在剧本里消失了：' + gone.join('、') });
  out.push(...mustScreenConflicts(script));
  const missNums = novelNumbersMissing(text, novel);
  if (missNums.length) out.push({ code: 'NOVEL_NUM_MISSING', detail: '原著关键数值在剧本里未找到落点（只提醒，核对是否遗漏金额/时间/关键数量）：' + missNums.slice(0, 6).map((x) => '「' + x + '」').join('') });
  const slang = pinyinSlangInScript(text);
  if (slang.length) out.push({ code: 'SCRIPT_PINYIN_SLANG', detail: '台词里混入异常拼音/谐音缩写（写成片实念汉字，不夹缩写）：' + slang.slice(0, 5).map((x) => '「' + x + '」').join('') });
  return out;
}
