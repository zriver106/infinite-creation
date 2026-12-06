// 交付前音轨核对（总导 12-04，EP1–30 审查 P11、EP19 整段重复）：成片过一遍 ASR，和本章分镜台词逐句比——
//   重复：同一句台词在成片里出现两处（相隔 ≥3 秒）→ 拦（EP19 那种整段重演）；
//   缺句：分镜里有、成片里听不到 → 拦（≥2 句时）；只缺 1 句报（ASR 对短句、谐音不稳）；
//   多出的人声：成片里有、分镜里没有的话（模型自带人声）→ 合计 ≥3 秒拦，否则报。
// ASR 本身失败不拦（只报），免得工具故障卡住交付。结论写 exports/音频核对/<章>.json。
import fs from 'node:fs';
import path from 'node:path';
import { parseDialogue } from './offscreen-lines.js';

const PUNCT = /[\s　，,。.！!？?…、；;：:「」『』“”"'‘’—\-·~～()（）【】\[\]<>《》]/g;
const NUM = /[0-9０-９零〇一二两三四五六七八九十百千万亿点.%％]/g;
export const normLine = (s) => String(s || '').replace(PUNCT, '').replace(NUM, '');

function bigrams(s) { const out = new Map(); for (let i = 0; i + 1 < s.length; i++) { const g = s.slice(i, i + 2); out.set(g, (out.get(g) || 0) + 1); } return out; }
/** 字二元组重合度（0–1）：b 里有多少比例的二元组在 a 里（a 可以比 b 长）。 */
export function coverage(a, b) {
  if (!b) return 0; if (b.length < 2) return a.includes(b) ? 1 : 0;
  const A = bigrams(a); const B = bigrams(b); let hit = 0; let n = 0;
  for (const [g, c] of B) { n += c; hit += Math.min(c, A.get(g) || 0); }
  return n ? hit / n : 0;
}

/** 单字重合度：b 里有多少比例的字在 a 里出现（按次数）。 */
export function unigramCov(a, b) {
  if (!b) return 0; const A = new Map(); for (const ch of a) A.set(ch, (A.get(ch) || 0) + 1);
  let hit = 0; const B = new Map(); for (const ch of b) B.set(ch, (B.get(ch) || 0) + 1);
  for (const [ch, c] of B) hit += Math.min(c, A.get(ch) || 0);
  return hit / b.length;
}

/** SRT 文本 → [{ start, end, text }]（秒） */
export function parseSrtSegments(srt) {
  const t = (h, m, s, ms) => Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
  const out = [];
  for (const block of String(srt || '').split(/\r?\n\s*\r?\n/)) {
    const m = block.match(/(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)\s*\r?\n([\s\S]*)/);
    if (m) out.push({ start: t(m[1], m[2], m[3], m[4]), end: t(m[5], m[6], m[7], m[8]), text: m[9].replace(/\r?\n/g, ' ').trim() });
  }
  return out;
}

/** 本章要听得到的台词：各镜 dialogue 逐句（对白、心声、电话、系统都算），旁白另算。 */
export function expectedLines(shots, { narrationDubbed = false } = {}) {
  const out = [];
  for (const s of shots || []) {
    // 提示词 <d> 里实际让模型说的那句（剧本「我cy」、<d> 写「我去」）也算这句的说法
    const alts = [...String(s.video_prompt || '').matchAll(/<d>(?:\[[^\]]*\])?\s*([^<]+)<\/d>/g)].map((m) => normLine(m[1])).filter((x) => x.length >= 2);
    for (const l of parseDialogue(s.dialogue || '')) { const n = normLine(l.text); if (n.length >= 2) out.push({ idx: s.idx, speaker: l.speaker || '', text: l.text, n, alts }); }
    // 旁白按手册后期配；流水线还没有旁白配音这一步（总导 12-05 第1章 18 镜），成片里本来就没有，不算漏句，另列提醒
    const nar = normLine(s.narration || ''); if (nar.length >= 2 && narrationDubbed) out.push({ idx: s.idx, speaker: '旁白', text: String(s.narration), n: nar });
  }
  return out;
}

/**
 * segments：ASR 段；lines：expectedLines。返回 { missing, dup, extra, extraSec, block, reasons }。
 * 匹配：一句台词和 1–3 个相邻 ASR 段拼起来比，覆盖率 ≥0.55 算听到；同一句出现在两处（间隔 ≥3 秒、都 ≥0.7）算重复（台词本身出现几次就允许几处）。
 */
