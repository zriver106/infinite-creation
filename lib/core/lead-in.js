// 承接上一镜 22 帧（Andy 11-26「要接住上一个视频的画面，取上一段最后二十二帧连同声音，钉在下一段的开头」）。
//
// 出片：取本章上一镜当前选中候选的最后 22 帧 + 同一段音频，存成短片段（mov：h264 + pcm，避免 AAC 开头的延迟），
//   用 MiniMaxH3AddGuide 以帧批次 + 音频锚在本镜 frame_idx=0（workflow-runner injectKeyframes 的 clip 分支）。
//   本镜按「总帧数 = 17·round((时长×24 + 22 − 5)/17) + 5」出（H3 的 17k+5 网格），正文 = 总帧数 − 22。
// 导出：凡是带承接的候选（shot_videos.lead_in_frames > 0），合并前先剪掉开头 22 帧、音频剪同样时长（22/24 秒），
//   字幕对时、配乐时间轴、后期都用剪好的文件，自然跟着平移。
// 何时承接：分镜 first_frame_source='prev_clip22' 手动接；'none' 不接；空值按默认规则——
//   和上一镜绑的场景完全相同，且两镜都没写换场 / 跳时 / 闪回，才接。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { runFfmpeg, runCapture } from './ffmpeg.js';

import { linkOf, isInsert, hasCharOverlap, isAutoLink, leadInDoorCross, prevTailVoiceActive, framingConflictWithPrev, LINK_QUIET_SEC } from './cut-type.js';
export const LEAD_IN_FRAMES = 22;
export const LEAD_IN_FPS = 24;
export const LEAD_IN_SECONDS = LEAD_IN_FRAMES / LEAD_IN_FPS;
export const LEAD_IN_SOURCE = 'prev_clip22';
export const LEAD_IN_OFF = 'none';

/** 承接镜的出片帧数：总帧数对齐 17k+5，正文 = 总帧数 − 22。传给 H3 的 seconds = 总帧数 / 24（Easy 节点四舍五入到网格，正好落在总帧数）。 */
export function leadInRenderPlan(durationSec) {
  const d = Math.max(0.5, Number(durationSec) || 5);
  const k = Math.max(1, Math.round((d * LEAD_IN_FPS + LEAD_IN_FRAMES - 5) / 17));
  const total = k * 17 + 5;
  return { totalFrames: total, contentFrames: total - LEAD_IN_FRAMES, seconds: total / LEAD_IN_FPS, contentSeconds: (total - LEAD_IN_FRAMES) / LEAD_IN_FPS };
}

// 换场 / 跳时 / 闪回的写法（任一镜写了就不自动接）
const BREAK_RE = /换场|转场|切场|跳时|跳切|次日|翌日|第二天|几天后|数日后|几个月后|多年后|半年后|一周后|同一时间|与此同时|另一边|闪回|回忆|梦境|梦里|黑场|淡出|淡入/;
const textOf = (s) => [s.scene_name, s.camera, s.visual, typeof s.sub_shots === 'string' ? s.sub_shots : JSON.stringify(s.sub_shots || '')].join('\n');
const sceneKey = (s) => [...new Set((s.scene_ids || []).map(String))].sort().join('|');

/** 承接风险提示（EP08 #34 跨门内外 / EP14 #14 上镜末段人声活跃 / EP16 #2 跨镜构图冲突）。只报不强拦人工设定。 */
export function leadInRiskWarnings(shot, prev) {
  if (!shot || !prev) return [];
  const out = [];
  if (leadInDoorCross(shot, prev)) out.push('跨门内外切换（上镜/本镜位于门内外两侧），建议关闭承接防尾帧污染开头');
  if (prevTailVoiceActive(prev)) out.push('上一镜末尾 ' + LINK_QUIET_SEC + 's 内仍有活跃人声，建议关闭承接防尾音污染本镜开头');
  const fc = framingConflictWithPrev(shot, prev);
  if (fc) out.push('跨镜构图冲突（' + fc + '），建议清掉 first_frame_source=prev_shot 并关闭承接，防前 1–2s 锁死旧构图后突兀硬切');
  return out;
}

/**
 * 本镜要不要承接上一镜 22 帧。返回 { on, mode:'manual'|'auto'|'off', reason }。
 * prev 是本章上一镜（first-frame.js prevShotOf）。
 */
