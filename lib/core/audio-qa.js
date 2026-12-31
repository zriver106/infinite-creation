// 交付前音轨核对（总导 12-04，EP1–30 审查 P11、EP19 整段重复）：成片过一遍 ASR，和本章分镜台词逐句比——
//   重复：同一句台词在成片里出现两处（相隔 ≥3 秒）→ 拦（EP19 那种整段重演）；
//   缺句：分镜里有、成片里听不到 → 拦（≥2 句时）；只缺 1 句报（ASR 对短句、谐音不稳）；
//   多出的人声：成片里有、分镜里没有的话（模型自带人声）→ 合计 ≥3 秒、且单镜原片里也听得到才拦；单镜没有的记「疑似音效」。
// ASR 本身失败不拦（只报），免得工具故障卡住交付。结论写 exports/音频核对/<章>.json。
import fs from 'node:fs';
import path from 'node:path';
import { parseDialogue } from './offscreen-lines.js';
import { logger } from './logger.js';

const PUNCT = /[\s　，,。.！!？?…、；;：:「」『』“”"'‘’—\-·~～()（）【】\[\]<>《》¥￥]/g;
const NUM = /[0-9０-９零〇一二两三四五六七八九十百千万亿点.%％]/g;
// whisper 在静音/配乐上常编出的训练数据片尾语（12-08、12-10 第4章片尾「优优独播剧场——YoYo」），不当分镜外人声
export const WHISPER_HALLUCINATION = /优优独播剧场|YoYo Television|字幕由.{0,12}提供|字幕志愿者|请不吝点赞|点赞订阅|订阅.{0,4}转发|明镜与点点|Amara\.org|谢谢观看|感谢观看/i;
// whisper 有时整段出繁体（12-14 EP8：「6樓 / 頂樓 / 沒電梯」，和分镜「六楼……顶楼……没电梯」二元组一个都对不上，判成听不到＋分镜外人声）：
// 两边都先转成简体再比。常用繁简字对照（只用于比对，不改识别文本）。
const T2S_FROM = '樓頂沒電們這個來說話對時會嗎麼為錢東車開關門問間聽見現還進過讓給從後裡裏幾點樣兒頭臉塊幫買賣單號張長場員經闆發換飯腸澆蓋雞鴨魚湯麵餓喫飲館氣機線網實際寫讀學習紙筆書帶錯鐘錶歲華國區縣鄉鎮樂歡愛親媽爺孫層廳廚戶鑰鎖燈熱涼風雲雖雙難誰該認識謝請試談講記許論證計訂設議調護資貨貴賺賬帳費錄銷銀鐵鋼礦寶貝負責質購贏輸轉輕較載邊遠運選達遲遞連週體願顧題額顏預須頁領響餘飽養馬驗騙驚鬥鬧麗黃齊龍劃劍動勞勝務勢協卻參雜傳傷價僅億優備倆偉側傘儘盡兩內冊凍減處則剛創劇嚇嘗噹當團圍圖圓壞壓壯聲壺夠夢奪奮婦寧審寬專將尋導屆屬嶺島幣帥師幹廣廢強彈歸徑復複態憐憶應懷懶戰戲擔拋掃掛採揚撥擁據擊擇擠擺攔敗數斷於晉暈暫條楊業極標橫檢歷曆殺毀漢準溫滅漲滿潔濕灣災烏無燒爭爾牆狀獨獄獎環產畫異療盤監著睜確礎禮禍種稱穩窮競節範築簡籃類糧糾紀約紅級細終組結絕統絲綠維緊練總績續繼罰羅義聖聞聯職肅腦腳臺颱與舉舊艱莊萬葉蘭蟲衛衝補裝襯規視覺觀訊訓託訴診詞詢詩詳誇誌誤課諸謀謊譯變豐豬貓財販貪貧貸賀賓賞賠賢賴賽贊讚贈趕趙跡踐蹤躍軍軟輛輩輪辦辭農適鄰醫釋針釣鈔鈴銅鋪鍵鍋鏡閃閉閒閱闊闖陣陰陳陸陽隊階隨險隱離霧靈靜韓頓頸頻顆顯飛餅饞驅驕髒鬆鮮鳥鳴鹽麥黨齒龜嗚啞喚喪嘆嘩噴嚴囉夾奧嬰屍彎徵懼戀擴攝敵曉曬殼決況淚淺漁濃濟爐爛獲獵畢瘋癢皺碼磚礙竊籤簽緒縮繩繞纏罷羨聰膽膚藍藝藥蘋蘇虧蝦衆眾襪覽諾謎豈賊賭趨軌轟辯遊遺醜銳錦鏈閣韻顫飄餵饒駕駛騎騰鬍鬱魯鳳鵝齡嚨擾癡搶撐攤櫃穀紋綁緩緣編縫繪腫艷蓮蔥薦襲遷釀錘鑽頒飾餡齋唸祕註喲誒欸嘍蔔蘿漿盃窯傢隻祇衹繫係鬨夥罈嚐薑鑒鑑綫啟臟癮碩慶憂擬樹橋檯歐殘氫滾灑犧猶瑣盜矯穫簾糞紐純絨綱綿縱繳脈膠臨艙蔣蕭蠟訪評誠諒謙貿賦贖躉軸輔轄邏郵鄒醬鈍鉤銜鋒錫鍾鎊鏟鐮閩闡陝隕雛韌頃項順頌頗頹顛颶飢饑餃饅駐駱驢鯉鴉鶯黴龐';
const T2S_TO = '楼顶没电们这个来说话对时会吗么为钱东车开关门问间听见现还进过让给从后里里几点样儿头脸块帮买卖单号张长场员经板发换饭肠浇盖鸡鸭鱼汤面饿吃饮馆气机线网实际写读学习纸笔书带错钟表岁华国区县乡镇乐欢爱亲妈爷孙层厅厨户钥锁灯热凉风云虽双难谁该认识谢请试谈讲记许论证计订设议调护资货贵赚账账费录销银铁钢矿宝贝负责质购赢输转轻较载边远运选达迟递连周体愿顾题额颜预须页领响余饱养马验骗惊斗闹丽黄齐龙划剑动劳胜务势协却参杂传伤价仅亿优备俩伟侧伞尽尽两内册冻减处则刚创剧吓尝当当团围图圆坏压壮声壶够梦夺奋妇宁审宽专将寻导届属岭岛币帅师干广废强弹归径复复态怜忆应怀懒战戏担抛扫挂采扬拨拥据击择挤摆拦败数断于晋晕暂条杨业极标横检历历杀毁汉准温灭涨满洁湿湾灾乌无烧争尔墙状独狱奖环产画异疗盘监着睁确础礼祸种称稳穷竞节范筑简篮类粮纠纪约红级细终组结绝统丝绿维紧练总绩续继罚罗义圣闻联职肃脑脚台台与举旧艰庄万叶兰虫卫冲补装衬规视觉观讯训托诉诊词询诗详夸志误课诸谋谎译变丰猪猫财贩贪贫贷贺宾赏赔贤赖赛赞赞赠赶赵迹践踪跃军软辆辈轮办辞农适邻医释针钓钞铃铜铺键锅镜闪闭闲阅阔闯阵阴陈陆阳队阶随险隐离雾灵静韩顿颈频颗显飞饼馋驱骄脏松鲜鸟鸣盐麦党齿龟呜哑唤丧叹哗喷严啰夹奥婴尸弯征惧恋扩摄敌晓晒壳决况泪浅渔浓济炉烂获猎毕疯痒皱码砖碍窃签签绪缩绳绕缠罢羡聪胆肤蓝艺药苹苏亏虾众众袜览诺谜岂贼赌趋轨轰辩游遗丑锐锦链阁韵颤飘喂饶驾驶骑腾胡郁鲁凤鹅龄咙扰痴抢撑摊柜谷纹绑缓缘编缝绘肿艳莲葱荐袭迁酿锤钻颁饰馅斋念秘注哟诶诶喽卜萝浆杯窑家只只只系系哄伙坛尝姜鉴鉴线启脏瘾硕庆忧拟树桥台欧残氢滚洒牺犹琐盗矫获帘粪纽纯绒纲绵纵缴脉胶临舱蒋萧蜡访评诚谅谦贸赋赎趸轴辅辖逻邮邹酱钝钩衔锋锡钟镑铲镰闽阐陕陨雏韧顷项顺颂颇颓颠飓饥饥饺馒驻骆驴鲤鸦莺霉庞';
const T2S = new Map([...T2S_FROM].map((c, i) => [c, T2S_TO[i]]));
export const toSimplified = (s) => String(s || '').replace(/[^\x00-\x7f]/g, (c) => T2S.get(c) || c);
// 数字统一成汉字再比（总导 12-14 E-012：原来数字整个删掉不比，3200 念成「三两百」也算对上）：
// 阿拉伯数字按读法转汉字（9 位以上、0 开头、接「年」的逐位读），两→二、〇→零；百分号写成「百分之」。
const CN_D = '零一二三四五六七八九';
function intToCn(n) {
  if (n === 0) return '零';
  const units = ['', '十', '百', '千']; const big = ['', '万', '亿'];
  let out = ''; let g = 0; let zero = false;
  while (n > 0) {
    const part = n % 10000; n = Math.floor(n / 10000);
    if (part) {
      let ps = ''; let z = false; let p = part;
      for (let i = 0; i < 4 && p > 0; i++) { const d = p % 10; p = Math.floor(p / 10); if (d) { ps = CN_D[d] + units[i] + (z ? '零' : '') + ps; z = false; } else if (ps) z = true; }
      if (part < 1000 && n > 0) ps = '零' + ps;
      out = ps + big[g] + (zero && out && !out.startsWith('零') ? '零' : '') + out; zero = false;
    } else if (out) zero = true;
    g++;
  }
  return out.replace(/^一十/, '十').replace(/零+/g, '零').replace(/零$/, '');
}
const AUDIO_VALUE_AFTER = /^(?:元|块钱|块|毛|角|分|万|亿|千|百|个|位|人|岁|米|公里|里|斤|公斤|克|吨|张|次|倍|天|小时|分钟|秒|件|套|台|辆|瓶|杯|碗|份|本|层|楼|平|亩)/;
export function digitsToCn(text) {
  return String(text || '')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[％]/g, '%')
    // 时钟时间 10:00 / 10：00 / 09:30 / 14:05 先按口语点分转汉字（排除 HH:MM:SS），避免被拆成「十零零」（12-27 EP15-15）
    .replace(/(?<![0-9:])([01]?\d|2[0-3])[:：]([0-5]\d)(?![0-9:])/g, (_m, hh, mm) => {
      const hCn = intToCn(Number(hh));
      const min = Number(mm);
      if (min === 0) return hCn + '点';
      if (min === 30) return hCn + '点半';
      if (min < 10) return hCn + '点零' + intToCn(min);
      return hCn + '点' + intToCn(min);
    })
    .replace(/(\d)[,，](?=\d{3}(?!\d))/g, '$1')
    .replace(/(\d)\.0+(?!\d)/g, '$1')   // 千分位、末尾 .00 不念
    .replace(/(\d+)(?:\.(\d+))?(%?)(年?)/g, (m, a, b, pct, nian, offset, full) => {
      const after = String(full || '').slice(offset + m.length, offset + m.length + 3);
      const isAmount = !nian && AUDIO_VALUE_AFTER.test(after);
      const digitwise = nian || (!isAmount && a.length >= 9) || (a.length > 1 && a[0] === '0');
      let cn = digitwise ? [...a].map((d) => CN_D[+d]).join('') : (a.length > 15 ? [...a].map((d) => CN_D[+d]).join('') : intToCn(Number(a)));
      if (b) cn += '点' + [...b].map((d) => CN_D[+d]).join('');
      return (pct ? '百分之' : '') + cn + nian;
    });
}
// 口语省末位（三千二百＝三千二、十万八千＝十万八）：两边都折成省略式再比
export const normLine = (s) => toSimplified(digitsToCn(s).replace(PUNCT, '')).replace(/两/g, '二').replace(/〇/g, '零').replace(/([万千百])([一二三四五六七八九])[千百十](?![一二三四五六七八九零])/g, '$1$2');

