// 剧本【必见：…】在分镜里找不到原文（总导 12-12）：分镜检查报出来；能认准落在哪一刻（纸面 / 屏幕的特写或插入、还没带必见）就自动补上，
// 补成这一刻第三栏的【必见：原文】，后面拆插入镜、母版合成都认它。认不准的只报，不猜。
import { MUST_TAG_RE, READABLE_SURFACE_RE } from './shot-split.js';
import { Shots } from './db.js';
import { withWriteContext } from './changelog.js';

const TAG_G = /【必见[：:]\s*([^】]{1,60})】/g;
export const normMust = (t) => String(t || '').replace(/[\s\u3000×xX*·，,。：:「」]/g, '');
const grams = (t) => { const s = String(t || '').replace(/[\s\u3000，,。．.：:；;、！!？?「」【】\[\]（）()｜]/g, ''); const g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; };
const overlap = (a, b) => { if (!a.size || !b.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / Math.min(a.size, b.size); };
const TEXT_PLACE_RE = /字|那一?行|一栏|金额|数字|余额|显示|写着|印着|标着|页面|表头|抬头|落款|条目/;
const LINE_RE = /^(\s*\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*s\s*[：:]?\s*)(.*)$/;

/** [{ text, shot?, line?, newSubShots? , why }]：剧本必见在本章分镜里没原文的条目；能补的带 shot / newSubShots。 */
export function mustSeeGaps(script, shots) {
  const live = (shots || []).filter((s) => s && s.status !== 'obsolete' && s.status !== 'deleted');
  const blob = normMust(live.map((s) => [s.visual, s.sub_shots, s.dialogue].join('')).join(''));
  const out = [];
  const sc = String(script || '');
  const tags = [...sc.matchAll(TAG_G)];
  const used = new Set();
  tags.forEach((m, ti) => {
    const text = m[1].trim();
    if (blob.includes(normMust(text))) return;
    // 上下文只取到相邻两条必见为止（各 100 字内），免得两条必见认到同一刻
    const lo = Math.max(ti ? tags[ti - 1].index + tags[ti - 1][0].length : 0, m.index - 100);
    const hi = Math.min(ti < tags.length - 1 ? tags[ti + 1].index : sc.length, m.index + m[0].length + 100);
    const ctx = grams(sc.slice(lo, hi).replace(TAG_G, ''));
    // 候选：纸面 / 屏幕的特写或插入、这一刻还没有必见
    const cands = [];
    for (const s of live) {
      if (s.mode === 'ui_insert') continue;
      const ls = String(s.sub_shots || '').split(/\r?\n/);
      ls.forEach((l, i) => {
        const lm = LINE_RE.exec(l); if (!lm) return;
        // 这一刻要写的是「字在哪」（那一行、金额、显示……），只写了拿着手机、点手指的不算（14-10 误补教训）
        if (MUST_TAG_RE.test(l) || !READABLE_SURFACE_RE.test(l) || !/特写|插入/.test(l) || !TEXT_PLACE_RE.test(lm[2])) return;
        if (used.has(s.id + ':' + i)) return;
        cands.push({ shot: s, i, score: overlap(ctx, grams(lm[2])) });
      });
    }
    cands.sort((a, b) => b.score - a.score);
    const best = cands[0];
    if (best && best.score >= 0.3 && (!cands[1] || best.score - cands[1].score >= 0.1)) {
      const ls = String(best.shot.sub_shots).split(/\r?\n/);
      const cols = ls[best.i].split('｜');
      while (cols.length < 3) cols.push('');
      cols[2] = '【必见：' + text + '】' + cols[2];
      ls[best.i] = cols.join('｜');
      used.add(best.shot.id + ':' + best.i);
      out.push({ text, shot: best.shot, line: best.i, newSubShots: ls.join('\n'), why: '剧本【必见：' + text + '】分镜没写原文，补到第' + best.shot.idx + '镜这一刻' });
    } else {
      out.push({ text, why: '剧本【必见：' + text + '】分镜里找不到原文，也认不准该落在哪一镜：要分镜补一镜拍清（插入特写写原文）' });
    }
  });
  return out;
}

/**
 * 补上能认准的必见（每次重读当前 sub_shots 再改那一行，同一镜两处也不互相覆盖），返回给分镜检查的话。
 * onlyIds：只改这些镜（写提示词时只动这次要写的、没出过片的镜）；null = 全章。
 */
export function applyMustSeeFills(projectId, chapter, script, { onlyIds = null } = {}) {
  const shots = Shots.list(projectId).filter((s) => s.chapter === chapter);
  const gaps = mustSeeGaps(script, shots);
  const notes = [];
  withWriteContext('job:must-see-fill', () => {
    for (const g of gaps) {
      if (!g.shot || (onlyIds && !onlyIds.has(g.shot.id))) { notes.push(g.why); continue; }
      const cur = Shots.get(g.shot.id); if (!cur) continue;
      const ls = String(cur.sub_shots || '').split(/\r?\n/);
      if (!ls[g.line] || MUST_TAG_RE.test(ls[g.line])) continue;
      const cols = ls[g.line].split('｜'); while (cols.length < 3) cols.push('');
      cols[2] = '【必见：' + g.text + '】' + cols[2]; ls[g.line] = cols.join('｜');
      Shots.update(cur.id, { sub_shots: ls.join('\n') });
      notes.push(g.why + '（已补）');
    }
  });
  return notes;
}
