// 屏幕插入镜（总导 12-04 批）：必见内容落在屏幕、手机、光幕上时，分镜拆出 1–2 秒的插入镜（mode=ui_insert），
// 不交给视频模型：直接用绑定的 UI 母版图做画面，加缓慢推近。画面一律横版 16:9（Andy 12-04）。
// 12-11：母版只画屏幕或光幕本体（背景透明或纯色），出片时用本镜 scene_ids 的场景图虚化、压暗垫在下面，母版等比放进画面；本镜没有场景图用纯深色底。
// 母版要审过（资产 status=done）才出片；系统合成没审过的停在「待审图」。
// 声音：不做成死静音——取相邻那一镜（先上一镜、再下一镜，没台词的优先）同长度的原声做底（环境声、提示音），
// 首尾各淡 0.12 秒；相邻镜都有台词或没有片时才用静音轨。导出时插入镜不进「无台词整镜静音」、不被剪空档。
// 全程只用本机 ffmpeg（CPU），不占 GPU、不新增 GPU 提交者。
import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg, probeVideoInfo } from './ffmpeg.js';
import { uiMasterFit, uiMasterReviewed, uiMasterPlaceNote, isRejectedUiMaster } from './ui-master-fit.js';

export const UI_INSERT_MODE = 'ui_insert';
export const UI_INSERT_MIN = 1;
export const UI_INSERT_MAX = 2.5;
const UI_NAME_RE = /UI\s*母版|界面|光幕|屏幕/;
const arr = (x) => (Array.isArray(x) ? x : (() => { try { return JSON.parse(x || '[]'); } catch { return []; } })());

export const isUiInsert = (shot) => String((shot && shot.mode) || '') === UI_INSERT_MODE;

export const isUiMasterAsset = (a) => !!(a && UI_NAME_RE.test(String(a.name || '')));
/** 插入镜绑定的 UI 母版资产（服装、道具、场景里名字像 UI 母版的；有图的优先；退回作废的不算）。mustText 给了就先挑和本镜必见对得上的（字、数字以本镜为准）。 */
export function uiMasterOfShot(shot, assets, { mustText = '' } = {}) {
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  const ids = ['costume_ids', 'prop_ids', 'scene_ids', 'character_ids'].flatMap((k) => arr(shot && shot[k]));
  // 人工退回（作废）的母版不算本镜的母版：不复用、不出片（12-11 出图工作台退回）
  const hits = ids.map((id) => byId.get(id)).filter((a) => isUiMasterAsset(a) && !isRejectedUiMaster(a));
  if (mustText) { const fit = hits.filter((a) => uiMasterFit(shot, a, { mustText, insert: true }).ok); return fit.find((a) => a.image_path) || fit[0] || null; }
  return hits.find((a) => a.image_path) || hits[0] || null;
}

