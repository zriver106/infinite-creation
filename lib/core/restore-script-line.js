// 把剧本里有、分镜里丢了的一句台词补回某一镜（总导 12-16 第9章第14镜：拆分镜时删了罗倩一句交代、换成备注式旁白）。
// 只做「照抄」：这句台词必须一字不差出现在本章剧本里（说话人＋台词），全章分镜里还没有；说话人要绑在这一镜。
// 可同时放长本镜时长（1–15 秒），台词超速照 validateShotContent 拒。纯函数，落库由路由做。
import { parseDialogueLine } from './offscreen-lines.js';
import { SHOT_DURATION_MAX } from './shot-write.js';

export const RESTORE_SCRIPT_LINE_SOURCE = 'POST /api/projects/:id/shots/:sid/restore-script-line';

const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, '').trim();
const BUSY = new Set(['generating', 'queued', 'obsolete']);

/** 剧本、分镜台词里的「说话人＋台词」对；画面行、场头、括号说明行不算。 */
export function scriptLinePairs(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const t = raw.trim();
    if (!t || /^[\[［【(（]/.test(t)) continue;
    const p = parseDialogueLine(t);
    if (!p.speaker || !p.text) continue;
    out.push({ speaker: norm(p.speaker), text: norm(p.text), marker: String(p.marker || ''), line: t });
  }
  return out;
}

/**
 * @param {object} a
 * @param {object} a.shot 目标镜
 * @param {object[]} a.chapterShots 本章全部镜（含目标镜）
 * @param {string} a.script 本章剧本
 * @param {string} a.line 要补的句子「说话人：台词」，照剧本原文
 * @param {number} [a.duration] 新时长（秒），可省
 * @param {(id:string)=>string} a.assetNameOf 人物资产 id → 名字
 * @param {'start'|'end'} [a.position] 放在本镜台词开头还是末尾，缺省末尾
 * @returns {{ ok:boolean, errors:string[], patch?:object, line?:string }}
 */
export function planRestoreScriptLine({ shot, chapterShots = [], script = '', line = '', duration, assetNameOf = () => '', position = 'end' }) {
  const errors = [];
  if (!shot) return { ok: false, errors: ['分镜不存在'] };
  if (BUSY.has(String(shot.status || ''))) errors.push('第' + shot.idx + '镜正在生成、排队或已作废，不能改');
  const want = parseDialogueLine(String(line || '').trim());
  if (!want.speaker || !want.text) return { ok: false, errors: [...errors, 'line 要写成「说话人：台词」'] };
  const sp = norm(want.speaker); const tx = norm(want.text);
  const hit = scriptLinePairs(script).find((p) => p.speaker === sp && p.text === tx);
  if (!hit) errors.push('本章剧本里找不到这一句（说话人和台词要和剧本一字不差）：「' + String(line).slice(0, 40) + '」');
  const dup = chapterShots.filter((s) => s && String(s.status || '') !== 'obsolete')
    .find((s) => scriptLinePairs(s.dialogue).some((p) => p.speaker === sp && p.text === tx));
  if (dup) errors.push('这句已经在第' + dup.idx + '镜的台词里，不用补');
  const bound = (shot.character_ids || []).map((id) => norm(assetNameOf(id))).filter(Boolean);
  if (!bound.includes(sp)) errors.push('说话人「' + want.speaker + '」没绑在第' + shot.idx + '镜，先绑人物再补台词');
  let dur;
  if (duration !== undefined && duration !== null && duration !== '') {
    dur = Number(duration);
    if (!Number.isFinite(dur) || dur < 1 || dur > SHOT_DURATION_MAX) errors.push('duration 要在 1–' + SHOT_DURATION_MAX + ' 秒之间');
  }
  if (errors.length) return { ok: false, errors };
  // 心声、电话这类标记照剧本带上（12-16 第1章第23镜：丢了「（心声）」就成了开口说的台词）
  const lineOut = want.speaker.trim() + (hit.marker ? '（' + hit.marker + '）' : '') + '：' + want.text.trim();
  const old = String(shot.dialogue || '').trim();
  const dialogue = !old ? lineOut : (position === 'start' ? lineOut + '\n' + old : old + '\n' + lineOut);
  const patch = { dialogue };
  if (dur !== undefined) patch.duration = dur;
  return { ok: true, errors: [], patch, line: lineOut };
}
