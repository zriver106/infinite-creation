// 续轮12快（2026-11-24，总导 00:15/00:17）：剧本/分镜阶段的硬检。
// 起因：EP6 重拆核查（job a80f63fa）——分镜 Agent 没读 sd-storyboard-engine / adapt-rules、在 set_storyboard 里顺手写了
// video_prompt（收尾因「提示词已齐」跳过提示词撰写，ranges_ack/save_ack 机制没跑）、27 镜 costume_ids 全空、
// 台词「小舅子」写成「小舒子」、剧本里没有的心声也进了分镜、Agent 自己编参考编号、顺手改了本章配乐。
// 本文件只放纯函数和会话状态，tools.js 在对应工具里调用。
import { parseDialogue } from '../core/offscreen-lines.js';
import { inCostumeBase } from './binding-check.js';
import { locationForName } from '../core/locations.js';

// 剧本、分镜两个写入工具要求本任务里先真读过的规则书（skill(name) 成功返回过）。
export const STAGE_REQUIRED_SKILLS = {
  set_chapter_script: ['adapt-rules', 'sd-storyboard-engine'],
  set_storyboard: ['adapt-rules', 'sd-storyboard-engine'],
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
  const missing = need.filter((n) => !served.has(n));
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
export function noteScriptSaved(ctx) { if (ctx) ctx.lastScriptSavedAt = Date.now(); }
export const SCRIPT_SAMPLE_REF = '剧本样稿.md';
// adapt R-008：叙述转换方法，本任务读过一次就行（样稿是每章开写前都要再读）
export const SCRIPT_METHOD_REF = '叙述转换方法.md';

export function scriptReadMissing(ctx, switches, adaptIndex, { sampleRef = '', onceRefs = [] } = {}) {
  const served = (ctx && ctx.skillsServed) || new Map();
  const out = STAGE_REQUIRED_SKILLS.set_chapter_script.filter((n) => !served.has(n)).map((n) => 'skill(name="' + n + '")');
  // adapt R-004 第 0 条：动笔前先读剧本样稿；本任务已经存过一章剧本、要写下一章时，再读一遍（每章开写都对一次样稿）
  for (const r of onceRefs || []) {
    if (!((ctx && ctx.skillRefsServed) || new Map()).get('adapt-rules:' + r)) out.push('skill_reference(name="adapt-rules", ref="' + r + '")');
  }
  if (sampleRef) {
    const at = ((ctx && ctx.skillRefsServed) || new Map()).get('adapt-rules:' + sampleRef) || 0;
    const last = (ctx && ctx.lastScriptSavedAt) || 0;
    if (!at) out.push('skill_reference(name="adapt-rules", ref="' + sampleRef + '")（剧本样稿）');
    else if (last && at < last) out.push('skill_reference(name="adapt-rules", ref="' + sampleRef + '")（上一章剧本已存，开写这一章前再读一遍样稿）');
  }
  const anyOn = Object.values(switches || {}).some(Boolean);
  const h2 = anyOn && adaptIndex ? (adaptIndex.sections || []).find((s) => s.id === 'H2') : null;
  if (h2 && !((ctx && ctx.skillSectionsServed) || new Set()).has('adapt-rules:H2')) out.push('skill_lines(name="adapt-rules", from=' + h2.start + ', to=' + h2.end + ')（H2 表现手段：本项目开了表现开关）');
  return out;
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
 * 剧本存盘检查（只报不拦；口径照 adapt R-002–R-008，总导 11-28 剧本精简）：旁白每场>1句或>20字 / 心声第三人称 / 某场连续 3 句以上心声 / 某场没有 [画面：] 行 /
 * 原著引号台词漏了 / 剧本比原著短 / 没有本章节拍表 / 场头锁定（第 1 场写全四项；其余场认「同第N场；变化：…」，地点和引用那场不同要写全）/
 * 衔接缺或写成多行 / 章末没写【转换说明】（软提示）。不再要求叙述转换表。
 * @returns {{ code:string, detail:string }[]}
 */
export function checkScriptDraft(script, novel, { narrationMaxChars = 20, locations = null } = {}) {
  const out = [];
  // 【表演说明：…】行给制作看、成片不出现：不当画面行、台词、心声计数（adapt R-008）
  script = String(script || '').split(/\r?\n/).filter((l) => !PERF_NOTE_RE.test(l)).join('\n');
  const lines = String(script || '').split(/\r?\n/);
  // 按场切
  const scenes = []; let cur = { head: '（开场前）', lines: [] };
  for (const l of lines) { if (SCENE_RE.test(l)) { if (cur.lines.length || scenes.length) scenes.push(cur); cur = { head: l.trim().slice(0, 30), lines: [] }; } else cur.lines.push(l); }
  scenes.push(cur);
  const realScenes = scenes.filter((s) => s.lines.some((l) => l.trim()));
  let osTotal = 0;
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
    if (SCENE_RE.test(s.head) && osN > 1) out.push({ code: 'OS_PER_SCENE', detail: s.head + '：心声 ' + osN + ' 句，每场最多 1 句（R-009）：只留原著里像台词的关键内心独白，其余改成表情、推近、插入、反应镜头' });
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
  const nsNoNum = ns.replace(NUM_RE, '');
  const present = (q) => { const x = q.replace(NUM_RE, ''); if (x.length < 6) return nsNoNum.includes(x); let hit = 0; let n = 0; for (let i = 0; i + 6 <= x.length; i += 3) { n++; if (nsNoNum.includes(x.slice(i, i + 6))) hit++; } return hit / n >= 0.7; };
  const novelStr = String(novel || '');
  for (const m of novelStr.matchAll(QUOTE_RE)) {
    if (INNER_QUOTE_BEFORE.test(novelStr.slice(Math.max(0, m.index - 12), m.index))) continue;   // 心里的引号话不要求照搬
    const q = normQ(m[1]); if (q.length >= 4 && !present(q)) missing.push(m[1].slice(0, 30));
  }
  if (missing.length) out.push({ code: 'NOVEL_LINE_MISSING', detail: '原著引号台词 ' + missing.length + ' 句在剧本里找不到原句（漏了的补上；改写过的核对是不是 R 段允许的改法）：' + missing.slice(0, 5).map((x) => '「' + x + '」').join('') + (missing.length > 5 ? '…' : '') });
  // 剧本比原著短
  const sc = String(script || '').replace(/\s+/g, '').length; const nc = String(novel || '').replace(/\s+/g, '').length;
  if (nc && sc < nc) out.push({ code: 'SCRIPT_SHORTER', detail: '剧本 ' + sc + ' 字，比原著 ' + nc + ' 字短：原著的画面和心理不要压缩掉，写进 [画面：] 和镜头（表情、推近、插入、反应镜头），不写成心声' });
  const osScenes = realScenes.filter((s) => SCENE_RE.test(s.head)).length;
  if (osTotal && osScenes && osTotal > osScenes) out.push({ code: 'OS_TOTAL', detail: '全章心声 ' + osTotal + ' 句，多于场数 ' + osScenes + '（R-009：心声默认不写，每场最多 1 句）' });
  // R-005（12-04 EP1–30 审查 P1）：节拍表每拍要有「原著画面要素」一栏（第 5 栏）
  {
    const s0 = String(script || ''); const bi = s0.indexOf('节拍表'); const si = s0.search(/【第\s*\d+\s*场/);
    const beat = bi >= 0 ? s0.slice(bi, si > bi ? si : undefined) : '';
    const rows = beat.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^\|\s*\d+\s*\|/.test(l) || /^拍\s*\d+\s*｜/.test(l));
    const short = rows.filter((l) => (l.startsWith('|') ? l.replace(/^\||\|$/g, '').split('|').filter((c) => c.trim()).length : l.split('｜').filter((c) => c.trim()).length) < 5);
    if (rows.length && short.length) out.push({ code: 'BEAT_NO_VISUALS', detail: '节拍表 ' + short.length + ' 拍没写「原著画面要素」（R-005：每拍写原著里看得见的动作或细节 1–3 个，画面行逐个拍出来）' });
  }
  if (narrTotal && realScenes.length && narrTotal > realScenes.length) out.push({ code: 'NARRATION_TOTAL', detail: '全章旁白 ' + narrTotal + ' 句，多于场数 ' + realScenes.length });
  return out;
}

/**
 * 分镜存盘提示（只报不拦；总导 12-04，EP1–30 审查）：
 *   S-025：剧本里每条 [必见：…] 在本章分镜 visual / sub_shots 里要找得到（字二元组覆盖 ≥0.6）；
 *   R-009 第 6 条：整章心声时长（心声字数 ÷ 4.5 字/秒）不超过分镜总时长的 10%。
 * @returns {string[]}
 */
export function storyboardScriptNotes(script, shots) {
  const notes = [];
  const norm = (s) => String(s || '').replace(/[\s　，,。.！!？?…、；;：:「」『』“”"'‘’—\-·]/g, '');
  const bigr = (s) => { const m = new Map(); for (let i = 0; i + 1 < s.length; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const cover = (a, b) => { if (!b) return 0; if (b.length < 2) return a.includes(b) ? 1 : 0; const A = bigr(a); const B = bigr(b); let h = 0; let n = 0; for (const [g, c] of B) { n += c; h += Math.min(c, A.get(g) || 0); } return n ? h / n : 0; };
  const list = (shots || []).filter((s) => s && s.status !== 'obsolete');
  const text = norm(list.map((s) => String(s.visual || '') + String(typeof s.sub_shots === 'string' ? s.sub_shots : JSON.stringify(s.sub_shots || ''))).join(''));
  const must = [...String(script || '').matchAll(/[\[［【]\s*必见\s*[：:]\s*([^\]］】\n]+)[\]］】]/g)].map((m) => m[1].trim()).filter(Boolean);
  const miss = must.filter((x) => cover(text, norm(x)) < 0.6);
  if (miss.length) notes.push('剧本标了【必见】但分镜里找不到（S-025：给一镜插入特写或 UI 母版，visual 写出原文）：' + miss.map((x) => '「' + x.slice(0, 20) + '」').join(''));
  const total = list.reduce((a, s) => a + (Number(s.duration) || 0), 0);
  const osChars = list.reduce((a, s) => a + parseDialogue(s.dialogue || '').filter((d) => d.kind === 'os').reduce((x, d) => x + norm(d.text).length, 0), 0);
  const osSec = osChars / 4.5;
  if (total > 0 && osSec / total > 0.1) notes.push('整章心声约 ' + Math.round(osSec) + ' 秒，占分镜总时长 ' + Math.round(total) + ' 秒的 ' + Math.round((osSec / total) * 100) + '%，超过 10%（R-009 第 6 条：心理先用原著动作、反应镜头讲）');
  return notes;
}