function bigrams(s) { const out = new Map(); for (let i = 0; i + 1 < s.length; i++) { const g = s.slice(i, i + 2); out.set(g, (out.get(g) || 0) + 1); } return out; }
/** 字二元组重合度（0–1）：b 里有多少比例的二元组在 a 里（a 可以比 b 长）。 */
export function coverage(a, b) {
  if (!b) return 0; if (b.length < 2) return a.includes(b) ? 1 : 0;
  const A = bigrams(a); const B = bigrams(b); let hit = 0; let n = 0;
  for (const [g, c] of B) { n += c; hit += Math.min(c, A.get(g) || 0); }
  return n ? hit / n : 0;
}

/** 单字重合度：b 里有多少比例的字在 a 里出现（按次数）。 */
export function unigramCov(a, b) {
  if (!b) return 0; const A = new Map(); for (const ch of a) A.set(ch, (A.get(ch) || 0) + 1);
  let hit = 0; const B = new Map(); for (const ch of b) B.set(ch, (B.get(ch) || 0) + 1);
  for (const [ch, c] of B) hit += Math.min(c, A.get(ch) || 0);
  return hit / b.length;
}

/** SRT 文本 → [{ start, end, text }]（秒） */
export function parseSrtSegments(srt) {
  const t = (h, m, s, ms) => Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
  const out = [];
  for (const block of String(srt || '').split(/\r?\n\s*\r?\n/)) {
    const m = block.match(/(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)\s*\r?\n([\s\S]*)/);
    if (m) out.push({ start: t(m[1], m[2], m[3], m[4]), end: t(m[5], m[6], m[7], m[8]), text: m[9].replace(/\r?\n/g, ' ').trim() });
  }
  return out;
}

/** 本章要听得到的台词：各镜 dialogue 逐句（对白、心声、电话、系统都算），旁白另算。 */
// 听写核对口径版本：audio 项带上它，回填按它认「新口径跑过没有」（12-14 每句只认自己那句 <d>）
export const AUDIO_RULE = 'd-own-1214';
// 句首句尾的拟声、语气词（叮、嗯、啊、哦）听写常写成同音字或不出字：去掉后的说法另作一种比法（取较高的），原句照常认领识别段（总导 12-14：23-23「叮」听成「丁」）。
// 不足 4 字的台词本来就不算缺（只提醒）。
const INTERJ = '叮咚嗯啊哦噢呃唉哎嘿哈呀哇喂哼咦嗨嘶';
export const trimInterj = (n) => String(n || '').replace(new RegExp('^[' + INTERJ + ']+|[' + INTERJ + ']+$', 'g'), '');
export function expectedLines(shots, { narrationDubbed = false } = {}) {
  const out = [];
  for (const s of shots || []) {
    // 提示词 <d> 里实际让模型说的那句（剧本「我cy」、<d> 写「我去」）也算这句的说法
    // 每句只认它自己那句 <d>（12-14 29-33：整镜 6 句共用 6 个 <d>，「交易系统」念两遍就让另外 5 句都借到「交易系统」算听到，漏句没报）：
    // <d> 句数和台词句数一样就按顺序一一对应；对不上就只认和这句像的（字或二元组重合 ≥0.5）
    const dAll = [...String(s.video_prompt || '').matchAll(/<d>(?:\[[^\]]*\])?\s*([^<]+)<\/d>/g)].map((m) => normLine(m[1]));
    const said = parseDialogue(s.dialogue || '');
    const mine = (n, k) => (dAll.length === said.length ? [dAll[k]] : dAll.filter((a) => Math.max(coverage(a, n), coverage(n, a), unigramCov(a, n), unigramCov(n, a)) >= 0.5)).filter((x) => x && x.length >= 2);
    said.forEach((l, k) => {
      const n = normLine(l.text);
      if (n.length >= 2) {
        const t = trimInterj(n);
        const noUnit = n.replace(/([零一二三四五六七八九十百千万亿]+)(?:块钱|元|块)/g, '$1');
        const alts = [...new Set([
          ...mine(n, k),
          ...(t !== n && t.length >= 4 ? [t] : []),
          ...(noUnit !== n && noUnit.length >= 2 ? [noUnit] : []),
        ])];
        out.push({ idx: s.idx, speaker: l.speaker || '', text: l.text, n, alts });
      }
    });
    // 旁白按手册后期配；流水线还没有旁白配音这一步（总导 12-05 第1章 18 镜），成片里本来就没有，不算漏句，另列提醒
    const nar = normLine(s.narration || ''); if (nar.length >= 2 && narrationDubbed) out.push({ idx: s.idx, speaker: '旁白', text: String(s.narration), n: nar });
  }
  return out;
}

