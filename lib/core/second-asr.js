// 第二个识别（faster-whisper large-v3，用本机已有的模型，不下载）：和字幕用的 turbo 互相印证，两个都听出成句的话才算有人声。
// 总导 12-10：turbo 会把叹气、音效编成一句话（第8章第5镜）。设置 delivery.secondAsr = { python, model } 可改；缺了就当没有第二个识别。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from './config.js';
import { subtitlePaths } from './subtitle.js';

/** { python, script, model, language } 或 null。语言固定中文：自动识别在一两秒的短声音上会认成别的语言。 */
export function secondAsrConfig(cfg = loadConfig()) {
  const o = (cfg.delivery && cfg.delivery.secondAsr) || {};
  let model = o.model || '';
  if (!model) {
    const dir = path.join(os.homedir(), '.cache', 'huggingface', 'hub', 'models--Systran--faster-whisper-large-v3', 'snapshots');
    try { model = fs.readdirSync(dir).map((d) => path.join(dir, d)).find((d) => fs.existsSync(path.join(d, 'model.bin'))) || ''; } catch { /* 没有 */ }
  }
  if (!model || !fs.existsSync(path.join(model, 'model.bin'))) return null;
  return { python: o.python || 'python', script: path.join(path.dirname(subtitlePaths().scriptPath), 'second_asr.py'), model, language: o.language || 'zh' };
}

/** 识别一个文件里 from–to 秒那一段，返回 [{start,end,text,lp}]（时间换回原文件）。没有第二个识别就抛错。 */
export async function secondAsrSlice(abs, from, to, cfg = loadConfig()) {
  const c = secondAsrConfig(cfg); if (!c) throw new Error('第二个识别没装');
  const { runFfmpeg } = await import('./ffmpeg.js'); const { execFile } = await import('node:child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-second-'));
  try {
    const wav = path.join(tmp, 'p.wav'); const a = Math.max(0, from);
    await runFfmpeg(['-y', '-v', 'error', '-ss', String(a), '-t', String(Math.max(0.1, to - a)), '-i', abs, '-vn', '-ac', '1', '-ar', '16000', wav]);
    const out = await new Promise((ok, no) => execFile(c.python, [c.script, c.model, c.language, wav], { timeout: 900_000, maxBuffer: 1 << 24, windowsHide: true }, (e, so, se) => (e ? no(new Error('第二个识别没跑起来：' + String(se || e.message).trim().slice(-200))) : ok(so))));
    return JSON.parse(String(out).trim().split(/\r?\n/)[0]).segments.map((s) => ({ ...s, start: s.start + a, end: s.end + a }));
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 忽略 */ } }
}