/** 垫底用的场景图：本镜 scene_ids 里有图的普通场景（多视角总图、_MV 拼板不用：带标注、是四宫格）。 */
export function bedSceneOf(shot, assets) {
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  return arr(shot && shot.scene_ids).map((id) => byId.get(id)).find((a) => a && a.image_path && !/多视角总图|_MV|四视图/.test(String(a.name || '')) && !/scene_master\/.*\/mv\//.test(String(a.image_path))) || null;
}

/** 存分镜时校验插入镜：只绑 1 张 UI 母版、时长 1–2.5 秒、不写台词。返回问题列表。 */
export function uiInsertProblems(shot, assets) {
  if (!isUiInsert(shot)) return [];
  const out = [];
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  const ui = ['costume_ids', 'prop_ids', 'scene_ids', 'character_ids'].flatMap((k) => arr(shot[k])).map((id) => byId.get(id)).filter((a) => a && UI_NAME_RE.test(String(a.name || '')));
  if (ui.length !== 1) out.push('屏幕插入镜要绑且只绑 1 张 UI 母版（现在 ' + ui.length + ' 张）');
  const d = Number(shot.duration) || 0;
  if (d && (d < UI_INSERT_MIN || d > UI_INSERT_MAX)) out.push('屏幕插入镜时长 ' + UI_INSERT_MIN + '–' + UI_INSERT_MAX + ' 秒（现在 ' + d + ' 秒）');
  if (String(shot.dialogue || '').trim() || String(shot.narration || '').trim()) out.push('屏幕插入镜不写台词或旁白（请把台词/旁白移入相邻人物镜）');
  return out;
}

/** 声音底子从哪一镜取：上一镜、下一镜里没台词、有片的优先；都有台词时取上一镜的结尾段（多半是环境声）。 */
export function pickBedSource(shot, chapterShots) {
  const list = (chapterShots || []).filter((s) => s && s.status !== 'obsolete' && !isUiInsert(s)).sort((a, b) => a.idx - b.idx);
  const prev = [...list].reverse().find((s) => s.idx < shot.idx && s.video_path);
  const next = list.find((s) => s.idx > shot.idx && s.video_path);
  const quiet = (s) => s && !String(s.dialogue || '').trim();
  if (quiet(prev)) return { shot: prev, from: 'tail' };
  if (quiet(next)) return { shot: next, from: 'head' };
  return null;   // 相邻镜都有台词：不拿人声当底子，用静音轨
}

/**
 * ffmpeg 参数（纯函数，可测）。img：母版图；bg：本镜场景图（null 用纯深色底）；bed：{ path, start }|null；dur 秒；w/h 输出尺寸。
 * 画面：场景图铺满后虚化、压暗做底；母版等比放进画面居中（透明处露出底）；5% 缓慢推近；24fps。先放大 2 倍再 zoompan，推近不抖。
 * 输入顺序：0 母版、1 声音、2 底图。
 */
export function buildUiInsertArgs({ img, bg = null, bed = null, dur, w = 1920, h = 1080, push = 0.05 }) {
  const D = Math.max(UI_INSERT_MIN, Math.min(UI_INSERT_MAX, Number(dur) || 1.5));
  const frames = Math.round(D * 24);
  const fade = 0.12;
  const args = ['-y', '-loop', '1', '-framerate', '24', '-t', D.toFixed(3), '-i', img];
  if (bed) args.push('-ss', Math.max(0, bed.start).toFixed(3), '-t', D.toFixed(3), '-i', bed.path);
  else args.push('-f', 'lavfi', '-t', D.toFixed(3), '-i', 'anullsrc=r=44100:cl=stereo');
  if (bg) args.push('-loop', '1', '-framerate', '24', '-t', D.toFixed(3), '-i', bg);
  else args.push('-f', 'lavfi', '-t', D.toFixed(3), '-i', 'color=c=0x0e1013:s=' + w + 'x' + h + ':r=24');
  const W2 = w * 2; const H2 = h * 2;
  const z = '(1+' + push + '*on/' + Math.max(1, frames - 1) + ')';
  const filter = [
    '[2:v]scale=' + w + ':' + h + ':force_original_aspect_ratio=increase,crop=' + w + ':' + h + (bg ? ',boxblur=24:2,eq=brightness=-0.22:saturation=0.75' : '') + ',scale=' + W2 + ':' + H2 + ',format=rgba[bgv]',
    '[0:v]format=rgba,scale=' + W2 + ':' + H2 + ':force_original_aspect_ratio=decrease[fg]',
    '[bgv][fg]overlay=(W-w)/2:(H-h)/2:shortest=1'
      + ",zoompan=z='" + z + "':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=" + W2 + 'x' + H2 + ':fps=24,scale=' + w + ':' + h
      + ',format=yuv420p,trim=duration=' + D.toFixed(3) + ',setpts=PTS-STARTPTS[vout]',
    '[1:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=' + D.toFixed(3) + ',asetpts=PTS-STARTPTS,afade=t=in:d=' + fade + ',afade=t=out:st=' + Math.max(0, D - fade).toFixed(3) + ':d=' + fade + ',apad=whole_dur=' + D.toFixed(3) + '[aout]',
  ];
  return { D, args, filter };
}

/** 拼成完整 ffmpeg 参数。 */
export function finishArgs(built, out) {
  return [...built.args, '-filter_complex', built.filter.join(';'), '-map', '[vout]', '-map', '[aout]', '-t', built.D.toFixed(3),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '24', '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-movflags', '+faststart', out];
}

/**
 * 生成插入镜片段。返回 { rel, bed: 'shot N tail|head'|'silence', dur }。
 * deps：{ projectDir, resolvePath(rel)->abs, run(args), probe(abs) } 便于测试替身。
 */
export async function makeUiInsertClip({ projectDirAbs, shot, assets, chapterShots, w = 1920, h = 1080, resolvePath, run = (a) => runFfmpeg(a, { timeoutMs: 5 * 60 * 1000 }), probe = probeVideoInfo, uid = () => Math.random().toString(16).slice(2, 10) }) {
  const ui = uiMasterOfShot(shot, assets);
  if (!ui) throw new Error('第' + shot.idx + '镜是屏幕插入镜，但没绑 UI 母版');
  if (!ui.image_path) throw new Error('第' + shot.idx + '镜的 UI 母版「' + ui.name + '」还没有图');
  if (!uiMasterReviewed(ui)) throw Object.assign(new Error('第' + shot.idx + '镜的 UI 母版「' + ui.name + '」还没审过（待审图），不出片'), { code: 'UI_MASTER_REVIEW' });
  const img = resolvePath(ui.image_path);
  if (!img || !fs.existsSync(img)) throw new Error('UI 母版「' + ui.name + '」的图不在：' + ui.image_path);
  const dur = Math.max(UI_INSERT_MIN, Math.min(UI_INSERT_MAX, Number(shot.duration) || 1.5));
  let bed = null; let bedNote = 'silence';
  const src = pickBedSource(shot, chapterShots);
  if (src) {
    const abs = resolvePath(src.shot.video_path);
    if (abs && fs.existsSync(abs)) {
      let total = 0; try { const info = await probe(abs); total = (info && info.duration) || 0; } catch { total = 0; }
      if (total > dur) { bed = { path: abs, start: src.from === 'tail' ? total - dur : 0 }; bedNote = 'shot ' + src.shot.idx + ' ' + src.from; }
    }
  }
  // 底图：本镜场景图（虚化压暗）；没有就纯深色
  const scene = bedSceneOf(shot, assets);
  let bg = null; let bgNote = '纯深色底';
  if (scene) { const abs = resolvePath(scene.image_path); if (abs && fs.existsSync(abs)) { bg = abs; bgNote = '场景图「' + scene.name + '」垫底'; } }
  const notes = [];
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  const place = uiMasterPlaceNote(ui, arr(shot.scene_ids).map((id) => byId.get(id)).filter(Boolean), (assets || []).filter((a) => a && a.category === 'scene'));
  if (place) notes.push(place);
  const rel = path.join('shots', 'shot' + shot.idx + '_ui_' + uid() + '.mp4').replace(/\\/g, '/');
  const outAbs = path.join(projectDirAbs, rel);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  const built = buildUiInsertArgs({ img, bg, bed, dur, w, h });
  await run(finishArgs(built, outAbs));
  return { rel, bed: bedNote, bg: bgNote, dur: built.D, master: ui.name, ...(notes.length ? { warn: notes.join('；') } : {}) };
}