/**
 * segments：ASR 段；lines：expectedLines。返回 { missing, dup, extra, extraSec, block, reasons }。
 * 匹配：一句台词和 1–3 个相邻 ASR 段拼起来比，覆盖率 ≥0.55 算听到；同一句出现在两处（间隔 ≥3 秒、都 ≥0.7）算重复（台词本身出现几次就允许几处）。
 */
// 分镜画面要求笑声/哭声/叹气等非台词发声时，Whisper 常把笑声转写成「哈哈哈哈」误判为「分镜外的人声」（12-28 EP23 #1）：
// 仅当识别文本去标点/斜杠后 100% 由纯拟声笑叹词构成（不含任何实义词）且对应分镜 visual/sub_shots 明确写了笑/哭/叹等发声动作时豁免。
export const PURE_VOCAL_SFX_RE = /^[哈呵嘿嘻哼唉哎呀啊哦嗯唔呃嘶呼噗嗤哇噢呜嗷咔咯咦咳啐呸]+$/;
export const SCRIPT_VOCAL_SFX_RE = /(?:笑|大笑|哄笑|笑出声|笑声|轻笑|冷笑|苦笑|傻笑|偷笑|窃笑|咯咯|哈哈|呵呵|嘿嘿|嘻嘻|哭|抽泣|啜泣|哭声|呜咽|嚎啕|叹气|叹了口气|轻叹|长叹|哀叹|冷哼|哼了一声|哼声|呻吟|痛呼|喘息|喘气|抽气|倒吸|咳|咳嗽|惊呼|尖叫|干呕|打嗝|呼噜|鼾声)/;
export function isPureVocalSfxText(text) {
  const s = toSimplified(String(text || '')).replace(/[/\\]/g, '').replace(PUNCT, '');
  return s.length > 0 && PURE_VOCAL_SFX_RE.test(s);
}
export function shotAllowsVocalSfx(shot) {
  if (!shot) return false;
  const sub = typeof shot.sub_shots === 'string' ? shot.sub_shots : (shot.sub_shots ? JSON.stringify(shot.sub_shots) : '');
  return SCRIPT_VOCAL_SFX_RE.test([shot.visual || '', sub].join('\n'));
}

// 12-12 审片类 11（10-16/17/18 缺句、2-12 重复念没拦）：缺一句就拦；4 字起算重复；隔 1.2 秒以上的两处算念了两遍（原 3 秒会把紧挨着的重念并成一处）
export function compareAsr(segments, lines, { minDupChars = 4, extraBlockSec = 3, missingBlock = 1, samePlaceSec = 1.2, shot = null } = {}) {
  const segs = (segments || []).map((s) => ({ ...s, n: normLine(s.text) })).filter((s) => s.n.length >= 1);
  const windows = [];
  for (let i = 0; i < segs.length; i++) for (let k = 1; k <= 8 && i + k <= segs.length; k++) {   // 长台词 ASR 常切成 4–8 段
    const g = segs.slice(i, i + k); windows.push({ i, k, start: g[0].start, end: g[g.length - 1].end, n: g.map((x) => x.n).join('') });
  }
  const used = new Set(); const missing = []; const dup = [];
  const times = new Map();
  for (const l of lines) times.set(l.n, (times.get(l.n) || 0) + 1);
  const seenDup = new Set();
  // 每句先认最佳命中的识别段：算重复时，别的台词已经认领的段不拿来凑（12-10 第4章第1镜：「我，我报的警！」+「怎么回事儿？」拼起来像「谁报的警？怎么回事？」）
  const hitOf = (l) => {
    const cov = (w) => Math.max(coverage(w.n, l.n), ...(l.alts || []).map((a) => coverage(w.n, a)));
    const uni = (w) => Math.max(unigramCov(w.n, l.n), ...(l.alts || []).map((a) => unigramCov(w.n, a)));
    return windows.map((w) => ({ w, c: cov(w) })).filter((h) => h.c >= 0.55 || (h.w.k <= 3 && l.n.length >= 4 && h.c >= 0.3 && uni(h.w) >= 0.55)).sort((a, b) => b.c - a.c || a.w.k - b.w.k);
  };
  // 按台词顺序逐句认领，只按台词原文（<d> 说法是整镜共用的，会让一句借到同镜别句的段），已被认领的段不再给别句
  const claimed = new Map();   // 段号 → 认领它的台词 n
  for (const l of lines) {
    const free = (w) => { for (let j = w.i; j < w.i + w.k; j++) if (claimed.has(j)) return false; return true; };
    const h = windows.filter(free).map((w) => ({ w, c: coverage(w.n, l.n) })).filter((x) => x.c >= 0.55).sort((a, b) => b.c - a.c || a.w.k - b.w.k || a.w.i - b.w.i)[0];
    if (h) for (let j = h.w.i; j < h.w.i + h.w.k; j++) claimed.set(j, l.n);
  }
  for (const l of lines) {
    // 剧本原文和 <d> 里的说法取较高的；二元组没过线时退到单字（同音字错一个就连坏两个二元组：「蟑螂」听成「张了」），只在 ≤3 段的近窗口里放宽
    const hits = hitOf(l);
    if (!hits.length) { if (l.n.length >= 4) missing.push({ idx: l.idx, speaker: l.speaker, text: l.text }); continue; }   // 「呃——啊——」这类语气词 ASR 常不出字，不算缺
    for (let j = hits[0].w.i; j < hits[0].w.i + hits[0].w.k; j++) used.add(j);
    if (l.n.length >= minDupChars && !seenDup.has(l.n)) {
      // 出现的「地方」：先取段数最少的命中，和已认的地方段号有重叠或相隔不到 3 秒的算同一处（相邻段拼出来的窗口不重复计）
      const ownedByOther = (h) => { for (let j = h.w.i; j < h.w.i + h.w.k; j++) { const o = claimed.get(j); if (o !== undefined && o !== l.n) return true; } return false; };
      const strong = hits.filter((h) => coverage(h.w.n, l.n) >= 0.7 && !ownedByOther(h))   // 重复只按剧本原文算，不用 <d> 说法（同镜几句会互相借）
      .sort((a, b) => a.w.k - b.w.k || b.c - a.c);
      const places = [];
      for (const h of strong) {
        const a0 = h.w.i; const a1 = h.w.i + h.w.k;
        if (places.some((p) => (a0 < p.b && p.a < a1) || Math.abs(p.t - h.w.start) < samePlaceSec)) continue;
        places.push({ a: a0, b: a1, t: h.w.start });
      }
      // 剧本里另有一句说的是同样内容（店员报价、主角照着小票再念一遍）：两处都算本来就有（12-15 第28章 2、3 镜被拦）
      const allowed = Math.max(times.get(l.n) || 1, lines.filter((m) => m.n.length >= minDupChars && Math.max(coverage(l.n, m.n), coverage(m.n, l.n)) >= 0.7).length);
      if (places.length > allowed) { seenDup.add(l.n); dup.push({ idx: l.idx, speaker: l.speaker, text: l.text, at: places.map((p) => +p.t.toFixed(1)).sort((x, y) => x - y) }); }
      for (const p of places) for (let j = p.a; j < p.b; j++) used.add(j);
    }
  }
  const all = lines.map((l) => [l.n, ...(l.alts || [])].join('')).join('');
  // 紧挨着已对上台词的短段（≤4 字、间隔 <1 秒）多半是同一句里听错的人名，不算多出的人声
  const nearUsed = (i) => [i - 1, i + 1].some((j) => used.has(j) && segs[j] && Math.abs((j < i ? segs[i].start - segs[j].end : segs[j].start - segs[i].end)) < 1);
  const allowSingleShotSfx = shot ? shotAllowsVocalSfx(shot) : false;
  const extra = segs.map((s, i) => ({ s, i })).filter(({ s, i }) => !used.has(i) && s.n.length >= 3 && coverage(all, s.n) < 0.35 && !(s.n.length <= 4 && nearUsed(i)) && !WHISPER_HALLUCINATION.test(s.text) && !(allowSingleShotSfx && isPureVocalSfxText(s.text)))
    .map(({ s }) => ({ start: +s.start.toFixed(1), end: +s.end.toFixed(1), text: s.text }));
  const extraSec = extra.reduce((a, x) => a + Math.max(0, x.end - x.start), 0);
  // 说话人名被念出来（12-11 第13–15章：提示词 <d> 里带了「江澈：」，成片念成「江澈，这帮人……」）：
  // 识别里某个说话人名出现的次数，比台词原文（含 <d> 说法）里写到的次数多，就列出来；上面「紧挨台词的短段算听错的人名」放过的正是这种
  const named = spokenSpeakerNames(segs, lines);
  const reasons = [];
  if (named.length >= 2) reasons.push('说话人名字被念出来 ' + named.length + ' 处（' + named.slice(0, 3).map((x) => x.start + 's「' + x.name + '」').join('；') + '）');
  if (dup.length) reasons.push('重复 ' + dup.length + ' 句（' + dup.slice(0, 3).map((d) => '第' + d.idx + '镜「' + d.text.slice(0, 12) + '」在 ' + d.at.join('s、') + 's').join('；') + '）');
  if (missing.length >= missingBlock) reasons.push('听不到的台词 ' + missing.length + ' 句（' + missing.slice(0, 3).map((m) => '第' + m.idx + '镜「' + m.text.slice(0, 12) + '」').join('；') + '）');
  if (extraSec >= extraBlockSec) reasons.push('分镜外的人声 ' + extraSec.toFixed(1) + ' 秒（' + extra.slice(0, 3).map((x) => x.start + 's「' + x.text.slice(0, 12) + '」').join('；') + '）');
  return { missing, dup, extra, extraSec: +extraSec.toFixed(1), named, block: reasons.length > 0, reasons };
}