export function leadInDecision(shot, prev, { samePlace } = {}) {
  const src = String((shot && shot.first_frame_source) || '');
  // 同地点校验：无论衔接状态标为 head 还是手动 prev_clip22，换地点一律不承接（EP06 #25 人事室 → #26 主过道 MSE=7879）
  const placeSame = (a, b) => (samePlace ? !!samePlace(a, b) : (!!sceneKey(a) && sceneKey(a) === sceneKey(b)));
  // 衔接状态是唯一口径（Andy 12-05「开关改为衔接状态」）：标了就照它，旧的手动开关 prev_clip22 / none 只在没标衔接状态的镜上起作用
  // （跟进2 12-05：场头镜残留 prev_clip22，衔接状态是「无需衔接·换场」，出片却要承接、断链）
  const link0 = linkOf(shot);
  if (link0 && (src === LEAD_IN_SOURCE || src === LEAD_IN_OFF || !src)) {
    if (link0.state !== 'head') return { on: false, mode: 'auto', reason: '衔接状态是无需衔接（' + link0.reason + '）' };
    if (!prev) return { on: false, mode: 'auto', reason: '本章第一镜，前面没有可承接的镜' };
    if (sceneKey(shot) && sceneKey(prev) && !placeSame(shot, prev)) {
      return { on: false, mode: 'auto', reason: '与上一镜不在同一地点，不承接 22 帧' };
    }
    if (isAutoLink(link0) && hasCharOverlap(shot, prev) === false) {
      return { on: false, mode: 'auto', reason: '与上一镜无共同角色，自动不承接 22 帧' };
    }
    if (isAutoLink(link0) && leadInDoorCross(shot, prev)) {
      return { on: false, mode: 'auto', reason: '与上一镜跨门内外切换，自动不承接 22 帧' };
    }
    const cross0 = (prev.chapter || '') !== (shot.chapter || '');
    return { on: true, mode: 'auto', reason: '衔接首帧' + (cross0 ? '（跨集）' : '') + '：' + link0.reason };
  }
  // 手动承接也要同一地点（站位 12-04：第3章第3镜手动设了承接，上一镜却在另一个地点）：换了地点一律不承接
  if (src === LEAD_IN_SOURCE) {
    if (!prev) return { on: false, mode: 'manual', reason: '本镜是本章第一镜，没有上一镜可承接' };
    if ((sceneKey(shot) || sceneKey(prev)) && !placeSame(shot, prev)) return { on: false, mode: 'manual', reason: '分镜设了承接，但和上一镜不是同一地点，不承接（换了地点不能接上一镜 22 帧）' };
    return { on: true, mode: 'manual', reason: '分镜设了承接上一镜 22 帧' };
  }
  if (src === LEAD_IN_OFF) return { on: false, mode: 'off', reason: '分镜设了不承接' };
  if (src) return { on: false, mode: 'off', reason: '分镜用的是首帧图（' + src + '），不叠 22 帧承接' };
  if (!prev) return { on: false, mode: 'auto', reason: '本章第一镜' };
  // 衔接状态（Andy 12-05：写手按剧情标；同一场戏相邻镜、跨集默认衔接首帧）：衔接首帧 → 接上一镜最后 22 帧连同声音
  const link = linkOf(shot);
  if (!link) return { on: false, mode: 'auto', reason: '本镜没标衔接状态，不承接' };
  if (link.state !== 'head') return { on: false, mode: 'auto', reason: '衔接状态是无需衔接（' + link.reason + '）' };
  const cross = (prev.chapter || '') !== (shot.chapter || '');
  return { on: true, mode: 'auto', reason: '衔接首帧' + (cross ? '（跨集）' : '') + '：' + link.reason };
}

/**
 * 承接用的上一镜：本章里镜号比本镜小的最后一镜；本镜是本章第一镜时，取上一章（按章节顺序）最后一个未作废镜——跨集承接（Andy 11-26）。
 * @param {object} shot  @param {object[]} narrative  Shots.listInNarrativeOrder（已排除作废镜，按章节 seq、镜号排好）
 */
