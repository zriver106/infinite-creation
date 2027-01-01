// SwotAtmk/infinite-creation · 开源地址 https://github.com/SwotAtmk/infinite-creation
import { applyPanelOverlays } from '@/lib/core/panel-overlay.js';
import { writeExportTimeline } from '@/lib/core/export-timeline.js';
import { probeVideoInfo } from '@/lib/core/ffmpeg.js';
import { NextResponse } from 'next/server';
import { pendingClipQa } from '@/lib/agent/clip-qa.js';
import { newerUnselected, newerUnselectedText } from '@/lib/core/newer-candidate.js';
import fs from 'node:fs';
import { Shots, ShotVideos, Projects, Chapters, Assets, resolveProjectPath, slugify, uid, mergeVideos, resolveSubtitles, deliverChapterExport, chapterMusicForMerge, logSubmitRequest } from '@/lib/core/index.js';
import { assemblyInputsFor, carryLeadInVoice } from '@/lib/core/lead-in.js';
import { devoiceSilentShots } from '@/lib/core/silent-voice.js';
import { runInlineJob } from '@/lib/agent/index.js';
import { finalizeExport } from '@/lib/core/fps-finalize.js';
import { sharedFirstFrameRuns, sharedFirstFrameWarnText } from '@/lib/core/camera-plate.js';
import { startExportInterp, exportNeedsInterp } from '@/lib/agent/export-interp.js';
import path from 'node:path';
import { staleLeadInsOf, staleLeadInText } from '@/lib/agent/lead-in-ctx.js';
import { pruneOlderChapterExports } from '@/lib/core/export-prune.js';
import { broadcast } from '@/lib/ws.js';
import { Jobs } from '@/lib/core/index.js';
import { deployWindow } from '@/lib/core/deploy-window.js';
import { watchWindowExports } from '@/lib/agent/window-resubmit.js';
import { checkStaleForExport } from '@/lib/core/storyboard-stale.js';
import { staleLeadIns } from '@/lib/core/lead-in-stale.js';
import { assertAssembleGate, assembleGateReport, assembleGateReportNeeded, assembleGateWarnText, pendingChaptersText, ASSEMBLE_GATE_CODE } from '@/lib/core/dialogue-d-gate.js';
import { checkChapterBgmReady } from '@/lib/core/chapter-music.js';

