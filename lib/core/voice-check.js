// 参考声纹单人一致性校验（规则 10，EP16 #2 实证：两段不同音高录音拼接会致同一角色判若两人）。
// 纯 JS 自相关 F0 检测（无 Python/numpy 依赖）；文件入口通过 ffmpeg 解码任意格式（wav/flac/mp3 等）为 16kHz 单声道 float32。
import fs from 'node:fs';
import { execFile } from 'node:child_process';

function frameRms(pcm, start, len) {
  let sum = 0;
  const end = Math.min(pcm.length, start + len);
  const n = end - start;
  if (n <= 0) return 0;
  for (let i = start; i < end; i++) {
    const v = pcm[i];
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

function estimateFrameF0(pcm, start, winLen, sampleRate, minF0, maxF0) {
  if (start + winLen > pcm.length) return 0;
  let mean = 0;
  for (let i = 0; i < winLen; i++) mean += pcm[start + i];
  mean /= winLen;
  let energy = 0;
  for (let i = 0; i < winLen; i++) {
    const d = pcm[start + i] - mean;
    energy += d * d;
  }
  if (energy <= 1e-8) return 0;
  const minLag = Math.max(2, Math.floor(sampleRate / maxF0));
  const maxLag = Math.min(Math.floor(winLen / 2), Math.floor(sampleRate / minF0));
  if (maxLag <= minLag) return 0;

  const corrs = new Float32Array(maxLag + 1);
  let best = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let num = 0;
    let e0 = 0;
    let e1 = 0;
    const lim = winLen - lag;
    for (let i = 0; i < lim; i++) {
      const a = pcm[start + i] - mean;
      const b = pcm[start + i + lag] - mean;
      num += a * b;
      e0 += a * a;
      e1 += b * b;
    }
    const den = Math.sqrt(e0 * e1);
    const c = den > 1e-8 ? num / den : 0;
    corrs[lag] = c;
    if (c > best) best = c;
  }
  if (best < 0.55) return 0;
  // 取首个局部峰值且 >= 0.88 * 全局最大峰的较短延迟，抑制半频（f0/2）八度误判
  const gate = best * 0.88;
  let chosen = 0;
  for (let lag = minLag + 1; lag < maxLag; lag++) {
    if (corrs[lag] >= gate && corrs[lag] >= corrs[lag - 1] && corrs[lag] >= corrs[lag + 1]) {
      chosen = lag;
      break;
    }
  }
  if (!chosen) {
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (corrs[lag] === best) { chosen = lag; break; }
    }
  }
  // 抛物线插值细化峰值位置
  let exactLag = chosen;
  if (chosen > minLag && chosen < maxLag) {
    const a = corrs[chosen - 1];
    const b = corrs[chosen];
    const c = corrs[chosen + 1];
    const denom = a - 2 * b + c;
    if (Math.abs(denom) > 1e-9) {
      const delta = 0.5 * (a - c) / denom;
      if (Math.abs(delta) < 1) exactLag = chosen + delta;
    }
  }
  return exactLag > 0 ? sampleRate / exactLag : 0;
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * 纯函数：检测单声道 float32 PCM 中由长静音隔开的多段有声片段基频（F0）跨度是否异常。
 * @returns {{ ok:boolean, singleSpeaker:boolean, segments:Array<{startSec:number,endSec:number,f0Hz:number,voicedFrames:number}>, minF0:number, maxF0:number, pitchRatio:number, ratioThreshold:number, warning:string }}
 */
export function analyzeVoiceConsistency(
  pcm,
  sampleRate = 16000,
  {
    minSilenceSec = 0.35,
    minSegmentSec = 0.5,
    minF0Hz = 70,
    maxF0Hz = 380,
    ratioThreshold = 1.6,
    minVoicedFrames = 5,
  } = {},
) {
  const empty = { ok: true, singleSpeaker: true, segments: [], minF0: 0, maxF0: 0, pitchRatio: 1, ratioThreshold, warning: '' };
  if (!pcm || pcm.length < Math.floor(sampleRate * minSegmentSec)) return empty;
  const hop = Math.max(160, Math.round(sampleRate * 0.02));
  const winLen = Math.max(hop * 2, Math.round(sampleRate * 0.04));
  const nFrames = Math.floor(pcm.length / hop);
  if (nFrames < 5) return empty;

  const rms = new Float32Array(nFrames);
  let peakRms = 0;
  for (let i = 0; i < nFrames; i++) {
    const r = frameRms(pcm, i * hop, hop);
    rms[i] = r;
    if (r > peakRms) peakRms = r;
  }
  if (peakRms < 0.005) return empty;
  const silenceThr = Math.max(peakRms * 0.06, 0.004);
  const gapFrames = Math.max(1, Math.round(minSilenceSec / (hop / sampleRate)));
  const minSegFrames = Math.max(1, Math.round(minSegmentSec / (hop / sampleRate)));

  // 按 >= minSilenceSec 静音切分活跃片段
  const rawSegs = [];
  let inSeg = false;
  let segStart = 0;
  let silentRun = 0;
  for (let i = 0; i < nFrames; i++) {
    if (rms[i] > silenceThr) {
      if (!inSeg) { inSeg = true; segStart = i; }
      silentRun = 0;
    } else if (inSeg) {
      silentRun++;
      if (silentRun >= gapFrames) {
        const segEnd = i - silentRun + 1;
        if (segEnd - segStart >= minSegFrames) rawSegs.push([segStart, segEnd]);
        inSeg = false;
        silentRun = 0;
      }
    }
  }
  if (inSeg) {
    const segEnd = nFrames - silentRun;
    if (segEnd - segStart >= minSegFrames) rawSegs.push([segStart, segEnd]);
  }
  if (rawSegs.length < 2) return empty;

  const segments = [];
  for (const [f0, f1] of rawSegs) {
    const f0s = [];
    for (let i = f0; i < f1; i++) {
      if (rms[i] <= silenceThr * 1.2) continue;
      const hz = estimateFrameF0(pcm, i * hop, winLen, sampleRate, minF0Hz, maxF0Hz);
      if (hz >= minF0Hz && hz <= maxF0Hz) f0s.push(hz);
    }
    if (f0s.length < minVoicedFrames) continue;
    segments.push({
      startSec: Number(((f0 * hop) / sampleRate).toFixed(2)),
      endSec: Number(((f1 * hop) / sampleRate).toFixed(2)),
      f0Hz: Number(median(f0s).toFixed(1)),
      voicedFrames: f0s.length,
    });
  }
  if (segments.length < 2) return { ...empty, segments };
  const vals = segments.map((s) => s.f0Hz);
  const minF0 = Math.min(...vals);
  const maxF0 = Math.max(...vals);
  const pitchRatio = minF0 > 0 ? Number((maxF0 / minF0).toFixed(2)) : 1;
  const contaminated = pitchRatio > ratioThreshold;
  const warning = contaminated
    ? `参考声纹疑混入双人/双音域拼接（${segments.map((s) => `${s.startSec}-${s.endSec}s:${s.f0Hz}Hz`).join('，')}，音高跨度 ${pitchRatio}x > ${ratioThreshold}x）；请截纯单一说话人段落后再用作参考音`
    : '';
  return {
    ok: !contaminated,
    singleSpeaker: !contaminated,
    segments,
    minF0,
    maxF0,
    pitchRatio,
    ratioThreshold,
    warning,
  };
}

function decodeMono16k(fileAbs) {
  return new Promise((resolve, reject) => {
    execFile(
      'ffmpeg',
      ['-hide_banner', '-v', 'error', '-i', fileAbs, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 30_000, windowsHide: true },
      (err, stdout) => {
        if (err) return reject(err);
        const aligned = stdout.length - (stdout.length % 4);
        const copy = Buffer.from(stdout.subarray(0, aligned));
        resolve(new Float32Array(copy.buffer, copy.byteOffset, aligned / 4));
      },
    );
  });
}

/** 校验参考声纹文件是否为单一音域说话人（支持 wav/flac/mp3 等 ffmpeg 可解格式）。 */
export async function checkVoiceSingleSpeaker(fileAbs, opts = {}) {
  if (!fileAbs || !fs.existsSync(fileAbs)) {
    return { ok: true, skipped: true, singleSpeaker: true, segments: [], minF0: 0, maxF0: 0, pitchRatio: 1, warning: '', reason: '音频文件不存在' };
  }
  try {
    const pcm = await (opts.decode || decodeMono16k)(fileAbs);
    return { skipped: false, ...analyzeVoiceConsistency(pcm, opts.sampleRate || 16000, opts) };
  } catch (e) {
    return { ok: true, skipped: true, singleSpeaker: true, segments: [], minF0: 0, maxF0: 0, pitchRatio: 1, warning: '', reason: '解码失败：' + String((e && e.message) || e).slice(0, 120) };
  }
}

// 规则 11（EP16 #2 R3）：严禁把角色某镜原台词片段用作全局 voice_ref（会触发高 MFCC 精准复读与非匹配句音高分裂）。
const VOICE_CLIP_NAME_RE = /(?:^|[\\/_\-.])(?:shot\d+_|ep\d+_s\d+)|(?:原台词|原声片段|截自第\s*\d+\s*镜)/i;
const hanOnly = (s) => String(s || '').replace(/[^\u4e00-\u9fff]/g, '');

function longestCommonHanSubstr(a, b, minLen = 4) {
  if (a.length < minLen || b.length < minLen) return '';
  let best = '';
  for (let i = 0; i <= a.length - minLen; i++) {
    for (let len = a.length - i; len >= Math.max(minLen, best.length + 1); len--) {
      const sub = a.slice(i, i + len);
      if (b.includes(sub)) { best = sub; break; }
    }
  }
  return best;
}

/**
 * 纯函数：校验参考声纹是否疑似来自单镜原台词片段，或与目标台词文本重叠。
 * @returns {{ ok:boolean, overlapped:boolean, suspiciousSource:boolean, matched:string[], warning:string }}
 */
export function checkVoiceRefOverlap({ voiceRef = '', voiceDesc = '', voiceText = '', shotDialogues = [], minOverlapChars = 4 } = {}) {
  const suspiciousSource = VOICE_CLIP_NAME_RE.test(String(voiceRef || '')) || VOICE_CLIP_NAME_RE.test(String(voiceDesc || ''));
  const vtHan = hanOnly(voiceText);
  const matched = [];
  if (vtHan.length >= 2) {
    for (const d of Array.isArray(shotDialogues) ? shotDialogues : [shotDialogues]) {
      const dHan = hanOnly(d);
      if (!dHan) continue;
      if (dHan === vtHan) { matched.push(vtHan.slice(0, 20)); continue; }
      const sub = longestCommonHanSubstr(vtHan, dHan, minOverlapChars);
      if (sub) matched.push(sub.slice(0, 20));
    }
  }
  const uniq = [...new Set(matched)];
  const overlapped = uniq.length > 0;
  const parts = [];
  if (suspiciousSource) parts.push('参考音文件名或描述疑似截自成片单镜原台词');
  if (overlapped) parts.push(`参考音文本与目标台词重叠（${uniq.slice(0, 3).map((x) => `「${x}」`).join('、')}）`);
  const ok = !suspiciousSource && !overlapped;
  const warning = ok ? '' : `参考声纹纯净度风险（E-006）：${parts.join('；')}。严禁把原台词片段用作全局 voice_ref（易触发复读与非匹配句音高跳变），请换用自然中音区、与台词无重叠的纯净单人干声`;
  return { ok, overlapped, suspiciousSource, matched: uniq, warning };
}
