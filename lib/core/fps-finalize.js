// 成片帧率收尾（Andy：要 30 帧，加 RIFE 插帧，默认用独立版；总导 11-26：出片照旧 24 帧，导出整章时插到 30，1088 裁成 1080）。
// 项目设置 projects.context.export_interp：none（不插，24）| rife（RIFE 独立版 rife-ncnn-vulkan，缺省）| rife-comfyui（ComfyUI 版，没装时退回不插并写明）。
// 只在导出整章的最后一步做：先把高度居中裁到标准档（1088→1080、736→720 等，见 cropTargetHeight），再插帧；音轨原样带上。原地替换（先写临时文件）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { loadConfig, ROOT } from './config.js';
import { Projects } from './db.js';
import { logger } from './logger.js';
import { wrapSrtForBurn, burnSubtitleStyle, burnForceStyle } from './srt-wrap.js';

/**
 * 临时文件换回原文件（11-28 跟进2 报：主成片收尾生成了 .fps_tmp，但没换回去，主文件还是 736 / 24 帧，也没报错）。
 * Windows 上原文件正被读（预览、下载、交付复制）时改名会 EPERM / EBUSY：等一会儿重试，仍不行就整份拷过去再删临时文件；都不行才抛错。
 */
export async function replaceFile(tmp, abs, { tries = 20, waitMs = 500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), fsx = fs } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { fsx.renameSync(tmp, abs); return 'rename'; }
    catch (e) { last = e; if (!/EPERM|EBUSY|EACCES/.test(String(e && e.code) + String(e && e.message))) break; await sleep(waitMs); }
  }
  try { fsx.copyFileSync(tmp, abs); try { fsx.rmSync(tmp, { force: true }); } catch { /* 临时文件删不掉不影响成片 */ } return 'copy'; }
  catch (e) { throw new Error('收尾结果换不回原文件（' + ((last && last.message) || '') + '；拷贝也失败：' + e.message + '），临时文件留在 ' + tmp); }
}

export const EXPORT_INTERP_KEY = 'export_interp';
export const INTERP_MODES = ['none', 'rife', 'rife-comfyui'];
export const TARGET_FPS = 30;
// 标准高度档（11-28 跟进2 报：720P 出片高 736 没裁）。H3 出片高度对齐到 16 的倍数，会比标准档多出几行（1088、736、496）：
// 高度不在档上、且比下面最近一档多出不超过 32 行时，居中裁到那一档；在档上或差太多（不是对齐造成的）就不动。
export const STANDARD_HEIGHTS = [2160, 1440, 1080, 720, 576, 480, 360];
export function cropTargetHeight(h) {
  h = Number(h) || 0;
  if (!h || STANDARD_HEIGHTS.includes(h)) return 0;
  const t = STANDARD_HEIGHTS.find((x) => x < h);
  return t && h - t <= 32 ? t : 0;
}

export function interpModeOf(projectId) {
  const v = (((Projects.get(projectId) || {}).context || {})[EXPORT_INTERP_KEY]) || '';
  return INTERP_MODES.includes(v) ? v : 'rife';
}

export function rifePaths(cfg = loadConfig()) {
  const r = (cfg && cfg.rife) || {};
  const root = r.root || 'C:/tmp_infinite_creation/tools/rife/rife-ncnn-vulkan-20221029-windows';
  return { exe: r.exe || path.join(root, 'rife-ncnn-vulkan.exe'), model: r.model || path.join(root, 'rife-v4.6'), gpu: r.gpu == null ? 0 : Number(r.gpu) };
}
export const rifeAvailable = (cfg) => { const p = rifePaths(cfg); return fs.existsSync(p.exe) && fs.existsSync(p.model); };

/**
 * 计算 rife-ncnn-vulkan 输出帧与输入帧的精确映射（k = 0..m-1 → t = k * (n - 1) / (m - 1)）。
 */
export function rifeOutputFrameMap(n, m) {
  const N = Number(n) || 0;
  const M = Number(m) || 0;
  if (N < 2 || M < 1) return [];
  const out = [];
  for (let k = 0; k < M; k++) {
    const t = M <= 1 ? 0 : (k * (N - 1)) / (M - 1);
    const i = Math.min(Math.floor(t), N - 2);
    out.push({ k, t, i, frac: t - i });
  }
  return out;
}

