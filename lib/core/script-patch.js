// 局部改剧本（总导 12-05：带具体要求的返工一律在原稿上局部改，不整章重写——整章重写每次重新抽样，修好一处又冒出一处，第24章连写三版）。
// 纯函数：按「原文片段 → 新文片段」或「按场次整场替换」改剧本。任何一处原文找不到或不唯一，整批拒绝，不做模糊替换。
const SCENE_RE = /【第\s*(\d+)\s*场[｜|][^】]*】/g;

/** 剧本里第 n 场的 [start, end)（从场头到下一场场头或文末）。找不到返回 null。 */
export function sceneRange(script, n) {
  const s = String(script || '');
  const heads = [...s.matchAll(SCENE_RE)].map((m) => ({ n: Number(m[1]), at: m.index }));
  const i = heads.findIndex((h) => h.n === Number(n));
  if (i < 0) return null;
  return [heads[i].at, i + 1 < heads.length ? heads[i + 1].at : s.length];
}

const count = (s, sub) => { let c = 0; let i = s.indexOf(sub); while (i >= 0) { c++; i = s.indexOf(sub, i + sub.length); } return c; };

/**
 * @param {string} script 现行剧本
 * @param {Array<{old?:string, new?:string, scene?:number}>} edits 按顺序应用
 * @returns {{ ok:true, script:string, diff:[{i, kind, old, new}] } | { ok:false, errors:string[] }}
 */
export function applyScriptPatch(script, edits) {
  const errors = [];
  if (!Array.isArray(edits) || !edits.length) return { ok: false, errors: ['edits 至少一处'] };
  let s = String(script || '');
  if (!s.trim()) return { ok: false, errors: ['本章还没有剧本，局部改不了（先写剧本）'] };
  const diff = [];
  edits.forEach((e, i) => {
    const neu = String((e && e.new) == null ? '' : e.new);
    if (e && e.scene != null && e.old == null) {
      const r = sceneRange(s, e.scene);
      if (!r) { errors.push('第' + (i + 1) + '处：剧本里没有第' + e.scene + '场'); return; }
      if (!/【第\s*\d+\s*场[｜|]/.test(neu)) { errors.push('第' + (i + 1) + '处：整场替换的新文要以场头【第N场｜…】开头'); return; }
      const old = s.slice(r[0], r[1]);
      const tail = /\n+$/.exec(old); const body = neu.replace(/\n+$/, '') + (tail ? tail[0] : '');
      s = s.slice(0, r[0]) + body + s.slice(r[1]);
      diff.push({ i: i + 1, kind: 'scene', scene: Number(e.scene), old, new: body });
      return;
    }
    const old = String((e && e.old) == null ? '' : e.old);
    if (!old) { errors.push('第' + (i + 1) + '处：没给原文片段（old）'); return; }
    const c = count(s, old);
    if (c === 0) { errors.push('第' + (i + 1) + '处：原文片段在剧本里找不到（要逐字一致）：' + old.slice(0, 40)); return; }
    if (c > 1) { errors.push('第' + (i + 1) + '处：原文片段在剧本里出现 ' + c + ' 次，不唯一，多带几个字：' + old.slice(0, 40)); return; }
    s = s.replace(old, () => neu);
    diff.push({ i: i + 1, kind: 'text', old, new: neu });
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, script: s, diff };
}