export function compareAsr(segments, lines, { minDupChars = 6, extraBlockSec = 3, missingBlock = 2 } = {}) {
  const segs = (segments || []).map((s) => ({ ...s, n: normLine(s.text) })).filter((s) => s.n.length >= 1);
  const windows = [];
  for (let i = 0; i < segs.length; i++) for (let k = 1; k <= 8 && i + k <= segs.length; k++) {   // 长台词 ASR 常切成 4–8 段
    const g = segs.slice(i, i + k); windows.push({ i, k, start: g[0].start, end: g[g.length - 1].end, n: g.map((x) => x.n).join('') });
  }
  const used = new Set(); const missing = []; const dup = [];
  const times = new Map();
  for (const l of lines) times.set(l.n, (times.get(l.n) || 0) + 1);
  const seenDup = new Set();
  for (const l of lines) {
    // 剧本原文和 <d> 里的说法取较高的；二元组没过线时退到单字（同音字错一个就连坏两个二元组：「蟑螂」听成「张了」），只在 ≤3 段的近窗口里放宽
    const cov = (w) => Math.max(coverage(w.n, l.n), ...(l.alts || []).map((a) => coverage(w.n, a)));
    const uni = (w) => Math.max(unigramCov(w.n, l.n), ...(l.alts || []).map((a) => unigramCov(w.n, a)));
    const hits = windows.map((w) => ({ w, c: cov(w) })).filter((h) => h.c >= 0.55 || (h.w.k <= 3 && l.n.length >= 4 && h.c >= 0.3 && uni(h.w) >= 0.55)).sort((a, b) => b.c - a.c || a.w.k - b.w.k);
    if (!hits.length) { if (l.n.length >= 4) missing.push({ idx: l.idx, speaker: l.speaker, text: l.text }); continue; }   // 「呃——啊——」这类语气词 ASR 常不出字，不算缺
    for (let j = hits[0].w.i; j < hits[0].w.i + hits[0].w.k; j++) used.add(j);
    if (l.n.length >= minDupChars && !seenDup.has(l.n)) {
      // 出现的「地方」：先取段数最少的命中，和已认的地方段号有重叠或相隔不到 3 秒的算同一处（相邻段拼出来的窗口不重复计）
      const strong = hits.filter((h) => coverage(h.w.n, l.n) >= 0.7)   // 重复只按剧本原文算，不用 <d> 说法（同镜几句会互相借）
      .sort((a, b) => a.w.k - b.w.k || b.c - a.c);
      const places = [];
      for (const h of strong) {
        const a0 = h.w.i; const a1 = h.w.i + h.w.k;
        if (places.some((p) => (a0 < p.b && p.a < a1) || Math.abs(p.t - h.w.start) < 3)) continue;
        places.push({ a: a0, b: a1, t: h.w.start });
      }
      if (places.length > (times.get(l.n) || 1)) { seenDup.add(l.n); dup.push({ idx: l.idx, speaker: l.speaker, text: l.text, at: places.map((p) => +p.t.toFixed(1)).sort((x, y) => x - y) }); }
      for (const p of places) for (let j = p.a; j < p.b; j++) used.add(j);
    }
  }
  const all = lines.map((l) => l.n).join('');
  // 紧挨着已对上台词的短段（≤4 字、间隔 <1 秒）多半是同一句里听错的人名，不算多出的人声
  const nearUsed = (i) => [i - 1, i + 1].some((j) => used.has(j) && segs[j] && Math.abs((j < i ? segs[i].start - segs[j].end : segs[j].start - segs[i].end)) < 1);
  const extra = segs.map((s, i) => ({ s, i })).filter(({ s, i }) => !used.has(i) && s.n.length >= 3 && coverage(all, s.n) < 0.35 && !(s.n.length <= 4 && nearUsed(i)))
    .map(({ s }) => ({ start: +s.start.toFixed(1), end: +s.end.toFixed(1), text: s.text }));
  const extraSec = extra.reduce((a, x) => a + Math.max(0, x.end - x.start), 0);
  const reasons = [];
  if (dup.length) reasons.push('重复 ' + dup.length + ' 句（' + dup.slice(0, 3).map((d) => '第' + d.idx + '镜「' + d.text.slice(0, 12) + '」在 ' + d.at.join('s、') + 's').join('；') + '）');
  if (missing.length >= missingBlock) reasons.push('听不到的台词 ' + missing.length + ' 句（' + missing.slice(0, 3).map((m) => '第' + m.idx + '镜「' + m.text.slice(0, 12) + '」').join('；') + '）');
  if (extraSec >= extraBlockSec) reasons.push('分镜外的人声 ' + extraSec.toFixed(1) + ' 秒（' + extra.slice(0, 3).map((x) => x.start + 's「' + x.text.slice(0, 12) + '」').join('；') + '）');
  return { missing, dup, extra, extraSec: +extraSec.toFixed(1), block: reasons.length > 0, reasons };
}

