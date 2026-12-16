// 审片意见和本镜绑定资产的描述相矛盾时挂不上（总导 12-15 第 3 章第 29 镜：意见写「保安黑色短袖衬衫」，
// 资产是灰色制服、写明「不穿黑色制服」，验收照意见判，照资产出的片连判 9 轮没过）。
// 只比人物衣着和头发的颜色：意见里某人「要」穿的颜色，和资产里这人同类衣物的颜色对不上，或正是资产写了「不穿」的颜色。
// 描述错误现象的句子（「穿成了」「却是」「画成」）和否定句（「不穿黑色」）不算要求，不比。

const HUES = [
  ['藏青', ['蓝']], ['深蓝', ['蓝']], ['浅蓝', ['蓝']], ['天蓝', ['蓝']], ['湖蓝', ['蓝']], ['灰蓝', ['灰', '蓝']], ['蓝灰', ['灰', '蓝']],
  ['深灰', ['灰']], ['浅灰', ['灰']], ['银灰', ['灰']], ['炭灰', ['灰', '黑']], ['米白', ['白', '米']], ['花白', ['白', '灰']], ['银白', ['白', '灰']], ['金黄', ['黄']], ['栗', ['棕']], ['乳白', ['白', '米']], ['米色', ['米', '白', '黄', '棕']], ['米黄', ['米', '黄']],
  ['卡其', ['棕', '黄', '绿', '米']], ['咖啡', ['棕']], ['驼色', ['棕', '米']], ['墨绿', ['绿']], ['军绿', ['绿']], ['酒红', ['红']], ['枣红', ['红']], ['粉红', ['粉', '红']],
  ['黑', ['黑']], ['白', ['白']], ['灰', ['灰']], ['蓝', ['蓝']], ['红', ['红']], ['黄', ['黄']], ['绿', ['绿']], ['紫', ['紫']], ['棕', ['棕']], ['褐', ['棕']], ['粉', ['粉']], ['橙', ['橙']], ['青', ['蓝', '绿']],
];
const HUE_RE = new RegExp('(' + HUES.map((h) => h[0]).join('|') + ')色?', 'g');
const FAMILIES = [
  ['上衣', /衬衫|T恤|t恤|POLO|Polo|polo|上衣|外套|夹克|卫衣|毛衣|背心|西装|西服|制服|工装|短袖|长袖|针织衫/],
  ['发', /短发|长发|头发|卷发|直发|碎发|马尾|发型|寸头|平头|丸子头|辫/],
  ['裤', /裤/], ['裙', /裙/], ['帽', /帽/], ['鞋', /鞋/],
];
const NEG_RE = /不穿|不戴|不是|没有|无|别穿|别戴|非|不要|不能|不得|禁/;
const REQ_RE = /照|应为|应是|应该|要是|要穿|要戴|改成|改回|改为|必须|只能|统一|一律|保持|参考图|人物图|定妆|写成|按资产/;
const DEFECT_RE = /成了|变成|穿成|换成|画成|出成|却是|却穿|错成|出现了|现在是|还是|仍是|仍然|依旧|又成/;

function huesOf(word) { const h = HUES.find((x) => word.startsWith(x[0])); return h ? h[1] : []; }

/** 一段文字里的「颜色＋衣物」对：{ fam, hues, neg, defect, pos, word }。颜色后 8 字内第一个衣物词算它的。 */
export function colorGarmentPairs(text) {
  const out = [];
  const s = String(text || '');
  HUE_RE.lastIndex = 0;
  let m;
  while ((m = HUE_RE.exec(s))) {
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 8).split(/[，,。；;：:（(）)\n]/)[0];
    const fam = FAMILIES.find((f) => f[1].test(after));
    if (!fam) continue;
    // 同一小句里颜色前面有否定词、或描述错误现象的词
    const clauseStart = Math.max(...['，', ',', '。', '；', ';', '：', ':', '\n', '（', '(', '）', ')', '①', '②', '③', '④', '⑤'].map((c) => s.lastIndexOf(c, m.index - 1))) + 1;
    const before = s.slice(clauseStart, m.index);
    const fm = after.match(fam[1]);
    const end = m.index + m[0].length + fm.index + fm[0].length;
    out.push({ fam: fam[0], hues: huesOf(m[1]), neg: NEG_RE.test(before), defect: DEFECT_RE.test(before) || /Q版|q版/.test(before), pos: m.index, end, word: s.slice(m.index, end) });
  }
  return out;
}

