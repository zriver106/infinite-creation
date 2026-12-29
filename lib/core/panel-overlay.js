// 光幕后期合成（Andy 12-13「系统界面一个字没有 看着很奇怪」「类似的镜头都要不得」；总导定以对照片 R14 为准）：
// 视频模型不画光幕，提示词只让人物看向画面上半部留空的一侧；导出时本机把带字的光幕叠在那里，跟人物同框，浮现、轻微浮动、淡出。
// 字取本镜光幕那几刻里的【…】（必见原文），没有就取系统台词；一个字都没有就不叠（不出空面板）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { runFfmpeg, probeVideoInfo } from './ffmpeg.js';
import { momentsOfShot } from './shot-split.js';
import { ROOT } from './config.js';
import { includesNumberAware } from './number-reading.js';
import { isExpectedBlackShot } from './clip-quality.js';

export const PANEL_RE = /光幕|面板|系统界面/;
const BRACKET_RE = /【(?!必见|表现)([^】]{1,120})】/g;
const MUST_RE = /【必见[：:]\s*([^】]{1,200})】/g;
const MAX_LINES = 5;
const MAX_BUTTONS = 3;
// 可点的选项（Andy 12-17「改，做成两个按钮」：第2集「立刻交易」单独跳成一块牌子，「取消交易」没了）：短、以选择词开头；「确认收款成功」这类是结果，不是按钮
const OPTION_RE = /^(?:取消|确定|确认|同意|拒绝|接受|放弃|领取|返回|继续|立刻|立即|马上|是|否)[一-龥]{0,4}$/;
export const isPanelOption = (t) => OPTION_RE.test(String(t || '')) && !/(?:成功|失败|完成|到账|生效|中)$/.test(t);
// 系统口播应答句不是 UI 面板文字（独立终审 12-19 第1集 s24：把「主人我在，系统面板已打开！」画进光幕框）
const SYSTEM_CHATTER_RE = /(?:主人|宿主|我在|为您效劳|为您服务|请问|您好|你好|面板已打开|系统已激活|面板已关闭|已为您|别客气|不用谢)/;
export const isSystemChatter = (t) => SYSTEM_CHATTER_RE.test(String(t || '').trim());
const VANISH_RE = /光幕[^。；，、\n]{0,4}(?:消失|散去|淡出|收起|关闭|关掉)/;

