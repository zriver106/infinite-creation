// 场景替身检查（总导 12-05：第24章「酒店大堂与楼梯间」绑了「消防楼梯间」，库里没有酒店大堂，写手拿别处的图顶替，J-004 禁止）。
// 剧本场头的地点名要能在绑定场景资产的名字、别名或描述里找到；找不到的地点报「场景替身」。
// 误报的出口：给资产加别名（params.aliases），或改场头写法；不放宽到不看。

/** 场头里的地点：取「｜」最后一段，去括号注释、「第N场·」和「回忆·」前缀，「·」前是地点（后面是区域），按 与／和／、 拆成多个地点。 */
export function scenePlaces(sceneName) {
  let s = String(sceneName || '').trim().replace(/^【|】$/g, '');
  s = s.split('｜').pop();
  s = s.replace(/（[^）]*）|\([^)]*\)/g, '').replace(/^第\d+场[·：:]?/, '').replace(/^(回忆|闪回|想象)[·：:]/, '').trim();
  const first = s.split('·')[0];
  return first.split(/与|和|、|及|\+|＋|\//).map((t) => t.trim()).filter((t) => t.length >= 2);
}

const bigrams = (t) => { const out = []; for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2)); return out; };

/** 这个地点在资产文字里算不算找得到：整词、长地点名的末四字、或一半以上的两字片段。 */
export function placeCovered(term, text) {
  if (!term || text.includes(term)) return true;
  if (term.length >= 5 && text.includes(term.slice(-4))) return true;
  const b = bigrams(term); if (!b.length) return true;
  return b.filter((x) => text.includes(x)).length / b.length >= 0.5;
}

/** 返回本镜对不上的地点名（空数组＝没问题）。没绑场景、没场头的不查（缺绑另有检查）。 */
export function sceneStandIns(shot, assets) {
  const ids = Array.isArray(shot && shot.scene_ids) ? shot.scene_ids : [];
  if (!ids.length || !String((shot && shot.scene_name) || '').trim()) return [];
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  const text = ids.map((id) => byId.get(id)).filter(Boolean).map((a) => [a.name || '', ...(((a.params && a.params.aliases) || [])), a.description || ''].join(' ')).join(' ');
  if (!text.trim()) return [];
  return scenePlaces(shot.scene_name).filter((t) => !placeCovered(t, text));
}

export function sceneStandInText(shot, miss, assets) {
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  const names = (shot.scene_ids || []).map((id) => (byId.get(id) || {}).name).filter(Boolean);
  return '场景替身：场头地点「' + miss.join('、') + '」在绑定的场景「' + names.join('、') + '」里找不到（J-004 不拿别处的图顶替）。库里有这个地点就改绑；没有就列缺图单建行、绑新行；确是同一地点换了叫法的，给资产加别名';
}