export function leadInPrevOf(shot, narrative) {
  if (!shot) return null;
  const list = (narrative || []).filter((s) => s && s.status !== 'obsolete');
  let best = null;
  // 插入镜不当被接段（总导 12-05：插入镜前后是同一个动作被切开，后一镜接插入镜前一镜的 22 帧）
  for (const s of list) if (s.id !== shot.id && !isInsert(s) && (s.chapter || '') === (shot.chapter || '') && Number(s.idx) < Number(shot.idx) && (!best || Number(s.idx) > Number(best.idx))) best = s;
  if (best) return best;
  const i = list.findIndex((s) => s.id === shot.id);
  if (i <= 0) return null;
  for (let k = i - 1; k >= 0; k--) if ((list[k].chapter || '') !== (shot.chapter || '') && !isInsert(list[k])) return list[k];
  return null;
}

async function countFrames(videoAbs) {
  const out = await runCapture('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets,r_frame_rate', '-of', 'json', videoAbs], { captureStdout: true, timeoutMs: 60_000 });
  const j = JSON.parse(out); const s = (j.streams || [])[0] || {};
  const n = Number(s.nb_read_packets) || 0;
  const m = String(s.r_frame_rate || '').match(/^(\d+)\/(\d+)$/);
  const fps = m ? Number(m[1]) / Number(m[2]) : LEAD_IN_FPS;
  return { n, fps };
}

/** 抽视频最后 22 帧 + 同一段音频，写成 mov（h264 crf 10 + pcm_s16le）。先写临时文件再改名。 */
export async function extractTailClip(videoAbs, outAbs, { frames = LEAD_IN_FRAMES } = {}) {
  const { n, fps } = await countFrames(videoAbs);
  if (n < frames) throw new Error('上一镜视频只有 ' + n + ' 帧，不够取最后 ' + frames + ' 帧');
  const start = n - frames;
  const startSec = start / (fps || LEAD_IN_FPS);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  const tmp = outAbs + '.part.mov';
  try {
    await runFfmpeg(['-y', '-v', 'error', '-i', videoAbs,
      '-vf', 'select=gte(n\\,' + start + '),setpts=N/(' + LEAD_IN_FPS + '*TB)', '-fps_mode', 'cfr', '-frames:v', String(frames),
      '-af', 'atrim=start=' + startSec.toFixed(6) + ',asetpts=PTS-STARTPTS',
      '-c:v', 'libx264', '-crf', '10', '-pix_fmt', 'yuv420p', '-r', String(LEAD_IN_FPS), '-c:a', 'pcm_s16le', '-ar', '48000', tmp], { timeoutMs: 120_000 });
    const got = await countFrames(tmp);
    if (got.n !== frames) throw new Error('抽出的片段是 ' + got.n + ' 帧，不是 ' + frames + ' 帧');
    // 承接片段核对（原 M12 改成 22 帧版，Andy 12-05）：片段确实是成片最后 22 帧、声画同步——
    // ① 音频时长 = 22/24 秒（差不超过 1 帧）；② 片段最后一帧和成片最后一帧几乎一样（MSE ≤ 5）
    const chk = await (verifyTailClip)(videoAbs, tmp, { frames });
    if (!chk.ok) throw new Error('承接片段核对没过：' + chk.why);
    fs.renameSync(tmp, outAbs);
  } finally {
    try { if (fs.existsSync(tmp)) fs.rmSync(tmp); } catch {}
  }
  return outAbs;
}

