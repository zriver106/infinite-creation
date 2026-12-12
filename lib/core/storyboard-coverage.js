// 整章拆镜验收（总导 12-12，第 22 章重拆只剩 1 镜却标完成）：拆完的分镜要覆盖剧本每一场、绝大部分台词，
// 不然这一步不算完成，不往下写提示词。纯函数，可测。
const SCENE_RE = /^【\s*(第\s*\d+\s*场)[｜|]([^】]*)】/;
const LINE_RE = /^([^：:【\[\s（(]{1,16})(?:[（(][^）)]*[）)])?\s*[：:]\s*(.+)$/;
const META = /^(在场|服装|道具|情绪|地点|时间|场景|人物)$/;
const norm = (s) => String(s || '').replace(/[\s，,。.！!？?…、；;：:「」“”"'‘’—\-（）()《》]/g, '');
const sceneKey = (s) => { const m = String(s || '').match(/第\s*(\d+)\s*场/); return m ? '第' + m[1] + '场' : ''; };

export const MIN_LINE_COVERAGE = 0.8;

/** 剧本的场次与台词行。 */
export function scriptUnits(script) {
  const scenes = []; const lines = [];
  for (const raw of String(script || '').split(/\r?\n/)) {
    const l = raw.trim(); if (!l) continue;
    const sm = l.match(SCENE_RE); if (sm) { scenes.push(sceneKey(sm[1])); continue; }
    if (l.startsWith('【') || l.startsWith('[')) continue;
    const m = l.match(LINE_RE); if (!m || META.test(m[1])) continue;
    const t = norm(m[2]); if (t.length >= 2) lines.push({ who: m[1], text: t });
  }
  return { scenes: [...new Set(scenes)], lines };
}

/** 分镜对剧本的覆盖：缺哪几场、台词覆盖多少。ok=false 时 reason 是给人看的一句话。 */
export function storyboardCoverage(script, shots) {
  const { scenes, lines } = scriptUnits(script);
  const live = (shots || []).filter((s) => s && s.status !== 'obsolete');
  const have = new Set(live.map((s) => sceneKey(s.scene_name)).filter(Boolean));
  // 老格式的 scene_name 只写地点、不带「第N场」：对不上场号就只看台词覆盖
  const missingScenes = have.size ? scenes.filter((k) => !have.has(k)) : [];
  const said = norm(live.map((s) => s.dialogue || '').join('\n').replace(/^[^：:\n]{1,24}[：:]/gm, ''));
  const covered = lines.filter((x) => said.includes(x.text)).length;
  const ratio = lines.length ? covered / lines.length : 1;
  const reasons = [];
  if (!live.length) reasons.push('一镜都没有');
  if (missingScenes.length) reasons.push('剧本 ' + scenes.length + ' 场，分镜缺 ' + missingScenes.join('、'));
  if (ratio < MIN_LINE_COVERAGE) reasons.push('剧本台词 ' + lines.length + ' 句，分镜里只有 ' + covered + ' 句');
  return { ok: !reasons.length, shots: live.length, scenes: scenes.length, missingScenes, lines: lines.length, covered, reason: reasons.join('；') };
}