const systemLines = (dialogue) => String(dialogue || '').split(/\r?\n/).map((l) => l.match(/^\s*[【\[]?系统(?:音|声|提示音?|女声|男声)?[】\]]?\s*[:：]\s*(.+)$/)).filter(Boolean).map((m) => m[1].trim());
const chunks = (t) => String(t || '').split(/[，。！？；,!?;…]+/).map((x) => x.trim()).filter(Boolean);
const clean = (t) => String(t || '').replace(/[「」『』【】"]/g, '').trim();

/** 画面文字里写明的光幕字：【…】（必见原文里的也算，拆开）；最多 3 行 */
export function ownPanelLines(text) { return ownPanelTexts(text).filter((t) => !isPanelOption(t)).slice(0, MAX_LINES); }
/** 画面文字里写明的可点选项（按钮）：【取消交易】【立刻交易】这类短选项，或写成「“X”按钮」的；不占光幕正文的 3 行 */
export function ownPanelButtons(text) {
  const out = ownPanelTexts(text).filter(isPanelOption);
  for (const m of String(text || '').matchAll(/[“「【"]([一-龥]{1,6})[”」】"]\s*(?:按钮|按键|选项)/g)) out.push(m[1]);
  return [...new Set(out)].slice(0, MAX_BUTTONS);
}
function ownPanelTexts(text) {
  const out = [];
  for (const m of String(text || '').matchAll(MUST_RE)) for (const g of m[1].matchAll(/【([^】]+)】|([^【】]+)/g)) out.push(clean(g[1] || g[2]));
  for (const m of String(text || '').matchAll(BRACKET_RE)) out.push(clean(m[1]));
  return [...new Set(out.filter(Boolean))];
}
/** 系统台词拆成光幕字（过滤纯口播应答句，不把系统对话画进 UI 面板框） */
export const systemPanelLines = (dialogue) => systemLines(dialogue)
  .flatMap(chunks)
  .map((t) => clean(t).replace(/^(?:叮|滴)[—\-～~]+/, '').trim())
  .filter((t) => t && !isSystemChatter(t))
  .slice(0, MAX_LINES);
/** 本镜有人照着光幕念（「江澈（念）：当前可交易物品：黄金、祛病丸」）：念的就是光幕上的字，一句一行 */
export const readPanelLines = (dialogue) => String(dialogue || '').split(/\r?\n/).map((l) => l.match(/^\s*[^（(：:\s]{1,12}[（(]念[）)]\s*[:：]\s*(.+)$/)).filter(Boolean).map((m) => clean(m[1])).filter(Boolean).slice(0, MAX_LINES);
/** 光幕上的字，只取本镜自己的：写明的【…】，再照着念的，再系统台词；都没有就不叠（总导 12-14：不沿用前面镜的字——
 *  8-12～15 沿用 8-11「检测到可交易物品」、23-25 念「累计十次」却显示奖励页；空光幕 Andy 也不要，连框都不叠）。carry 参数保留不用。 */
export function panelLinesOf(text, dialogue, carry = []) {   // eslint-disable-line no-unused-vars
  const own = ownPanelLines(text);
  if (own.length) return own;
  const read = readPanelLines(dialogue);
  if (read.length) return read;
  return systemPanelLines(dialogue);
}
/** 画面要叠光幕却没有自己的字（没有【…】、没有念的、没有系统台词）：画面预检判不过，先重写画面补【】（总导 12-14） */
export function panelTextMissing(shot) {
  if (!shot || shot.mode === 'ui_insert' || /^\s*插入[：:]/.test(String(shot.visual || ''))) return false;
  const text = String(shot.visual || '') + '\n' + (typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots || ''));
  if (!PANEL_RE.test(text)) return false;
  // 只写光幕消失、关掉的不算要叠
  if (!PANEL_RE.test(text.replace(/[^。；，\n]*(?:光幕[^。；，\n]{0,6}(?:消失|散去|淡出|收起|关闭|关掉|没了|不在)|刚才光幕|光幕所在)[^。；，\n]*/g, ''))) return false;
  // 取字和叠光幕一样：有时刻表只看写到光幕的那几刻＋画面（12-14 8-15：【必见：瓷砖小坑】在别的时刻，不算光幕字）
  const ms = momentsOfShot(shot);
  const src = ms ? ms.filter((m) => PANEL_RE.test(m.text)).map((m) => m.text).join('\n') + '\n' + String(shot.visual || '') : text;
  return panelLinesOf(src, shot.dialogue).length === 0 && ownPanelButtons(src).length === 0;
}
/** 插入镜（含已撤掉的）上的光幕字：【…】，没有就取「插入：」后第一句 */
export function insertPanelLines(shot) {
  const v = String((shot && shot.visual) || '');
  if (!PANEL_RE.test(v) && !/交易系统|【/.test(v)) return [];
  const own = ownPanelLines(v);
  if (own.length) return own;
  const m = v.match(/插入[：:]\s*([^。]{1,120})/);
  return m ? [clean(m[1])] : [];
}

/** 光幕在画面上半部哪一侧：提示词写了 screen-left / screen-right 留空就照它；从人物身后拍的放正中 */
export function panelSideOf(prompt) {
  const p = String(prompt || '');
  const m = p.match(OPEN_SPACE_RE);
  return m && /left/i.test(m[1]) ? 'left' : 'right';
}

// 只给按新规则写的提示词叠：提示词里写了上半画面留空（旧片里模型自己画了光幕，再叠就成两块，旧片不叠）
export const OPEN_SPACE_RE = /upper part of the frame at screen-(left|right) stays open background/i;
/** 本镜要叠的光幕：{ windows:[{start,end}], lines, side } 或 null。插入镜、没写光幕、没字的都不叠 */
export function panelSpecOf(shot, dur, { carry = [], groups = [] } = {}) {
  if (!shot || shot.mode === 'ui_insert') return null;
  if (!OPEN_SPACE_RE.test(String(shot.video_prompt || ''))) return null;
  const total = Number(dur || shot.duration || 0);
  const ms = momentsOfShot(shot);
  let windows = [];
  const taps = [];
  if (ms) {
    let t = 0;
    for (const m of ms) { const a = t; t += m.seconds; if (PANEL_RE.test(m.text) && !VANISH_RE.test(m.text)) { windows.push({ start: a, end: t, text: m.text }); taps.push({ text: m.text, end: t }); } }
  } else if (PANEL_RE.test(String(shot.visual || '') + String(shot.sub_shots || ''))) {
    const tAll = String(shot.visual || '') + '\n' + String(shot.sub_shots || '');
    windows = [{ start: 0, end: total, text: tAll }]; taps.push({ text: tAll, end: total });
  }
  if (!windows.length) return null;
  // 相邻时刻连成一段（保留各段自身文本；多段断开时若仅部分窗口自带【…】/按钮，禁止把后面窗口的【…】倒灌到前面无字窗口，如 EP24 #27）
  let merged = [];
  for (const w of windows) {
    const l = merged[merged.length - 1];
    if (l && w.start - l.end < 0.05) { l.end = w.end; l.text += '\n' + w.text; }
    else merged.push({ start: w.start, end: w.end, text: w.text });
  }
  if (merged.length >= 2) {
    const withOwn = merged.filter((w) => ownPanelLines(w.text).length > 0 || ownPanelButtons(w.text).length > 0);
    if (withOwn.length && withOwn.length < merged.length) merged = withOwn;
  }
  const text = merged.map((w) => w.text).join('\n');
  if (total > 0) for (const w of merged) w.end = Math.min(w.end, total);
  const own = ownPanelLines(text + '\n' + String(shot.visual || ''));
  const rawLines = own.length ? own : panelLinesOf(text + '\n' + String(shot.visual || ''), shot.dialogue, carry);
  const lines = preferStructuredPanelLines(rawLines, groups);
  const buttons = buttonsFor(lines, ownPanelButtons(text + '\n' + String(shot.visual || '')), groups);
  if (!lines.length && !buttons.length) return null;
  const press = pressOf(taps, buttons, merged, total);
  return { windows: merged.filter((w) => w.end - w.start >= 0.5).map(({ start, end }) => ({ start, end })), lines, side: panelSideOf(shot.video_prompt), ...(buttons.length ? { buttons } : {}), ...(press ? { press } : {}) };
}

/** 剧本【必见：【…】【…】】以及平级【必见：…】条目，按条分组：{ lines, buttons, raw }。用来补齐漏写按钮及保留阿拉伯数字原文 */
export function panelGroupsOfScript(script) {
  const out = [];
  for (const l of String(script || '').split(/\r?\n/)) {
    const m = l.match(/[【\[［]\s*必见\s*[：:]\s*(.+?)\s*[】\]］]\s*$/);
    if (!m) continue;
    const body = m[1].trim();
    const inner = [...body.matchAll(/【([^【】]{1,120})】/g)].map((x) => clean(x[1])).filter(Boolean);
    const all = inner.length ? inner : (body ? [clean(body)] : []);
    if (all.length) out.push({ lines: all.filter((t) => !isPanelOption(t)), buttons: all.filter(isPanelOption), raw: body });
  }
  return out;
}
const norm = (t) => String(t || '').replace(/[\s，。！？、；：:,.!?;/]/g, '');
const hasArabicDigit = (t) => /\d/.test(String(t || ''));
const hasCnDigit = (t) => /[零〇一二两三四五六七八九十百千万亿]{2,}/.test(String(t || ''));
const NEG_WORD_RE = /(?:暂未|尚未|未曾|没有|未|没|无|不|非)/;
const stripTrailPunct = (s) => String(s || '').replace(/[。；;]+$/, '').trim();

function matchStructuredLine(srcLine, candLines) {
  const a = norm(srcLine);
  if (!a) return null;
  const aNeg = NEG_WORD_RE.test(a);
  const aArabic = hasArabicDigit(a);
  const aCn = hasCnDigit(a);
  for (const raw of candLines) {
    const b = norm(raw);
    if (!b) continue;
    const minLen = Math.min(a.length, b.length);
    const maxLen = Math.max(a.length, b.length);
    if (!maxLen || minLen / maxLen < 0.65) continue;
    if (!(includesNumberAware(a, b) || includesNumberAware(b, a))) continue;
    // 极性一致性：较长方含否定词（尤其是命中子串紧前方）而较短方不含否定词，或双极性不一致，禁止匹配
    const bNeg = NEG_WORD_RE.test(b);
    if (aNeg !== bNeg) continue;
    const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
    const hitIdx = longer.indexOf(shorter);
    if (hitIdx > 0 && NEG_WORD_RE.test(longer.slice(Math.max(0, hitIdx - 4), hitIdx)) && !NEG_WORD_RE.test(shorter)) continue;
    // 确有格式升级价值：仅做中文大写数字→阿拉伯数字/规范原文的逐行升级，不跨场景拽入无关行
    const bArabic = hasArabicDigit(b);
    const bCn = hasCnDigit(b);
    if ((bArabic && !aArabic) || (aCn && !bCn)) {
      return stripTrailPunct(raw);
    }
  }
  return null;
}

/**
 * 若光幕字退回取自系统口播或人物念词（常把数字写成中文大写，如「二十二小时十八分钟」），
 * 逐行核对剧本结构化【必见】单行条目：双向数值等价、长度比 ≥0.65、极性一致且确有数字格式升级价值时才替换该行，
 * 严禁把 1 行短文本替换成整组其它场景的多行卡片。
 */
export function preferStructuredPanelLines(lines, groups = []) {
  const ls = (lines || []).filter(Boolean);
  if (!ls.length || !(groups || []).length) return ls;
  const allCandLines = [];
  for (const g of groups) {
    for (const gl of (g && g.lines) || []) {
      const t = stripTrailPunct(gl);
      if (t) allCandLines.push(t);
    }
  }
  if (!allCandLines.length) return ls;
  // 若被标点拆成多段的口播合起来正好对应某条单行【必见】（如「交易冷却时间，二十二小时十八分钟」→「交易冷却时间：22小时18分钟」），只升级成该单行
  if (ls.length > 1) {
    const whole = matchStructuredLine(ls.join(''), allCandLines);
    if (whole) return [whole];
  }
  return ls.map((l) => matchStructuredLine(l, allCandLines) || l).slice(0, MAX_LINES);
}
/**
 * 这块光幕上的按钮：本镜写明的，加上剧本同一块光幕（字对得上最多的那条必见）里的，按剧本顺序排。
 * 字对得上的几条必见一样多、按钮又不同：分不清是哪一块，只用本镜写明的，不猜。
 */
export function buttonsFor(lines, own, groups = []) {
  const ls = new Set((lines || []).map(norm).filter(Boolean));
  const scored = (groups || []).filter((g) => own.every((b) => g.buttons.includes(b)))
    .map((g) => ({ g, n: g.lines.filter((t) => ls.has(norm(t))).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
  const top = scored.filter((x) => x.n === (scored[0] || {}).n);
  const same = top.length && top.every((x) => x.g.buttons.join() === top[0].g.buttons.join());
  return (same ? [...new Set([...top[0].g.buttons, ...own])] : [...own]).slice(0, MAX_BUTTONS);
}
/** 人物点了哪个按钮、什么时候亮：点按的那一刻结尾亮一下；点完光幕就没了的，多留 0.4 秒让人看见 */
function pressOf(taps, buttons, windows, total) {
  const hit = (t, b) => {
    const w = windows.find((x) => t.end > x.start && t.end <= x.end + 0.01);
    if (!w) return null;
    const at = Math.max(w.start, t.end - 0.5);
    if (Math.abs(w.end - t.end) < 0.01) w.end = total > 0 ? Math.min(total, t.end + 0.4) : t.end + 0.4;
    return { label: b, start: at, end: Math.min(w.end, t.end + 0.4) };
  };
  for (const t of taps) for (const b of buttons) {
    const q = '[“「【"]?' + b;
    if (!new RegExp('(?<![没不别未])(?:戳|点|按|摁|触)[^。；\\n]{0,14}' + q + '|' + q + '[^。；\\n]{0,16}(?:按下|点下|戳下|摁下)').test(t.text)) continue;
    const r = hit(t, b);
    if (r) return r;
  }
  if (buttons.length >= 2) {
    for (const t of taps) {
      if (!/(?<![没不别未])(?:按下|点下|戳下|摁下)/.test(t.text)) continue;
      if (/(?:靠右|右边|右侧)[^。；\n]{0,6}(?:按钮|按键|选项)/.test(t.text)) { const r = hit(t, buttons[buttons.length - 1]); if (r) return r; }
      if (/(?:靠左|左边|左侧)[^。；\n]{0,6}(?:按钮|按键|选项)/.test(t.text)) { const r = hit(t, buttons[0]); if (r) return r; }
    }
  }
  return null;
}

export const BLOCK_ROW_MAX = 10;   // 一行最多 10 字（12-15 总导：480p 下每行 14 字只有约 19 像素，「圆」「黄」糊成「圓」「黃」，看着像繁体）
export const BLOCK_ROWS = 3;
// 光幕样式版本：改了字号、字体、分行就改这里，旧缓存（post/panel_overlay）作废重叠
export const PANEL_STYLE = 'r1219-10字多行卡';       // 标题下面最多 3 行（四行短规则同屏一张卡片，超长自动拆块）
const SOFT_CUT = /[的了到在和与及，、：；\/]/;
/** 长句拆行：行数取最少，各行字数尽量匀；若含「/」列表项优先按项归组不劈断词，否则切点优先落在虚字、标点之后 */
export function splitRow(t, n = BLOCK_ROW_MAX) {
  const s = String(t || '');
  if (s.length <= n) return s ? [s] : [];
  if (/\s*\/\s*/.test(s)) {
    const items = s.split(/\s*\/\s*/).filter(Boolean);
    if (items.length >= 2) {
      const grouped = [];
      let cur = '';
      for (const it of items) {
        const next = cur ? cur + ' / ' + it : it;
        if (next.length <= n) { cur = next; continue; }
        if (cur) grouped.push(cur);
        if (it.length <= n) cur = it;
        else { grouped.push(...splitRow(it, n)); cur = ''; }
      }
      if (cur) grouped.push(cur);
      if (grouped.length) return grouped;
    }
  }
  const out = []; let r = s;
  while (r.length > n) {
    const k = Math.ceil(r.length / n); const even = Math.ceil(r.length / k);
    let cut = Math.min(even, n);
    for (let d = 0; d <= 3; d++) { const a = even + d; const b = even - d; if (a <= n && a < r.length && SOFT_CUT.test(r[a - 1])) { cut = a; break; } if (b >= 2 && SOFT_CUT.test(r[b - 1])) { cut = b; break; } }
    out.push(r.slice(0, cut)); r = r.slice(cut);
  }
  if (r) out.push(r);
  return out;
}
/** 光幕字分块（总导 12-13：长句在 480p 看不清就拆成几块依次浮现，不缩字号）：每块＝标题＋最多 2 行、每行最多 10 字；
 *  「标签：内容」太长时标签单占一行、内容拆成最多 2 行，三行留在同一块（这一块不带标题，免得面板过高） */
export function panelBlocks(lines) {
  const ls = (lines || []).filter(Boolean);
  if (!ls.length) return [];
  const title = ls.length > 1 && ls[0].length <= 8 ? ls[0] : '';
  const units = [];
  for (const l of title ? ls.slice(1) : ls) {
    if (l.length <= BLOCK_ROW_MAX) { units.push([l]); continue; }
    const k = l.search(/[：:]/);
    if (k > 0 && k < l.length - 1 && k + 1 <= BLOCK_ROW_MAX) {
      const rest = splitRow(l.slice(k + 1));
      if (rest.length <= BLOCK_ROWS) { units.push([l.slice(0, k + 1), ...rest]); continue; }
      units.push([l.slice(0, k + 1), ...rest.slice(0, BLOCK_ROWS)]);
      for (let i = BLOCK_ROWS; i < rest.length; i += BLOCK_ROWS) units.push(rest.slice(i, i + BLOCK_ROWS));
      continue;
    }
    const parts = splitRow(l);
    for (let i = 0; i < parts.length; i += BLOCK_ROWS) units.push(parts.slice(i, i + BLOCK_ROWS));
  }
  const blocks = [];
  let cur = [];
  for (const u of units) {
    if (u.length >= 3) { if (cur.length) blocks.push(title ? [title, ...cur] : cur); cur = []; blocks.push(u); continue; }
    if (cur.length + u.length > BLOCK_ROWS) { blocks.push(title ? [title, ...cur] : cur); cur = []; }
    cur = cur.concat(u);
  }
  if (cur.length) blocks.push(title ? [title, ...cur] : cur);
  return blocks;
}

/** 整章：按镜号走，带着最近一次光幕上的字往后传；返回 Map(shot_id → spec)。chapterShots 含已撤的插入镜 */
export function panelSpecsOfChapter(chapterShots, durOf = (s) => s.duration, { script = '' } = {}) {
  const groups = panelGroupsOfScript(script);
  const out = new Map();
  let carry = [];
  for (const s of [...(chapterShots || [])].sort((a, b) => Number(a.idx) - Number(b.idx))) {
    if (s.mode === 'ui_insert' || /^\s*插入[：:]/.test(String(s.visual || ''))) { const l = insertPanelLines(s); if (l.length) carry = l; continue; }
    if (s.status === 'obsolete') continue;
    const spec = panelSpecOf(s, durOf(s), { carry, groups });
    if (spec) { out.set(s.id, spec); carry = spec.lines; }
    else { const own = systemPanelLines(s.dialogue); if (own.length && PANEL_RE.test(String(s.visual || '') + String(s.sub_shots || ''))) carry = own; }
  }
  // 跨镜同内容光幕去重与无缝接续（EP04 #10/#11、EP12 #20/#21、EP24 #27/#28）：
  // 1) 上一镜末尾无系统口播却提前挂了同一块光幕、紧接下一镜 0s 由系统口播该光幕（gap <= 0.5s）：移除上一镜末尾重复窗口；
  // 2) 相邻镜同侧无缝延续同一块光幕（gap <= 0.1s、非双口播）：接缝处去淡出/淡入，避免一灭一亮闪烁。
  const ordered = [...(chapterShots || [])].sort((a, b) => Number(a.idx) - Number(b.idx));
  let prev = null;
  for (const cur of ordered) {
    if (!cur || cur.status === 'obsolete') continue;
    if (cur.mode === 'ui_insert' || /^\s*插入[：:]/.test(String(cur.visual || ''))) { prev = null; continue; }
    if (prev) {
      const spPrev = out.get(prev.id);
      const spCur = out.get(cur.id);
      if (spPrev && spCur && spPrev.windows.length && spCur.windows.length) {
        const prevKey = (spPrev.lines || []).map(norm).join('|');
        const curKey = (spCur.lines || []).map(norm).join('|');
        if (prevKey && prevKey === curKey) {
          const prevDur = Number(durOf(prev) || prev.duration || 0);
          const pLast = spPrev.windows[spPrev.windows.length - 1];
          const cFirst = spCur.windows[0];
          const gap = Math.max(0, prevDur - pLast.end) + Math.max(0, cFirst.start);
          const prevHasSys = systemPanelLines(prev.dialogue).length > 0;
          const curHasSys = systemPanelLines(cur.dialogue).length > 0;
          if (gap <= 0.5 && !prevHasSys && curHasSys) {
            spPrev.windows.pop();
            if (!spPrev.windows.length) out.delete(prev.id);
            else if (spPrev.press && !spPrev.windows.some((w) => spPrev.press.start >= w.start - 0.01 && spPrev.press.start < w.end)) delete spPrev.press;
          } else if (gap <= 0.1 && spPrev.side === spCur.side && !(prevHasSys && curHasSys)) {
            spPrev.cutOutEnd = true;
            spCur.cutInStart = true;
          }
        }
      }
    }
    prev = cur;
  }
  return out;
}

/** 每块光幕的显示时段；有人点按钮时，那一块在按下的时段换成按钮亮起的图（输入排在最后，b = nBlocks） */
export function panelSlots(spec, nBlocks = 1) {
  const slots = [];
  for (const win of spec.windows) { const d = (win.end - win.start) / nBlocks; for (let b = 0; b < nBlocks; b++) slots.push({ b, start: win.start + b * d, end: win.start + (b + 1) * d }); }
  const pr = spec.press;
  const i = pr ? slots.findIndex((x) => pr.start >= x.start - 0.01 && pr.start < x.end) : -1;
  if (i >= 0) {
    const s0 = slots[i]; const end = Math.min(pr.end, s0.end); const out = [];
    if (pr.start - s0.start > 0.05) out.push({ b: s0.b, start: s0.start, end: pr.start, cutOut: true });
    out.push({ b: nBlocks, of: s0.b, start: pr.start, end, ...(out.length ? { cutIn: true } : {}), ...(s0.end - end > 0.05 ? { cutOut: true } : {}) });
    if (s0.end - end > 0.05) out.push({ b: s0.b, start: end, end: s0.end, cutIn: true });
    slots.splice(i, 1, ...out);
  }
  if (slots.length) {
    if (spec.cutInStart) slots[0].cutIn = true;
    if (spec.cutOutEnd) slots[slots.length - 1].cutOut = true;
  }
  return slots;
}

/** ffmpeg 滤镜：光幕缩到画宽 32%，往人物那侧微微转（透视），半透明；每段光幕时间按块数等分，每块浮现 0.35 s、淡出 0.3 s，上下浮动 4 像素。第 k 块是输入 k+1 */
export function panelFilter(spec, w, h, nBlocks = 1) {
  const pw = Math.round(w * (spec.side === 'center' ? 0.44 : 0.4) / 2) * 2;
  const x = spec.side === 'left' ? Math.round(w * 0.05) : spec.side === 'center' ? Math.round((w - pw) / 2) : Math.round(w * 0.55);
  const y = Math.round(h * 0.06);
  const tilt = spec.side === 'left' ? 'x0=0:y0=H*0.07:x1=W:y1=0:x2=0:y2=H*0.93:x3=W:y3=H' : spec.side === 'right' ? 'x0=0:y0=0:x1=W:y1=H*0.07:x2=0:y2=H:x3=W:y3=H*0.93' : 'x0=0:y0=0:x1=W:y1=0:x2=0:y2=H:x3=W:y3=H';
  const slots = panelSlots(spec, nBlocks);
  const nIn = slots.reduce((m, x2) => Math.max(m, x2.b + 1), nBlocks);
  const parts = [];
  for (let b = 0; b < nIn; b++) {
    const mine = slots.filter((x2) => x2.b === b);
    parts.push('[' + (b + 1) + ']scale=' + pw + ':-1,format=rgba,perspective=' + tilt + ':sense=destination,colorchannelmixer=aa=0.93,split=' + mine.length + mine.map((_, i2) => '[s' + b + '_' + i2 + ']').join(''));
  }
  let last = '0:v'; let n = 0;
  const byB = {};
  slots.forEach((sl, k) => {
    byB[sl.b] = (byB[sl.b] || 0);
    const lab = 's' + sl.b + '_' + byB[sl.b]; byB[sl.b] += 1;
    const st = sl.start.toFixed(2); const out = Math.max(sl.start + 0.4, sl.end - 0.3).toFixed(2);
    // 按钮亮起前后是同一块光幕换一张图：接缝处不淡入淡出
    const fades = [sl.cutIn ? '' : 'fade=in:st=' + st + ':d=0.35:alpha=1', sl.cutOut ? '' : 'fade=out:st=' + out + ':d=0.3:alpha=1'].filter(Boolean).join(',') || 'null';
    parts.push('[' + lab + ']' + fades + '[p' + k + ']');
    const o = k === slots.length - 1 ? 'v' : 'o' + k;
    parts.push('[' + last + '][p' + k + "]overlay=x=" + x + ":y='" + y + "+4*sin(2*PI*t/3)':enable='between(t," + st + ',' + sl.end.toFixed(2) + ")'[" + o + ']');
    last = o; n += 1;
  });
  return parts.join(';');
}

/**
 * 给一条分镜视频叠光幕；没有要叠的返回原路径。产物按（视频、规格）缓存在 workDir。
 * compose(lines, out) 画光幕 PNG（默认本机 compose_ui.py panel_float）。
 */
export async function overlayPanel({ input, shot, workDir, dur, spec: given, compose, run = (a) => runFfmpeg(a, { timeoutMs: 5 * 60 * 1000 }), probe = probeVideoInfo }) {
  const spec = given !== undefined ? given : panelSpecOf(shot, dur);
  if (!spec || !spec.windows.length) return { path: input, spec: null };
  const st = fs.statSync(input);
  const key = crypto.createHash('md5').update(input + st.size + st.mtimeMs + JSON.stringify(spec) + PANEL_STYLE).digest('hex').slice(0, 12);
  fs.mkdirSync(workDir, { recursive: true });
  const out = path.join(workDir, 'panel_' + key + '.mp4');
  if (fs.existsSync(out) && fs.statSync(out).size > 0) return { path: out, spec };
  // 按钮跟着每一块光幕一起出现、一起消失，不单独成块；按下的那一块多画一张按钮亮起的
  const btn = (lit) => (spec.buttons || []).map((b) => (b === lit ? '@btn*:' : '@btn:') + b);
  const base = panelBlocks(spec.lines); if (!base.length) base.push([]);
  const blocks = base.map((l) => [...l, ...btn('')]);
  const lit = panelSlots(spec, base.length).find((x) => x.of !== undefined);
  if (lit) blocks.push([...base[lit.of], ...btn(spec.press.label)]);
  const pngs = [];
  for (let k = 0; k < blocks.length; k++) { const f = path.join(workDir, 'panel_' + key + '_' + k + '.png'); await (compose || composePanel)(blocks[k], f); pngs.push(f); }
  const info = await probe(input);
  const w = info.width || 1280; const h = info.height || 720;
  const args = ['-y', '-i', input, ...pngs.flatMap((f) => ['-loop', '1', '-i', f]), '-filter_complex', panelFilter(spec, w, h, base.length), '-map', '[v]', '-map', '0:a?', '-shortest', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'copy', out];
  await run(args);
  return { path: out, spec };
}

// 异步跑：导出时逐块合成光幕，同步调用会卡住 4610 的事件循环（12-13 导出期间 wait-status 超时）
export async function composePanel(lines, out, { python = process.env.IC_RIG_PYTHON || 'python', script = path.join(ROOT, 'tools', 'ui_master', 'compose_ui.py') } = {}) {
  await new Promise((resolve, reject) => execFile(python, ['-X', 'utf8', script, 'panel_float', out, ...lines], { timeout: 60000, windowsHide: true }, (e) => (e ? reject(e) : resolve())));
}

// ── 轻量侧边信息气泡（Batch 2：手机/电子秤/单据等非系统【必见】侧边叠字，不遮人脸、明显区别于系统光幕） ──
export const BUBBLE_STYLE = 'b1227-轻侧边信息卡';
const SYSTEM_ITEM_RE = /(?:交易系统|交易冷却|可交易物品|交易所需|方圆十米|交易规则|交易完成|交易成功|绑定成功|系统激活|系统提示|新手礼包|宿主)/;
const PHYSICAL_MUST_RE = /(?:后槽牙|掌心|手掌|指甲印|血痰|伤口|伤疤|淤青|红肿|发来的视频|举杯碰|三副碗筷|手里拿着|攥着手机的手|手指压|眼神|表情|背影|脸颊|嘴角|衣领|脚印|车轮|瓷砖|小坑|裂纹)/;
const BUBBLE_CARRIER_RE = /(?:手机|屏幕|电子秤|秤盘|数字屏|来电|短信|余额|转账|到账|付款|支付|扣款|收款|相册|外卖|锁屏|调解记录|单据|收据|小票|发票|价目|招牌|订单|后期合成|聊天记录)/;
// 看手机/看图承接动作（未重复写「手机」二字但明确在看屏幕/图片内容，防早先仅划开页面镜抢走气泡）
const BUBBLE_VIEW_CARRIER_RE = /(?:盯着那张图|盯着图|看那张图|看着图|看图|看着屏|看屏幕|刷页面|刷着页面|盯着页|划着屏|点下单|点付款|下单页面)/;
const BUBBLE_LOOK_ACTION_RE = /(?:盯|看|念|瞥|扫|滑|划|点|按|举|拿|递|亮|掏|摸|低头)/;
const SCREEN_DARK_RE = /(?:屏幕(?:是)?(?:暗|黑)(?:着|的)?|黑屏|熄屏|暗屏|屏(?:幕)?(?:没|未)亮|关着屏|屏幕关着|屏幕未亮|未亮屏|屏幕关闭)/;
const SCREEN_LIT_RE = /(?:亮起|屏幕(?:一)?亮|屏亮|点亮|弹出|跳出|显示出?|浮现|屏幕上(?:显示|写着|跳出))/;
const NON_SCREEN_BUBBLE_ITEM_RE = /(?:电子秤|\d\s*(?:g|克|kg)$|调解记录|小票|收据|发票|纸单|价目|招牌)/i;

/** 判断该镜手机/屏幕是否处于熄灭/暗屏状态（除非同镜后半段明确写亮起/点亮/弹出，防止像 EP22 #15 摸出暗屏手机提前抢走下镜来电气泡） */
export function isScreenDarkOnly(text) {
  const t = String(text || '');
  const idx = t.search(SCREEN_DARK_RE);
  if (idx < 0) return false;
  return !SCREEN_LIT_RE.test(t.slice(idx));
}
const BUBBLE_READABLE_HINT_RE = /(?:\d{1,2}:\d{2}|[¥￥$]\s*\d|\d+(?:,\d{3})*(?:\.\d+)?\s*(?:元|块|g|克|kg|万|%|％|\/位)|来电$|已删除|付款成功|支付成功|转账|到账|余额|调解记录|扣款|收款|银行卡|尾号|\b\d{4,}\b)/;

/** 判断一条【必见】文本是否属于可侧边气泡展示的手机/道具屏幕文字（排除系统光幕与纯实物/动作画面描述） */
export function isReadableBubbleText(text) {
  const t = clean(text).replace(/[。；;]+$/, '').trim();
  if (!t || t.length > 90) return false;
  if (isPanelOption(t) || SYSTEM_ITEM_RE.test(t) || PHYSICAL_MUST_RE.test(t)) return false;
  // 纯时间转场字卡（「一小时后」「次日」）不当侧边气泡
  if (/^(?:[零〇一二两三四五六七八九十百半\d]+\s*(?:多|来)?个?(?:分钟|小时|天|日|月|年)(?:后|之后|以后)|次日|第二天|当晚|深夜)$/.test(t)) return false;
  return BUBBLE_READABLE_HINT_RE.test(t);
}

/** 将一条气泡必见整理成 1–3 行紧凑卡片文字（去全角空格，银行长短信提炼关键句） */
export function formatBubbleLines(text) {
  let t = clean(text).replace(/\u3000+/g, '  ').replace(/[。；;]+$/, '').trim();
  if (!t) return [];
  // 银行长转账短信：拆成「银行到账 / 来源 / 金额」紧凑显示
  const bank = t.match(/尾号(\d{4})[^。]*?(?:转账金额|金额)[：:]\s*([0-9,.]+)/);
  if (bank) {
    const out = ['银行卡尾号' + bank[1] + ' 到账'];
    const fromM = t.match(/来自([^，。的\s]{2,12})/);
    if (fromM) out.push(fromM[1].trim());
    out.push('¥' + bank[2]);
    return out;
  }
  // 含双空格或「：」分段：拆成 2 行以内便于大字号可读
  if (/\s{2,}/.test(t)) return t.split(/\s{2,}/).map((x) => x.trim()).filter(Boolean).slice(0, 3);
  if (/^[^\s：:]{2,8}[：:]\s*.{6,}/.test(t)) {
    const k = t.search(/[：:]/);
    return [t.slice(0, k + 1).trim(), t.slice(k + 1).trim()].filter(Boolean).slice(0, 3);
  }
  // 「肥肠盖浇饭 ¥8」「付款成功 ¥398.00」「宝宝 来电」保留或拆两行
  const sp = t.split(/\s+/).filter(Boolean);
  if (sp.length === 2 && t.length >= 7) return sp;
  return [t];
}

const stripSubAxis = (s) => String(s || '').replace(/\d+(?:\.\d+)?\s*[-~—–至到]\s*\d+(?:\.\d+)?\s*(?:s|秒)/gi, ' ');
const bigrSet = (s) => { const k = norm(s); const g = new Set(); for (let i = 0; i + 1 < k.length; i++) g.add(k.slice(i, i + 2)); return g; };
const bigrOverlap = (a, b) => { const A = bigrSet(a); const B = bigrSet(b); if (!A.size || !B.size) return 0; let h = 0; for (const x of B) if (A.has(x)) h++; return h / B.size; };

function shotMatchesBubbleItem(shot, item) {
  const vis = String((shot && shot.visual) || '');
  const sub = stripSubAxis(typeof (shot && shot.sub_shots) === 'string' ? shot.sub_shots : JSON.stringify((shot && shot.sub_shots) || ''));
  const dlg = String((shot && shot.dialogue) || '');
  const body = vis + '\n' + sub;
  const all = body + '\n' + dlg;
  const hasExplicitCarrier = BUBBLE_CARRIER_RE.test(body);
  const hasViewCarrier = BUBBLE_VIEW_CARRIER_RE.test(body);
  const hasCarrier = hasExplicitCarrier || hasViewCarrier;
  // 排除纯系统光幕镜头（无手机/秤/纸面显式载体时）
  if (PANEL_RE.test(body) && !/(?:手机|电子秤|秤|来电|短信|转账|付款|支付|相册|外卖|锁屏|调解|单据)/.test(body)) return 0;
  const plain = clean(item);
  // 排除屏幕熄灭/暗屏镜（如 EP22 #15「摸出手机，屏幕暗着」绝不提前抢走下镜亮屏来电/消息气泡）
  if (!NON_SCREEN_BUBBLE_ITEM_RE.test(plain) && isScreenDarkOnly(body)) return 0;
  // 1) 精确命中【必见】或「字由后期合成」直接最高分（需有载体）
  if (hasCarrier && norm(vis + sub).includes(norm(plain))) return 100;
  // 2) 时间点（如 11:00、14:52）：需明确载体 + 真实时间/锁屏/看表语义（禁用裸「表」字误撞「表现/表情」），并过滤回忆/闪回段与仅见背面的手机镜
  const tm = plain.match(/^(\d{1,2}):(\d{2})$/);
  if (tm) {
    if (!hasCarrier) return 0;
    const isFlashbackShot = /(?:闪一下|闪回|回忆)/.test(body);
    const nonFlashBody = isFlashbackShot
      ? body.split(/[。\n]/).filter((seg) => !/(?:闪一下|闪回|回忆)/.test(seg)).join('。')
      : body;
    const hh = Number(tm[1]); const mm = tm[2];
    const hasExactTime = all.includes(plain)
      || all.includes(hh + '点' + mm)
      || includesNumberAware(all, hh + '点' + Number(mm))
      || (mm === '00' && includesNumberAware(all, hh + '点'))
      || (mm === '30' && (includesNumberAware(all, hh + '点半') || includesNumberAware(all, hh + '点三十')));
    if (isFlashbackShot && !hasExactTime && !BUBBLE_CARRIER_RE.test(nonFlashBody)) return 0;
    const evalBody = isFlashbackShot && !hasExactTime ? nonFlashBody : body;
    const hasExplicitLockOrTime = /(?:锁屏|看(?:了)?(?:一眼)?[^。；\n]{0,6}时间|时间(?:由)?(?:后期)?合成|手机时间|手表|腕表|电子表|闹表|钟表|看表|抬表|低头看表)/.test(evalBody);
    const hasGenericTime = /(?:几点|看(?:了)?一眼[^。；\n]{0,8}手机|手机[^。；\n]{0,8}看(?:了)?一眼)/.test(evalBody);
    // 仅拍到手机背面且无锁屏/时间合成说明：不算亮屏看时间
    if (!hasExactTime && !hasExplicitLockOrTime && /(?:只看得到背面|屏幕朝[^。；\n]{0,6}自己)/.test(evalBody)) return 0;
    if (!hasExactTime && !hasExplicitLockOrTime && !hasGenericTime) return 0;
    if (hasExactTime) return hasExplicitLockOrTime ? 90 : 85;
    return hasExplicitLockOrTime ? 70 : 50;
  }
  // 3) 来电（「宝宝 来电」「江澈 来电」）：必须有来电/铃声/震动/接听等真实来电信号，禁止仅凭「摸出手机」误匹配；若明确指向另一位通话方则判冲突返回 0
  const callM = plain.match(/^([^\s「」]{1,6})\s*来电$/);
  if (callM) {
    if (!hasCarrier) return 0;
    const caller = callM[1];
    const hasCallSignal = /(?:来电|铃声|手机响|电话响|响起|响了|震动|接起|接听|挂断)/.test(body);
    if (!hasCallSignal) return 0;
    const hasName = all.includes(caller);
    if (hasName) return /(?:来电|亮|响|震)/.test(body) ? 90 : 80;
    // 冲突排除：本镜未提目标来电人，却明确点出另一位来电/听筒说话方（如 EP12 #28「银行客服：」「听筒里传来银行客服的声音」）
    const otherVoiceM = body.match(/(?:听筒里传来|电话那头(?:是|传来)|电话里传来|来电(?:显示|为|是))\s*([^，。；\n的：:]{2,10})/);
    if (otherVoiceM && !otherVoiceM[1].includes(caller)) return 0;
    for (const line of dlg.split(/\r?\n/)) {
      const dm = line.match(/^\s*([^：:（(\s]{1,12})(?:[（(]([^）)]{0,12})[）)])?\s*[：:]/);
      if (!dm) continue;
      const spk = dm[1].trim();
      const tag = dm[2] || '';
      if (!spk || spk === caller || /^(?:系统|旁白)$/.test(spk)) continue;
      const isPhoneTag = /电话|听筒|语音|客服/.test(tag);
      const isOtherCallerInBody = new RegExp('(?:听筒|电话那头|电话里|传来|显示)[^。；\\n]{0,8}' + spk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(body)
        || /客服|热线|中心/.test(spk);
      const isHolder = new RegExp(spk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^。；\\n]{0,12}(?:拿起|接起|抓起|摸出|掏出|拿着|坐在|盯着|看着|闭着嘴|挑了挑眉)').test(body);
      if (isPhoneTag || isOtherCallerInBody || (!isHolder && /(?:接听|贴到[^。]{0,3}耳|听筒)/.test(body))) return 0;
    }
    // 画面明确拍到亮屏来电但标注「来电人名字不念」等未重复写来电人名时（如 EP22 #16）仍可命中
    if (/(?:来电|来电人|手机铃声|电话铃声)/.test(body) && /(?:屏|亮|手机|铃声)/.test(body)) {
      return /(?:后期合成|字不求读清)/.test(body) ? 80 : 75;
    }
    return 0;
  }
  // 4) 金额 / 读数 / 关键状态词（1-2位小数避免匹配到长数字内部，如 8 不撞 8999/三百九十八）
  let score = 0;
  const nums = [...plain.replace(/,/g, '').matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]);
  const allNoComma = all.replace(/,/g, '');
  const numMatched = nums.length ? nums.some((n) => {
    const core = n.replace(/\.00$/, '');
    if (core.length <= 2 && /^\d+$/.test(core)) {
      if (new RegExp('(?<![0-9.])' + core + '(?![0-9.])').test(allNoComma)) return true;
      return includesNumberAware(allNoComma, core + '元') || includesNumberAware(allNoComma, core + '块');
    }
    return allNoComma.includes(core) || includesNumberAware(allNoComma, core);
  }) : false;
  if (numMatched) score += 45;
  const ov = bigrOverlap(all, plain);
  score += Math.round(ov * 50);
  // 显式「后期合成」「屏幕上是」加分
  if (/后期合成|屏幕上是|字不求读清/.test(body)) score += 20;
  // 关键领域词对位
  let domainHit = false;
  if (/外卖|盖浇|肥肠/.test(plain) && /外卖|肥肠|盖浇/.test(all)) { score += 35; domainHit = true; }
  if (/付款|支付/.test(plain) && /付款记录|付款|支付|扫码/.test(body)) { score += 35; domainHit = true; }
  if (/转账|到账|银行卡/.test(plain) && /转账|到账|短信|银行/.test(all)) { score += 25; domainHit = true; }
  if (/电子秤|g$/i.test(plain) && /电子秤|秤|读数/.test(body)) { score += 30; domainHit = true; }
  if (/已删除|视频/.test(plain) && /删除|相册/.test(body)) { score += 30; domainHit = true; }
  if (/调解记录/.test(plain) && /调解|签字|记录/.test(body)) { score += 30; domainHit = true; }
  // 载体闸门：无显式载体且无看图/看屏承接动作时，仅放行「强内容双命中（数字命中 + 领域词或 bigram>=0.25）且有看/盯/念/拿等动作、非光幕镜」；纯无载体闲聊仍判 0
  if (!hasCarrier) {
    const strongDual = numMatched && (domainHit || ov >= 0.25) && !PANEL_RE.test(body) && BUBBLE_LOOK_ACTION_RE.test(body);
    if (!strongDual) return 0;
  }
  // 亮出付款记录 / 划开外卖页：即使画面没把金额原文逐字写死，动作载体明确指向该单据时也计有效命中
  const explicitShow = (/付款|支付/.test(plain) && /点开付款记录|亮过去|亮出.*付款/.test(body))
    || (/外卖|盖浇|肥肠/.test(plain) && /划开外卖|外卖页面/.test(body));
  if (explicitShow) score += 25;
  // 含具体数字但数字、领域词和显式亮屏都没对上：拦截防误挂
  if (nums.length && !numMatched && !explicitShow && ov < 0.35) return 0;
  return score >= 55 ? score : 0;
}

function bubbleWindowFor(shot, item, total) {
  const ms = momentsOfShot(shot);
  const plain = clean(item);
  if (ms && ms.length) {
    let t = 0;
    const hits = [];
    for (const m of ms) {
      const a = t; t += m.seconds;
      if (PANEL_RE.test(m.text) && !VANISH_RE.test(m.text)) continue;
      if (norm(m.text).includes(norm(plain)) || ((BUBBLE_CARRIER_RE.test(m.text) || BUBBLE_VIEW_CARRIER_RE.test(m.text)) && bigrOverlap(m.text, plain) >= 0.25)) {
        hits.push({ start: a, end: t });
      }
    }
    if (hits.length) {
      const start = hits[0].start;
      const end = Math.min(total > 0 ? total : hits[hits.length - 1].end, Math.max(hits[hits.length - 1].end, start + 1.8));
      return [{ start, end }];
    }
  }
  const end = total > 0 ? Math.min(total, Math.max(2.2, total - 0.2)) : 3;
  const start = total > 2.6 ? 0.2 : 0;
  return end - start >= 0.5 ? [{ start, end }] : [];
}

/**
 * 整章轻量侧边信息气泡规格：返回 Map(shot_id → { kind:'info_bubble', windows, lines, side, items })。
 * 规则：
 *  1) 跳过 ui_insert、obsolete 及已有独立有效 ui_insert 承接同一必见的条目；
 *  2) 优先取镜头内显式非光幕【必见】/「…（字由后期合成）」；
 *  3) 其余剧本可读屏幕/道具【必见】按最高分绑定到唯一最佳镜头，不重复刷屏。
 */
export function bubbleSpecsOfChapter(chapterShots, durOf = (s) => s.duration, { script = '', panelSpecs = null } = {}) {
  const all = [...(chapterShots || [])].sort((a, b) => Number(a.idx) - Number(b.idx));
  const live = all.filter((s) => s && s.status !== 'obsolete' && s.status !== 'deleted');
  // 已有有效 ui_insert 镜展示过的文本，不再重复叠侧边气泡
  const activeInsertText = norm(live.filter((s) => s.mode === 'ui_insert' || /^\s*插入[：:]/.test(String(s.visual || ''))).map((s) => s.visual).join(' '));
  const covered = new Set();
  const byShot = new Map();
  const addItem = (shot, item) => {
    const key = norm(item);
    if (!key || covered.has(key)) return;
    if (activeInsertText && (activeInsertText.includes(key) || bigrOverlap(activeInsertText, item) >= 0.7)) { covered.add(key); return; }
    // 已有全镜系统光幕的镜不混叠气泡，避免两侧抢画面
    if (panelSpecs && panelSpecs.has(shot.id)) return;
    covered.add(key);
    const cur = byShot.get(shot.id) || { shot, items: [] };
    cur.items.push(item);
    byShot.set(shot.id, cur);
  };

  // ① 镜头显式标注的非系统可读必见
  for (const s of live) {
    if (s.mode === 'ui_insert' || /^\s*插入[：:]/.test(String(s.visual || ''))) continue;
    const blob = String(s.visual || '') + '\n' + (typeof s.sub_shots === 'string' ? s.sub_shots : JSON.stringify(s.sub_shots || ''));
    if (!BUBBLE_CARRIER_RE.test(blob)) continue;
    for (const m of blob.matchAll(MUST_RE)) {
      const txt = clean(m[1]);
      if (isReadableBubbleText(txt)) addItem(s, txt);
    }
    for (const m of blob.matchAll(/「([^」]{2,40})」\s*[（(][^）)]*后期合成[^）)]*[）)]/g)) {
      const txt = clean(m[1]);
      if (isReadableBubbleText(txt)) addItem(s, txt);
    }
  }

  // ② 剧本里的非系统可读【必见】匹配到章内唯一最佳镜头
  const scriptItems = [];
  for (const g of panelGroupsOfScript(script)) {
    for (const ln of g.lines) if (isReadableBubbleText(ln) && !scriptItems.includes(ln)) scriptItems.push(ln);
  }
  const candShots = live.filter((s) => s.mode !== 'ui_insert' && !/^\s*插入[：:]/.test(String(s.visual || '')));
  for (const item of scriptItems) {
    const key = norm(item);
    if (covered.has(key)) continue;
    if (activeInsertText && (activeInsertText.includes(key) || bigrOverlap(activeInsertText, item) >= 0.7)) { covered.add(key); continue; }
    const callItemM = clean(item).match(/^([^\s「」]{1,6})\s*来电$/);
    const nextCallerRe = callItemM
      ? new RegExp('^\\s*' + callItemM[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:[（(][^）)]*[）)])?\\s*[：:]', 'm')
      : null;
    let best = null; let bestScore = 0;
    for (let ci = 0; ci < candShots.length; ci++) {
      const s = candShots[ci];
      if (panelSpecs && panelSpecs.has(s.id)) continue;
      let sc = shotMatchesBubbleItem(s, item);
      // 匿名亮屏来电镜：紧随其后 1–2 镜（已跳过 ui_insert）出现来电人 X 开口说话时加分，确保命中真来电镜（EP12 #35 → #37 程晓棠）
      if (nextCallerRe && sc > 0 && sc < 90) {
        for (let k = 1; k <= 2 && ci + k < candShots.length; k++) {
          if (nextCallerRe.test(String(candShots[ci + k].dialogue || ''))) { sc += 10; break; }
        }
      }
      if (sc > bestScore) { bestScore = sc; best = s; }
    }
    if (best) addItem(best, item);
  }

  const out = new Map();
  for (const [sid, { shot, items }] of byShot) {
    const total = Number(durOf(shot) || shot.duration || 0);
    const lines = items.flatMap(formatBubbleLines).slice(0, 4);
    const windows = bubbleWindowFor(shot, items[0], total);
    if (!lines.length || !windows.length) continue;
    const side = OPEN_SPACE_RE.test(String(shot.video_prompt || '')) ? panelSideOf(shot.video_prompt) : 'right';
    out.set(sid, { kind: 'info_bubble', windows, lines, side, items });
  }
  return out;
}

/** ffmpeg 滤镜：轻量侧边信息气泡（画宽 28%、贴右上或左上、无透视倾斜、淡入淡出 0.25s，避开底部字幕与人脸） */
export function bubbleFilter(spec, w, h) {
  const bw = Math.round(w * 0.28 / 2) * 2;
  const x = spec.side === 'left' ? Math.round(w * 0.04) : Math.max(0, w - bw - Math.round(w * 0.04));
  const y = Math.round(h * 0.08);
  const wins = spec.windows || [];
  const parts = [];
  parts.push('[1]scale=' + bw + ':-1,format=rgba,colorchannelmixer=aa=0.94,split=' + wins.length + wins.map((_, i) => '[b' + i + ']').join(''));
  let last = '0:v';
  wins.forEach((win, k) => {
    const st = win.start.toFixed(2);
    const out = Math.max(win.start + 0.3, win.end - 0.25).toFixed(2);
    parts.push('[b' + k + ']fade=in:st=' + st + ':d=0.25:alpha=1,fade=out:st=' + out + ':d=0.25:alpha=1[bf' + k + ']');
    const o = k === wins.length - 1 ? 'v' : 'bo' + k;
    parts.push('[' + last + '][bf' + k + "]overlay=x=" + x + ':y=' + y + ":enable='between(t," + st + ',' + win.end.toFixed(2) + ")'[" + o + ']');
    last = o;
  });
  return parts.join(';');
}

export async function composeBubble(lines, out, { python = process.env.IC_RIG_PYTHON || 'python', script = path.join(ROOT, 'tools', 'ui_master', 'compose_ui.py') } = {}) {
  await new Promise((resolve, reject) => execFile(python, ['-X', 'utf8', script, 'info_bubble', out, ...lines], { timeout: 60000, windowsHide: true }, (e) => (e ? reject(e) : resolve())));
}

export async function overlayBubble({ input, spec, workDir, compose, run = (a) => runFfmpeg(a, { timeoutMs: 5 * 60 * 1000 }), probe = probeVideoInfo }) {
  if (!spec || !spec.windows || !spec.windows.length || !spec.lines || !spec.lines.length) return { path: input, spec: null };
  const st = fs.statSync(input);
  const key = crypto.createHash('md5').update(input + st.size + st.mtimeMs + JSON.stringify(spec) + BUBBLE_STYLE).digest('hex').slice(0, 12);
  fs.mkdirSync(workDir, { recursive: true });
  const out = path.join(workDir, 'bubble_' + key + '.mp4');
  if (fs.existsSync(out) && fs.statSync(out).size > 0) return { path: out, spec };
  const png = path.join(workDir, 'bubble_' + key + '.png');
  await (compose || composeBubble)(spec.lines, png);
  const info = await probe(input);
  const w = info.width || 1280; const h = info.height || 720;
  const args = ['-y', '-i', input, '-loop', '1', '-i', png, '-filter_complex', bubbleFilter(spec, w, h), '-map', '[v]', '-map', '0:a?', '-shortest', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'copy', out];
  await run(args);
  return { path: out, spec };
}

export const BLACK_CLEAN_STYLE = 'bk1222-pure-black';

/** 纯黑屏净化守卫：把预期纯黑场（isExpectedBlackShot）的视频轨净化为纯黑 #000000，无损保留原音轨（-c:a copy），结果按内容缓存复用。 */
export async function cleanBlackScreenClip({ input, workDir, run = (a) => runFfmpeg(a, { timeoutMs: 5 * 60 * 1000 }) }) {
  const st = fs.statSync(input);
  const key = crypto.createHash('md5').update(input + st.size + st.mtimeMs + BLACK_CLEAN_STYLE).digest('hex').slice(0, 12);
  fs.mkdirSync(workDir, { recursive: true });
  const out = path.join(workDir, 'black_' + key + '.mp4');
  if (fs.existsSync(out) && fs.statSync(out).size > 0) return { path: out, cached: true };
  const args = [
    '-y', '-i', input,
    '-vf', 'drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'copy',
    out,
  ];
  try {
    await run(args);
  } catch (e) {
    try { fs.unlinkSync(out); } catch { /* ignore cleanup error */ }
    throw e;
  }
  return { path: out, cached: false };
}

/**
 * 导出时给本章各镜做纯黑屏净化，再叠光幕与轻量侧边信息气泡（三条导出路都调：export 接口、assemble_video、post_produce_chapter）。
 * 凡 isExpectedBlackShot(shot) 为真，先将视频底净化为纯黑（清除模型在黑场口播时私自烧出的居中大字），随后照常走光幕/气泡叠加。
 * shots 与 inputs 一一对应；光幕字的 carry 用本章全部分镜（含已撤的插入镜）。单镜失败用原片、报一句，不挡导出。
 * 项目 context.panel_overlay === false 时不叠光幕；context.info_bubble_overlay === false 时不叠信息气泡。
 */
export async function applyPanelOverlays({
  projectId, chapter, shots, inputs, report = () => {},
  listAll, workDir, blackWorkDir,
  overlay = overlayPanel, bubbleOverlay = overlayBubble, blackClean = cleanBlackScreenClip,
}) {
  const { Shots, Projects, Chapters } = await import('./db.js');
  const { projectDir } = await import('./config.js');
  let panelOn = true; let bubbleOn = true;
  try {
    const p = Projects.get(projectId);
    if (p && p.context && p.context.panel_overlay === false) panelOn = false;
    if (p && p.context && p.context.info_bubble_overlay === false) bubbleOn = false;
  } catch { /* 读不到项目设置就照常叠 */ }
  const hasBlack = (shots || []).some((s, i) => s && inputs && inputs[i] && isExpectedBlackShot(s));
  if (!panelOn && !bubbleOn && !hasBlack) return { inputs, overlaid: [], bubbled: [], blackCleaned: [] };
  const specs = new Map();
  const bubbleSpecs = new Map();
  if (panelOn || bubbleOn) {
    const every = (listAll || (() => Shots.list(projectId, { includeObsolete: true })))();
    const chs = chapter ? [chapter] : [...new Set((shots || []).map((s) => s && s.chapter).filter(Boolean))];
    const scriptOf = (ch) => { try { const c = Chapters.list(projectId).find((x) => x.title === ch); return (c && c.script) || ''; } catch { return ''; } };
    for (const ch of chs) {
      const chAll = every.filter((s) => s.chapter === ch);
      const sc = scriptOf(ch);
      const pMap = panelOn ? panelSpecsOfChapter(chAll, undefined, { script: sc }) : new Map();
      for (const [k, v] of pMap) specs.set(k, v);
      if (bubbleOn) {
        for (const [k, v] of bubbleSpecsOfChapter(chAll, undefined, { script: sc, panelSpecs: pMap })) bubbleSpecs.set(k, v);
      }
    }
  }
  if (!specs.size && !bubbleSpecs.size && !hasBlack) return { inputs, overlaid: [], bubbled: [], blackCleaned: [] };
  const dir = workDir || path.join(projectDir(projectId), 'post', 'panel_overlay');
  const blackDir = blackWorkDir || (workDir ? path.join(path.dirname(workDir), 'black_clean') : path.join(projectDir(projectId), 'post', 'black_clean'));
  const out = [...inputs]; const overlaid = []; const bubbled = []; const blackCleaned = [];
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if (!s || !out[i]) continue;
    if (isExpectedBlackShot(s)) {
      try {
        const r = await blackClean({ input: out[i], shot: s, workDir: blackDir });
        if (r && r.path) { out[i] = r.path; blackCleaned.push(s.idx); }
      } catch (e) { report('第' + s.idx + '镜纯黑屏净化失败，用原片：' + String((e && e.message) || e).slice(0, 120)); }
    }
    const spec = specs.get(s.id);
    if (spec) {
      try {
        const r = await overlay({ input: out[i], shot: s, spec, workDir: dir });
        if (r.spec) { out[i] = r.path; overlaid.push(s.idx); }
      } catch (e) { report('第' + s.idx + '镜光幕合成失败，用原片：' + String((e && e.message) || e).slice(0, 120)); }
      continue;
    }
    const bSpec = bubbleSpecs.get(s.id);
    if (bSpec) {
      try {
        const r = await bubbleOverlay({ input: out[i], shot: s, spec: bSpec, workDir: dir });
        if (r.spec) { out[i] = r.path; bubbled.push(s.idx); }
      } catch (e) { report('第' + s.idx + '镜信息气泡合成失败，用原片：' + String((e && e.message) || e).slice(0, 120)); }
    }
  }
  if (blackCleaned.length) report('纯黑屏净化 ' + blackCleaned.length + ' 镜：第' + blackCleaned.join('、') + '镜');
  if (overlaid.length) report('叠光幕 ' + overlaid.length + ' 镜：第' + overlaid.join('、') + '镜');
  if (bubbled.length) report('叠侧边信息气泡 ' + bubbled.length + ' 镜：第' + bubbled.join('、') + '镜');
  return { inputs: out, overlaid, bubbled, blackCleaned };
}