export function audioQaDir(projectDirAbs) { return path.join(projectDirAbs, 'exports', '音频核对'); }
export function writeAudioQa(projectDirAbs, chapter, report) {
  const dir = audioQaDir(projectDirAbs); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, String(chapter).replace(/[\\/:*?"<>|]/g, '_') + '.json');
  fs.writeFileSync(f, JSON.stringify(report, null, 1));
  return f;
}

/**
 * 交付前跑一遍：ASR 成片 → 和本章未作废分镜的台词比。设置 delivery.audioQa：'block'（默认，没过不交付）/ 'warn'（只报）/ 'off'。
 * deps 注入 asr(srcAbs) → segments、shots、cfg，便于测试。返回 { mode, ok, block, reasons, report, file } 或 { mode:'off' }。
 */
export async function runAudioQa({ projectId, chapterTitle, srcAbs, projectDirAbs, deps = {} }) {
  const cfg = deps.cfg || (await import('./config.js')).loadConfig();
  const mode = (cfg.delivery && cfg.delivery.audioQa) || 'block';
  if (mode === 'off') return { mode, ok: true, block: false, reasons: [] };
  const shots = deps.shots || (await import('./db.js')).Shots.list(projectId).filter((s) => s.chapter === chapterTitle && s.status !== 'obsolete').sort((a, b) => a.idx - b.idx);
  let segments;
  try {
    if (deps.asr) segments = await deps.asr(srcAbs);
    else {
      const { envStatus, modelStatus, resolveSubtitleConfig, subtitlePaths } = await import('./subtitle.js'); const { withGpuAccess } = await import('./render-gate.js');
      // 只用已装好的本地识别：没装环境或没下模型就不核（不触发安装和下载）
      const sc = resolveSubtitleConfig(); const ms = modelStatus(sc.model); const env = envStatus();
      if (!env.ready || !(ms && ms.downloaded)) return { mode, ok: false, block: false, reasons: ['本地语音识别没装好（环境或模型），没核（不拦）'] };
      // 原始识别（不对齐剧本：对齐会把字换成 dialogue，核不出缺句和多出的话）；只用来核对，不出字幕
      const qaDevice = (cfg.delivery && cfg.delivery.audioQaDevice) || '';
      segments = await withGpuAccess(() => rawAsr({ srcAbs, python: env.pythonPath, script: path.join(path.dirname(subtitlePaths().scriptPath), 'raw_asr.py'), model: ms.path, language: sc.language, device: qaDevice }), { what: '交付前音轨核对（ASR）' });
    }
  } catch (e) {
    return { mode, ok: false, block: false, asrError: e.message || String(e), reasons: ['ASR 失败，没核（不拦）：' + (e.message || e)] };
  }
  // 静音和片长以外的识别段是模型在静音上编出来的（12-05 第1章片尾 184.8–196.6s「写真ge」「jag」，片长 189.7s、尾段几乎没声）：先去掉
  const raw = segments;
  try { segments = await (deps.dropSilent || dropSilentSegments)(srcAbs, segments); } catch { /* 查不了音量就按原样核 */ }
  const dubbed = !(cfg.delivery && cfg.delivery.narrationDubbed === false);   // 12-06 旁白改 H3 直出：默认当正常台词核
  const cmp = compareAsr(segments, expectedLines(shots, { narrationDubbed: dubbed }));
  const narNoDub = dubbed ? [] : shots.filter((s) => normLine(s.narration || '').length >= 2).map((s) => ({ idx: s.idx, text: String(s.narration) }));
  if (narNoDub.length) cmp.notes = ['旁白 ' + narNoDub.length + ' 句没有配音（流水线还没有旁白配音这一步，只出字幕）：' + narNoDub.slice(0, 3).map((x) => '第' + x.idx + '镜「' + x.text.slice(0, 12) + '」').join('；')];
  const report = { at: new Date().toISOString(), chapter: chapterTitle, src: srcAbs, mode, segments: segments.length, dropped_silent: raw.length - segments.length, asr: raw.map((x) => ({ start: +(+x.start).toFixed(1), end: +(+x.end).toFixed(1), text: x.text })), ...cmp };
  let file = '';
  try { if (projectDirAbs) file = writeAudioQa(projectDirAbs, chapterTitle, report); } catch { /* 报告写不了不影响结论 */ }
  return { mode, ok: !cmp.block, block: mode === 'block' && cmp.block, reasons: cmp.reasons, report, file };
}

/** 去掉落在静音上（段内音量很低）或超出片长的识别段。 */
export async function dropSilentSegments(srcAbs, segments, { minRms = 0.004 } = {}) {
  const { execFileSync } = await import('node:child_process');
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', srcAbs, '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], { maxBuffer: 1 << 28 });
  const pcm = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2)); const sr = 8000; const dur = pcm.length / sr;
  return (segments || []).filter((s) => {
    if (+s.start >= dur - 0.05) return false;
    const a = Math.max(0, Math.floor(+s.start * sr)); const b = Math.min(pcm.length, Math.ceil(Math.min(+s.end, dur) * sr));
    if (b <= a) return false;
    let sum = 0; for (let i = a; i < b; i++) { const v = pcm[i] / 32768; sum += v * v; }
    return Math.sqrt(sum / (b - a)) >= minRms;
  });
}