/** 识别段里多出来的说话人名：名字（去括注，≥2 字）在识别里出现的次数 > 台词和 <d> 说法里写到的次数。 */
export function spokenSpeakerNames(segs, lines) {
  const names = [...new Set((lines || []).map((l) => String(l.speaker || '').replace(/[（(][^）)]*[）)]/g, '').trim()).filter((n) => n.length >= 2 && !/系统|旁白/.test(n)))];
  const said = (lines || []).map((l) => [l.n, ...(l.alts || [])].join('|')).join('|');
  const out = [];
  for (const name of names) {
    const nn = normLine(name); if (!nn) continue;
    const allowed = said.split(nn).length - 1;
    const hits = (segs || []).filter((s) => String(s.n || normLine(s.text)).includes(nn));
    const count = hits.reduce((a, s) => a + (String(s.n || normLine(s.text)).split(nn).length - 1), 0);
    if (count > allowed) for (const s of hits.slice(0, count - allowed)) out.push({ start: +Number(s.start || 0).toFixed(1), name, text: s.text });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * 两遍识别取交集（12-10 第4、9章：整集一次识别在长片上会编话——234.6s 多出一遍第28镜、97–115s「sympath」，分段重识别都没有）：
 * 缺句、重复按同一句算，多出的人声按时间重叠算；只有两遍都有的才保留。
 */
export function intersectQa(a, b, { extraBlockSec = 3, missingBlock = 1 } = {}) {
  const key = (x) => x.idx + '\u0000' + normLine(x.text);
  const inB = (arr) => new Set((arr || []).map(key));
  const missing = (a.missing || []).filter((x) => inB(b.missing).has(key(x)));
  const dup = (a.dup || []).filter((x) => inB(b.dup).has(key(x)));
  const extra = [];
  for (const x of a.extra || []) for (const y of b.extra || []) {
    const s0 = Math.max(x.start, y.start); const e0 = Math.min(x.end, y.end);
    if (e0 > s0) extra.push({ start: +s0.toFixed(1), end: +e0.toFixed(1), text: x.text + ' / ' + y.text });
  }
  // 重叠区间先合并再计秒（同一段被两边各切成几段时不重复累加）
  const iv = extra.map((x) => [x.start, x.end]).sort((p, q) => p[0] - q[0]);
  let extraSec = 0; let cur = null;
  for (const [a0, a1] of iv) { if (!cur || a0 > cur[1]) { if (cur) extraSec += cur[1] - cur[0]; cur = [a0, a1]; } else cur[1] = Math.max(cur[1], a1); }
  if (cur) extraSec += cur[1] - cur[0];
  const reasons = [];
  if (dup.length) reasons.push('重复 ' + dup.length + ' 句（' + dup.slice(0, 3).map((d) => '第' + d.idx + '镜「' + d.text.slice(0, 12) + '」在 ' + d.at.join('s、') + 's').join('；') + '）');
  if (missing.length >= missingBlock) reasons.push('听不到的台词 ' + missing.length + ' 句（' + missing.slice(0, 3).map((m) => '第' + m.idx + '镜「' + m.text.slice(0, 12) + '」').join('；') + '）');
  if (extraSec >= extraBlockSec) reasons.push('分镜外的人声 ' + extraSec.toFixed(1) + ' 秒（' + extra.slice(0, 3).map((x) => x.start + 's「' + x.text.slice(0, 12) + '」').join('；') + '）');
  return { missing, dup, extra, extraSec: +extraSec.toFixed(1), block: reasons.length > 0, reasons };
}

/** 分段识别：每段 chunk 秒、前后重叠 overlap 秒，识别段按中点归属到一段（重叠区不重复计）。sliceAsr(start, dur) → 段内相对时间的 segments。 */
export async function chunkedAsr(totalSec, sliceAsr, { chunk = 60, overlap = 10 } = {}) {
  const out = [];
  const step = chunk - overlap;
  for (let s0 = 0; s0 < totalSec; s0 += step) {
    const segs = await sliceAsr(s0, chunk);
    const lo = s0 === 0 ? -Infinity : s0 + overlap / 2;
    const hi = s0 + chunk >= totalSec ? Infinity : s0 + chunk - overlap / 2;
    for (const x of segs || []) {
      const st = s0 + Number(x.start); const en = s0 + Number(x.end); const mid = (st + en) / 2;
      if (mid >= lo && mid < hi) out.push({ start: st, end: en, text: x.text });
    }
    if (s0 + chunk >= totalSec) break;
  }
  return out;
}

/** 同一句话按固定间隔重复 3 次以上：whisper 在没有人声的地方打转编出来的，整串不要（和 silent_voice.py 的 drop_loops 同口径）。 */
export function dropLoops(segs) {
  const out = []; const list = segs || [];
  for (let i = 0; i < list.length;) {
    let j = i + 1; let step = null;
    while (j < list.length && normLine(list[j].text) === normLine(list[i].text)) {
      const d = +list[j].start - +list[j - 1].start;
      if (step !== null && Math.abs(d - step) > 0.15) break;
      step = d; j++;
    }
    if (j - i < 3) out.push(...list.slice(i, j));
    i = j;
  }
  return out;
}

const EXTRA_BLOCK_SEC = 3;
const EXTRA_REASON = '分镜外的人声 ';
/** 成片里每镜的起止秒：按顺序拼接，承接上一镜的镜剪掉开头 lead 帧（和合成同口径）。clips：[{ idx, abs, duration, lead }]（lead 秒）。 */
export function clipTimeline(clips) {
  let t = 0;
  return (clips || []).map((c) => { const lead = Number(c.lead) || 0; const start = t; t += Math.max(0, Number(c.duration) - lead); return { ...c, lead, start, end: t }; });
}

/**
 * 「分镜外的人声」单镜复核：整集识别会把音效编成字。把每段人声碰到的所有镜的原片单独识别，
 * 有一镜在对应位置也听到分镜外的话 → 这段照旧算（秒数不缩短）；都没听到 → 移到 sfx_suspect（疑似音效），不计秒。
 * 只动 extra / extraSec 和对应的原因；缺句、重复不动。对不上镜、识别失败的照旧算。
 */
// r.silent：合成时已用人声分离核过没有人声（或已去干净）的无台词镜，不再识别——whisper 在纯环境声上会编话。
// second(row, from, to)：第二个识别只听那一段，两个都听出话才算有人声；只有一个听到 → 疑似音效，写进报告；第二个起不来 → 照旧算。
export async function verifyExtraByClips(cmp, rows, clipAsr, lines, { extraBlockSec = EXTRA_BLOCK_SEC, pad = 0.5, second = null, shots = null } = {}) {
  const all = (lines || []).map((l) => [l.n, ...(l.alts || [])].join('')).join('');
  const shotByIdx = new Map((shots || []).filter(Boolean).map((s) => [s.idx, s]));
  const cache = new Map();
  const heard = async (row) => { if (row.silent) return []; if (!cache.has(row.idx)) cache.set(row.idx, dropLoops(await clipAsr(row))); return cache.get(row.idx) || []; };
  const extra = []; const sfx = []; const checks = [];
  for (const x of cmp.extra || []) {
    const hit = (rows || []).filter((r) => Math.min(r.end, x.end) - Math.max(r.start, x.start) > 0.05);
    const clips = []; let voice = false; let error = hit.length ? '' : '对不上单镜';
    for (const r of hit) {
      // 成片时间 → 原片时间；承接的开头不在成片里，不算
      const from = Math.max(r.lead, x.start - r.start + r.lead - pad); const to = x.end - r.start + r.lead + pad;
      try {
        const pick = (segs) => segs.filter((g) => Math.min(+g.end, to) - Math.max(+g.start, from) > 0.05)
          .filter((g) => { const n = normLine(g.text); return n.length >= 2 && coverage(all, n) < 0.35 && !WHISPER_HALLUCINATION.test(g.text); });
        const words = pick(await heard(r));
        const c = { idx: r.idx, heard: words.map((g) => g.text).join(' ') }; clips.push(c);
        if (words.length && second) {
          let w2 = null;
          try { w2 = pick(dropLoops(await second(r, from, to))); } catch (e) { c.second_error = e.message || String(e); }
          if (w2) { c.second = w2.map((g) => g.text).join(' '); if (!w2.length) continue; }
        }
        if (words.length) voice = true;
      } catch (e) { error = '第' + r.idx + '镜识别失败：' + (e.message || e); clips.push({ idx: r.idx, error: e.message || String(e) }); }
    }
    // 12-28 EP23 #1：若整集与单镜听到的全是纯拟声笑叹词（无实义词），且对应分镜画面明确要求笑/哭/叹等发声动作，归入疑似音效（分镜要求的笑声/拟声），不计入分镜外人声
    const clipTexts = clips.flatMap((c) => [c.heard, c.second]).filter((t) => t && String(t).trim());
    const scriptedVocalSfx = voice && !error
      && isPureVocalSfxText(x.text)
      && (!clipTexts.length || clipTexts.every((t) => isPureVocalSfxText(t)))
      && hit.some((r) => shotAllowsVocalSfx(shotByIdx.get(r.idx) || r.shot));
    if (scriptedVocalSfx) voice = false;
    const keep = voice || !!error;
    const note = scriptedVocalSfx
      ? '分镜要求的笑声/拟声'
      : (clips.some((c) => c.heard) ? '疑似音效：单镜只有一个识别听到人声' : '疑似音效：单镜原片没有识别出人声');
    (keep ? extra : sfx).push(keep ? x : { ...x, note, shots: hit.map((r) => r.idx) });
    checks.push({ start: x.start, end: x.end, text: x.text, clips, result: voice ? '单镜也有人声' : (error || (scriptedVocalSfx ? '分镜要求的笑声/拟声' : '疑似音效')) });
  }
  if (!sfx.length) return { ...cmp, extra_check: checks };
  const iv = extra.map((x) => [x.start, x.end]).sort((p, q) => p[0] - q[0]);
  let extraSec = 0; let last = -Infinity;
  for (const [a, b] of iv) { extraSec += Math.max(0, b - Math.max(a, last)); last = Math.max(last, b); }
  const reasons = (cmp.reasons || []).filter((r) => !r.startsWith(EXTRA_REASON));
  if (extraSec >= extraBlockSec) reasons.push(EXTRA_REASON + extraSec.toFixed(1) + ' 秒（' + extra.slice(0, 3).map((x) => x.start + 's「' + x.text.slice(0, 12) + '」').join('；') + '）');
  return { ...cmp, extra, extraSec: +extraSec.toFixed(1), sfx_suspect: sfx, extra_check: checks, reasons, block: reasons.length > 0 };
}

const MISSING_REASON = '听不到的台词 ';
/**
 * 缺句单镜复核：cmp.missing 里每句，从成片截它那一镜 [start-pad, end+pad] 单独识别，只和这一句比；听到 → 移到 missing_heard（记下听到的字），不算缺。
 * 对不上镜、识别失败的照旧算缺。只动 missing 和「听不到的台词」原因。
 */
/**
 * 同音算一致（Andy 12-14 批装 pypinyin）：把字串按音节编码成一个音节一个私用区字符，再用同一套 compareAsr 比。
 * toPinyin(texts) → 每个字串的音节数组（不带声调）；拿不到返回 null。
 */
export function pinyinCoder() {
  const code = new Map();
  return (syl) => syl.map((x) => { const k = String(x).toLowerCase(); if (!code.has(k)) code.set(k, String.fromCharCode(0xE000 + code.size)); return code.get(k); }).join('');
}
/** 一句台词和这一镜的听写按拼音比，听到了返回 true。拿不到拼音返回 false。 */
export async function heardByPinyin(line, segs, toPinyin) {
  if (!toPinyin || !segs.length) return false;
  const texts = [line.n, ...(line.alts || []), ...segs.map((x) => normLine(String(x.text || '')))];
  let py; try { py = await toPinyin(texts); } catch { return false; }
  if (!Array.isArray(py) || py.length !== texts.length) return false;
  const enc = pinyinCoder(); const e = py.map((x) => enc(x || []));
  const k = 1 + (line.alts || []).length;
  const pl = { ...line, n: e[0], alts: e.slice(1, k) };
  const ps = segs.map((x, i) => ({ ...x, text: e[k + i] }));
  return compareAsr(ps, [pl]).missing.length === 0;
}
export async function verifyMissingBySlices(cmp, rows, sliceAsr, lines, { pad = 0.5, missingBlock = 1, toPinyin = null, vocab = '' } = {}) {
  const keep = []; const heard = []; const tried = []; const cache = new Map();
  const fns = (Array.isArray(sliceAsr) ? sliceAsr : [sliceAsr]).filter(Boolean);
  for (const m of cmp.missing || []) {
    const row = (rows || []).find((r) => r.idx === m.idx);
    if (!row) { keep.push(m); continue; }
    const line = (lines || []).find((l) => l.idx === m.idx && l.text === m.text);
    if (!line) { keep.push(m); continue; }
    // 几种听法（不带名词表、带名词表）依次试，有一种听到就算听到；都只听这一镜的成片音轨
    let via = ''; let said = '';
    for (const [k, fn] of fns.entries()) {
      let segs;
      try {
        const key = k + ':' + m.idx;
        if (!cache.has(key)) { const st = Math.max(0, row.start - pad); cache.set(key, (await fn(st, row.end + pad - st) || []).map((x) => ({ ...x, start: st + Number(x.start), end: st + Number(x.end) }))); }
        segs = dropVocabEcho(dropLoops(cache.get(key)).filter((x) => !WHISPER_HALLUCINATION.test(String(x.text || ''))), vocab, [line]);
      } catch { continue; }
      said = segs.map((x) => x.text).join(' / ').slice(0, 80);
      // 字对不上再按拼音比（唐知夏／唐之下、甘草甘平这类同音字）
      via = !compareAsr(segs, [line]).missing.length ? 'text' : (await heardByPinyin(line, segs, toPinyin)) ? 'pinyin' : '';
      tried.push({ idx: m.idx, text: m.text, try: k, asr: said, heard: !!via, ...(via === 'pinyin' ? { via } : {}) });
      if (via) break;
    }
    if (!via) keep.push(m); else heard.push({ ...m, asr: said, ...(via === 'pinyin' ? { via } : {}) });
  }
  if (!heard.length) return { ...cmp, missing_slice: tried };
  const reasons = (cmp.reasons || []).filter((r) => !String(r).startsWith(MISSING_REASON));
  if (keep.length >= missingBlock) reasons.push(MISSING_REASON + keep.length + ' 句（' + keep.slice(0, 3).map((x) => '第' + x.idx + '镜「' + String(x.text).slice(0, 12) + '」').join('；') + '）');
  return { ...cmp, missing: keep, missing_heard: [...(cmp.missing_heard || []), ...heard], missing_slice: tried, block: reasons.length > 0, reasons };
}

/**
 * 听写提示词（whisper initial_prompt）：本剧资产名里的专有名词——人名、地名、道具和系统用语——只取这些台词里真的念到的，
 * 只放词、不放台词（放台词模型会照着「听」出来，缺句查不出）。总导 12-14：23-11「唐知夏」听成「唐之下」、14-29、30-11 同类。
 * assets：[{ category, name }]；texts：要核的台词。返回「唐知夏、江澈、五缘金店。」这样的一句，没有就空串。
 */
const NUM_CN_G = /[零〇一二两三四五六七八九十百千万亿]/g;   // 两个以上数字字是金额、数量（八百万），一个的多是名字（五缘金店）
const TIME_WORD = /^(?:今天|明天|昨天|上午|中午|下午|晚上|夜晚|夜里|白天|清晨|早上|傍晚|深夜|午休|周[一二三四五六日末])$/;
/**
 * 名词表回声（12-14 回填：带 initial_prompt 听写，Whisper 把「江澈、系统。」「赵景程。」当成人声吐回来，报成分镜外人声、还吞掉台词）：
 * 一段听写拆开后全是名词表里的词，又不和哪句台词一模一样，就是回声，去掉。
 */
export function dropVocabEcho(segs, vocab, lines = []) {
  const terms = new Set(String(vocab || '').replace(/[。.]$/, '').split(/[、，,]/).map((x) => normLine(x)).filter(Boolean));
  if (!terms.size) return segs || [];
  const exact = new Set((lines || []).flatMap((l) => [l.n, ...(l.alts || [])]).filter(Boolean));
  return (segs || []).filter((x) => {
    const toks = String(x.text || '').split(/[、，,。.！!？?\s]+/).map((t) => normLine(t)).filter(Boolean);
    if (!toks.length || !toks.every((t) => terms.has(t))) return true;
    return exact.has(normLine(String(x.text || '')));
  });
}

function bigramCoverOf(textNorm, refNorm) {
  if (textNorm.length < 2 || refNorm.length < 2) return 0;
  const refBigrams = new Set();
  for (let i = 0; i + 2 <= refNorm.length; i++) refBigrams.add(refNorm.slice(i, i + 2));
  let hit = 0;
  let total = 0;
  for (let i = 0; i + 2 <= textNorm.length; i++) {
    total++;
    if (refBigrams.has(textNorm.slice(i, i + 2))) hit++;
  }
  return total ? hit / total : 0;
}

/** Rule 20D：检测 Whisper 整段复读 initial_prompt（时长 >=15s 且与 vocab 二元组覆盖率 >=0.7）。 */
export function detectPromptEchoSegments(segs, vocab, { minDurSec = 15, minCoverage = 0.7 } = {}) {
  const vn = normLine(String(vocab || ''));
  if (vn.length < 2) return [];
  const out = [];
  for (const s of segs || []) {
    const dur = Number(s && s.end) - Number(s && s.start);
    if (!Number.isFinite(dur) || dur < minDurSec) continue;
    const tn = normLine(String((s && s.text) || ''));
    const cov = bigramCoverOf(tn, vn);
    if (cov >= minCoverage) {
      out.push({ start: Number(s.start), end: Number(s.end), duration: +dur.toFixed(1), coverage: +cov.toFixed(3), text: String(s.text || '').slice(0, 80) });
    }
  }
  return out;
}

/** Rule 20D：导出成片对应的 .timeline.json 候选路径（自动剥离 _1080p / _2k / _nosub 后缀）。 */
export function timelineCandidatesFor(srcAbs) {
  const dir = path.dirname(String(srcAbs || ''));
  const base = path.basename(String(srcAbs || ''), path.extname(String(srcAbs || '')));
  const stem = base.replace(/(?:_(?:1080p|2k|nosub))+$/i, '');
  const cands = [path.join(dir, base + '.timeline.json')];
  if (stem && stem !== base) cands.push(path.join(dir, stem + '.timeline.json'));
  return [...new Set(cands)];
}

/** Rule 20D：读取同根 .timeline.json 中的分镜起止时间轴，供 verifyMissingBySlices 兜底。 */
export function readExportTimelineRows(srcAbs) {
  for (const cand of timelineCandidatesFor(srcAbs)) {
    try {
      if (!fs.existsSync(cand)) continue;
      const doc = JSON.parse(fs.readFileSync(cand, 'utf8'));
      const raw = Array.isArray(doc && doc.shots) ? doc.shots : [];
      const rows = raw
        .filter((r) => r && r.idx != null && Number.isFinite(Number(r.start)) && Number.isFinite(Number(r.end)) && Number(r.end) > Number(r.start))
        .map((r) => ({ idx: Number(r.idx), start: Number(r.start), end: Number(r.end) }));
      if (rows.length) return { rows, file: cand };
    } catch { /* 损坏跳过，继续试下一个候选 */ }
  }
  return null;
}
export function asrVocab(assets, texts, { max = 120 } = {}) {
  const said = (texts || []).join('');
  const terms = new Set();
  for (const a of assets || []) {
    if (!a || !['character', 'scene', 'prop'].includes(a.category)) continue;
    const name = String(a.name || '').replace(/〔[^〕]*〕|（[^）]*）|\([^)]*\)/g, '');
    for (const part of name.split(/[·・\s/、，,]+/)) {
      const t = part.replace(/^L\d+_MV$/i, '').replace(/多视角定义图|定义图/g, '').trim();
      if (t.length < 2 || t.length > ({ prop: 5, character: 4 }[a.category] || 8) || !/^[\u4e00-\u9fff]+$/.test(t) || (t.match(NUM_CN_G) || []).length >= 2 || TIME_WORD.test(t) || /[的了吗吧呢签清找去来]/.test(t)) continue;   // 数字、时段词、长道具名（屏上文字）不放
      if (said.includes(t)) terms.add(t);
    }
  }
  let out = '';
  for (const t of [...terms].sort((x, y) => y.length - x.length)) { if ((out + t).length + 1 > max) break; out += (out ? '、' : '') + t; }
  return out ? out + '。' : '';
}

