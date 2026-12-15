// 分时段机位必须写朝向（总导 12-15）：sub_shots 每段「画面｜机位｜台词」的机位那一格要写机位朝哪个方位
// （朝南、朝东北；车里写朝车头 / 车尾），否则 IC 认不出这一镜用哪张场景图，同一地点的陈设、座位每镜各画各的（第1集江澈座位跳）。
// 不用写的段：黑场、Q版、手机 / 屏幕 / 界面插入特写、俯拍桌面地面的物件特写、空镜，和「同上」「同一机位」「同一近景」「接上一镜」这类接着上一段的。
const DIR_RE = /(朝|向|面朝|面向|对着|往)(正)?(东北|东南|西北|西南|东|南|西|北|车头|车尾)/;
const EXEMPT_RE = /^(黑场|Q版|无画面)|Q版画面|(屏幕|手机|界面|光幕|面板|UI)[^，,]{0,6}(插入|特写)|(插入|特写)[^，,]{0,8}(屏幕|手机|界面|光幕|面板|UI)|同上|同一机位|同机位|同一镜头|机位不动|机位不变|与上一[镜段][^，,]{0,6}同一机位|上一镜末尾同一机位|^同一|接上一[章镜]|^(大)?特写[^｜]{0,20}(俯拍|桌面|地面|画里只有[^，]{0,6}的手)|画里无人|空镜/;

// 手或桌上物件的特写（画里只有手、或没写画里有人）：不是拍人的机位，不用写方位（12-15 空跑误判）
const CLOSE_OBJ_RE = /^(大)?特写/;
const HAS_PERSON_RE = /画里[^，,]{0,6}(一人|两人|三人|[一二三四五六七八九十\d]+人|[一二三]名)|的脸|朝[^，,]{0,6}(江澈|他|她)/;
const HAND_ONLY_RE = /画里[^，,]{0,8}(手|双手)/;
// 机位格里要有的字眼（景别、机位、角度、运镜）；一个都没有的当「机位没写」（12-15 空跑：机位格里只写了「谐音」）
const CAM_WORD_RE = /(远景|全景|中景|近景|特写|机位|平视|俯|仰|推|拉|摇|移|跟|镜头|景别|侧面|正面|背面|一侧|这边|前方|后方|对面|朝|对着)/;

/** sub_shots 机位格的毛病：noCam＝有分隔符但机位格空着或不像机位，noDir＝写了机位没写方位（段号从 1 数） */
export function camCellIssues(subShots) {
  const noDir = []; const noCam = [];
  const segs = String(subShots || '').split('\n').map((x) => x.trim()).filter(Boolean);
  segs.forEach((seg, i) => {
    if (!seg.includes('｜')) return;
    const cam = (seg.split('｜')[1] || '').trim();
    if (cam && (EXEMPT_RE.test(cam) || DIR_RE.test(cam))) return;
    if (!cam || !CAM_WORD_RE.test(cam)) { noCam.push(i + 1); return; }
    if (CLOSE_OBJ_RE.test(cam) && (HAND_ONLY_RE.test(cam) || !HAS_PERSON_RE.test(cam))) return;
    noDir.push(i + 1);
  });
  return { noDir, noCam };
}

/** 兼容旧调用：没写方位的段号 */
export function camDirectionMissing(subShots) { return camCellIssues(subShots).noDir; }

/** 拒稿用的一句话：「第3段没写方位；第5段机位没写」 */
export function camIssueText(r) {
  const out = [];
  if (r.noDir.length) out.push('第' + r.noDir.join('、') + '段没写方位');
  if (r.noCam.length) out.push('第' + r.noCam.join('、') + '段机位没写');
  return out.join('；');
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
