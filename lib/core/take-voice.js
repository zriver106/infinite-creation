// 画面用甲候选、声音用乙候选（总导 12-17 第1集第23镜）：补一句心声或画外音时，画面已经好的那条不用重抽，只把新候选里的那句叠上去。
// 出一条新候选，甲、乙两条原片都不动。导出、字幕、剪空档照平常走。嘴要动的台词不能用（声音和嘴型对不上）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Shots, ShotVideos } from './db.js';
import { resolveProjectPath } from './refs.js';
import { runFfmpeg, probeVideoInfo } from './ffmpeg.js';
import { detectSilences, complementIntervals } from './post-production.js';

const FPS = 24, PAD = 0.08, FADE = 0.03;
const bad = (m, code = 'BAD_VOICE') => Object.assign(new Error(m), { code });
const OFF_RE = /^\s*[^：:]{0,20}[（(][^）)]*(心声|画外|旁白|内心|脑内|电话里|广播)[^）)]*[）)]\s*[：:]|^\s*(系统|旁白|广播)[^：:]{0,8}[：:]/;

/** 这一镜的声音能不能换到别的画面上：每句都得是不动嘴的。能换返回 ''。 */
export function voiceSwapBlocker(shot) {
  const ls = String((shot && shot.dialogue) || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (!ls.length) return '这一镜没有台词';
  const on = ls.find((l) => !OFF_RE.test(l));
  return on ? '「' + on.slice(0, 30) + '」是要动嘴的台词，换到别的画面上嘴型对不上' : '';
}

/** 乙里有声的那一段：头尾各留一点。起止可以人工给。 */
export async function voiceWindow(abs, total, { start, end } = {}, { silences = detectSilences } = {}) {
  if (start != null && end != null) return { start: Number(start), end: Number(end) };
  const v = complementIntervals(await silences(abs, { total, minDur: 0.15 }), total).filter((x) => x.end - x.start > 0.1);
  if (!v.length) throw bad('声音候选里没听到声音，要人工给 start、end');
  return { start: Math.max(0, v[0].start - PAD), end: Math.min(total, v[v.length - 1].end + PAD) };
}

export function buildVoiceArgs({ picture, voice, out, start, end, at, muteBed = false }) {
  const len = end - start; const ms = Math.round(at * 1000);
  return ['-y', '-i', picture, '-i', voice, '-filter_complex',
    '[0:a]' + (muteBed ? 'volume=0' : 'anull') + '[bed];[1:a]atrim=' + start.toFixed(3) + ':' + end.toFixed(3) + ',asetpts=PTS-STARTPTS,afade=t=in:d=' + FADE + ',afade=t=out:st=' + (len - FADE).toFixed(3) + ':d=' + FADE
    + ',adelay=' + ms + '|' + ms + '[v];[bed][v]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.97:level=disabled[a]',
    '-map', '0:v:0', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out];
}

/** 出新候选并返回，不改选用。at 不给就紧跟在片头（衔接帧、片头剪帧之后）。 */
export async function makeVoiceTake(projectId, shotId, pictureId, { from_video_id, start, end, at, mute_bed = false } = {}, deps = {}) {
  const shot = Shots.get(shotId); const A = ShotVideos.get(pictureId), B = ShotVideos.get(from_video_id);
  if (!shot || shot.project_id !== projectId || !A || A.shot_id !== shotId) throw bad('分镜或画面候选不存在', 'NOT_FOUND');
  if (!B || B.shot_id !== shotId || B.id === A.id) throw bad('from_video_id 要是这一镜的另一条候选', 'NOT_FOUND');
  if (shot.status === 'obsolete' || shot.status === 'generating' || shot.status === 'queued') throw bad('这一镜已作废或正在出片', 'SHOT_BUSY');
  const why = voiceSwapBlocker(shot); if (why) throw bad(why);
  const pa = resolveProjectPath(projectId, A.video_path), pb = resolveProjectPath(projectId, B.video_path);
  if (![pa, pb].every((p) => p && fs.existsSync(p))) throw bad('候选的视频文件不在了', 'NOT_FOUND');
  const probe = deps.probe || (async (f) => Number((await probeVideoInfo(f)).duration)); const run = deps.ffmpeg || runFfmpeg;
  const [da, db] = [await probe(pa), await probe(pb)];
  const w = await voiceWindow(pb, db, { start, end }, deps);
  const head = ((Number(A.lead_in_frames) || 0) + (Number(A.trim_head_frames) || 0)) / FPS;
  const t = at == null ? head + 0.04 : Number(at);
  if (![w.start, w.end, t].every(Number.isFinite) || w.start < 0 || w.end > db + 0.05 || w.end - w.start < 0.2) throw bad('声音起止不对：' + w.start + '–' + w.end + '，候选长 ' + db + ' 秒');
  if (t < head) throw bad('落在会被剪掉的片头里（前 ' + head.toFixed(2) + ' 秒）');
  if (t + (w.end - w.start) > da + 0.02) throw bad('这句 ' + (w.end - w.start).toFixed(2) + ' 秒，画面从 ' + t.toFixed(2) + ' 秒起只剩 ' + (da - t).toFixed(2) + ' 秒，放不下', 'TOO_LONG');
  const rel = 'shots/shot' + shot.idx + '_' + crypto.randomBytes(4).toString('hex') + '.mp4';
  const out = resolveProjectPath(projectId, rel); fs.mkdirSync(path.dirname(out), { recursive: true });
  await run(buildVoiceArgs({ picture: pa, voice: pb, out, start: w.start, end: w.end, at: t, muteBed: mute_bed === true }));
  if (!fs.existsSync(out)) throw bad('没合出来');
  const idx = Math.max(-1, ...ShotVideos.listByShot(shotId).map((v) => Number(v.idx) || 0)) + 1;
  const v = ShotVideos.create(projectId, shotId, { idx, video_path: rel, seed: A.seed, lead_in_frames: A.lead_in_frames, lead_in_from: A.lead_in_from });
  if (Number(A.trim_head_frames)) ShotVideos.setTrimHead(v.id, A.trim_head_frames);
  return { video: ShotVideos.get(v.id), voice: { start: w.start, end: w.end, at: t, picture_seconds: da } };
}
