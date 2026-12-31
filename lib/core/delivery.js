// 交付目录：某章成片导出成功后，按项目设置把主成片（export_path）复制成 <交付目录>\EP<N>.mp4。
// 调用点：lib/agent/tools.js hAssembleVideo（Agent / 阶段任务 / 换配乐重合成都走它）、
//         app/api/projects/[id]/export/route.js（手动「导出」，平行实现）。
// 只报错、不拦：本函数永不抛异常，失败只写日志并返回 status:'failed'，调用方不改合成结果。
// 不提交任务、不碰数据库写入；只读 projects.context 的 delivery_dir / delivery_enabled。
import fs from 'node:fs';
import path from 'node:path';
import { Projects, Shots, ShotVideos } from './db.js';
import { projectDir } from './config.js';
import { resolveProjectPath } from './refs.js';
import { logger } from './logger.js';
import { readDeliverySettings, chapterNumberFromTitle } from './project-ui-settings.js';
import { deliverFileToDir } from './delivery-copy.js';
import { runAudioQa, dupQaFindings } from './audio-qa.js';
import { runFrameQa } from './frame-qa.js';
import { upscaleFileLocal1080p } from './upscale2k.js';
import { execFile } from 'node:child_process';

export function deliveryLogPath(projectId) {
  return path.join(projectDir(projectId), 'logs', 'delivery.jsonl');
}

