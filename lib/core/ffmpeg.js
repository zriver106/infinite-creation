import fs from 'node:fs';
import { wrapSrtForBurn, burnSubtitleStyle, burnForceStyle } from './srt-wrap.js';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { planBgmCues, buildCueBgmFilter, cueTrackNeeds, planTrackLoop } from './bgm-cues.js';

// 子进程超时兜底：ffmpeg/ffprobe 假死（磁盘慢、文件损坏、锁死）时 close 事件永不触发，
// Promise 永不 settle → assemble_video/mergeVideos 卡死 → job 永不结束 → 停止按钮常亮。
// 统一在超时后 SIGKILL 强杀并 reject；kill 后还会再触发一次 close，用 settled 守卫去重。
export function runCapture(bin, args, { timeoutMs = 60_000, onLog, captureStdout = false, captureStderr = false, isAborted, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd });
    let stderr = '';
    let stdout = '';
    let settled = false;
    let killer;   // 定义在 fail 之后，运行时只被异步事件访问，必已赋值
    let aborter;
    const fail = (e) => { if (settled) return; settled = true; clearTimeout(killer); clearInterval(aborter); reject(e); };
    const done = (v) => { if (settled) return; settled = true; clearTimeout(killer); clearInterval(aborter); resolve(v); };
    killer = setTimeout(() => {
      try { p.kill('SIGKILL'); } catch {}
      fail(new Error(bin + ' 执行超时（' + Math.round(timeoutMs / 1000) + 's），已强制终止。请检查磁盘空间与源文件是否损坏。'));
    }, timeoutMs);
    // 用户在合并/抽帧途中点了「停止」：直接杀掉 ffmpeg，而不是等这次合并自己跑完
    // （整章合并可达数分钟，停止之后不该还有 CPU 在为用户没在等的产物工作）。
    // 半截产物文件由调用方决定是否清理（与「失败留孤儿文件」的既有口径一致）。
    if (isAborted) {
      aborter = setInterval(() => {
        if (!isAborted()) return;
        try { p.kill('SIGKILL'); } catch {}
        fail(new Error('已停止：' + bin + ' 已被终止'));
      }, 800);
    }
    p.stderr.on('data', (d) => { const s = d.toString(); stderr += s; if (onLog) onLog(s); });
    if (captureStdout) p.stdout.on('data', (d) => { stdout += d.toString(); });
    p.on('error', (e) => fail(new Error(bin + ' 启动失败: ' + e.message)));
    p.on('close', (code) => {
      if (code === 0) done(captureStdout ? stdout : (captureStderr ? stderr : undefined));
      else fail(new Error(bin + (code === null ? ' 被强制终止' : ' 退出码 ' + code) + (stderr ? '：' + stderr.slice(-2000) : '')));
    });
  });
}

export function runFfmpeg(args, { onLog, timeoutMs = 10 * 60 * 1000, isAborted, cwd } = {}) {
  return runCapture('ffmpeg', args, { timeoutMs, onLog, isAborted, cwd });
}

// 需要读 ffmpeg 输出的分析类调用（silencedetect / 帧差统计，见 post-production.js）
export function runFfmpegCapture(args, { captureStdout = false, captureStderr = false, timeoutMs = 10 * 60 * 1000, isAborted } = {}) {
  return runCapture('ffmpeg', args, { timeoutMs, captureStdout, captureStderr, isAborted });
}

// 图片尺寸探测：与视频共用 ffprobe，只取首条视频流的 width/height。
/** canvas='source' 的成片尺寸：片段里高度不低于 480 的最小尺寸（都低于 480 就取最多的那个）。sizes：Map('WxH' → 片数) */
export function sourceCanvasSize(sizes) {
  const all = [...sizes.entries()].map(([k, n]) => { const [w, h] = k.split('x').map(Number); return { w, h, n }; });
  const ok = all.filter((x) => x.h >= 480).sort((a, b) => a.w * a.h - b.w * b.h || b.n - a.n);
  const pick = ok[0] || all.sort((a, b) => b.n - a.n)[0];
  return [pick.w, pick.h];
}
export async function probeImageSize(inputPath, timeoutMs = 20_000) {
  const out = await runCapture('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', inputPath,
  ], { timeoutMs, captureStdout: true });
  try {
    const j = JSON.parse(out);
    const s = (j.streams && j.streams[0]) || {};
    return { width: s.width || 0, height: s.height || 0 };
  } catch {
    throw new Error('ffprobe 解析失败: ' + inputPath);
  }
}

