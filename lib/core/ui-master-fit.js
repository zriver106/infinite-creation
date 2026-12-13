// UI 母版和本镜对不对得上（总导 12-11）：纯函数，不碰库。
// ①数字以本镜为准：本镜必见里的数字、金额，和母版名、说明里写的显示值不一致，不复用（第10章镜3 复用第3章「付款成功 398.00」去演扣款五十五万）。
// ②字以本镜为准：屏幕插入镜的必见和母版上的字行数、内容不一致，不复用整张（第29章镜33/35 都铺了七行字的光幕）。
// ③版式：title 字卡 / computer 电脑 / app 手机 App 页 / phone 手机通知 / panel 光幕。
// ④地点提醒：母版名或说明里写了地点，和本镜场景对不上时报出来（只提醒）。

const arr = (x) => (Array.isArray(x) ? x : (() => { try { return JSON.parse(x || '[]'); } catch { return []; } })());
const paramsOf = (a) => { const p = a && a.params; if (!p) return {}; if (typeof p === 'string') { try { return JSON.parse(p) || {}; } catch { return {}; } } return p; };

// ---- 数字 ----
const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNIT = { 十: 10, 百: 100, 千: 1000 };
const CN_BIG = { 万: 1e4, 亿: 1e8 };
/** 「五十五万」→ 550000，「三万六千八百」→ 36800，「十二」→ 12。认不出返回 NaN。 */
export function parseCnNumber(s) {
  let total = 0; let section = 0; let num = 0; let seen = false;
  for (const ch of String(s || '')) {
    if (ch in CN_DIGIT) { num = CN_DIGIT[ch]; seen = true; } else if (ch in CN_UNIT) { section += (num || 1) * CN_UNIT[ch]; num = 0; seen = true; } else if (ch in CN_BIG) { section += num; total += (section || 1) * CN_BIG[ch]; section = 0; num = 0; seen = true; } else return NaN;
  }
  return seen ? total + section + num : NaN;
}
const norm = (v) => { const n = Math.abs(Number(v)); if (!Number.isFinite(n)) return ''; return String(Math.round(n * 100) / 100); };
const CN_RUN = /[零〇一二两三四五六七八九十百千万亿]+/g;
const AR_RUN = /\d[\d,，]*(?:\.\d+)?\s*[万亿]?/g;
/** 文本里的数值（归一成字符串集合）：阿拉伯数字（去千分位、可带万/亿）和两个字以上的中文数字。「4,7xx」这种占位不算。 */
export function numbersOf(text) {
  const t = String(text || '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  const out = new Set();
  for (const m of t.matchAll(AR_RUN)) {
    const after = t[m.index + m[0].length] || '';
    if (/[xX]/.test(after)) continue;
    const raw = m[0].replace(/[,，\s]/g, '');
    const mul = /万$/.test(raw) ? 1e4 : /亿$/.test(raw) ? 1e8 : 1;
    const v = norm(parseFloat(raw) * mul); if (v) out.add(v);
  }
  for (const m of t.matchAll(CN_RUN)) {
    if (m[0].length < 2) continue;
    const v = norm(parseCnNumber(m[0])); if (v) out.add(v);
  }
  return out;
}
/** 文本里原样的数字写法（起名用）：「398.00」「五十五万」。 */
export function numberTokensOf(text) {
  const t = String(text || '');
  const out = [];
  for (const m of t.matchAll(/[-+]?\d[\d,]*(?:\.\d+)?[万亿]?|[零〇一二两三四五六七八九十百千万亿]{2,}/g)) if (!/[xX]/.test(t[m.index + m[0].length] || '') && !out.includes(m[0])) out.push(m[0]);
  return out;
}
const setEq = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
/** 母版显示值都在 want 里（母版没写数字算对得上）。 */
export const masterNumbersWithin = (want, asset) => { const m = masterNumbersOf(asset); return !m.size || [...m].every((x) => want.has(x)); };
const fmtSet = (s) => (s.size ? [...s].join('、') : '无数字');

// ---- 母版上的字 ----
/** 一行一个元素：【】括起来的每组一行（括号外紧跟的字接在同一行）；没有括号就按空格分。 */
export function linesOf(text) {
  const t = String(text || '').trim();
  // 必见按条写在「」里（W-002 第 8 条）：一条一行，引号不上屏（12-12 第10章镜3：「扣款成功」「-550,000.00」连引号画上去、金额断成两行）
  const quoted = [...t.matchAll(/「([^」]+)」/g)].map((m) => m[1].trim()).filter(Boolean);
  if (quoted.length && !t.replace(/「[^」]*」/g, '').replace(/[\s…、，,。.]+/g, '')) return quoted;   // 只由几条「」组成时才拆；「」外有字（邀请你加入了群聊「同学聚会」）照原样一行
  if (/【[^】]+】/.test(t)) {
    // 括号外跟着的字接在前一组后面同一行（「【祛病丸】服之可消灾除病」是一行，不能丢后半句）
    const out = [];
    for (const part of t.split(/(【[^】]+】)/).map((x) => x.trim()).filter(Boolean)) {
      if (part.startsWith('【') || !out.length) out.push(part); else out[out.length - 1] += part;
    }
    return out;
  }
  return t.split(/\s+/).filter(Boolean);
}
const lineKey = (s) => String(s || '').replace(/[【】\s「」“”"'。，,.！!？?：:；;、·]/g, '');

/** 资产名里的内容段：「江澈的手机·屏幕·付款成功·正视UI母版」→「付款成功」。 */
export function nameContentOf(name) {
  const parts = String(name || '').split('·').map((x) => x.trim()).filter(Boolean);
  return parts.filter((p) => !/UI\s*母版$|^正视|^屏幕$|^App$|手机$|^系统$|^字卡$|电脑$|^光幕$/.test(p) && !/的手机|手机屏幕$/.test(p)).join('·');
}

/**
 * 母版上的字：{ lines: string[]|null, text, source }。
 * 依次取：系统合成时记的 params.ui_master.text → 出图规格 params.ui_master.spec.literals → 说明里「母版字：」「屏幕字：」行 →
 * 旧版合成说明「（系统本机合成…）：原文」→ 说明里「读得清的字 / 屏幕字 / 显示」那句的「」引文 → 都没有就只有名字（lines=null）。
 */
export function masterDisplayOf(asset) {
  const p = paramsOf(asset); const um = p.ui_master || {};
  if (typeof um.text === 'string' && um.text.trim()) return { lines: linesOf(um.text), text: um.text, source: 'params.text' };
  const lit = um.spec && Array.isArray(um.spec.literals) ? um.spec.literals.filter(Boolean).map(String) : [];
  if (lit.length) return { lines: lit, text: lit.join(' '), source: 'spec.literals' };
  const desc = String((asset && asset.description) || '');
  const marked = [...desc.matchAll(/^\s*(?:母版字|屏幕字)(?:[（(][^）)]*[）)])?\s*[：:]\s*(.+?)\s*$/gm)].map((m) => m[1]);
  if (marked.length) { const lines = marked.flatMap((x) => (/【/.test(x) ? linesOf(x) : x.split(/\s*[\/／]\s*/))).filter(Boolean); return { lines, text: lines.join(' '), source: 'desc.marked' }; }
  const auto = /（系统本机合成[^）]*）[：:]\s*(.+)$/m.exec(desc);
  if (auto) return { lines: linesOf(auto[1]), text: auto[1], source: 'desc.auto' };
  const sent = desc.split(/[。；;\n]/).find((s) => /读得清|屏幕字|字只有|显示|写着/.test(s) && /「[^」]+」/.test(s));
  if (sent) { const lines = [...sent.matchAll(/「([^」]+)」/g)].map((m) => m[1]).filter((x) => !x.includes('·')); if (lines.length) return { lines, text: lines.join(' '), source: 'desc.quoted' }; }
  return { lines: null, text: nameContentOf(asset && asset.name), source: 'name' };
}
/** 母版名、说明里写的显示值（数字）。 */
export function masterNumbersOf(asset) {
  const d = masterDisplayOf(asset);
  return numbersOf(d.text + ' ' + nameContentOf(asset && asset.name));
}

/** 旧版系统合成母版（12-06 版，屏幕外画了暖色虚化背景、白底黑字）：不再复用，按新版重合成。 */
export function isLegacyAutoMaster(asset) {
  const p = paramsOf(asset);
  if (p.ui_master && p.ui_master.auto) return false;
  return /_auto\.png$/.test(String((asset && asset.image_path) || '')) || /（系统本机合成/.test(String((asset && asset.description) || ''));
}
/** 人工退回（作废）的 UI 母版：status=archived 或 params.ui_master.rejected。插入镜不再用它，同字同版式也不再自动合成。 */
export function isRejectedUiMaster(asset) {
  if (!asset) return false;
  const um = paramsOf(asset).ui_master;
  return asset.status === 'archived' || !!(um && um.rejected);
}
/** 系统合成、还没审过的母版（资产 status 不是 done＝资产表里的「待审」）。 */
export function uiMasterReviewed(asset) {
  if (!asset) return false;
  const p = paramsOf(asset);
  if (asset.status) return asset.status === 'done';
  return !(p.ui_master && p.ui_master.auto);
}

/** H3 镜要核的数字：【必见】里的，加上 visual 里讲屏幕金额那几句（金额、余额、到账、显示……）里的。 */
const MONEY_CLAUSE = /金额|余额|到账|扣款|转账|付款|收款|支付|显示|屏幕上|读数|数字|[元¥￥]/;
export function shotScreenNumbers(shot, mustText = '') {
  const t = String((shot && shot.visual) || '') + '\n' + (typeof (shot && shot.sub_shots) === 'string' ? shot.sub_shots : JSON.stringify((shot && shot.sub_shots) || ''));
  const parts = [mustText, ...[...t.matchAll(/【\s*必见\s*[：:]\s*([^】]+)】/g)].map((m) => m[1])];
  for (const c of t.split(/[，,。；;\n]/)) if (MONEY_CLAUSE.test(c) && !/母版/.test(c)) parts.push(c);
  return numbersOf(parts.join(' '));
}

/**
 * 母版能不能给这一镜用。insert=true（屏幕插入镜）时必见原文 mustText 要和母版上的字逐行一致、数字一致；
 * 否则（H3 镜把母版当参考）只核数字：母版上写的显示值，本镜讲到数字时都要在本镜里出现（本镜那几句会多带别的数字，所以按包含比）。返回 { ok, why: string[] }。
 */
export function uiMasterFit(shot, asset, { mustText = '', insert = false } = {}) {
  const why = [];
  if (!asset) return { ok: false, why: ['没有母版'] };
  const mNums = masterNumbersOf(asset);
  if (insert) {
    if (isLegacyAutoMaster(asset)) why.push('旧版系统合成母版（屏幕外带背景），按新版重合成');
    else if (!(paramsOf(asset).ui_master && paramsOf(asset).ui_master.auto)) why.push('出图模型画的母版（常带手、袖口和别处背景），插入镜只用系统合成的屏幕本体，按新版合成');
    const sNums = numbersOf(mustText);
    if (!setEq(sNums, mNums)) why.push('数字不一致：本镜「' + fmtSet(sNums) + '」，母版「' + fmtSet(mNums) + '」');
    const d = masterDisplayOf(asset);
    const want = linesOf(mustText).map(lineKey).filter(Boolean);
    if (d.lines) {
      const have = d.lines.map(lineKey).filter(Boolean);
      if (want.length !== have.length || [...want].sort().join('|') !== [...have].sort().join('|')) why.push('母版上的字（' + have.length + ' 行）和本镜必见（' + want.length + ' 行）不一致');
    } else if (!lineKey(d.text) || !lineKey(d.text).includes(want.join(''))) why.push('母版没写屏幕字，核不了和本镜必见是否一致');
  } else {
    const sNums = shotScreenNumbers(shot, mustText);
    if (sNums.size && mNums.size && ![...mNums].every((x) => sNums.has(x))) why.push('数字不一致：本镜「' + fmtSet(sNums) + '」，母版「' + fmtSet(mNums) + '」（数字、金额以本镜为准）');
  }
  return { ok: !why.length, why };
}

// ---- 版式 ----
export const UI_KINDS = ['title', 'computer', 'app', 'phone', 'panel', 'paper', 'lock', 'call', 'list', 'memo', 'sign', 'chat', 'chat_loc', 'location', 'chat_me', 'reminder', 'map', 'map_land'];
export const UI_KIND_LABEL = { title: '字卡', computer: '电脑屏幕', app: '手机App页', phone: '手机通知', panel: '光幕', paper: '纸面', lock: '手机锁屏', call: '手机来电', list: '手机列表页', memo: '手机备忘录', sign: '招牌价目牌', chat: '聊天对话', chat_loc: '聊天·位置卡加消息', location: '聊天·位置卡', chat_me: '聊天·自己发出', reminder: '手机提醒事项', map: '手机导航地图', map_land: '手机导航地图（横屏）' };
const TIME_CARD_RE = /^(?:[零〇一二两三四五六七八九十百半\d]+\s*(?:多|来|余)?\s*(?:个)?\s*(?:秒钟?|分钟|小时|天|日|周|星期|礼拜|个?月|年)(?:多)?(?:后|以后|之后|过去了|前)|次日|翌日|第二天|隔天|当晚|当天晚上|深夜|清晨|凌晨|傍晚|黄昏|半夜|几天后|数日后|多年后|那天晚上)[。.！!…]*$/;
const UI_NAME_RE = /UI\s*母版|界面|光幕|屏幕/;
/**
 * 屏幕插入镜的版式。依据镜头 visual、必见原文和绑定的道具名（不看 UI 母版自己的名字，旧母版名都叫「手机·屏幕」）：
 * 纯时间字或写了字卡 → title；光幕、面板 → panel；电脑、笔记本、显示器 → computer；银行、余额、好友、聊天、App 这类 → app；其余 phone。
 */
// 「不是手机屏幕」「没有电脑」这类否定说的是不要什么，判载体时去掉（12-12 14-29 纸质合同签字页写了「不是手机屏幕」被判成手机）
const NEG = (t) => String(t || '').replace(/(?:不是|不要|没有|不出现|而非)[^。，；、]{0,16}/g, '');

export function kindOf(shot, assets, mustText = '') {
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  const bound = ['character_ids', 'costume_ids', 'prop_ids'].flatMap((k) => arr(shot && shot[k])).map((id) => byId.get(id)).filter(Boolean);
  const names = bound.filter((a) => !UI_NAME_RE.test(String(a.name || ''))).map((a) => a.name || '').join(' ');
  const uiNames = bound.filter((a) => UI_NAME_RE.test(String(a.name || ''))).map((a) => a.name || '').join(' ');
  const visual = String((shot && shot.visual) || '');
  const must = String(mustText || '').replace(/[【】]/g, '').trim();
  const all = visual + ' ' + names + ' ' + must;
  // 时间字写在手机、平板上（「载体是…手机」「锁屏一亮」）就不是字卡；「不是黑底上的字卡」这种否定不算要字卡（12-12 30-2 洗手台上亮起的手机被合成黑底字卡）
  const onDevice = /载体是[^。；]{0,30}(?:手机|平板)|锁屏|手机屏幕|手机亮/.test(visual);
  const asks = visual.replace(/不是[^。，；]{0,20}(?:字卡|黑场字|黑屏字幕)/g, '');
  if ((TIME_CARD_RE.test(must) && !onDevice) || /字卡|黑场字|黑屏字幕/.test(asks)) return 'title';
  if (/光幕|面板/.test(visual + ' ' + names + ' ' + uiNames) || /^系统$/.test(names.trim()) || /系统·光幕/.test(uiNames)) return 'panel';
  // 招牌、价目牌、菜单牌、门牌：店招底板加边框的牌子，不是白纸卡（12-12 4-30 价目牌画成白纸浮在虚化背景上）
  if (/价目牌|价目表|价格牌|招牌|店招|菜单牌|门牌|牌匾|立牌|水牌|灯箱|指示牌/.test(NEG(visual) + ' ' + names) && !/手机|屏幕|App|APP|电脑|显示器/.test(NEG(visual).replace(/屏幕字?插入镜?/g, ''))) return 'sign';
  // 纸面、牌子（12-12：合同、名片、价目牌、考勤表、调解记录被画成手机）：画面写了纸面载体、又没写手机/电脑屏幕
  if (/纸面|表格|表头|核验表|申请表|报名表|合同|签字页|名片|单据|小票|收据|发票|考勤表|登记表|记录单|调解记录|价目牌|价目表|菜单牌|告示|公告栏|彩页|传单|证书|执照/.test(visual + ' ' + names) && !/手机|屏幕|App|APP|电脑|显示器/.test(NEG(visual).replace(/屏幕字?插入镜?/g, ''))) return 'paper';
  // 载体只看画面主句：「背后是虚化的工位桌面和电脑屏幕」这类背景不算（12-12 1-16 手机锁屏被判成电脑屏）
  const carrier = NEG(visual).replace(/(?:背后|背景|身后|后面|远处|四周)(?:是|有|露出)?[^。；]*/g, '');
  // 手机来电、锁屏各有版式，不再一律画成通知卡（12-12 1-26 来电仍是白卡、1-16 锁屏时间）
  if (/来电界面|来电画面|接听|挂断/.test(carrier) || /来电$/.test(must)) return 'call';
  if (/锁屏/.test(carrier) && !/通知|消息|弹出|横幅/.test(carrier)) return 'lock';
  if (/电脑|笔记本|显示器|台式机|浏览器|网页|网站/.test(carrier + ' ' + names)) return 'computer';
  // App 列表页（外卖、商品、订单列表，一行一个条目）：画成列表，不是居中单卡（12-12 1-18）
  // 提醒事项、导航地图各有版式（12-12 15-15 提醒画成聊天页、15-24 导航画成通用页中间白卡）
  if (/提醒事项|提醒App|提醒APP|日程|日历|闹钟|待办/.test(carrier)) return 'reminder';
  if (/导航|地图|路线|堵车/.test(carrier) && !/聊天|对话|位置卡|定位卡/.test(carrier)) return /横屏|横放|横着/.test(carrier) ? 'map_land' : 'map';
  if (/备忘录|便签|记事本|笔记/.test(carrier)) return 'memo';   // 12-12 30-21 备忘录新添一行被画成通知卡
  if (/列表|一行一个|一行一条/.test(carrier)) return 'list';
  // 聊天 App 对话界面（12-12 12-44/46 被画成资料页）：新弹出的文字气泡、位置卡片各有版式
  if (/聊天|对话界面|对话框|消息气泡|聊天框/.test(carrier)) {
    const msg = /消息气泡|文字消息|新消息|弹出[^。；]{0,8}(?:一条|消息)|发来一条/.test(carrier);
    if (/位置卡|定位卡|位置分享|定位针/.test(carrier)) return msg ? 'chat_loc' : 'location';
    // 自己发出的（右侧气泡）：12-12 15-5「他刚发出的这条消息是右侧的一个气泡」被画成左侧对方消息
    if (/(?:刚|自己|他|她|我)?发出(?:去)?的|右侧[^。；]{0,6}气泡|右边[^。；]{0,6}气泡|自己的气泡/.test(carrier) && !/发来|对方/.test(carrier)) return 'chat_me';
    return 'chat';
  }
  if (/银行|余额|转账|到账|贷款|还款|结清|账单|支付|付款|扣款|收款|好友|通讯录|聊天|微信|群聊|App|APP|app|订单|外卖|地图|导航/.test(all)) return 'app';   // 地图、导航（12-12 12-13「距 乐安街出租屋 1公里」合成成白底通知卡）
  return 'phone';
}

// ---- 地点提醒 ----
/** 母版说明里点名的地点：「」里带「·」的地名（不含 UI 母版、系统光幕这类资产名），加上说明里原样写到的场景资产名。 */
export function masterPlacesOf(asset, sceneAssets = []) {
  const desc = String((asset && asset.description) || '');
  const out = [];
  for (const m of desc.matchAll(/「([^」]{4,40})」/g)) if (m[1].includes('·') && !UI_NAME_RE.test(m[1]) && !/^系统/.test(m[1])) out.push(m[1]);
  for (const s of sceneAssets || []) if (s && s.name && desc.includes(s.name)) out.push(s.name);
  return [...new Set(out)];
}
const placeKey = (n) => String(n || '').split('·').slice(0, 2).join('·');
/** 母版写的地点和本镜场景对不上：返回提醒文字，对得上或母版没写地点返回 ''。 */
export function uiMasterPlaceNote(asset, shotScenes = [], sceneAssets = []) {
  const places = masterPlacesOf(asset, sceneAssets);
  if (!places.length || !shotScenes.length) return '';
  const mine = shotScenes.map((s) => placeKey(s.name)).filter(Boolean);
  const bad = places.filter((p) => !mine.some((k) => placeKey(p) === k || p.includes(k) || k.includes(placeKey(p))));
  if (bad.length < places.length) return '';
  return 'UI 母版「' + asset.name + '」说明里的地点「' + bad.join('、') + '」和本镜场景「' + shotScenes.map((s) => s.name).join('、') + '」对不上（只提醒：插入镜背景用本镜场景图）';
}