export function audioQaDir(projectDirAbs) { return path.join(projectDirAbs, 'exports', '音频核对'); }
export function writeAudioQa(projectDirAbs, chapter, report) {
  const dir = audioQaDir(projectDirAbs); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, String(chapter).replace(/[\\/:*?"<>|]/g, '_') + '.json');
  fs.writeFileSync(f, JSON.stringify(report, null, 1));
  return f;
}

/**
 * 交付前跑一遍：ASR 成片 → 和本章未作废分镜的台词比。设置 delivery.audioQa：'block'（默认，没过不交付）/ 'warn'（只报）/ 'off'。
 * deps 注入 asr(srcAbs) → segments、shots、cfg，便于测试。返回 { mode, ok, block, reasons, report, file } 或 { mode:'off' }。
 */
export async function runAudioQa({ projectId, chapterTitle, srcAbs, projectDirAbs, deps = {} }) {
  const cfg = deps.cfg || (await import('./config.js')).loadConfig();
  const mode = (cfg.delivery && cfg.delivery.audioQa) || 'block';
  if (mode === 'off') return { mode, ok: true, block: false, reasons: [] };
  const shots = deps.shots || (await import('./db.js')).Shots.list(projectId).filter((s) => s.chapter === chapterTitle && s.status !== 'obsolete').sort((a, b) => a.idx - b.idx);
  // 听写提示词：本剧专有名词（只放词不放台词）
  let vocab = '';
  try { vocab = deps.vocab != null ? deps.vocab : asrVocab((await import('./db.js')).Assets.list(projectId), shots.map((s) => [s.dialogue, s.narration].filter(Boolean).join(''))); } catch { vocab = ''; }
  let segments;
  try {
    if (deps.asr) segments = await deps.asr(srcAbs);
    else {
      const { envStatus, modelStatus, resolveSubtitleConfig, subtitlePaths } = await import('./subtitle.js'); const { withGpuAccess } = await import('./render-gate.js');
      // 只用已装好的本地识别：没装环境或没下模型就不核（不触发安装和下载）
      const sc = resolveSubtitleConfig(); const ms = modelStatus(sc.model); const env = envStatus();
      if (!env.ready || !(ms && ms.downloaded)) return { mode, ok: false, block: false, reasons: ['本地语音识别没装好（环境或模型），没核（不拦）'] };
      // 原始识别（不对齐剧本：对齐会把字换成 dialogue，核不出缺句和多出的话）；只用来核对，不出字幕
      const qaDevice = (await import('./render-gate.js')).postRenderActive() ? 'cpu' : ((cfg.delivery && cfg.delivery.audioQaDevice) || '');   // 出片后已让出槽位：用 CPU
      segments = await withGpuAccess(() => rawAsr({ srcAbs, python: env.pythonPath, script: path.join(path.dirname(subtitlePaths().scriptPath), 'raw_asr.py'), model: ms.path, language: sc.language, device: qaDevice, prompt: vocab }), { what: '交付前音轨核对（ASR）' });
    }
  } catch (e) {
    return { mode, ok: false, block: false, asrError: e.message || String(e), reasons: ['ASR 失败，没核（不拦）：' + (e.message || e)] };
  }
  // 静音和片长以外的识别段是模型在静音上编出来的（12-05 第1章片尾 184.8–196.6s「写真ge」「jag」，片长 189.7s、尾段几乎没声）：先去掉
  const raw = segments;
  try { segments = await (deps.dropSilent || dropSilentSegments)(srcAbs, segments); } catch { /* 查不了音量就按原样核 */ }
  const dubbed = !(cfg.delivery && cfg.delivery.narrationDubbed === false);   // 12-06 旁白改 H3 直出：默认当正常台词核
  const lines = expectedLines(shots, { narrationDubbed: dubbed });
  const promptEcho = detectPromptEchoSegments(raw, vocab);
  if (promptEcho.length) {
    logger.warn('audio-qa 检出 Whisper 整段复读 initial_prompt，缺句复核将强制走无 prompt 切片', { chapter: chapterTitle, count: promptEcho.length, sample: promptEcho[0] });
  }
  segments = dropVocabEcho(segments, vocab, lines);
  let cmp = compareAsr(segments, lines);
  // 截成片一段送识别（分段复核、缺句单镜复核共用）
  // device：缺句单镜复核固定用 CPU（12-14 EP23 23-23：同一段 GPU fp16 编出「请不吝点赞」，CPU 听得到；只截几段，CPU 也快）
  const sliceMemo = new Map();
  const getSliceAsr = async (device = null, { prompt = vocab } = {}) => {
    if (deps.sliceAsr) return (start, dur) => deps.sliceAsr(start, dur, { prompt });
    const key = device + '|' + prompt;
    if (sliceMemo.has(key)) return sliceMemo.get(key);
    let sliceAsr;
    const { envStatus, modelStatus, resolveSubtitleConfig, subtitlePaths } = await import('./subtitle.js'); const { withGpuAccess } = await import('./render-gate.js');
    const { runFfmpeg } = await import('./ffmpeg.js'); const os = await import('node:os');
    const sc = resolveSubtitleConfig(); const ms = modelStatus(sc.model); const env = envStatus();
    const qaDevice = (await import('./render-gate.js')).postRenderActive() ? 'cpu' : ((cfg.delivery && cfg.delivery.audioQaDevice) || '');   // 出片后已让出槽位：用 CPU
    const script = path.join(path.dirname(subtitlePaths().scriptPath), 'raw_asr.py');
    sliceAsr = async (start, dur) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-audioqa-slice-'));
      try {
        const part = path.join(tmp, 'p.wav');
        await runFfmpeg(['-y', '-ss', String(start), '-t', String(dur), '-i', srcAbs, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', part]);
        const run = () => rawAsr({ srcAbs: part, python: env.pythonPath, script, model: ms.path, language: sc.language, device: device || qaDevice, prompt });
          if (device === 'cpu') return await run();   // 只用 CPU 的不占 GPU 槽位
          return await withGpuAccess(run, { what: '交付前音轨核对（分段复核）' });
      } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 忽略 */ } }
    };
    sliceMemo.set(key, sliceAsr); return sliceAsr;
  };
  // 拦下时分段重识别复核，两遍都有的问题才算（整集一次识别会编话）；复核失败就按第一遍
  let recheck = null;
  if (cmp.block && !(deps.asr && !deps.sliceAsr)) {   // 测试只注入整集 asr 时不复核
    try {
      const sliceAsr = await getSliceAsr(null, { prompt: promptEcho.length ? '' : vocab });
      let total = deps.durationSec;
      if (!total) {
        const { execFile } = await import('node:child_process');
        total = Number(String(await new Promise((resolve) => execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', srcAbs], { windowsHide: true }, (e, so) => resolve(e ? '' : so)))).trim()) || 0;
      }
      let segs2 = await chunkedAsr(total, sliceAsr);
      try { segs2 = await (deps.dropSilent || dropSilentSegments)(srcAbs, segs2); } catch { /* 同上 */ }
      segs2 = dropVocabEcho(segs2, vocab, lines);
      const cmp2 = compareAsr(segs2, lines);
      recheck = { segments: segs2.length, reasons: cmp2.reasons, asr: segs2.map((x) => ({ start: +(+x.start).toFixed(1), end: +(+x.end).toFixed(1), text: x.text })) };
      const first = cmp;
      cmp = intersectQa(first, cmp2);
      cmp.first_pass = { reasons: first.reasons };
    } catch (e) {
      recheck = { error: e.message || String(e) };
    }
  }
  // 合成时无台词镜去人声的结果（silent-voice.js）：写进本报告，单镜复核时也用
  const sv = deps.silentVoice !== undefined ? deps.silentVoice : (projectDirAbs ? (await import('./silent-voice.js')).readSilentVoiceReport(projectDirAbs, chapterTitle, srcAbs) : null);
  const devoiced = new Set(((sv && sv.items) || []).filter((x) => x.separated && !x.error && !x.unsure && (!x.voice || x.clean)).map((x) => x.idx));
  // 「分镜外的人声」够拦时，再拿单镜原片核一遍（第2章：整集把音效和人声混着编成字）
  if (cmp.extraSec >= EXTRA_BLOCK_SEC && !(deps.asr && !deps.clipAsr)) {   // 测试只注入整集 asr 时不核
    try {
      const clips = (deps.clips || await chapterClips(projectId, shots)).map((c) => ({ ...c, silent: devoiced.has(c.idx) }));
      const rows = clipTimeline(clips);
      const total = deps.durationSec || await mediaSeconds(srcAbs);
      const sum = rows.length ? rows[rows.length - 1].end : 0;
      // 成片不是这些镜原样拼的（重出过、变速、加片头）就对不上时间，不放行
      if (!rows.length || Math.abs(total - sum) > 0.5) cmp.extra_check_error = '单镜时长合计 ' + sum.toFixed(1) + ' 秒，成片 ' + Number(total).toFixed(1) + ' 秒，对不上，没做单镜复核';
      else cmp = await verifyExtraByClips(cmp, rows, deps.clipAsr || ((r) => clipAsrLocal(r.abs, cfg)), lines, { second: deps.clipSecond || (deps.clipAsr ? null : (r, from, to) => secondClip(r.abs, from, to, cfg)), shots });
    } catch (e) { cmp.extra_check_error = e.message || String(e); }
  }
  // 缺句单镜复核（12-14 EP23 23-23：整集和分段两遍识别都在 238–262 秒漏了一整段，单镜听写和人耳都听得到）：
  // 每句缺的台词，从成片里截它那一镜的时间段单独识别，听到了就不算缺。用的是成片音轨，混音把人声盖住的照样拦。
  if (cmp.missing && cmp.missing.length && !(deps.asr && !deps.sliceAsr)) {
    try {
      const total = deps.durationSec || await mediaSeconds(srcAbs);
      let rows = [];
      let sum = 0;
      let clipErr = '';
      try {
        const clips = deps.clips || await chapterClips(projectId, shots);
        rows = clipTimeline(clips);
        sum = rows.length ? rows[rows.length - 1].end : 0;
      } catch (ce) {
        clipErr = ce && ce.message ? ce.message : String(ce);
      }
      let timelineFallback = '';
      if (!rows.length || Math.abs(total - sum) > 0.5) {
        const tl = deps.timelineRows ? { rows: deps.timelineRows, file: 'injected' } : readExportTimelineRows(srcAbs);
        const tlSum = tl && tl.rows.length ? tl.rows[tl.rows.length - 1].end : 0;
        if (tl && tl.rows.length && Math.abs(total - tlSum) <= 0.5) {
          rows = tl.rows;
          sum = tlSum;
          timelineFallback = tl.file;
          logger.info('audio-qa 单镜时长与成片不一致，已改用成片 timeline.json 兜底缺句切片复核', { chapter: chapterTitle, file: tl.file, total, sum });
        }
      }
      if (!rows.length || Math.abs(total - sum) > 0.5) {
        cmp.missing_check_error = clipErr || ('单镜时长合计 ' + sum.toFixed(1) + ' 秒，成片 ' + Number(total).toFixed(1) + ' 秒，对不上，没做缺句单镜复核');
      } else {
        let toPinyin = deps.toPinyin;
        if (toPinyin === undefined) { const { envStatus, subtitlePaths } = await import('./subtitle.js'); const env = envStatus(); toPinyin = env.pythonPath ? pythonToPinyin(env.pythonPath, path.join(path.dirname(subtitlePaths().scriptPath), 'to_pinyin.py')) : null; }
        // 先不带专有名词听一遍，没听到再带上听一遍（首轮已复读 initial_prompt 时仅跑无 prompt，避免再次复读）
        const sliceFns = [await getSliceAsr('cpu', { prompt: '' }), ...(!promptEcho.length && vocab ? [await getSliceAsr('cpu')] : [])];
        cmp = await verifyMissingBySlices(cmp, rows, sliceFns, lines, { toPinyin, vocab });
        if (timelineFallback) cmp.timeline_fallback = timelineFallback;
      }
    } catch (e) { cmp.missing_check_error = e.message || String(e); }
  }
  const narNoDub = dubbed ? [] : shots.filter((s) => normLine(s.narration || '').length >= 2).map((s) => ({ idx: s.idx, text: String(s.narration) }));
  if (narNoDub.length) cmp.notes = ['旁白 ' + narNoDub.length + ' 句没有配音（流水线还没有旁白配音这一步，只出字幕）：' + narNoDub.slice(0, 3).map((x) => '第' + x.idx + '镜「' + x.text.slice(0, 12) + '」').join('；')];
  const report = { at: new Date().toISOString(), chapter: chapterTitle, src: srcAbs, mode, segments: segments.length, dropped_silent: raw.length - segments.length, ...(promptEcho.length ? { prompt_echo: promptEcho } : {}), asr: raw.map((x) => ({ start: +(+x.start).toFixed(1), end: +(+x.end).toFixed(1), text: x.text })), ...cmp, ...(recheck ? { recheck } : {}), ...(sv ? { silent_devoice: { checked: sv.checked, error: sv.error, items: sv.items.filter((x) => x.voice || x.error || x.skipped || x.unsure) } } : {}) };
  let file = '';
  try { if (projectDirAbs) file = writeAudioQa(projectDirAbs, chapterTitle, report); } catch { /* 报告写不了不影响结论 */ }
  return { mode, ok: !cmp.block, block: mode === 'block' && cmp.block, reasons: cmp.reasons, report, file };
}

export async function mediaSeconds(abs) {
  const { execFile } = await import('node:child_process');
  return new Promise((resolve) => execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', abs], (err, out) => resolve(err ? 0 : Number(String(out).trim()) || 0)));
}

/** 合成用的那些镜：选用片原片路径、时长、剪掉的承接秒数。 */
async function chapterClips(projectId, shots) {
  const { ShotVideos } = await import('./db.js'); const { resolveProjectPath } = await import('./refs.js');
  const out = [];
  for (const s of shots.filter((x) => x.status === 'done' && x.video_path)) {
    const abs = resolveProjectPath(projectId, s.video_path);
    if (!abs || !fs.existsSync(abs)) throw new Error('第' + s.idx + '镜原片不在');
    out.push({ idx: s.idx, abs, duration: await mediaSeconds(abs), lead: (Number(ShotVideos.leadInOfShot(s)) || 0) / 24 });
  }
  return out;
}

async function secondClip(abs, from, to, cfg) { return (await import('./second-asr.js')).secondAsrSlice(abs, from, to, cfg); }

async function clipAsrLocal(abs, cfg) {
  const { envStatus, modelStatus, resolveSubtitleConfig, subtitlePaths } = await import('./subtitle.js'); const { withGpuAccess, postRenderActive } = await import('./render-gate.js');
  const sc = resolveSubtitleConfig(); const ms = modelStatus(sc.model); const env = envStatus();
  const device = postRenderActive() ? 'cpu' : ((cfg.delivery && cfg.delivery.audioQaDevice) || '');
  const segs = await withGpuAccess(() => rawAsr({ srcAbs: abs, python: env.pythonPath, script: path.join(path.dirname(subtitlePaths().scriptPath), 'raw_asr.py'), model: ms.path, language: sc.language, device }), { what: '交付前音轨核对（单镜复核）' });
  return dropSilentSegments(abs, segs);
}

/** 去掉落在静音上（段内音量很低）或超出片长的识别段。 */
export async function dropSilentSegments(srcAbs, segments, { minRms = 0.004 } = {}) {
  // 异步解码（总导 12-13 排第二：整集同步解码会把 4610 的事件循环卡住几分钟，别的请求全等着）
  const { execFile } = await import('node:child_process');
  const buf = await new Promise((resolve, reject) => execFile('ffmpeg', ['-v', 'error', '-i', srcAbs, '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], { encoding: 'buffer', maxBuffer: 1 << 28 }, (err, out) => (err ? reject(err) : resolve(out))));
  const pcm = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2)); const sr = 8000; const dur = pcm.length / sr;
  return (segments || []).filter((s) => {
    if (+s.start >= dur - 0.05) return false;
    const a = Math.max(0, Math.floor(+s.start * sr)); const b = Math.min(pcm.length, Math.ceil(Math.min(+s.end, dur) * sr));
    if (b <= a) return false;
    let sum = 0; for (let i = a; i < b; i++) { const v = pcm[i] / 32768; sum += v * v; }
    return Math.sqrt(sum / (b - a)) >= minRms;
  });
}

/** to_pinyin.py 包成 toPinyin(texts)：没装 pypinyin 或出错时返回 null（只按字比）。 */
export function pythonToPinyin(python, script, { timeoutMs = 60000 } = {}) {
  return async (texts) => {
    const { spawn } = await import('node:child_process');
    return await new Promise((resolve) => {
      let out = ''; let done = false; const fin = (v) => { if (!done) { done = true; resolve(v); } };
      const p = spawn(python, [script], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
      const t = setTimeout(() => { try { p.kill(); } catch {} fin(null); }, timeoutMs);
      p.stdout.on('data', (d) => { out += d.toString('utf8'); });
      p.on('error', () => { clearTimeout(t); fin(null); });
      p.on('close', () => { clearTimeout(t); try { const j = JSON.parse(out); fin(Array.isArray(j) ? j : null); } catch { fin(null); } });
      p.stdin.end(JSON.stringify(texts || []), 'utf8');
    });
  };
}
/** 成片 → 16k 单声道 wav → raw_asr.py → [{start,end,text}] */
export async function rawAsr({ srcAbs, python, script, model, language = 'auto', device = '', prompt = '', timeoutMs = 30 * 60 * 1000 }) {
  const { execFile } = await import('node:child_process'); const os = await import('node:os');
  const { runFfmpeg } = await import('./ffmpeg.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-audioqa-'));
  const wav = path.join(tmp, 'a.wav');
  try {
    await runFfmpeg(['-y', '-i', srcAbs, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
    const args = [script, wav, '--model', model, '--language', language || 'auto', ...(device ? ['--device', device] : []), ...(prompt ? ['--prompt', prompt] : [])];
    const out = await new Promise((resolve, reject) => execFile(python, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(-300))) : resolve(stdout))));
    const line = String(out).trim().split(/\r?\n/).filter(Boolean).pop() || '{}';
    return (JSON.parse(line).segments) || [];
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 忽略 */ } }
}

/**
 * 交付前查选用片的出片验收（clip-qa）：「重复」一项没过（同一个人出现两次、撞衫陌生人）就拦（总导 12-04，EP1–30 审查 P6：复制人 6 处）。
 * 设置 delivery.dupQa：'block'（默认）/ 'warn' / 'off'。没有验收文件的镜不算（验收是后台跑的）。返回 { mode, block, items:[{idx, note}] }。
 */
export async function dupQaFindings({ projectId, chapterTitle, projectDirAbs, deps = {} }) {
  const cfg = deps.cfg || (await import('./config.js')).loadConfig();
  const mode = (cfg.delivery && cfg.delivery.dupQa) || 'block';
  if (mode === 'off') return { mode, block: false, items: [] };
  const db = deps.db || await import('./db.js');
  const shots = db.Shots.list(projectId).filter((s) => s.chapter === chapterTitle && s.status !== 'obsolete');
  const items = [];
  for (const s of shots) {
    const v = (db.ShotVideos.listByShot(s.id) || []).find((x) => x.selected);
    if (!v) continue;
    let qa = null; try { qa = JSON.parse(fs.readFileSync(path.join(projectDirAbs, 'frames', 'qa', v.id + '.json'), 'utf8')); } catch { continue; }
    const d = (qa.items || []).find((x) => x.key === 'duplicates');
    if (d && d.ok === false) items.push({ idx: s.idx, note: String(d.note || '').slice(0, 80) });
  }
  return { mode, block: mode === 'block' && items.length > 0, items: items.sort((a, b) => a.idx - b.idx) };
}
