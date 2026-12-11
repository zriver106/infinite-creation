// 无台词镜去人声（总导 12-10）：模型在没有台词的镜里也会自带几句人声，换种子、写 Silence lock 都不一定管用。
// 合成前把这些镜单独识别一遍，有成句人声就只去掉那几段、保留环境声，复核干净了才换用处理过的音轨。
// 只给合成用：原片、选用候选都不动；处理结果存 post/devoice/<hash>，同一条片不重复算。
// 设置 delivery.silentDevoice=false 关闭。没去干净、处理失败都用原音轨，后面的音轨核对照旧拦。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadConfig, projectDir, DATA_DIR } from './config.js';
import { logger } from './logger.js';
import { runFfmpeg } from './ffmpeg.js';
import { normLine } from './audio-qa.js';
import { envStatus, modelStatus, resolveSubtitleConfig, subtitlePaths } from './subtitle.js';

const VERSION = 1;   // 算法改了就加一，旧缓存作废

/** 整镜无声：没有对白、心声、电话、系统声（都写在 dialogue），没有旁白，提示词里也没有 <d>。 */
export function isSilentShot(shot) {
  return !normLine(shot.dialogue) && !normLine(shot.narration) && !/<d>/.test(String(shot.video_prompt_used || '') + String(shot.video_prompt || ''));
}

export function silentVoiceReportFile(projectDirAbs, chapter) {
  return path.join(projectDirAbs, 'exports', '音频核对', String(chapter).replace(/[\\/:*?"<>|]/g, '_') + '_无台词镜去人声.json');
}

/** 这次成片对应的去人声报告（不是这条成片的不认）。 */
export function readSilentVoiceReport(projectDirAbs, chapter, srcAbs) {
  try {
    const r = JSON.parse(fs.readFileSync(silentVoiceReportFile(projectDirAbs, chapter), 'utf8'));
    return r && path.basename(String(r.export || '')) === path.basename(srcAbs) ? r : null;
  } catch { return null; }
}

/** 起 python 处理一批片（CPU），返回 key → 结果。 */
async function runScript(clips) {
  const { execFile } = await import('node:child_process');
  const sc = resolveSubtitleConfig(); const ms = modelStatus(sc.model); const env = envStatus();
  if (!env.ready || !(ms && ms.downloaded)) throw new Error('本地语音识别没装好');
  const dir = path.join(DATA_DIR, 'devoice');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-devoice-'));
  try {
    const job = path.join(tmp, 'job.json');
    fs.writeFileSync(job, JSON.stringify({ clips, model: ms.path, language: sc.language, demucs_lib: path.join(dir, 'lib'), demucs_weight: path.join(dir, 'htdemucs_955717e8.th') }));
    const out = await new Promise((resolve, reject) => execFile(env.pythonPath, [path.join(path.dirname(subtitlePaths().scriptPath), 'silent_voice.py'), job],
      { timeout: (5 + clips.length) * 60 * 1000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(-300))) : resolve(stdout))));
    return new Map(String(out).split(/\r?\n/).filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).map((r) => [r.key, r]));
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 忽略 */ } }
}

/** 画面原样复制，只换音轨。 */
async function muxAudio(videoAbs, wavAbs, outAbs) {
  const tmp = outAbs + '.part.mp4';
  try {
    await runFfmpeg(['-y', '-v', 'error', '-i', videoAbs, '-i', wavAbs, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmp], { timeoutMs: 300_000 });
    fs.renameSync(tmp, outAbs);
  } finally { try { if (fs.existsSync(tmp)) fs.rmSync(tmp); } catch { /* 忽略 */ } }
}

/**
 * 合成的输入过一遍：无台词镜有人声的换成去掉人声的文件，其余原样。永不抛错（出错就用原片，后面照旧核对）。
 * inputs 和 shots 一一对应（已剪掉承接的开头）。exportRel 写进报告，音轨核对按它认这次成片。
 */
export async function devoiceSilentShots({ projectId, chapter, shots, inputs, exportRel, report = () => {}, deps = {} }) {
  const cfg = deps.cfg || loadConfig();
  if (!chapter || inputs.length !== shots.length || (cfg.delivery && cfg.delivery.silentDevoice === false)) return { inputs, items: [] };
  const root = deps.projectDirAbs || projectDir(projectId);
  const out = [...inputs]; const items = []; let error = '';
  try {
    const dir = path.join(root, 'post', 'devoice'); fs.mkdirSync(dir, { recursive: true });
    const todo = [];
    shots.forEach((s, i) => {
      if (!isSilentShot(s) || !inputs[i] || !fs.existsSync(inputs[i])) return;
      const st = fs.statSync(inputs[i]);
      const key = crypto.createHash('md5').update([VERSION, inputs[i], st.size, st.mtimeMs].join('|')).digest('hex').slice(0, 16);
      const x = { i, idx: s.idx, key, wav: path.join(dir, key + '.wav'), mp4: path.join(dir, key + '.mp4'), json: path.join(dir, key + '.json') };
      try { const r = JSON.parse(fs.readFileSync(x.json, 'utf8')); if (!r.clean || fs.existsSync(x.mp4)) x.res = r; } catch { /* 没缓存 */ }
      todo.push(x);
    });
    const fresh = todo.filter((x) => !x.res);
    if (fresh.length) {
      report('核对 ' + fresh.length + ' 个无台词镜有没有自带人声');
      const got = await (deps.run || runScript)(fresh.map((x) => ({ key: x.key, path: inputs[x.i], out: x.wav })));
      for (const x of fresh) {
        x.res = got.get(x.key) || { error: '没有返回结果' };
        try {
          if (x.res.voice && x.res.clean) await (deps.mux || muxAudio)(inputs[x.i], x.wav, x.mp4);
          if (!x.res.error) fs.writeFileSync(x.json, JSON.stringify(x.res));
        } catch (e) { x.res = { ...x.res, clean: false, error: '换音轨失败：' + (e.message || e) }; } finally { fs.rmSync(x.wav, { force: true }); }
      }
    }
    for (const x of todo) {
      const { key, ...r } = x.res;
      if (r.voice && r.clean) out[x.i] = x.mp4;
      items.push({ idx: x.idx, ...r, ...(r.voice && r.clean ? { note: '去掉人声后请看一眼画面：嘴在明显说话的要重出' } : {}) });
    }
  } catch (e) { error = e.message || String(e); logger.warn('无台词镜去人声没做成，按原音轨合成：' + error, { projectId, chapter }); }
  const done = items.filter((x) => x.voice && x.clean); const left = items.filter((x) => x.voice && !x.clean);
  try {
    const f = silentVoiceReportFile(root, chapter); fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ at: new Date().toISOString(), chapter, export: exportRel, checked: items.length, removed: done.length, not_clean: left.length, ...(error ? { error } : {}), items }, null, 1));
  } catch { /* 报告写不了不影响合成 */ }
  if (done.length) report('去掉无台词镜的人声：' + done.map((x) => '第' + x.idx + '镜 ' + x.removed.map((w) => w.join('–') + 's').join('、')).join('；') + '（请抽看这几镜嘴有没有在动）');
  if (left.length) report('无台词镜的人声没去干净，按原音轨合成：' + left.map((x) => '第' + x.idx + '镜').join('、'));
  return { inputs: out, items, error };
}
