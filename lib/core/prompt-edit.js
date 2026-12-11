// 返修改稿的比对 + 提示词历史稿。
// 返修在旧稿上局部改（prompt-write-mcp.js 把 previous_prompt 给写手）；存的时候在这里逐句比，要求之外丢了东西就提醒。
import { getDb } from './db.js';

const norm = (s) => String(s || '').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
/** 按句切（<d> 台词整段不切开）。 */
export function promptSentences(text) {
  const hold = [];
  const t = String(text || '').replace(/<d>[\s\S]*?<\/d>/g, (m) => { hold.push(m); return '\u0001' + (hold.length - 1) + '\u0002'; });
  return t.split(/(?<=[.!?;。；])\s+|\n+/).map((s) => s.replace(/\u0001(\d+)\u0002/g, (_, i) => hold[Number(i)]).trim()).filter(Boolean);
}
// 台词按字比：拆成几段 <d>、语言标记、标点空格不同都不算改
const dialogues = (t) => [...String(t || '').matchAll(/<d>([\s\S]*?)<\/d>/g)].map((m) => m[1].replace(/\[[^\]]*\]/g, '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()).join('');
const GARMENT = 'shirt|t-shirt|tee|polo|blouse|jacket|coat|suit|vest|waistcoat|sweater|hoodie|dress|skirt|shorts|trousers|pants|jeans|apron|uniform|shoes?|sneakers?|trainers|loafers|boots|heels|sandals|slippers|socks?|belt|tie|badge|name tag|lanyard|wristband|bracelet|wristwatch|glasses|hat|cap|scarf|necklace|earrings|stripes?|piping|bangs|fringe|ponytail|bun|hair';
const CLASSES = [
  ['服装', new RegExp('\\b(?:[a-z]+[- ]){0,2}(?:' + GARMENT + ')\\b', 'g'), new RegExp('\\b(' + GARMENT + ')\\b', 'g')],
  ['站位朝向', /\b(screen-left|screen-right|screen-centre|screen-center|centre frame|center frame|foreground|midground|background|facing [a-z-]+(?: [a-z-]+)?|back to the camera|(?:left|right) profile|(?:left|right) hand)\b/g, null],
  ['时间', /\b\d+(?:\.\d+)?\s*[-–]\s*\d+(?:\.\d+)?\s*s\b/g, null],
];
/** 旧稿里有、新稿一次都没出现的词；要求里点到的不算。服装按「衣物＋颜色款式」分别看：衣物还在就不报，衣物没了才报。 */
function lostTerms(oldT, newT, req) {
  const o = norm(oldT), n = norm(newT), r = norm(req); const out = [];
  for (const [label, re, head] of CLASSES) {
    const key = head || re;
    const left = new Set([...n.matchAll(key)].map((m) => m[0]));
    const gone = new Set([...o.matchAll(key)].map((m) => m[0]).filter((w) => !left.has(w) && !r.includes(w)));
    for (const w of gone) {
      const phrase = head ? ([...o.matchAll(re)].map((m) => m[0]).find((x) => x.endsWith(w)) || w) : w;
      out.push(label + '「' + phrase + '」');
    }
  }
  return out;
}
/**
 * 旧稿 → 新稿的差别。
 * @returns {{ total:number, changed:string[], added:string[], lost:string[], dialogueChanged:boolean }} changed＝旧稿里没照抄的句子（修改要求里原样引用到的不算）
 */
export function promptEditDiff(oldText, newText, requirement = '') {
  const a = promptSentences(oldText), b = promptSentences(newText); const req = norm(requirement);
  const bs = new Set(b.map(norm)), as = new Set(a.map(norm));
  const changed = a.filter((s) => !bs.has(norm(s)) && !(req && norm(s).length > 12 && req.includes(norm(s))));
  const added = b.filter((s) => !as.has(norm(s)));
  const dialogueChanged = dialogues(oldText) !== dialogues(newText);
  const lost = lostTerms(oldText, newText, requirement); if (dialogueChanged) lost.unshift('台词和旧稿不一样');
  return { total: a.length, changed, added, lost, dialogueChanged };
}

/** 本镜用过的每一稿提示词，新的在前。来源是 change_logs（写稿、手改、出片时改写、恢复都会记）。 */
export function promptVersions(shotId) {
  const rows = getDb().prepare("SELECT id, ts, source, action, json_extract(before,'$.video_prompt') AS b, json_extract(after,'$.video_prompt') AS a, meta FROM change_logs WHERE entity='shot' AND entity_id=? ORDER BY ts ASC, rowid ASC").all(shotId);
  const out = []; let last = null;
  for (const r of rows) {
    const text = String(r.a || '');
    if (!text.trim() || text === String(r.b || '') || text === last) { if (text.trim()) last = text; else if (r.action !== 'delete' && String(r.b || '').trim()) last = null; continue; }
    let meta = {}; try { meta = JSON.parse(r.meta || '{}'); } catch { /* 旧行没有 */ }
    out.push({ id: r.id, ts: r.ts, source: r.source || '', job_id: meta.job_id || '', restored_from: meta.restored_from || '', chars: text.length, video_prompt: text });
    last = text;
  }
  return out.reverse();
}
