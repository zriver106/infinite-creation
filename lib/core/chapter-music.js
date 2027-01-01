// 章节解绑配乐（A_v3，2026-11-18）：把章节的 music_path 清空，music_prompt 里去掉主曲（music_id / music_ref / music_name），
// caption、cue 表、乐句循环点保留；解绑前绑的是哪首记在 music_prompt.unbound.previous，便于核对和重绑。
// 供 DELETE /api/projects/:id/chapters/:cid/music 调用（章节 PATCH 故意不接受 music_* 字段，这是唯一的正规解绑入口）。
// 解绑后合成：没有 cue 表 → 不垫 BGM；有 cue 表 → cue 之外的时间不垫 BGM（与静音章一致）。
import { Chapters } from './db.js';

const MUSIC_EXT = /\.(mp3|wav|m4a|aac|flac|ogg)$/i;
/**
 * 续轮12快（总导 00:35）：把章节主曲绑回素材库里已有的一首（music_path 必须是本项目 music 资产的 audio_path，且文件存在）。
 * 可选 music_prompt（JSON 对象字符串）一并写。返回 { chapter, before, after } 或抛错（带 status）。不复制、不删任何音频文件。
 */
export function setChapterMusicPath({ chapterId, musicPath, musicPrompt, assets, fileExists }) {
  const ch = Chapters.get(chapterId);
  if (!ch) throw Object.assign(new Error('章节不存在'), { status: 404 });
  const mp = String(musicPath == null ? '' : musicPath).trim().split(String.fromCharCode(92)).join('/');
  if (!mp || mp.startsWith('/') || /^[a-zA-Z]:/.test(mp) || mp.split('/').includes('..') || !mp.startsWith('assets/music/') || !MUSIC_EXT.test(mp)) {
    throw Object.assign(new Error('music_path 必须是项目内相对路径 assets/music/<文件>（音频文件）：' + mp), { status: 400 });
  }
  const asset = (assets || []).find((a) => a.category === 'music' && String(a.audio_path || '').split(String.fromCharCode(92)).join('/') === mp);
  if (!asset) throw Object.assign(new Error('素材库里没有 audio_path=' + mp + ' 的 music 资产（只能绑已有曲目，不新登记）'), { status: 400 });
  if (fileExists && !fileExists(mp)) throw Object.assign(new Error('音频文件不存在：' + mp), { status: 400 });
  const patch = { music_path: mp };
  if (musicPrompt != null) {
    let o;
    try { o = typeof musicPrompt === 'string' ? JSON.parse(musicPrompt) : musicPrompt; } catch { o = null; }
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw Object.assign(new Error('music_prompt 必须是 JSON 对象（或其字符串）'), { status: 400 });
    patch.music_prompt = JSON.stringify(o);
  }
  const before = { music_path: ch.music_path || '', music_prompt: ch.music_prompt || '' };
  const updated = Chapters.update(ch.id, patch, { meta: { force_log: true, reason: 'PUT 章节配乐：绑回素材库已有曲目' } });
  return { chapter: updated, asset_id: asset.id, before, after: { music_path: updated.music_path || '', music_prompt: updated.music_prompt || '' } };
}

export function unbindChapterMusic(chapterId) {
  const ch = Chapters.get(chapterId);
  if (!ch) return null;
  let p = {};
  try { p = JSON.parse(ch.music_prompt || '{}') || {}; } catch {}
  if (typeof p !== 'object' || Array.isArray(p)) p = {};
  const previous = { music_path: ch.music_path || '', music_id: p.music_id || '', music_name: p.music_name || '' };
  const { music_id, music_ref, music_name, ...rest } = p;
  if (previous.music_path || previous.music_id) rest.unbound = { at: new Date().toISOString(), previous };
  const updated = Chapters.update(ch.id, { music_path: '', music_prompt: JSON.stringify(rest) });
  return { chapter: updated, previous, changed: !!(previous.music_path || previous.music_id) };
}

const SILENCE_MUSIC_IDS = new Set(['silence', '静音']);

/**
 * Rule 22：按章导出/合成前 BGM 就绪硬闸门（纯函数，供 POST /export、hAssembleVideo、startChapterVideoJob 共用）。
 * - enable_bgm 未开启、非按章导出、或显式传 allowNoBgm → 放行；
 * - 章节已显式标 music_id='silence'（或「静音」）、有非空 cues 表、或 music_path 存在（且文件存在）→ 放行；
 * - 否则拦截返回 { ok: false, code: 'BGM_MISSING', reason }，防止 20 集无声静默交付。
 */
export function checkChapterBgmReady(project, chapter, { exists = null, allowNoBgm = false } = {}) {
  if (allowNoBgm === true) return { ok: true, reason: 'allow_no_bgm' };
  if (!project || !project.enable_bgm) return { ok: true, reason: 'bgm_disabled' };
  if (!chapter) return { ok: true, reason: 'whole_export' };
  let meta = {};
  try { meta = JSON.parse(chapter.music_prompt || '{}') || {}; } catch { meta = {}; }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) meta = {};
  const mid = String(meta.music_id || '').trim().toLowerCase();
  if (SILENCE_MUSIC_IDS.has(mid)) return { ok: true, reason: 'silence' };
  if (Array.isArray(meta.cues) && meta.cues.length > 0) return { ok: true, reason: 'cues' };
  const mp = String(chapter.music_path || '').trim();
  if (mp && (!exists || exists(mp))) return { ok: true, reason: 'music_path' };
  const label = chapter.title || chapter.id || '';
  const cid = chapter.id || ':cid';
  return {
    ok: false,
    code: 'BGM_MISSING',
    reason: '章节「' + label + '」尚未配乐（enable_bgm 已开启，请先运行章节配乐 POST /chapters/' + cid + '/music/score 或显式标记 silence 后再导出）',
  };
}