// 把图片缩放到目标像素：
//   fit=contain：等比缩放到框内，剩余区域透明补边（不裁掉任何内容）；
//   fit=cover：等比放大后居中裁切到目标尺寸（填满画幅，用于用户显式选择的宽高比）。
export async function resizeImageFile(absPath, width, height, { fit = 'contain', isAborted } = {}) {
  const tmp = absPath + '.resize' + path.extname(absPath);
  const vf = fit === 'cover'
    ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black@0`;
  try {
    await runFfmpeg(['-y', '-i', absPath, '-vf', vf, '-frames:v', '1', '-update', '1', tmp], { isAborted });
    fs.renameSync(tmp, absPath);
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
  }
}

// 媒体总时长（秒）；探测失败返回 0（调用方据此退回旧行为）。
async function probeDuration(inputPath, timeoutMs = 20_000) {
  try {
    const out = await runCapture('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', inputPath], { timeoutMs, captureStdout: true });
    const d = Number(String(out).trim());
    return Number.isFinite(d) && d > 0 ? d : 0;
  } catch { return 0; }
}

// BGM 循环接缝淡化（2026-11-16 Andy：整章一首连续播放，循环处做淡入淡出衔接）。
// 原做法 -stream_loop -1 在曲尾硬切回曲头；现在曲子比成片短时，把同一首复制 k 份，
// 相邻两份用 acrossfade（等功率 qsin 曲线，BGM_LOOP_XFADE 秒）交叉淡化拼成一条够长的 BGM。
// 曲子够长（不需要循环）时 k=1，只是不再循环；探测不到时长时退回原 -stream_loop 行为。
// 需要循环时先切掉曲头静音和曲尾淡出/静音（曲尾低于 BGM_LOOP_TAIL_DB 的部分），否则曲尾的淡出+静音
// 会在接缝处留下 1 秒以上的空洞（实测 17 号曲尾 ≈4 s 淡出 + 1 s 数字静音）。切掉的长度未知，
// 估算份数时按 BGM_LOOP_TRIM_MARGIN 秒保守扣减（多出的份数会被 amix duration=first 截掉）。
export const BGM_LOOP_XFADE = 2;
export const BGM_LOOP_TAIL_DB = -40;
export const BGM_LOOP_TRIM_MARGIN = 8;
export function bgmLoopCopies(totalSec, musicSec, xfade = BGM_LOOP_XFADE) {
  if (!(totalSec > 0) || !(musicSec > xfade * 2)) return 0;
  if (musicSec >= totalSec) return 1;
  return 1 + Math.ceil((totalSec - musicSec) / (musicSec - xfade));
}

async function probeVideo(inputPath, timeoutMs = 20_000) {
  const out = await runCapture('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', inputPath], { timeoutMs, captureStdout: true });
  try {
    const j = JSON.parse(out);
    const s = (j.streams && j.streams[0]) || {};
    return { width: s.width || 0, height: s.height || 0 };
  } catch {
    throw new Error('ffprobe 解析失败: ' + inputPath);
  }
}

// 探测视频时长/分辨率/是否有音轨：裁剪成片时需要真实时长来构造「删除区间后的尾段」，
// 也要据此决定是否给 filter_complex 加 atrim（没有音轨的源加 atrim 会直接 ffmpeg 报错）。
export async function probeVideoInfo(inputPath, timeoutMs = 20_000) {
  const out = await runCapture('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate,avg_frame_rate', '-of', 'json', inputPath,
  ], { timeoutMs, captureStdout: true });
  try {
    const j = JSON.parse(out);
    const streams = j.streams || [];
    const v = streams.find((s) => s.codec_type === 'video') || {};
    const rate = (s) => {
      const m = String(s || '').match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
      if (!m) return 0;
      const r = Number(m[1]) / Number(m[2]);
      return Number.isFinite(r) && r > 0 ? r : 0;
    };
    return {
      width: v.width || 0,
      height: v.height || 0,
      duration: Number(j.format?.duration) || 0,
      fps: rate(v.r_frame_rate) || rate(v.avg_frame_rate) || 0,
      hasAudio: streams.some((s) => s.codec_type === 'audio'),
    };
  } catch {
    throw new Error('ffprobe 解析失败: ' + inputPath);
  }
}

// 镜头切换点检测：ffmpeg 的 scene 分数 > threshold 时 showinfo 会打一行 pts_time。
// 只取时间点，前端再据此抽帧出缩略图；相邻 0.5s 内的多次命中合并成一次，避免误报刷屏。
export async function detectSceneChanges(inputPath, { threshold = 0.3, timeoutMs = 10 * 60 * 1000 } = {}) {
  const out = await runCapture('ffmpeg', [
    '-y', '-i', inputPath,
    '-vf', "select='gt(scene," + Number(threshold) + ")',showinfo",
    '-an', '-f', 'null', '-',
  ], { captureStderr: true, timeoutMs });
  const times = [];
  for (const m of String(out).matchAll(/pts_time:([0-9]+(?:\.[0-9]+)?)/g)) {
    const t = Number(m[1]);
    if (!Number.isFinite(t) || t < 0.1) continue;
    if (times.length && t - times[times.length - 1] < 0.5) continue;
    times.push(t);
  }
  return times;
}

// 轻量裁剪：mode='keep' 只保留 [startSec,endSec]；mode='cut' 删掉这一段、把前后拼回去。
// 用 trim/atrim + concat 精确切点并统一重编码（和 mergeVideos 同一套 h264/aac/faststart），
// 避免 -c copy 在非关键帧切开导致黑帧/音画错位。不修改输入文件。
export async function cutVideo(inputPath, outputPath, { startSec, endSec, mode = 'cut', onLog, isAborted } = {}) {
  const s = Number(startSec);
  const e = Number(endSec);
  if (!Number.isFinite(s) || s < 0 || !Number.isFinite(e) || e <= s) {
    throw new Error('裁剪区间无效：终点必须大于起点');
  }
  const info = await probeVideoInfo(inputPath);
  if (info.duration && e > info.duration + 0.01) throw new Error('裁剪终点超出视频时长（' + info.duration.toFixed(1) + ' 秒）');
  // 逐帧微调允许选区短到 1 帧（24fps ≈ 0.042s），阈值必须小于一帧时长。
  const ranges = (mode === 'keep' ? [[s, e]] : [[0, s], [e, info.duration || e + 1]])
    .filter(([a, b]) => b - a > 0.001);
  if (!ranges.length) throw new Error('裁剪后没有可保留的画面');

  const chains = [], labels = [];
  ranges.forEach(([a, b], i) => {
    // 不要 toFixed(3)：24fps 一帧 = 0.0416667s，截断到 0.042 会多吃一帧。
    const from = String(a), to = String(b);
    chains.push('[0:v]trim=' + from + ':' + to + ',setpts=PTS-STARTPTS[v' + i + ']');
    if (info.hasAudio) chains.push('[0:a]atrim=' + from + ':' + to + ',asetpts=PTS-STARTPTS[a' + i + ']');
    labels.push('[v' + i + ']' + (info.hasAudio ? '[a' + i + ']' : ''));
  });
  const filter = chains.join(';') + ';' + labels.join('') +
    'concat=n=' + ranges.length + ':v=1:a=' + (info.hasAudio ? 1 : 0) + (info.hasAudio ? '[vout][aout]' : '[vout]');
  const args = ['-y', '-i', inputPath, '-filter_complex', filter, '-map', '[vout]'];
  if (info.hasAudio) args.push('-map', '[aout]');
  args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p');
  if (info.hasAudio) args.push('-c:a', 'aac', '-ar', '44100', '-ac', '2');
  else args.push('-an');
  args.push('-movflags', '+faststart', outputPath);
  await runFfmpeg(args, { onLog, isAborted, timeoutMs: 30 * 60 * 1000 });
}

// subtitles：SRT 文本内容（不是文件路径）。传入时把字幕**烧录进画面**（硬字幕），
// 不额外产出 .srt 文件；为实现这一点必须重编码视频。
// Rule 23B：混音末级真峰值保护（-1.0 dBTP，level=false 严禁自动增益提升底噪/静音段）
export const TRUE_PEAK_LIMITER_FILTER = 'alimiter=limit=0.891:attack=3:release=50:level=false';

export async function mergeVideos(inputPaths, outputPath, { onLog, music, isAborted, subtitles, canvas = '1080' } = {}) {
  if (!inputPaths.length) throw new Error('没有可合并的视频');
  // cue 表（bgm-cues.js，2026-11-18）：music.cues 非空时按 cue 切曲 / 撤乐 / 音量自动化；
  // 没有 cue 表时走下面原来的「整章一首循环」逻辑，行为不变。
  const cueMusic = music && Array.isArray(music.cues) && music.cues.length ? music : null;
  const musicPath = cueMusic ? '' : (music?.path || '');
  const volume = music?.volume != null ? Number(music.volume) : 0.25;
  const hasMusic = !!musicPath || !!cueMusic;
  const subtitleText = String(subtitles || '').trim();
  const hasSubtitles = !!subtitleText;
  // 单段且无背景音乐、无字幕：直接复制（无需重编码，避免无谓开销）
  if (inputPaths.length === 1 && !hasMusic && !hasSubtitles) { fs.copyFileSync(inputPaths[0], outputPath); return; }

  let tw = 0, th = 0;
  const sizes = new Map();
  for (const p of inputPaths) {
    const { width, height } = await probeVideo(p);
    if (width > tw) tw = width;
    if (height > th) th = height;
    const k = width + 'x' + height; sizes.set(k, (sizes.get(k) || 0) + 1);
  }
  if (!tw || !th) throw new Error('无法探测视频分辨率');
  // canvas='source'：取片段里最多的那个尺寸（12-06 验收：屏幕字插入镜按 1920×1080 出，取最大值把整章 480p 放大成了 1080）
  // 同一章混着 720 和 480 的片（12-14 EP3、EP5 有 12-05 前按 720 出的旧片，取最多的成了 720，和别的集不一样）：取不低于 480 高的最小尺寸，只缩不放
  if (canvas === 'source') { const top = sourceCanvasSize(sizes); tw = top[0]; th = top[1]; }
  // 成片画布固定 1920×1080（总导 12-05：以前取素材里最大的宽和高，第2章混进 2 镜超分片就成了 1080p、第1章是 720p；1280×736 放进 1080p 还两边加黑边）
  // canvas='source'（项目 context.export_canvas，验证项目 480p 预出片用）：按片段里最多的尺寸，不放大
  if (canvas !== 'source') { tw = 1920; th = 1080; } else { tw = tw % 2 ? tw + 1 : tw; th = th % 2 ? th + 1 : th; }

  const n = inputPaths.length;
  const args = ['-y'];
  for (const p of inputPaths) args.push('-i', p);
  // 背景音乐作为额外输入（循环播放，混音时按成片音频长度截断）
  let musicIndex = -1;
  let loopCopies = 0;
  let cueBgm = null;
  if (cueMusic) {
    // 每首用到的曲子各开一路输入，按 cue 展开的时间线逐段取用。曲子比要放的长度短时在乐句边界交叉淡化循环
    // （planTrackLoop / loopChainFilter，≥0.5 s，剪辑与配乐基础规范 §4.6），不再 -stream_loop 从曲尾硬接曲头；
    // 只有探测不到曲长时才退回 -stream_loop（日志注明）。
    let total = 0;
    for (const p of inputPaths) { const d = await probeDuration(p); if (!d) { total = 0; break; } total += d; }
    const plan = planBgmCues({ cues: cueMusic.cues, totalSec: total, mainKey: cueMusic.mainKey || null, volume });
    const inputIndex = {};
    const loops = {};
    const needs = cueTrackNeeds(plan.segments);
    let nextIndex = n;
    for (const s of plan.segments) {
      if (inputIndex[s.track] != null) continue;
      const p = cueMusic.tracks && cueMusic.tracks[s.track];
      if (!p) throw new Error('cue 曲目没有音频文件：' + s.track);
      const lp = planTrackLoop({ needSec: needs[s.track], durSec: await probeDuration(p), loop: cueMusic.loops && cueMusic.loops[s.track] });
      if (lp.copies === 0) {
        args.push('-stream_loop', '-1', '-i', p);
        if (onLog) onLog('[bgm-cues] 探测不到曲长，退回 -stream_loop 硬接：' + s.track + '\n');
      } else {
        args.push('-i', p);
        if (lp.copies > 1) {
          loops[s.track] = lp;
          if (onLog) onLog('[bgm-cues] 循环 ' + s.track + '：' + lp.copies + ' 遍，' + (lp.registered ? ('乐句 ' + lp.loopStart + '–' + lp.loopEnd + ' 秒') : '未登记乐句点，按切掉首尾静音后的曲尾') + '，交叉淡化 ' + lp.xfade + ' 秒\n');
        }
      }
      inputIndex[s.track] = nextIndex++;
    }
    cueBgm = buildCueBgmFilter(plan.segments, inputIndex, { loops }); // 全是静音段时为 null：不垫 BGM
    if (onLog) onLog('[bgm-cues] ' + JSON.stringify(plan.timeline) + '\n');
  } else if (hasMusic) {
    let total = 0;
    for (const p of inputPaths) { const d = await probeDuration(p); if (!d) { total = 0; break; } total += d; }
    const musicSec = await probeDuration(musicPath);
    loopCopies = bgmLoopCopies(total + 1, musicSec);
    if (loopCopies > 1) loopCopies = Math.max(2, bgmLoopCopies(total + 1, musicSec - BGM_LOOP_TRIM_MARGIN));
    if (loopCopies) args.push('-i', musicPath);
    else args.push('-stream_loop', '-1', '-i', musicPath);
    musicIndex = n;
  }

  const vLabels = []; const aLabels = []; const chains = [];
  for (let i = 0; i < n; i++) {
    const v = 'v' + i, a = 'a' + i;
    chains.push('[' + i + ':v]scale=' + tw + ':' + th + ':force_original_aspect_ratio=increase:flags=lanczos,crop=' + tw + ':' + th + ',setsar=1,fps=24,format=yuv420p,setpts=PTS-STARTPTS[' + v + ']');
    chains.push('[' + i + ':a]aresample=44100,asetpts=PTS-STARTPTS[' + a + ']');
    vLabels.push(v); aLabels.push(a);
  }
  const concatInputs = [];
  for (let i = 0; i < n; i++) concatInputs.push('[' + vLabels[i] + ']', '[' + aLabels[i] + ']');
  let filter = chains.join(';') + ';' + concatInputs.join('') + 'concat=n=' + n + ':v=1:a=1[vout][aout]';

  let audioOutLabel = 'aout';
  if (cueBgm) {
    // 各段已在 bgm-cues 里做好淡入淡出和音量；与台词混音的方式同下（normalize=0，台词不被压低）。
    filter += ';' + cueBgm.filter + ';[aout][' + cueBgm.label + ']amix=inputs=2:duration=first:dropout_transition=0:normalize=0[amixout]';
    audioOutLabel = 'amixout';
  } else if (hasMusic && !cueMusic) {
    // [aout]=拼接后的分镜音频（有限时长，作为 amix 的 first 输入），BGM 循环垫底、音量压低、保留台词。
    // normalize=0 关掉 amix 默认的「按输入路数自动衰减」（默认 normalize=1 会把台词一起压到 1/2），
    // 只让 BGM 按 volume 压低，台词保持原音量——即 ffmpeg 官方 voice+music 混音示例的用法。
    let bgmSrc = '[' + musicIndex + ':a]';
    if (loopCopies > 1) {
      // 同一首复制 loopCopies 份，逐段 acrossfade：第 i 份的尾部与第 i+1 份的头部交叉淡化
      const parts = [];
      for (let i = 0; i < loopCopies; i++) parts.push('[bl' + i + ']');
      filter += ';[' + musicIndex + ':a]aresample=44100'
        + ',silenceremove=start_periods=1:start_threshold=-50dB'
        + ',areverse,silenceremove=start_periods=1:start_threshold=' + BGM_LOOP_TAIL_DB + 'dB,areverse'
        + ',asplit=' + loopCopies + parts.join('');
      let cur = parts[0];
      for (let i = 1; i < loopCopies; i++) {
        const next = '[bx' + i + ']';
        filter += ';' + cur + parts[i] + 'acrossfade=d=' + BGM_LOOP_XFADE + ':c1=qsin:c2=qsin' + next;
        cur = next;
      }
      bgmSrc = cur;
    }
    filter += ';' + bgmSrc + 'volume=' + volume + '[bgm];[aout][bgm]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[amixout]';
    audioOutLabel = 'amixout';
  }
  // Rule 23B：总输出前挂 -1.0 dB alimiter 真峰值保护，杜绝 amix+AAC 满幅削波（level=false 不抬升静音/底噪）
  filter += ';[' + audioOutLabel + ']' + TRUE_PEAK_LIMITER_FILTER + '[alimout]';
  audioOutLabel = 'alimout';

  // 硬字幕：把 SRT 写到临时目录，并让 ffmpeg 以该目录为 cwd、用相对文件名引用。
  // 这样 filter 里不出现盘符/反斜杠/空格，Windows 与 macOS 都不用做转义。
  let videoOutLabel = 'vout';
  let subDir = '';
  if (hasSubtitles) {
    subDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-sub-'));
    // 字号/边距按 libass 的 288 脚本单位算（12-03 修：以前按像素算被再放大一次，720P 字高约画面 1/8）。
    // 横屏字高约画面高 4.7%、白字细黑边、无底框、一行最多 18 字；竖屏按宽高比缩小。见 srt-wrap.js burnSubtitleStyle。
    const subStyle = burnSubtitleStyle(tw, th);
    const { maxUnits } = subStyle;
    // 自己断行（11-28）：超宽的字幕在标点后断开，行首不留标点；WrapStyle=2 让 libass 不再自动折行（它会把逗号折到行首）
    fs.writeFileSync(path.join(subDir, 'sub.srt'), wrapSrtForBurn(subtitleText, maxUnits), 'utf8');
    filter += ';[vout]subtitles=sub.srt:force_style=' + "'" + burnForceStyle(subStyle) + "'" + '[vsub]';
    videoOutLabel = 'vsub';
  }

  args.push('-filter_complex', filter, '-map', '[' + videoOutLabel + ']', '-map', '[' + audioOutLabel + ']',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
    '-c:a', 'aac', '-ar', '44100', '-ac', '2',
    '-r', '24', '-movflags', '+faststart', outputPath);

  try {
    await runFfmpeg(args, { onLog, isAborted, cwd: subDir || undefined });
  } finally {
    if (subDir) { try { fs.rmSync(subDir, { recursive: true, force: true }); } catch {} }
  }
}

// 从视频抽取一帧（默认首帧）保存为图片，用于章节卡片预览图等场景。
// -ss 放在 -i 之前做快速 seek，避免从 0 逐帧解码到目标时间点（大视频会慢）。
export async function extractFrame(inputPath, outputPath, { atSec = 0 } = {}) {
  await runFfmpeg(['-y', '-ss', String(atSec), '-i', inputPath, '-frames:v', '1', '-q:v', '2', outputPath], { timeoutMs: 60_000 });
}

// 把多段分镜视频的音轨按顺序拼成一条 16kHz 单声道 WAV，供 whisper 识别。
// 音频链路必须与 mergeVideos 完全一致（aresample=44100 + asetpts + concat），
// 否则识别出的时间戳会和最终成片对不上。
export async function extractConcatAudio(inputPaths, outputPath, { isAborted } = {}) {
  if (!inputPaths.length) throw new Error('没有可提取音频的视频');
  const n = inputPaths.length;
  const args = ['-y'];
  for (const p of inputPaths) args.push('-i', p);
  const chains = []; const labels = [];
  for (let i = 0; i < n; i++) {
    chains.push('[' + i + ':a]aresample=44100,asetpts=PTS-STARTPTS[a' + i + ']');
    labels.push('[a' + i + ']');
  }
  const filter = chains.join(';') + ';' + labels.join('') + 'concat=n=' + n + ':v=0:a=1[aout]';
  args.push(
    '-filter_complex', filter,
    '-map', '[aout]', '-vn',
    '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le',
    outputPath,
  );
  await runFfmpeg(args, { isAborted, timeoutMs: 10 * 60 * 1000 });
}