/**
 * 纯函数：根据硬切左帧索引列表（0-based，切点位于 (i, i+1) 之间），规划应净替换的输出帧。
 * 同时覆盖 t_nm = k * N / M 与 t_nm1 = k * (N - 1) / (M - 1)，消除长视频累积漂移漏换。
 */
export function planRifeCutReplacements(cutIndices, n, m, { eps = 1e-3 } = {}) {
  const N = Number(n) || 0;
  const M = Number(m) || 0;
  if (N < 2 || M < 2) return { cutsProtected: 0, replacements: [] };
  const cutSet = new Set((cutIndices || []).map((x) => Number(x)).filter((x) => Number.isInteger(x) && x >= 0 && x <= N - 2));
  const replacements = [];
  const hitCuts = new Set();
  for (let k = 0; k < M; k++) {
    const tNm = (k * N) / M;
    const tNm1 = (k * (N - 1)) / (M - 1);
    const iLo = Math.max(0, Math.floor(Math.min(tNm, tNm1) - eps));
    const iHi = Math.min(N - 2, Math.floor(Math.max(tNm, tNm1) + eps));
    let hit = -1;
    for (let ci = iLo; ci <= iHi; ci++) {
      if (cutSet.has(ci)) { hit = ci; break; }
    }
    if (hit < 0) continue;
    hitCuts.add(hit);
    replacements.push({
      k,
      i: hit,
      frac: tNm - hit,
      srcIdx: tNm < hit + 0.5 ? hit : hit + 1,
    });
  }
  return { cutsProtected: hitCuts.size, replacements };
}

export function scdetFixScriptPath(cfg = loadConfig()) {
  const r = (cfg && cfg.rife) || {};
  return process.env.IC_RIFE_SCDET_SCRIPT || r.scdetScript || path.join(ROOT, 'tools', 'rife_scdet_fix.py');
}

export function scdetFixPython(cfg = loadConfig()) {
  const r = (cfg && cfg.rife) || {};
  return process.env.IC_RIFE_SCDET_PYTHON || r.python || 'python';
}

/**
 * 调用 tools/rife_scdet_fix.py 执行切镜检测与跨切输出帧净替换（CPU 确定性，零 GPU 占用）。
 */
export async function runRifeScdetFix(inDir, outDir, { python = scdetFixPython(), script = scdetFixScriptPath(), timeout = 1200000 } = {}) {
  const stdout = await run(python, ['-X', 'utf8', script, '--in-dir', inDir, '--out-dir', outDir], timeout);
  const parsed = JSON.parse(String(stdout || '').trim() || '{}');
  if (!parsed || parsed.ok === false) throw new Error('切镜防闪脚本返回异常');
  return parsed;
}

function run(bin, args, timeout = 3600000, cwd = undefined) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...(cwd ? { cwd } : {}) }, (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).slice(-600))) : resolve(String(stdout || ''))));
  });
}

/** 导出文件对应的无字幕母带与同名字幕文件（EP26 Rule 15：先无字幕 RIFE 插帧，再一次性压硬字幕）。 */
export function sidecarPathsFor(abs) {
  const s = String(abs || '');
  const isNosub = /_nosub\.[^./\\]+$/i.test(s);
  return {
    isNosub,
    nosubAbs: isNosub ? s : s.replace(/(\.[^./\\]+)$/, '_nosub$1'),
    srtAbs: (isNosub ? s.replace(/_nosub(\.[^./\\]+)$/i, '$1') : s).replace(/\.[^./\\]+$/, '.srt'),
  };
}

function prepareBurnSubtitle(srtText, width, height) {
  const subDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-sub-'));
  const subStyle = burnSubtitleStyle(width, height);
  fs.writeFileSync(path.join(subDir, 'sub.srt'), wrapSrtForBurn(srtText, subStyle.maxUnits), 'utf8');
  return { subDir, vf: "subtitles=sub.srt:force_style='" + burnForceStyle(subStyle) + "'" };
}

export async function probe(abs) {
  const out = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'json', abs], 60000);
  const s = (JSON.parse(out).streams || [])[0] || {};
  const [a, b] = String(s.r_frame_rate || '0/1').split('/').map(Number);
  return { width: Number(s.width) || 0, height: Number(s.height) || 0, fps: b ? a / b : 0 };
}