export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  try {
    const body = await req.json().catch(() => ({}));
    // 只重跑插帧（11-28）：{ action:'finalize', export_path:'exports/xxx.mp4', chapter? }——给已导出的成片补插 30 帧（同名 _nosub 一起），排在出片后面；
    // 带 chapter 时插完重新交付。立即返回，进度看 export-interp 任务。
    if (body && body.action === 'finalize') {
      const rel = String(body.export_path || '').split(String.fromCharCode(92)).join('/');
      if (!/^exports\/[^/]+\.mp4$/.test(rel) || !fs.existsSync(resolveProjectPath(id, rel))) return NextResponse.json({ error: 'export_path 要是本项目 exports/ 下存在的 mp4' }, { status: 400 });
      const nos = rel.replace(/(\.[^.]+)$/, '_nosub$1');
      const rels = [rel, !/_nosub\.mp4$/.test(rel) && fs.existsSync(resolveProjectPath(id, nos)) ? nos : ''].filter(Boolean);
      startExportInterp(id, { chapter: String(body.chapter || ''), rels, onProgress: (x) => broadcast(x) });
      return NextResponse.json({ queued: true, files: rels, note: '插帧任务已排队（export-interp），排在出片后面；插完' + (body.chapter ? '重新交付' : '不交付') });
    }
    const url = new URL(req.url);
    const chapter = body?.chapter || url.searchParams.get('chapter') || '';
    // 同一章（或整片）已有导出在跑：不再起第二个，两个导出会抢着覆盖同一个交付文件（12-12 第13章 529dee02、9aef4453 前后 3 秒）
    const busyExport = Jobs.list(id).find((j) => j.type === 'export' && ['running', 'queued'].includes(j.status) && String((j.checkpoint && j.checkpoint.subject) || '') === String(chapter || ''));
    if (busyExport) return NextResponse.json({ error: (chapter ? '「' + chapter + '」' : '整片') + '已有导出在跑（' + busyExport.id.slice(0, 8) + '），等它跑完', code: 'EXPORT_BUSY', job: busyExport }, { status: 409 });
    // 上线窗口开着：新导出跟出片一样先排队，重启后按原参数自动接着导（总导 12-14：窗口里起导出把空档拖长、GPU 空等；自动导出夜里没人重点）
    if (deployWindow() && !(body && body.window_resubmit === true)) {
      const { window_resubmit, ...orig } = body || {};
      const job = Jobs.create({ projectId: id, type: 'export', checkpoint: { subject: chapter, resubmit: { kind: 'export', chapter, body: { ...orig, chapter } } } });
      Jobs.update(job.id, { status: 'queued', phase: '排队中', detail: '上线窗口中，重启后自动导出' });
      watchWindowExports();
      return NextResponse.json({ queued: true, window: true, job: Jobs.get(job.id), note: '上线窗口中，已排队，重启后自动导出' }, { status: 202 });
    }
    // 剧本已变、分镜过期：开关 stale_gate（默认 auto：480p 预出片只提醒，720p 及以上或正式交付拦 409）；带 ack_script_change 表示核对过局部改已跟上，记下后不再标
    let storyboardStaleWarn = ''; let leadInStaleWarn = null; let unverifiedWarn = null;
    if (chapter) {
      const chRow = Chapters.list(id).find((c) => c.title === chapter || c.id === chapter);
      if (chRow) {
        const st = checkStaleForExport(Projects.get(id), chRow, Shots.list(id).filter((s) => s.chapter === chRow.title), { ack: !!(body && body.ack_script_change === true) });
        if (st.block) return NextResponse.json({ error: st.text, code: 'STORYBOARD_STALE' }, { status: 409 });
        if (st.stale) { storyboardStaleWarn = st.text; broadcast({ projectId: id, type: 'export', phase: '剧本已变、分镜过期', detail: chapter + '：' + st.text }); }
        // 本章选用片没验收的镜（验收通道不通时出的片）：只提醒不拦（总导 12-12）
        try { const pq = pendingClipQa(id, chRow.title); if (pq.length) { unverifiedWarn = pq.map((x) => x.idx); broadcast({ projectId: id, type: 'export', phase: '有镜未验收', detail: chapter + '：第' + unverifiedWarn.join('、') + '镜的选用片还没过成片验收（只提醒）' }); } } catch { /* 提醒失败不挡导出 */ }
        // 承接已过期：开头接的是上一镜换下来的旧片尾帧，衔接处会跳。只报，按意见重出会自动带上（总导 12-12）
        try { const all = staleLeadIns(Shots.list(id).filter((s) => s.chapter === chRow.title)); const li = all.map((x) => x.shot.idx + (x.cross ? '（跨章）' : '')); if (li.length) { leadInStaleWarn = li; broadcast({ projectId: id, type: 'export', phase: '承接已过期', detail: chapter + '：第 ' + li.join('、') + ' 镜开头接的是上一镜换下来的旧片尾帧' }); } } catch { /* 只报 */ }
      }
    }
    // 顺序：先章节 seq 再章内 idx（多章合并按全局 idx 会交叉成「第1章第1镜、第2章第1镜…」）
    let done = Shots.listInNarrativeOrder(id).filter((s) => s.video_path && s.status === 'done');
    if (chapter) done = done.filter((s) => s.chapter === chapter);
    // T2 第3批 v6（总导 14:45 第1条、15:00、15:12 裁定，草案）：手动「导出」是 hAssembleVideo 的平行实现，同样要过合成闸，
    // 而且在登记任务、字幕识别、ffmpeg 合并、交付复制之前。口径与 tools.js hAssembleVideo 完全相同（同一个函数）：
    // ①、按章的 ③ 拦下回 409；整片导出时没出完的章整章跳过不拼残片；② 和跳过的章只提醒，导出后写 <成片名>.合成闸提醒.json。
    let gateRes;
    try {
      gateRes = assertAssembleGate(Shots.list(id).filter((s) => !chapter || s.chapter === chapter), done, '导出（export）', { whole: !chapter });
    } catch (ge) {
      if (ge && ge.code === ASSEMBLE_GATE_CODE) return NextResponse.json({ error: ge.message, code: ge.code, blocked: ge.blocked }, { status: 409 });
      throw ge;
    }
    done = gateRes.assemble;
    // v6：闸挪到「没有已完成的镜头」检查之前（整章没出完时按章报 409）；原来的 400 文字不变。
    if (!done.length) return NextResponse.json({ error: chapter ? ('章节「' + chapter + '」没有已完成的镜头') : ('没有已完成的分镜' + (gateRes.pendingChapters.length ? '。' + pendingChaptersText(gateRes.pendingChapters) : '')) }, { status: 400 });
    // Rule 22：enable_bgm 开启且按章导出时，拦截从未配乐（无 music_path、无 cues、非 silence）的章节
    const p = Projects.get(id);
    if (chapter) {
      const chBgm = Chapters.list(id).find((c) => c.title === chapter || c.id === chapter);
      const allowNoBgm = body?.allow_no_bgm === true || url.searchParams.get('allow_no_bgm') === 'true' || url.searchParams.get('allow_no_bgm') === '1';
      const bgmCheck = checkChapterBgmReady(p, chBgm, { exists: (rel) => { const abs = resolveProjectPath(id, rel); return !!(abs && fs.existsSync(abs)); }, allowNoBgm });
      if (!bgmCheck.ok) return NextResponse.json({ error: bgmCheck.reason, code: bgmCheck.code }, { status: 409 });
    }
    // 承接上一镜 22 帧的候选：先剪掉开头 22 帧再合（lib/core/lead-in.js）
    let inputs = (await assemblyInputsFor(done, (rel) => resolveProjectPath(id, rel), (s) => ShotVideos.leadInOfShot(s))).filter(Boolean);
    const base = chapter ? slugify(p.name) + '_' + slugify(chapter) : slugify(p.name);
    const outRel = 'exports/' + base + '_' + uid().slice(0, 8) + '.mp4';
    // 背景音乐：仅按章导出时，把该章已生成的 BGM 垫底混入
    let music;
    if (chapter) {
      const ch = Chapters.list(id).find((c) => c.title === chapter || c.id === chapter);
      // 与 hAssembleVideo 同一个函数：没有 cue 表时只认 music_path；有 cue 表时按 cue 切曲 / 撤乐。
      if (ch) music = chapterMusicForMerge(ch, { getAsset: (aid) => Assets.get(aid), resolvePath: (rel) => resolveProjectPath(id, rel), exists: (p) => fs.existsSync(p) });
    }
    // 字幕：项目开启「自动添加字幕」时生成。文本只取镜头 dialogue 字段；
    // whisper 只用于对时，失败必须停下，不得回退 ASR / <d> / narration。
    // 字幕是烧进画面的，无法从成片里再去掉 → 同时单独合一份不带字幕的版本，供下载时二选一。
    const nosubRel = outRel.replace(/(\.[^.]+)$/, '_nosub$1');
    const srtRel = outRel.replace(/\.[^.]+$/, '.srt');
    const gateReportRel = assembleGateReportNeeded(gateRes) ? outRel.replace(/\.[^.]+$/, '.合成闸提醒.json') : '';
    let subtitles = '';
    // 11-28：承接过期的镜只提醒、不拦（要不要重出由出片的人定），导出过程和返回里都写明
    let leadStale = [];
    try { leadStale = staleLeadInsOf(id, done); } catch { /* 提醒失败不影响导出 */ }
    let sharedPlateRuns = [];
    let sharedPlateWarn = '';
    try {
      sharedPlateRuns = sharedFirstFrameRuns(done, { trimOf: (s) => ShotVideos.leadInInfoOfShot(s).trim });
      sharedPlateWarn = sharedFirstFrameWarnText(sharedPlateRuns);
      if (sharedPlateWarn) broadcast({ projectId: id, type: 'export', phase: '首帧底图重复提醒', detail: sharedPlateWarn });
    } catch { /* 提醒失败不影响导出 */ }
    // 记成一条任务，使其出现在任务列表（识别 + ffmpeg 拼接都可能耗时数分钟）
    logSubmitRequest(req, { route: 'POST /api/projects/:id/export', projectId: id, chapter });
    let delivery = null;
    // async=true（总导 12-13 排第二：导出一跑 8–12 分钟，同步等会挡住无人值守）：登记任务后马上返回任务号和导出路径，后台跑完（含插帧排队、清旧版），进度看任务行
    let resolveJob; const jobCreated = new Promise((r) => { resolveJob = r; });
    const finish = async () => {
    await runInlineJob(
      { projectId: id, type: 'export', checkpoint: { subject: chapter || '' }, onProgress: (p) => broadcast(p), onCreate: (j) => resolveJob(j) },
      async (emit) => {
        // 无台词镜里模型自带的人声：合成前去掉（与 hAssembleVideo 同一个函数），原片不动
        inputs = (await devoiceSilentShots({ projectId: id, chapter, shots: done, inputs, exportRel: outRel, report: (d) => emit({ phase: '无台词镜去人声', detail: d }) })).inputs;
        inputs = (await applyPanelOverlays({ projectId: id, chapter, shots: done, inputs, report: (d) => emit({ phase: '光幕合成', detail: d }) })).inputs;
        // 承接帧里说的话挪到上一镜结尾（总导 12-16 第3集第18、20镜）：画面照剪、声音不丢；去人声之后做，免得被当杂声去掉
        try {
          const cv = await carryLeadInVoice(done, inputs, { resolve: (rel) => resolveProjectPath(id, rel), leadFramesOf: (s) => ShotVideos.leadInInfoOfShot(s).frames, probe: probeVideoInfo });
          inputs = cv.inputs;
          if (cv.moved.length) emit({ phase: '承接帧台词', detail: '第' + cv.moved.map((x) => x.idx).join('、') + '镜开头承接帧里的台词挪到上一镜结尾' });
        } catch (e) { emit({ phase: '承接帧台词', detail: '没做成（照常导出）：' + String((e && e.message) || e).slice(0, 120) }); }
        // 成片时间线（每镜起止秒），审片按交付版时间挂意见用（总导 12-15）
        if (chapter) await writeExportTimeline({ projectId: id, chapter, exportRel: outRel, shots: done, inputs, probe: probeVideoInfo });
        if (p.enable_subtitles !== false) {
          const r = await resolveSubtitles({
            projectId: id,
            chapter,
            inputs,
            shots: done,
            onProgress: (d) => emit({ phase: '字幕', detail: d }),
          });
          subtitles = r.srt;
          if (!subtitles) {
            emit({ phase: '字幕', detail: 'dialogue 为空，成片不烧录字幕' });
          }
        }
        if (leadStale.length) emit({ phase: '承接过期', detail: staleLeadInText(leadStale) });
        if (sharedPlateWarn) emit({ phase: '首帧底图重复提醒', detail: sharedPlateWarn });
        if (gateRes.pendingChapters.length) emit({ phase: '待补镜', detail: pendingChaptersText(gateRes.pendingChapters) });
        if (gateRes.warnings.length) emit({ phase: '台词门提醒', detail: assembleGateWarnText(gateRes.warnings) });
        { const nu = newerUnselected(done); if (nu.length) emit({ phase: '选用提醒', detail: newerUnselectedText(nu) }); }
        emit({ phase: '合并', detail: '合成成片' + (subtitles ? '（烧录字幕）' : '') });
        // 项目 context.export_canvas='source'（验证项目 480p 预出片）：按片段原尺寸合成，不放大到 1080（和 assemble_video 同口径）
        const canvas = ((p && p.context) || {}).export_canvas === 'source' ? 'source' : '1080';
        await mergeVideos(inputs, resolveProjectPath(id, outRel), { music, subtitles, canvas });
        if (subtitles) {
          emit({ phase: '合并', detail: '合成无字幕版' });
          await mergeVideos(inputs, resolveProjectPath(id, nosubRel), { music, canvas });
          // 附带一份 SRT 字幕文件：不进成片列表，只作为「下载字幕」按钮的素材
          fs.writeFileSync(resolveProjectPath(id, srtRel), subtitles, 'utf8');
        }
        // 帧率收尾第一步（11-28 第二版）：当场只裁边到标准档（CPU，几十秒），不碰显卡；裁不成整个导出算失败，不报完成。
        // 插到 30 帧另起 export-interp 任务（见下），走视频任务闸门排在出片后面——网页导出不在文本通道，按次借卡的那道闸会直接放行，
        // 上一版因此和正在出的片同时占卡，RIFE 失败后又静默退回。
        for (const rel of [outRel, subtitles ? nosubRel : ''].filter(Boolean)) {
          emit({ phase: '裁边', detail: path.basename(rel) + '：裁边到标准档' });
          const f = await finalizeExport(id, resolveProjectPath(id, rel), { report: (d) => emit(d), interp: false });
          emit({ phase: '裁边', detail: path.basename(rel) + '：' + f.note });
        }
        if (gateReportRel) fs.writeFileSync(resolveProjectPath(id, gateReportRel), JSON.stringify(assembleGateReport({ chapter, exportPath: outRel, warnings: gateRes.warnings, pendingChapters: gateRes.pendingChapters }), null, 1), 'utf8');
        // 交付放在导出任务里面（12-11 第 24 章：任务先记完成、交付还在跑，换版重启把交付打断了）。交付目录（与 hAssembleVideo 同一个函数）：只在按章导出时、且项目启用了交付才复制；失败只报错不拦
        // 验证片（总导 12-13 第1章光幕验证）：no_deliver=true 只导出到 exports/，不覆盖交付
        if (chapter && body.no_deliver === true) emit({ phase: '交付', detail: '验证片：不交付（no_deliver）' });
        else if (chapter) {
          emit({ phase: '交付', detail: '复制到交付目录' });
          const d = await deliverChapterExport({ projectId: id, chapterTitle: chapter, exportRel: outRel, source: 'export-route' });
          if (d.status !== 'skipped') {
            delivery = { status: d.status, ep: d.ep, error: d.error || '' };
            if (d.status === 'failed') broadcast({ projectId: id, type: 'export', phase: '交付失败', detail: 'EP' + (d.ep == null ? '?' : d.ep) + '：' + (d.error || '未知错误') });
          }
        }
      },
    );
    // 插帧：另起任务排在出片后面（不等），插完换回原文件并重新交付主成片；返回里写明「插帧已排队」
    let interpQueued = false;
    if (exportNeedsInterp(id)) { startExportInterp(id, { chapter, rels: [outRel, subtitles ? nosubRel : ''], onProgress: (x) => broadcast(x) }); interpQueued = true; }
    // 清旧版（Andy 11-28）：按章导出、交付没失败时，同一章更早的导出删掉只留这一版；要插帧的等插帧任务成了再清（在 export-interp 里）
    let pruned = null;
    if (chapter && !interpQueued && !(delivery && delivery.status === 'failed')) pruned = pruneOlderChapterExports(id, outRel);
    return { interpQueued, pruned };
    };
    if (body.async === true) {
      const f = finish();
      f.catch((e) => broadcast({ projectId: id, type: 'export', phase: '失败', detail: String((e && e.message) || e) }));
      const job = await Promise.race([jobCreated, f.then(() => null, () => null)]);
      if (!job) return NextResponse.json({ error: '导出任务没登记上' }, { status: 500 });
      return NextResponse.json({ queued: true, job_id: job.id, export_path: outRel, ...(storyboardStaleWarn ? { storyboard_stale: storyboardStaleWarn } : {}), ...(unverifiedWarn ? { unverified_shots: unverifiedWarn } : {}), ...(leadInStaleWarn ? { lead_in_stale: leadInStaleWarn } : {}), ...(sharedPlateWarn ? { shared_first_frame_warn: sharedPlateWarn, shared_first_frame_runs: sharedPlateRuns } : {}) });
    }
    const { interpQueued, pruned } = await finish();
    return NextResponse.json({ ...(storyboardStaleWarn ? { storyboard_stale: storyboardStaleWarn } : {}), ...(unverifiedWarn ? { unverified_shots: unverifiedWarn } : {}), ...(leadInStaleWarn ? { lead_in_stale: leadInStaleWarn } : {}), ...(sharedPlateWarn ? { shared_first_frame_warn: sharedPlateWarn, shared_first_frame_runs: sharedPlateRuns } : {}), interp: interpQueued ? 'queued' : 'off', ...(pruned ? { pruned_exports: pruned.deleted, kept_old_exports: pruned.skipped } : {}), export_path: outRel, url: '/files/projects/' + id + '/' + outRel, shots: done.length, chapter, music: !!music, subtitled: !!subtitles, nosub_path: subtitles ? nosubRel : '', srt_path: subtitles ? srtRel : '', delivery, ...(leadStale.length ? { lead_in_stale: leadStale.map((x) => ({ chapter: x.chapter, idx: x.idx, shot_id: x.shot_id })) } : {}), ...(gateRes.warnings.length ? { dialogue_gate_warnings: gateRes.warnings.map((w) => ({ chapter: w.chapter, idx: w.idx, shot_id: w.shot_id })) } : {}), ...(gateRes.pendingChapters.length ? { pending_chapters: gateRes.pendingChapters.map((p) => ({ chapter: p.chapter, count: p.count, idx: p.shots.map((b) => b.idx) })) } : {}), ...(gateReportRel ? { dialogue_gate_report: gateReportRel } : {}) });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