/** 资产里某人各类衣物「是」什么颜色、「不穿」什么颜色。 */
export function assetColorProfile(desc) {
  const has = {}; const not = {};
  for (const p of colorGarmentPairs(String(desc || '').split(/生命周期|戏份说明/)[0])) {
    if (p.defect) continue;
    const bag = p.neg ? not : has;
    bag[p.fam] = new Set([...(bag[p.fam] || []), ...p.hues]);
  }
  return { has, not };
}

const baseName = (n) => String(n || '').split(/[·・]/)[0].trim();

/**
 * 查一条意见和本镜绑定资产有没有冲突。assets：本镜绑的人物和服装资产 [{ name, category, description }]；
 * names：全项目人物名（颜色归给谁用：归到没绑的人就不比）。返回冲突列表 [{ who, word, asset, why }]，空数组＝没冲突。
 * 颜色归给谁：紧跟在后面的人名（「绿衬衫女同事」），否则同一小句里前面最近的人名（「男同事：灰色格子衬衫」）。
 */
export function noteAssetConflicts(text, assets, names = []) {
  const people = new Map();
  for (const a of assets || []) {
    if (!a || !/character|costume/.test(String(a.category || ''))) continue;
    const who = baseName(a.name);
    if (!who || who.length < 2) continue;
    const prof = assetColorProfile(a.description);
    const cur = people.get(who) || { has: {}, not: {}, names: [] };
    for (const k of ['has', 'not']) for (const [f, set] of Object.entries(prof[k])) cur[k][f] = new Set([...(cur[k][f] || []), ...set]);
    cur.names.push(a.name);
    people.set(who, cur);
  }
  if (!people.size) return [];
  const all = [...new Set([...people.keys(), ...(names || []).map(baseName).filter((n) => n && n.length >= 2)])];
  const out = [];
  // 只比「要求」句：「改法」之后，或句里有照、应、要、改成这类要求词；单纯描述成片现象的句子不比
  const t = String(text || '');
  const cut = t.indexOf('改法');
  for (const sent of t.split(/[。！？!?\n]|(?=[①②③④⑤⑥⑦⑧⑨])/)) {
    const reqSent = REQ_RE.test(sent) || (cut >= 0 && t.indexOf(sent) + sent.length > cut);
    if (!reqSent) continue;
    for (const p of colorGarmentPairs(sent).filter((x) => !x.neg && !x.defect)) {
      let who = '';
      const tail = sent.slice(p.end, p.end + 8).split(/[，,。；;：:、（(）)]/)[0];
      let ti = 99;
      for (const n of all) { const i = tail.indexOf(n); if (i >= 0 && i < ti && !/[和与跟及、]|男人|女人|男孩|女孩|青年|老人|人/.test(tail.slice(0, i))) { ti = i; who = n; } }
      if (!who) {
        const cs = Math.max(...['，', ',', '。', '；', ';', '（', '(', '）', ')'].map((c) => sent.lastIndexOf(c, p.pos - 1))) + 1;
        const head = sent.slice(cs, p.pos);
        let at = -1;
        for (const n of all) { const i = head.lastIndexOf(n); if (i >= 0 && i + n.length > at) { at = i + n.length; who = n; } }
      }
      if (!who || !people.has(who)) continue;
      const pr = people.get(who);
      const notSet = pr.not[p.fam]; const hasSet = pr.has[p.fam];
      if (notSet && p.hues.some((h) => notSet.has(h)) && !(hasSet && p.hues.some((h) => hasSet.has(h)))) out.push({ who, word: p.word, asset: pr.names.join('、'), why: '资产写了不穿这个颜色' });
      else if (hasSet && hasSet.size && !p.hues.some((h) => hasSet.has(h))) out.push({ who, word: p.word, asset: pr.names.join('、'), why: '资产里这件是' + [...hasSet].join('/') + '色' });
    }
  }
  return out;
}

/** 给挂意见用：一句话说清冲突在哪。 */
export function conflictMessage(list) {
  return '意见和本镜绑定资产的描述冲突，挂不上：' + list.map((c) => '「' + c.word + '」对「' + c.asset + '」—' + c.why).join('；') + '。资产对就改意见；要改的是资产，先改资产描述和图再挂，或带 allow_asset_conflict:true 并说明理由。';
}