/**
 * 导出文件收尾：高度裁到标准档（1088→1080、736→720）、按项目设置插到 30 帧。返回 { cropped, interp, mode, note }。
 * runGpu：拿 GPU 的包装（RIFE 用显卡，和出片抢卡时排队）；不给就直接跑。
 */
export async function finalizeExport(projectId, abs, { report = () => {}, runGpu = (fn) => fn(), isAborted = () => false, interp = true, scdetFix = null, rifeRun = null } = {}) {
  // interp=false：只裁边不插帧（网页导出先只裁，插帧另起后台任务排在出片后面，见 export 路由）
  const mode = interp ? interpModeOf(projectId) : 'none';
  const info = await probe(abs);
  const cropH = cropTargetHeight(info.height);
  const crop = cropH > 0;
  const cropTxt = crop ? '裁 ' + info.height + '→' + cropH : '';
  const wantInterp = mode !== 'none' && info.fps > 0 && Math.abs(info.fps - TARGET_FPS) > 0.5;
  if (!crop && !wantInterp) return { cropped: false, interp: false, mode, note: '不用处理（' + info.height + 'p ' + info.fps.toFixed(2) + 'fps）' };
  const cropVf = crop ? 'crop=iw:' + cropH + ':0:(ih-' + cropH + ')/2' : '';
  const tmpOut = abs.replace(/(\.[^.]+)$/, '.fps_tmp$1');
  let rifeErr = '';
  if (wantInterp && mode === 'rife' && rifeAvailable()) {
    const p = rifePaths();
    const side = sidecarPathsFor(abs);
    const hasSrt = !side.isNosub && fs.existsSync(side.srtAbs);
    const srtText = hasSrt ? fs.readFileSync(side.srtAbs, 'utf8') : '';
    const hasSubContent = hasSrt && /\d+:\d+:\d+/.test(srtText);
    const hasCleanSource = hasSubContent && fs.existsSync(side.nosubAbs);
    let legacySubWarn = '';
    if (hasSubContent && !hasCleanSource) {
      legacySubWarn = '（警告：未找到无字幕母带 _nosub.mp4，已烧字幕插帧可能产生残影）';
      logger.warn('未找到无字幕母带 _nosub.mp4，当前对已烧字幕画面插帧（快速横摇/字幕边界可能产生残影）', { projectId, file: path.basename(abs) });
    }
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ic_rife_'));
    const inDir = path.join(work, 'in'); const outDir = path.join(work, 'out');
    fs.mkdirSync(inDir); fs.mkdirSync(outDir);
    let subDir = '';
    let tmpNosub = '';
    try {
      if (hasCleanSource) {
        const nosubInfo = await probe(side.nosubAbs);
        const nosubCropH = cropTargetHeight(nosubInfo.height);
        const nosubCrop = nosubCropH > 0;
        const outW = nosubInfo.width || info.width;
        const outH = nosubCrop ? nosubCropH : (nosubInfo.height || info.height);
        // 若 _nosub.mp4 已经是 30fps（例如先单独插过无字幕母带），直接 CPU 压硬字幕，省一次 GPU RIFE
        if (nosubInfo.fps > 0 && Math.abs(nosubInfo.fps - TARGET_FPS) <= 0.5) {
          const burn = prepareBurnSubtitle(srtText, outW, outH);
          subDir = burn.subDir;
          const vf = (nosubCrop ? 'crop=iw:' + nosubCropH + ':0:(ih-' + nosubCropH + ')/2,' : '') + burn.vf;
          report({ phase: '插帧', detail: '无字幕母带已 ' + TARGET_FPS + 'fps，直接压制硬字幕' });
          await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', side.nosubAbs, '-vf', vf, '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'copy', tmpOut], 3600000, subDir);
          await replaceFile(tmpOut, abs);
          return { cropped: nosubCrop, interp: true, mode, failed: false, usedCleanSource: true, burnedSubtitles: true, note: '无字幕母带已 ' + TARGET_FPS + 'fps，直接压制锐利硬字幕' + (nosubCrop ? '，裁 ' + nosubInfo.height + '→' + nosubCropH : '') };
        }
        const nosubCropVf = nosubCrop ? 'crop=iw:' + nosubCropH + ':0:(ih-' + nosubCropH + ')/2' : '';
        const nosubCropTxt = nosubCrop ? '裁 ' + nosubInfo.height + '→' + nosubCropH : '';
        report({ phase: '插帧', detail: '从无字幕母带拆帧' + (nosubCrop ? '（同时' + nosubCropTxt + '）' : '') });
        await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', side.nosubAbs, ...(nosubCropVf ? ['-vf', nosubCropVf] : []), '-fps_mode', 'passthrough', path.join(inDir, '%08d.png')]);
        const n = fs.readdirSync(inDir).length;
        const target = Math.round(n * TARGET_FPS / nosubInfo.fps);
        if (isAborted()) throw new Error('已停止');
        report({ phase: '插帧', detail: 'RIFE 独立版（无字幕母带） ' + n + ' → ' + target + ' 帧' });
        await runGpu(() => (typeof rifeRun === 'function'
          ? rifeRun(inDir, outDir, target, p)
          : run(p.exe, ['-i', inDir, '-o', outDir, '-m', p.model, '-g', String(p.gpu), '-n', String(target), '-f', '%08d.png'])));
        let scdet = null;
        let scdetNote = '';
        const fixFn = typeof scdetFix === 'function'
          ? scdetFix
          : (scdetFix === false ? null : (fs.existsSync(scdetFixScriptPath()) ? (a, b) => runRifeScdetFix(a, b) : null));
        if (fixFn) {
          try {
            report({ phase: '插帧', detail: '切镜防闪检测与跨切帧净替换' });
            scdet = await fixFn(inDir, outDir);
            const cutN = Number(scdet && scdet.cuts_protected) || 0;
            const repN = Number(scdet && scdet.total_replaced) || 0;
            const ghostInN = Number(scdet && scdet.ghost_in_cleaned) || 0;
            const inner = [];
            if (repN > 0) inner.push('替换 ' + repN + ' 帧');
            if (ghostInN > 0) inner.push('净化 ' + ghostInN + ' 帧原片鬼影');
            scdetNote = '，已防护 ' + cutN + ' 处切镜防闪' + (inner.length ? '（' + inner.join('，') + '）' : '');
            report({ phase: '插帧', detail: '已防护 ' + cutN + ' 处切镜防闪' + (inner.length ? '（' + inner.join('，') + '）' : '') });
          } catch (se) {
            const msg = String((se && se.message) || se).slice(0, 120);
            logger.warn('RIFE 切镜防闪保护未执行', { projectId, file: path.basename(abs), error: msg });
            scdetNote = '（切镜防闪未执行：' + msg + '）';
          }
        }
        const burn = prepareBurnSubtitle(srtText, outW, outH);
        subDir = burn.subDir;
        tmpNosub = side.nosubAbs.replace(/(\.[^.]+)$/, '.fps_tmp$1');
        report({ phase: '插帧', detail: '编码 30fps（同步压制锐利硬字幕）' });
        await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(TARGET_FPS), '-i', path.join(outDir, '%08d.png'), '-i', side.nosubAbs, '-map', '0:v', '-map', '1:a?', '-vf', burn.vf, '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-shortest', tmpOut], 3600000, subDir);
        report({ phase: '插帧', detail: '编码 30fps（无字幕母带）' });
        await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(TARGET_FPS), '-i', path.join(outDir, '%08d.png'), '-i', side.nosubAbs, '-map', '0:v', '-map', '1:a?', '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-shortest', tmpNosub]);
        await replaceFile(tmpOut, abs);
        await replaceFile(tmpNosub, side.nosubAbs);
        return { cropped: nosubCrop, interp: true, mode, failed: false, usedCleanSource: true, burnedSubtitles: true, ...(scdet ? { scdet } : {}), note: 'RIFE 独立版插到 30fps（先插帧后压锐利硬字幕）' + (nosubCrop ? '，' + nosubCropTxt : '') + scdetNote };
      }
      report({ phase: '插帧', detail: '拆帧' + (crop ? '（同时' + cropTxt + '）' : '') });
      await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', abs, ...(cropVf ? ['-vf', cropVf] : []), '-fps_mode', 'passthrough', path.join(inDir, '%08d.png')]);
      const n = fs.readdirSync(inDir).length;
      const target = Math.round(n * TARGET_FPS / info.fps);
      if (isAborted()) throw new Error('已停止');
      report({ phase: '插帧', detail: 'RIFE 独立版 ' + n + ' → ' + target + ' 帧' });
      await runGpu(() => (typeof rifeRun === 'function'
        ? rifeRun(inDir, outDir, target, p)
        : run(p.exe, ['-i', inDir, '-o', outDir, '-m', p.model, '-g', String(p.gpu), '-n', String(target), '-f', '%08d.png'])));
      let scdet = null;
      let scdetNote = '';
      const fixFn = typeof scdetFix === 'function'
        ? scdetFix
        : (scdetFix === false ? null : (fs.existsSync(scdetFixScriptPath()) ? (a, b) => runRifeScdetFix(a, b) : null));
      if (fixFn) {
        try {
          report({ phase: '插帧', detail: '切镜防闪检测与跨切帧净替换' });
          scdet = await fixFn(inDir, outDir);
          const cutN = Number(scdet && scdet.cuts_protected) || 0;
          const repN = Number(scdet && scdet.total_replaced) || 0;
          const ghostInN = Number(scdet && scdet.ghost_in_cleaned) || 0;
          const inner = [];
          if (repN > 0) inner.push('替换 ' + repN + ' 帧');
          if (ghostInN > 0) inner.push('净化 ' + ghostInN + ' 帧原片鬼影');
          scdetNote = '，已防护 ' + cutN + ' 处切镜防闪' + (inner.length ? '（' + inner.join('，') + '）' : '');
          report({ phase: '插帧', detail: '已防护 ' + cutN + ' 处切镜防闪' + (inner.length ? '（' + inner.join('，') + '）' : '') });
        } catch (se) {
          const msg = String((se && se.message) || se).slice(0, 120);
          logger.warn('RIFE 切镜防闪保护未执行', { projectId, file: path.basename(abs), error: msg });
          scdetNote = '（切镜防闪未执行：' + msg + '）';
        }
      }
      report({ phase: '插帧', detail: '编码 30fps' });
      await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(TARGET_FPS), '-i', path.join(outDir, '%08d.png'), '-i', abs, '-map', '0:v', '-map', '1:a?', '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-shortest', tmpOut]);
      await replaceFile(tmpOut, abs);
      return { cropped: crop, interp: true, mode, failed: false, usedCleanSource: false, burnedSubtitles: false, ...(scdet ? { scdet } : {}), note: 'RIFE 独立版插到 30fps' + (crop ? '，' + cropTxt : '') + scdetNote + legacySubWarn };
    } catch (e) {
      // 插帧没跑成（只跑文本的任务里不许用显卡、RIFE 出错等）：退回只裁，写明原因，成片照样出
      rifeErr = String((e && e.message) || e).slice(0, 200);
      logger.warn('RIFE 插帧失败，退回只裁', { projectId, file: path.basename(abs), error: rifeErr });
      try { fs.rmSync(tmpOut, { force: true }); } catch { /* 没有临时文件 */ }
      if (tmpNosub) { try { fs.rmSync(tmpNosub, { force: true }); } catch { /* 没有临时文件 */ } }
    } finally {
      if (subDir) { try { fs.rmSync(subDir, { recursive: true, force: true }); } catch { /* 临时目录删不掉不影响成片 */ } }
      try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* 临时目录删不掉不影响成片 */ }
    }
  }
  // 不插帧 / RIFE 不可用（ComfyUI 版没装、独立版文件不在）：只裁到标准档，帧率不动，写明原因
  const why = rifeErr ? 'RIFE 插帧没跑成（' + rifeErr + '），这次没插帧' : mode === 'none' ? '项目设置为不插帧' : mode === 'rife-comfyui' ? 'RIFE ComfyUI 版还没装，这次没插帧' : 'RIFE 独立版文件不在，这次没插帧';
  const failed = !!rifeErr;   // 要插帧却没插成：调用方要当失败处理，不能报完成
  if (!crop) return { cropped: false, interp: false, mode, failed, note: why };
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', abs, '-vf', cropVf, '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'copy', tmpOut]);
  await replaceFile(tmpOut, abs);
  return { cropped: true, interp: false, mode, failed, note: why + '；' + cropTxt };
}