async function audioSeconds(abs) {
  const out = await runCapture('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', abs], { captureStdout: true, timeoutMs: 30_000 });
  return Number(String(out).trim()) || 0;
}
/** 两段视频各自最后一帧的 MSE（-sseof 取最后 0.5 秒、-update 1 留最后一帧，再用 psnr 算）。 */
async function lastFrameMse(aAbs, bAbs) {
  const out = await runCapture('ffmpeg', ['-v', 'info', '-sseof', '-0.5', '-i', aAbs, '-sseof', '-0.5', '-i', bAbs,
    '-filter_complex', '[0:v]reverse,trim=end_frame=1,scale=640:-2[a];[1:v]reverse,trim=end_frame=1,scale=640:-2[b];[a][b]psnr', '-f', 'null', '-'], { captureStderr: true, timeoutMs: 60_000 });
  const m = /PSNR[^\n]*average:([0-9.]+|inf)/.exec(String(out));
  if (!m) return null;
  if (m[1] === 'inf') return 0;
  return 65025 / Math.pow(10, Number(m[1]) / 10);
}
export async function verifyTailClip(srcAbs, clipAbs, { frames = LEAD_IN_FRAMES } = {}) {
  try {
    const want = frames / LEAD_IN_FPS; const aud = await audioSeconds(clipAbs);
    if (aud && Math.abs(aud - want) > 1 / LEAD_IN_FPS + 0.01) return { ok: false, why: '音频 ' + aud.toFixed(3) + ' 秒，应为 ' + want.toFixed(3) + ' 秒（声画不同步）' };
    const mse = await lastFrameMse(srcAbs, clipAbs);
    if (mse != null && mse > 5) return { ok: false, why: '片段最后一帧和成片最后一帧差太多（MSE ' + mse.toFixed(1) + '，应 ≤5），取的不是成片结尾' };
    return { ok: true, audio: aud, mse };
  } catch (e) { return { ok: true, why: '核对没跑成（' + e.message + '），不挡' }; }
}

function rgbBufferMse(bufA, bufB) {
  const n = Math.min(bufA.length, bufB.length);
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const d = bufA[i] - bufB[i];
    sum += d * d;
  }
  return sum / n;
}

