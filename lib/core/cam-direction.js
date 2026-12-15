// 分时段机位必须写朝向（总导 12-15）：sub_shots 每段「画面｜机位｜台词」的机位那一格要写机位朝哪个方位
// （朝南、朝东北；车里写朝车头 / 车尾），否则 IC 认不出这一镜用哪张场景图，同一地点的陈设、座位每镜各画各的（第1集江澈座位跳）。
// 不用写的段：黑场、Q版、手机 / 屏幕 / 界面插入特写、俯拍桌面地面的物件特写、空镜，和「同上」「同一机位」「同一近景」「接上一镜」这类接着上一段的。
const DIR_RE = /(朝|向|面朝|面向|对着|往)(正)?(东北|东南|西北|西南|东|南|西|北|车头|车尾)/;
const EXEMPT_RE = /^(黑场|Q版|无画面)|Q版画面|(屏幕|手机|界面|光幕|面板|UI)[^，,]{0,6}(插入|特写)|(插入|特写)[^，,]{0,8}(屏幕|手机|界面|光幕|面板|UI)|同上|同一机位|同一镜头|机位不动|与上一[镜段][^，,]{0,6}同一机位|上一镜末尾同一机位|^同一|接上一[章镜]|^(大)?特写[^｜]{0,20}(俯拍|桌面|地面|画里只有[^，]{0,6}的手)|画里无人|空镜/;

/** sub_shots 里机位格没写朝向的段号（从 1 数）；有画面没机位格的段不算（另有检查管格式） */
export function camDirectionMissing(subShots) {
  const out = [];
  const segs = String(subShots || '').split('\n').map((x) => x.trim()).filter(Boolean);
  segs.forEach((seg, i) => {
    const cam = (seg.split('｜')[1] || '').trim();
    if (!cam) return;
    if (EXEMPT_RE.test(cam) || DIR_RE.test(cam)) return;
    out.push(i + 1);
  });
  return out;
}

const SIDE_ZH = { north: '北', south: '南', east: '东', west: '西' };
/** 地点方位提示（给写分镜的人挑朝向用）：「L01-工位区：北＝北窗；南＝玻璃大门；东＝侧门」 */
export function layoutHint(sm) {
  const M = (sm && (sm.master || sm)) || {};
  const by = {};
  for (const o of Array.isArray(M.openings) ? M.openings : []) { const k = SIDE_ZH[o && o.side]; if (k && o.name) (by[k] = by[k] || []).push(o.name); }
  const parts = ['北', '东', '南', '西'].filter((k) => by[k]).map((k) => k + '＝' + by[k].join('、'));
  return parts.length ? (M.name || M.scene_id || '') + '：' + parts.join('；') : '';
}