/** 成片 → 16k 单声道 wav → raw_asr.py → [{start,end,text}] */
export async function rawAsr({ srcAbs, python, script, model, language = 'auto', device = '', timeoutMs = 30 * 60 * 1000 }) {
  const { execFile } = await import('node:child_process'); const os = await import('node:os');
  const { runFfmpeg } = await import('./ffmpeg.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-audioqa-'));
  const wav = path.join(tmp, 'a.wav');
  try {
    await runFfmpeg(['-y', '-i', srcAbs, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
    const args = [script, wav, '--model', model, '--language', language || 'auto', ...(device ? ['--device', device] : [])];
    const out = await new Promise((resolve, reject) => execFile(python, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(-300))) : resolve(stdout))));
    const line = String(out).trim().split(/\r?\n/).filter(Boolean).pop() || '{}';
    return (JSON.parse(line).segments) || [];
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 忽略 */ } }
}

/**
 * 交付前查选用片的出片验收（clip-qa）：「重复」一项没过（同一个人出现两次、撞衫陌生人）就拦（总导 12-04，EP1–30 审查 P6：复制人 6 处）。
 * 设置 delivery.dupQa：'block'（默认）/ 'warn' / 'off'。没有验收文件的镜不算（验收是后台跑的）。返回 { mode, block, items:[{idx, note}] }。
 */
export async function dupQaFindings({ projectId, chapterTitle, projectDirAbs, deps = {} }) {
  const cfg = deps.cfg || (await import('./config.js')).loadConfig();
  const mode = (cfg.delivery && cfg.delivery.dupQa) || 'block';
  if (mode === 'off') return { mode, block: false, items: [] };
  const db = deps.db || await import('./db.js');
  const shots = db.Shots.list(projectId).filter((s) => s.chapter === chapterTitle && s.status !== 'obsolete');
  const items = [];
  for (const s of shots) {
    const v = (db.ShotVideos.listByShot(s.id) || []).find((x) => x.selected);
    if (!v) continue;
    let qa = null; try { qa = JSON.parse(fs.readFileSync(path.join(projectDirAbs, 'frames', 'qa', v.id + '.json'), 'utf8')); } catch { continue; }
    const d = (qa.items || []).find((x) => x.key === 'duplicates');
    if (d && d.ok === false) items.push({ idx: s.idx, note: String(d.note || '').slice(0, 80) });
  }
  return { mode, block: mode === 'block' && items.length > 0, items: items.sort((a, b) => a.idx - b.idx) };
}