function extractSeamRgbFrames(videoAbs, startFrame, count, width, height) {
  const endFrame = startFrame + count - 1;
  return new Promise((resolve, reject) => {
    execFile(
      'ffmpeg',
      [
        '-hide_banner', '-loglevel', 'error', '-i', videoAbs,
        '-vf', `select='between(n\\,${startFrame}\\,${endFrame})',scale=${width}:${height}`,
        '-fps_mode', 'passthrough', '-an', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: width * height * 3 * (count + 2) + 65536, timeout: 60000, windowsHide: true },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
  });
}

/**
 * 承接接缝对齐核查（EP06 #21→#22 前 22 帧锁住尾帧，f22 首生成帧却发生 180° 翻转 MSE=11586）。
 * 计算 frame[frames-1]→frame[frames] 的 seamMse 与 frame[frames]→frame[frames+1] 的 motionMse；
 * 若 seamMse >= threshold 且显著高于正常运动（motionMse <= 0 || seamMse > motionMse * ratio）判不通过。
 */
export async function checkLeadInSeam(videoAbs, { frames = LEAD_IN_FRAMES, threshold = 2200, ratio = 4, width = 160, height = 90, extractFrames = null } = {}) {
  const lead = Number(frames) || 0;
  if (lead <= 0 || !videoAbs) {
    return { ok: true, skipped: true, seamMse: 0, motionMse: 0, frames: lead, threshold, ratio, reason: '无承接帧' };
  }
  if (!extractFrames && !fs.existsSync(videoAbs)) {
    return { ok: true, skipped: true, seamMse: 0, motionMse: 0, frames: lead, threshold, ratio, reason: '视频不存在' };
  }
  const frameBytes = width * height * 3;
  let raw;
  try {
    raw = extractFrames
      ? await extractFrames(videoAbs, lead - 1, 3, width, height)
      : await extractSeamRgbFrames(videoAbs, lead - 1, 3, width, height);
  } catch (e) {
    return { ok: true, skipped: true, seamMse: 0, motionMse: 0, frames: lead, threshold, ratio, reason: '抽帧失败：' + String((e && e.message) || e).slice(0, 120) };
  }
  const gotFrames = raw && Buffer.isBuffer(raw) ? Math.floor(raw.length / frameBytes) : 0;
  if (gotFrames < 2) {
    return { ok: true, skipped: true, seamMse: 0, motionMse: 0, frames: lead, threshold, ratio, reason: '接缝处帧数不足（' + gotFrames + ' 帧）' };
  }
  const f0 = raw.subarray(0, frameBytes);
  const f1 = raw.subarray(frameBytes, frameBytes * 2);
  const seamMse = rgbBufferMse(f0, f1);
  const motionMse = gotFrames >= 3 ? rgbBufferMse(f1, raw.subarray(frameBytes * 2, frameBytes * 3)) : 0;
  const bad = seamMse >= threshold && (motionMse <= 0 || seamMse > motionMse * ratio);
  const sRounded = Number(seamMse.toFixed(1));
  const mRounded = Number(motionMse.toFixed(1));
  return {
    ok: !bad,
    skipped: false,
    seamMse: sRounded,
    motionMse: mRounded,
    frames: lead,
    threshold,
    ratio,
    reason: bad
      ? `承接接缝跳变（第${lead - 1}→${lead}帧 MSE=${sRounded}，正常运动 MSE=${mRounded}，阈值 ${threshold}）`
      : `承接接缝正常（MSE=${sRounded}，正常运动 MSE=${mRounded}）`,
  };
}

/** 导出用：剪掉开头 lead 帧（视频按帧、音频按同样时长）。按源文件大小 + 修改时间缓存在源文件旁（<名>_lead<N>trim_<hash>.mp4）。 */
export async function trimLeadIn(videoAbs, { frames = LEAD_IN_FRAMES } = {}) {
  const st = fs.statSync(videoAbs);
  // 人工剪头剪在声音中间：开头 10 毫秒淡入防爆音；承接的 22 帧接缝处声音本来就连着，不淡入
  const fade = frames === LEAD_IN_FRAMES ? '' : ',afade=t=in:d=0.01';
  const h = crypto.createHash('md5').update(videoAbs + '|' + st.size + '|' + st.mtimeMs + '|' + frames + fade).digest('hex').slice(0, 8);
  const outAbs = videoAbs.replace(/(\.[^./\\]+)?$/, '_lead' + frames + 'trim_' + h + '.mp4');
  if (fs.existsSync(outAbs) && fs.statSync(outAbs).size > 0) return outAbs;
  const tmp = outAbs + '.part.mp4';
  try {
    await runFfmpeg(['-y', '-v', 'error', '-i', videoAbs,
      '-vf', 'trim=start_frame=' + frames + ',setpts=PTS-STARTPTS',
      '-af', 'atrim=start=' + (frames / LEAD_IN_FPS).toFixed(6) + ',asetpts=PTS-STARTPTS' + fade,
      '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmp], { timeoutMs: 300_000 });
    fs.renameSync(tmp, outAbs);
  } finally {
    try { if (fs.existsSync(tmp)) fs.rmSync(tmp); } catch {}
  }
  return outAbs;
}

// —— 承接帧里说的话挪到上一镜结尾（总导 12-16 第3集第18镜「不怕你还手」、第20镜「闹够了」：H3 在承接的 22 帧里就开口，导出剪掉承接帧把这几个字一起剪了）——
// 画面照剪，声音不丢：把剪掉那段的声音叠到上一镜最后同样长的一段上（J-cut）。只在两个条件都满足时做：
//   ① 剪掉的那段里有人声级别的响度（最响的 0.1 秒窗 ≥ voiceDb）；② 上一镜结尾同样长的一段里没人说话（最响窗 ≤ quietDb），叠上去不会盖住别的台词。
export const CARRY_VOICE_DB = -26;
export const CARRY_QUIET_DB = -30;

/** 一段声音每 0.1 秒窗的 RMS（dBFS），取最响的一窗；没声音轨或测不出返回 -Infinity。 */
export async function loudestWindowDb(abs, start, dur) {
  try {
    const err = await runCapture('ffmpeg', ['-v', 'info', '-ss', Math.max(0, start).toFixed(3), '-t', dur.toFixed(3), '-i', abs, '-vn', '-ac', '1', '-ar', '16000',
      '-af', 'asetnsamples=n=1600:p=0,astats=metadata=1:reset=1,ametadata=mode=print:key=lavfi.astats.Overall.RMS_level', '-f', 'null', '-'], { timeoutMs: 60_000, captureStderr: true });
    const v = [...String(err || '').matchAll(/RMS_level=(-?[\d.]+|-inf)/g)].map((m) => (m[1] === '-inf' ? -Infinity : Number(m[1]))).filter((x) => !Number.isNaN(x));
    return v.length ? Math.max(...v) : -Infinity;
  } catch { return -Infinity; }
}

async function mixVoiceIntoTail(prevAbs, rawAbs, leadSec, prevDur) {
  const st = fs.statSync(prevAbs); const rt = fs.statSync(rawAbs);
  const h = crypto.createHash('md5').update(prevAbs + '|' + st.size + '|' + st.mtimeMs + '|' + rawAbs + '|' + rt.size + '|' + rt.mtimeMs + '|' + leadSec).digest('hex').slice(0, 8);
  const outAbs = prevAbs.replace(/(\.[^./\\]+)?$/, '_jcut_' + h + '.mp4');
  if (fs.existsSync(outAbs) && fs.statSync(outAbs).size > 0) return outAbs;
  const tmp = outAbs + '.part.mp4';
  const delay = Math.max(0, Math.round((prevDur - leadSec) * 1000));
  try {
    await runFfmpeg(['-y', '-v', 'error', '-i', prevAbs, '-i', rawAbs, '-filter_complex',
      '[1:a]atrim=start=0:end=' + leadSec.toFixed(6) + ',asetpts=PTS-STARTPTS,aresample=44100,aformat=channel_layouts=stereo,adelay=' + delay + '|' + delay + '[c];' +
      '[0:a]aresample=44100,aformat=channel_layouts=stereo[p];[p][c]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]',
      '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmp], { timeoutMs: 300_000 });
    fs.renameSync(tmp, outAbs);
  } finally { try { if (fs.existsSync(tmp)) fs.rmSync(tmp); } catch {} }
  return outAbs;
}

/**
 * inputs 与 shots 一一对应（已剪承接帧、已去人声/合成光幕的成片输入）。承接帧里有人声、上一镜结尾安静的，
 * 把那段声音叠到上一镜结尾；返回 { inputs, moved: [{ idx, sec, db }] }。leadFramesOf(shot) 只给承接帧数（不含人工剪头）。
 */
export async function carryLeadInVoice(shots, inputs, { resolve, leadFramesOf, probe, measure = loudestWindowDb, mix = mixVoiceIntoTail, voiceDb = CARRY_VOICE_DB, quietDb = CARRY_QUIET_DB } = {}) {
  const out = [...inputs]; const moved = [];
  if (!Array.isArray(shots) || shots.length !== inputs.length) return { inputs: out, moved };
  for (let i = 1; i < shots.length; i++) {
    const frames = Number(leadFramesOf(shots[i])) || 0;
    const prev = shots[i - 1];
    // Rule 23A：紧邻上一镜是插入镜（ui_insert / *insert* / 开头「插入」/ first_last）时，严禁把 lead-in 音轨回叠到插入镜结尾，避免 UI 卡鬼畜复读前镜残声
    if (frames <= 0 || !prev || isInsert(prev) || String(prev.mode || '') === 'first_last' || !out[i - 1] || !shots[i] || !shots[i].video_path) continue;
    const raw = resolve(shots[i].video_path);
    if (!raw || !fs.existsSync(raw) || !fs.existsSync(out[i - 1])) continue;
    const sec = frames / LEAD_IN_FPS;
    const v = await measure(raw, 0, sec);
    if (!(v >= voiceDb)) continue;
    const info = await probe(out[i - 1]);
    const dur = Number(info && info.duration) || 0;
    if (!info || !info.hasAudio || dur <= sec + 0.2) continue;
    const q = await measure(out[i - 1], dur - sec, sec);
    if (q > quietDb) continue;
    out[i - 1] = await mix(out[i - 1], raw, sec, dur);
    moved.push({ idx: shots[i].idx, sec: Number(sec.toFixed(2)), db: Number(v.toFixed(1)) });
  }
  return { inputs: out, moved };
}

/**
 * 合成 / 导出 / 后期的输入：带承接的选中候选换成剪掉开头 22 帧的文件，其余原样。
 * @param {Array<{ video_path:string }>} shots  @param {(rel)=>string} resolve  @param {(shot)=>number} leadOf 该镜选中候选的 lead_in_frames
 */
export async function assemblyInputsFor(shots, resolve, leadOf, { trim = trimLeadIn } = {}) {
  // 和 shots 一一对应（解析不到的位置留原值，调用方照旧 filter / 报缺）
  const out = [];
  for (const s of shots) {
    const abs = resolve(s.video_path);
    const lead = Number(leadOf(s)) || 0;
    out.push(abs && lead > 0 && fs.existsSync(abs) ? await trim(abs, { frames: lead }) : abs);
  }
  return out;
}

// —— 剧本【衔接】行 → 分镜承接开关（adapt R-004 第 9 条；总导 11-26）——
// 每场结尾写【衔接→第N+1场】、每章末场写【衔接→下一章】；方式里写了「承接」的，下一场（下一章）第一镜设「接」，
// 写了别的方式（动作匹配切、跳时、闪回……）的设「不接」；没写的不动，出片时走自动规则。
const TRANS_RE = /【\s*衔接\s*[→\->]+\s*(下一章|第\s*(\d+)\s*场)[^】]*】(.*)$/;

/** 解析剧本里的【衔接】行：{ toScene: Map(场号 → 那一行及其后几行的文字), toNextChapter: 文字 | '' }。 */
export function parseScriptTransitions(script) {
  const lines = String(script || '').split(/\r?\n/);
  const toScene = new Map(); let toNextChapter = '';
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(TRANS_RE);
    if (!m) continue;
    // 衔接内容可能写在同一行，也可能在下面几行（切前 / 方式 / 切后 / 声音），取到下一个空行或场头为止
    const body = [m[3] || ''];
    for (let k = i + 1; k < lines.length && k <= i + 6; k++) { if (!lines[k].trim() || /【第[^】]*场|【\s*衔接/.test(lines[k])) break; body.push(lines[k]); }
    const text = body.join('\n');
    if (m[1] === '下一章') toNextChapter = text || '（空）';
    else toScene.set(Number(m[2]), text || '（空）');
  }
  return { toScene, toNextChapter };
}

/** 衔接文字 → 'on'（写了承接）| 'off'（写了别的方式）。 */
// 12-05 起剧本方式写衔接类型：连续（旧写法「承接」同义）/ 同场跳切 / 转场
export function transitionLeadInValue(text) { const t = String(text || ''); if (/同场跳切/.test(t)) return 'on'; return /承接|衔接首帧|(?<!不)连续/.test(t) ? 'on' : 'off'; }

/**
 * 按剧本【衔接】给本章各场第一镜定承接开关。返回 [{ shot, value, why }]（只含该设的、且分镜还没手动设过的镜）。
 * @param {object[]} chapterShots 本章未作废分镜  @param {string} script 本章剧本  @param {string} prevScript 上一章剧本（跨集）
 */
export function planTransitionLeadIns(chapterShots, script, prevScript) {
  const sceneNo = (s) => { const m = String(s.scene_name || '').match(/第\s*(\d+)\s*场/); return m ? Number(m[1]) : null; };
  const list = [...(chapterShots || [])].filter((s) => s && s.status !== 'obsolete').sort((a, b) => Number(a.idx) - Number(b.idx));
  const tr = parseScriptTransitions(script);
  const prevTr = parseScriptTransitions(prevScript);
  const out = [];
  let lastNo = null;
  list.forEach((s, i) => {
    const no = sceneNo(s);
    let text = null; let why = '';
    if (i === 0) { if (prevTr.toNextChapter) { text = prevTr.toNextChapter; why = '上一章末【衔接→下一章】'; } }
    else if (no != null && no !== lastNo && tr.toScene.has(no)) { text = tr.toScene.get(no); why = '剧本【衔接→第' + no + '场】'; }
    if (no != null) lastNo = no;
    if (text == null || String(s.first_frame_source || '')) return;
    out.push({ shot: s, value: transitionLeadInValue(text), why });
  });
  return out;
}

const LEAD_IN_LINE = /^[ \t]*(?:Opening (?:frame|state)\b[^\r\n]{0,40}\bthe lead-in\b|Lead-in:)[^\r\n]*(?:\r?\n|$)/gim;
/** 本镜不钉上一镜尾帧时，去掉提示词里「开头先带上一镜结尾」那一行——留着模型会把上一镜再画一遍。带台词（<d>）或时间轴（[Shot n]）的行不删，其余逐字不动。 */
const dropped = (l) => !/<d>|\[Shot\s*\d/i.test(l);
export const stripLeadInLine = (prompt) => String(prompt || '').replace(LEAD_IN_LINE, (l) => (dropped(l) ? '' : l));
/** 会被去掉的那一行原文（写进任务记录）。 */
export const leadInLineOf = (prompt) => (String(prompt || '').match(LEAD_IN_LINE) || []).filter(dropped).join(' ').trim();