function appendLog(projectId, entry) {
  try {
    const file = deliveryLogPath(projectId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');
  } catch (e) {
    logger.error('交付日志写入失败', { projectId, error: e && e.message });
  }
}

// 最近 n 条交付记录（新→旧），给「运行状态」卡片显示「交付失败」用
export function readDeliveryLog(projectId, n = 10) {
  let text = '';
  try { text = fs.readFileSync(deliveryLogPath(projectId), 'utf8'); } catch { return []; }
  const lines = text.split('\n').filter((l) => l.trim());
  const out = [];
  for (let i = lines.length - 1; i >= 0 && out.length < n; i--) {
    try { out.push(JSON.parse(lines[i])); } catch { /* 跳过坏行 */ }
  }
  return out;
}

/**
 * @returns {Promise<{status:'ok'|'failed'|'skipped', ep:number|null, reason?:string, error?:string, result?:object}>}
 */
export async function deliverChapterExport({ projectId, chapterTitle, exportRel, source = '', skipAudioQa = false, deps = {} }) {
  try {
    const project = Projects.get(projectId);
    if (!project) return { status: 'skipped', ep: null, reason: '项目不存在' };
    const settings = readDeliverySettings(project);
    // 跳过也记一条（12-10 第9章导出后没交付、日志里查不到原因）
    const skip = (reason) => { appendLog(projectId, { at: new Date().toISOString(), projectId, chapter: String(chapterTitle || ''), exportRel: String(exportRel || ''), source, status: 'skipped', reason }); return { status: 'skipped', ep: null, reason }; };
    if (!settings.enabled) return skip('交付未启用');
    if (!settings.dir) return skip('未设置交付目录');
    const ep = chapterNumberFromTitle(chapterTitle);
    const base = { at: new Date().toISOString(), projectId, projectName: project.name, chapter: String(chapterTitle || ''), ep, exportRel: String(exportRel || ''), source };
    if (ep == null) {
      const entry = { ...base, status: 'skipped', reason: '章名不是「第N章」，不交付' };
      appendLog(projectId, entry);
      logger.info('交付跳过：章名解析不到「第N章」', { projectId, chapter: chapterTitle });
      return { status: 'skipped', ep: null, reason: entry.reason };
    }
    // 整章完整才交付（总导 12-05：测试项目大多只出了几个单镜，导出一章会把主交付里完整的旧片覆盖成残片）：
    // 本章每个在用镜都已出片并选了片，才写交付；缺片的章照常导出，只留在 exports，不覆盖交付目录
    const miss = (deps.chapterGaps || chapterGaps)(projectId, chapterTitle);
    if (miss.length) {
      const entry = { ...base, status: 'skipped', step: 'complete', reason: '本章还有 ' + miss.length + ' 镜没出片或没选片，成片只留在 exports、不写交付：' + miss.slice(0, 20).map((x) => '第' + x.idx + '镜（' + x.why + '）').join('、') };
      appendLog(projectId, entry);
      logger.warn('交付跳过：' + entry.reason, { projectId, chapter: chapterTitle });
      return { status: 'skipped', ep, reason: entry.reason, missing: miss };
    }
    let srcAbs = resolveProjectPath(projectId, exportRel);
    if (!srcAbs) {
      const entry = { ...base, status: 'failed', step: 'validate', error: '成片路径非法：' + exportRel };
      appendLog(projectId, entry);
      logger.error('交付失败', entry);
      return { status: 'failed', ep, error: entry.error };
    }
    // 交付前音轨核对（总导 12-04，EP1–30 审查 P11、EP19 整段重复）：重复、缺句、分镜外人声没过就不交付；ASR 失败只报不拦
    if (!skipAudioQa) {
      const qa = await (deps.runAudioQa || runAudioQa)({ projectId, chapterTitle, srcAbs, projectDirAbs: projectDir(projectId) });
      if (qa && qa.reasons && qa.reasons.length) logger.warn('交付前音轨核对：' + qa.reasons.join('；'), { projectId, chapter: chapterTitle, file: qa.file || '' });
      // 同框同一人出现两次（出片验收「重复」没过）也不交付
      const dq = await (deps.dupQaFindings || dupQaFindings)({ projectId, chapterTitle, projectDirAbs: projectDir(projectId) });
      if (dq && dq.block) {
        const entry = { ...base, status: 'failed', step: 'dup_qa', error: '选用片里有同一个人出现两次（出片验收「重复」没过），没交付：' + dq.items.map((x) => '第' + x.idx + '镜 ' + x.note).join('；') };
        appendLog(projectId, entry);
        return { status: 'failed', ep, error: entry.error, dupQa: dq };
      }
      // 白屏（总导 12-11：EP17 白屏 2–3 秒进了成片）：连续 ≥1.5 秒拦，短的只记
      let fq = null;
      try { fq = await (deps.runFrameQa || runFrameQa)(srcAbs); } catch (e) { logger.warn('交付前白屏检查失败（只报不拦）：' + e.message, { projectId, chapter: chapterTitle }); }
      if (fq && fq.warn && fq.warn.length) logger.warn('交付前白屏检查：短白帧 ' + fq.warn.join('；'), { projectId, chapter: chapterTitle });
      if (fq && fq.block) {
        const entry = { ...base, status: 'failed', step: 'frame_qa', error: '成片里有白屏，没交付：' + fq.reasons.join('；') };
        appendLog(projectId, entry);
        return { status: 'failed', ep, error: entry.error, frameQa: fq };
      }
      if (qa && qa.block) {
        const entry = { ...base, status: 'failed', step: 'audio_qa', error: '音轨核对没过，没交付：' + qa.reasons.join('；'), audioQa: qa.file || '' };
        appendLog(projectId, entry);
        return { status: 'failed', ep, error: entry.error, audioQa: qa };
      }
    }
    // 交付规格（总导 12-05：EP1 交成 720p、EP2 是 1080p）：统一 1920×1080、30 帧；
    // delivery_upscale='local_1080p' 时优先直通本地 RTX 5090 Real-ESRGAN 1080p AI 超分（并校验 1920×1080 @ 30fps）
    let specNote = '';
    if (!settings.preview) try { const fixed = await (deps.ensureSpec || ensureDeliverySpec)(srcAbs, { upscale: settings.upscale, projectId }); if (fixed !== srcAbs) { specNote = settings.upscale === 'local_1080p' ? '交付前经本地 1080p AI 超分并核验 1920×1080/30 帧' : '交付前转成 1920×1080/30 帧'; srcAbs = fixed; } } catch (e) { logger.warn('交付规格核对失败，按原片交：' + e.message); }
    // 覆盖下来的旧 EP 归档到 IC 项目自己的 exports\交付归档（交付目录里只放 EPn.mp4）
    // 预出片也交到 <交付目录>\EP<N>.mp4（Andy 12-14「我先过一遍，放在交付目录，不要放其他地方」）：只这一处；预出片只是不转 1080/30、按原尺寸交
    const deliveryDir = settings.dir;
    const r = await deliverFileToDir({ deliveryDir, ep, srcAbs, suffix: '', archiveDir: path.join(projectDir(projectId), 'exports', '交付归档') });
    const entry = {
      ...base,
      status: r.ok ? 'ok' : 'failed',
      step: r.step,
      deliveryDir,
      preview: settings.preview || undefined,
      target: r.target,
      sourceSha: r.sourceSha,
      previousSha: r.previousSha,
      archivePath: r.archivePath,
      finalSha: r.finalSha,
      unchanged: r.unchanged,
      error: r.error,
    };
    appendLog(projectId, entry);
    if (r.ok) logger.info('交付完成 EP' + ep, { projectId, target: r.target, sha256: r.finalSha, archive: r.archivePath || '', unchanged: r.unchanged });
    else logger.error('交付失败 EP' + ep, { projectId, step: r.step, error: r.error });
    return r.ok ? { status: 'ok', ep, result: r } : { status: 'failed', ep, error: r.error, result: r };
  } catch (e) {
    const error = e && e.message ? e.message : String(e);
    try { logger.error('交付异常', { projectId, chapter: chapterTitle, error }); } catch { /* noop */ }
    return { status: 'failed', ep: null, error };
  }
}

/** 本章在用镜里没出片 / 没选片的：[{ shot_id, idx, why }]（作废镜不算）。 */
export function chapterGaps(projectId, chapterTitle) {
  const out = [];
  for (const s of Shots.list(projectId).filter((x) => x.chapter === chapterTitle && x.status !== 'obsolete')) {
    if (s.status !== 'done' || !String(s.video_path || '').trim()) { out.push({ shot_id: s.id, idx: s.idx, why: '没出片' }); continue; }
    const vids = ShotVideos.listByShot(s.id);
    if (vids.length && !vids.some((v) => v.selected)) out.push({ shot_id: s.id, idx: s.idx, why: '没选片' });
  }
  return out;
}

/** 交付规格：1920×1080、30 帧。不符就转一份 <原名>_1080p30.mp4（scale 铺满＋居中裁边，lanczos，字幕已压在画面里一起放大），返回要交的文件。 */
// 异步：整集转 1080p30 要几分钟，同步跑会卡住 4610（12-13）
const execFileAsync = (cmd, args, opts = {}) => new Promise((resolve, reject) => execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, windowsHide: true, ...opts }, (e, so) => (e ? reject(e) : resolve(String(so || '')))));
export async function ensureDeliverySpec(srcAbs, { width = 1920, height = 1080, fps = 30, upscale = 'lanczos', projectId = '', deps = {} } = {}) {
  const probeFn = deps.probe || (async (fileAbs) => {
    const out = (await execFileAsync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'csv=p=0', fileAbs])).trim().split(',');
    const [w, h] = [Number(out[0]), Number(out[1])];
    const [a, b] = String(out[2] || '0/1').split('/').map(Number);
    return { width: w, height: h, fps: b ? a / b : 0 };
  });
  const ffmpegFn = deps.ffmpeg || ((args) => execFileAsync('ffmpeg', args, { timeout: 30 * 60 * 1000 }));
  const info = await probeFn(srcAbs);
  if (info.width === width && info.height === height && Math.abs(info.fps - fps) < 0.01) return srcAbs;
  if (upscale === 'local_1080p' && width === 1920 && height === 1080) {
    try {
      const up = await (deps.upscaleLocal || upscaleFileLocal1080p)(projectId, srcAbs, { resolution: '1080p' });
      const outAbs = up && up.outputAbs;
      if (outAbs) {
        const upInfo = await probeFn(outAbs);
        if (upInfo.width === width && upInfo.height === height) {
          if (Math.abs(upInfo.fps - fps) < 0.01) return outAbs;
          const fpsDst = outAbs.replace(/\.mp4$/i, '') + '_' + height + 'p' + fps + '.mp4';
          await ffmpegFn(['-hide_banner', '-loglevel', 'error', '-y', '-i', outAbs, '-vf', 'fps=' + fps + ',format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'copy', '-movflags', '+faststart', fpsDst]);
          return fpsDst;
        }
        logger.warn('交付直通：本地超分结果分辨率不符，回退 lanczos', { projectId, file: path.basename(outAbs), got: upInfo.width + 'x' + upInfo.height });
      }
    } catch (e) {
      logger.warn('交付直通：本地 1080p AI 超分失败或不可用，回退 lanczos 放大', { projectId, file: path.basename(srcAbs), error: String((e && e.message) || e).slice(0, 200) });
    }
  }
  const dst = srcAbs.replace(/\.mp4$/i, '') + '_' + height + 'p' + fps + '.mp4';
  await ffmpegFn(['-hide_banner', '-loglevel', 'error', '-y', '-i', srcAbs, '-vf', 'scale=' + width + ':' + height + ':force_original_aspect_ratio=increase:flags=lanczos,crop=' + width + ':' + height + ',fps=' + fps + ',format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'copy', '-movflags', '+faststart', dst]);
  return dst;
}
