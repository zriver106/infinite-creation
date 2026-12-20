// 烧字幕前自己断行（11-28 跟进2 报：一条 19 字的字幕被 libass 自动折行，逗号落到第二行行首）。
// 做法：按画面宽度算一行放得下多少字；超宽的字幕在标点后面断（逗号、顿号、破折号等留在上一行末尾），
// 没有合适标点时按字数均分，但行首不准是标点；烧录时配 WrapStyle=2，libass 不再自己折行，只认这里的换行。
// 只改烧进画面的那份，旁边附带的 .srt 文件保持原文。

// 行尾可以断开的标点（断在它后面）；也不准出现在行首
const BREAK_AFTER = '，、；：。！？…—,;:!?';
const NO_LINE_START = BREAK_AFTER + '）」』”’)]》%％';
// 与 tools/textbreak_zh.py 同口径的中文词界规则（Batch 2：烧录断行禁劈词）
const AFTER_OK = '的了着过完吧呢啊吗哦呀嘛啦么';
const BEFORE_OK = '给把被跟和对向在从让叫我你他她它咱您就才都也还又再而但却可';
const VERB_START = '拿回去来找买看带送接取放问打开关';
const NUM_CH = '0123456789０１２３４５６７８９零一二三四五六七八九十百千万亿两.,';
const OPEN_Q = '「“"（(《『';
const CLOSE_Q = '」”"）)》』';
const FOUR_PAIRS = [['一', '不'], ['不', '不'], ['有', '有'], ['越', '越'], ['没', '没'], ['一', '一']];
const NO_SPLIT_WORDS = new Set([
  '继续', '已经', '可以', '立刻', '立即', '马上', '系统', '交易', '现在', '突然', '其实', '一定', '直接', '刚刚',
  '开始', '结束', '完成', '确定', '取消', '准备', '需要', '应该', '可能', '必须', '以为', '知道', '觉得', '明白',
  '清楚', '看见', '听到', '说话', '手机', '电脑', '方案', '老板', '同事', '公司', '东西', '问题', '事情', '时候',
  '地方', '时间', '今天', '明天', '昨天', '晚上', '中午', '上午', '下午', '刚才', '以后', '之前', '然后', '因为',
  '所以', '但是', '不过', '虽然', '如果', '只要', '只有', '还是', '或者', '而且', '并且', '不是', '没有', '不要',
  '不能', '不会', '怎么', '什么', '哪里', '这里', '那里', '自己', '大家', '别人', '一起', '一下', '一点', '一直',
  '一样', '一边', '一般', '本来', '原来', '果然', '居然', '竟然', '肯定', '当然', '确实', '实在', '真的', '完全',
  '根本', '非常', '特别', '稍微', '有点', '多少', '几个', '所有', '全部', '任何', '每个', '其他', '另外', '此外',
  '于是', '终于', '差点', '顺便', '赶紧', '连忙', '慢慢', '轻轻', '悄悄', '明明', '偏偏', '反正', '毕竟', '到底',
  '难道', '恐怕', '大概', '也许', '似乎', '好像', '简直', '幸亏', '难怪', '至少', '最多', '左右', '上下', '前后',
  '里面', '外面', '旁边', '对面', '中间', '附近', '周围', '视频', '记录', '付款', '支付', '转账', '到账', '余额',
  '银行', '金额', '价格', '金条', '金砖', '玫瑰', '海鲜', '自助', '外卖', '盖浇', '肥肠', '办公', '工位', '走廊',
  '电梯', '酒店', '餐厅', '经理', '客户', '朋友', '同学', '医生', '警察', '民警', '司机', '主管', '保镖', '保安',
  '服务', '人员', '工作', '上班', '加班', '下班', '吃饭', '喝酒', '开车', '走路', '回头', '转身', '抬头', '低头',
  '伸手', '点头', '摇头', '微笑', '冷笑', '苦笑', '尴尬', '生气', '高兴', '开心', '难过', '紧张', '害怕', '担心',
  '放心', '小心', '注意', '帮忙', '谢谢', '客气', '意思', '关系', '名字', '电话', '号码', '消息', '短信', '来电',
  '冷却', '物品', '宿主', '主人', '效劳', '激活', '打开', '关闭', '删除', '保存', '确认', '拒绝', '同意', '接受',
]);
const isCjk = (ch) => ch >= '\u4e00' && ch <= '\u9fff';
const isAsciiAlnum = (ch) => /[0-9A-Za-z]/.test(ch);

export function badCut(chars, i) {
  const a = chars[i]; const b = chars[i + 1];
  if (!a || !b) return false;
  if (NO_SPLIT_WORDS.has(a + b)) return true;
  if (isAsciiAlnum(a) && isAsciiAlnum(b)) return true;
  if (NUM_CH.includes(a) && NUM_CH.includes(b)) return true;
  if (NUM_CH.includes(a) && a !== '.' && a !== ',' && isCjk(b) && !BREAK_AFTER.includes(b) && !BEFORE_OK.includes(b) && !AFTER_OK.includes(b)) return true;
  if ('块元毛角点'.includes(a) && NUM_CH.includes(b)) return true;
  if (a === '一') return true;
  if (isCjk(a) && a === b) return true;
  if (i >= 1 && NUM_CH.includes(chars[i - 1]) && (a === ':' || a === '：') && NUM_CH.includes(b)) return true;
  if (NUM_CH.includes(a) && (b === ':' || b === '：') && i + 2 < chars.length && NUM_CH.includes(chars[i + 2])) return true;
  for (let j = Math.max(0, i - 2); j <= i; j++) {
    if (j + 3 < chars.length && j < i + 1 && i + 1 <= j + 3 && FOUR_PAIRS.some(([x, y]) => chars[j] === x && chars[j + 2] === y)) return true;
  }
  let depth = 0;
  for (let k = 0; k <= i; k++) {
    if (OPEN_Q.includes(chars[k])) depth++;
    else if (CLOSE_Q.includes(chars[k])) depth = Math.max(0, depth - 1);
  }
  return depth > 0;
}

export function goodCut(chars, i) {
  const a = chars[i]; const b = chars[i + 1];
  if (!a || !b) return false;
  return BREAK_AFTER.includes(a) || CLOSE_Q.includes(a) || AFTER_OK.includes(a) || BEFORE_OK.includes(b)
    || /\s/.test(a) || /\s/.test(b) || (VERB_START.includes(b) && isCjk(a) && a !== b && !NUM_CH.includes(a));
}

/** 显示宽度：中日韩全角字算 1，半角字母数字算 0.5。 */
export function textUnits(s) {
  let n = 0;
  for (const ch of String(s || '')) n += /[\x00-\x7f -ÿ]/.test(ch) ? 0.5 : 1;
  return n;
}

/**
 * 一行放得下多少个全角字。SRT 交给 libass 时脚本分辨率按默认 384×288，字号按画面高 / 288 放大，
 * 全角字的步进约为放大后字号的 0.75（实测 1280×720、FontSize 36：每字约 68px）；左右各留 5% 边距。
 */
export function maxUnitsPerLine(width, height, fontSize) {
  const px = Number(fontSize) * (Number(height) / 288) * 0.75;
  if (!(px > 0) || !(width > 0)) return 0;
  return Math.max(6, Math.floor((width * 0.9) / px));
}

/** 把一行切成每行不超过 max 个单位的几行：优先标点后断、其次词界断、禁劈常见双字词/数字量词/四字格、行首不留标点。 */
export function wrapLine(line, max) {
  const chars = Array.from(String(line || ''));
  if (!max || textUnits(line) <= max) return [String(line || '')];
  const out = [];
  let rest = chars;
  while (textUnits(rest.join('')) > max) {
    const total = textUnits(rest.join(''));
    const nLines = Math.ceil(total / max);
    const ideal = total / nLines;
    let best = -1;
    // 两轮放宽：0 全守（含禁劈词）；1 放开禁劈词（仍守最少行数与行首不留标点）
    for (const relax of [0, 1]) {
      let bestScore = Infinity; let acc = 0;
      for (let i = 0; i < rest.length - 1; i++) {
        acc += textUnits(rest[i]);
        if (acc > max) break;
        if (NO_LINE_START.includes(rest[i + 1])) continue;
        if (total - acc > max * (nLines - 1)) continue;
        if (relax === 0 && badCut(rest, i)) continue;
        const punct = BREAK_AFTER.includes(rest[i]) || CLOSE_Q.includes(rest[i]);
        const good = !punct && goodCut(rest, i);
        const score = Math.abs(acc - ideal) - (punct ? max : (good ? 3 : 0));
        if (score < bestScore) { bestScore = score; best = i; }
      }
      if (best >= 0) break;
    }
    if (best < 0) {
      let a = 0; best = 0;
      for (let i = 0; i < rest.length; i++) { a += textUnits(rest[i]); if (a > max) break; best = i; }
      while (best + 1 < rest.length - 1 && NO_LINE_START.includes(rest[best + 1])) best++;
    }
    out.push(rest.slice(0, best + 1).join(''));
    rest = rest.slice(best + 1);
  }
  if (rest.length) out.push(rest.join(''));
  return out;
}

/** SRT 全文：每条字幕的正文逐行按宽度断行（时间轴和序号不动）。 */
export function wrapSrtForBurn(srt, max) {
  if (!max) return srt;
  const blocks = String(srt || '').replace(/\r\n/g, '\n').split(/\n{2,}/);
  return blocks.map((b) => {
    const lines = b.split('\n');
    const ti = lines.findIndex((l) => /-->/.test(l));
    if (ti < 0) return b;
    const head = lines.slice(0, ti + 1);
    const body = lines.slice(ti + 1).flatMap((l) => wrapLine(l, max));
    return head.concat(body).join('\n');
  }).join('\n\n');
}

// 烧录字幕样式（12-03 Andy「字幕也太夸张了…调整到正常的」；样式由总导定）。
// SRT 交给 libass 时脚本分辨率默认 384×288，FontSize / Outline / MarginV 都是 288 单位，渲染时再按「画面高 / 288」放大；
// 以前按像素算（宽/36）再被放大一次，720P 横屏实际约 90px（画面高 1/8）。
// 现在：字高约画面高 4.7%（1080 下约 51px）→ FontSize 13.6；白字黑描边约 2px（1080 下）→ Outline 0.55；不加底框；
// 底边距约 60px（1080 下）→ MarginV 16；一行最多 18 个全角字，且不超过画面宽能放下的字数。
// 竖屏按短边算（宽高比缩小），否则 9:16 一行放不下几个字。
export const BURN_MAX_UNITS = 16;   // 一行最多 16 个汉字（总导 12-06）
export const BURN_FONT = 'Microsoft YaHei';
const r1 = (x) => Math.round(x * 100) / 100;
export function burnSubtitleStyle(width, height) {
  const w = Number(width); const h = Number(height);
  const k = w > 0 && h > 0 ? Math.min(1, w / h) : 1;   // 横屏 1；竖屏 = 宽/高
  // 字号（总导 12-06 Andy「字幕太小了」）：1080p 下汉字实测字高约 58 像素（画面高 5.4%）；13.6 只有约 37 像素。按最终 1920×1080 画布压字幕
  const fontSize = r1(21.5 * k);
  const outline = r1(0.7 * k);
  const marginV = 17;   // 底边距约画面高 6%
  const maxUnits = w > 0 && h > 0 ? Math.min(BURN_MAX_UNITS, maxUnitsPerLine(w, h, fontSize)) : BURN_MAX_UNITS;
  return { fontSize, outline, marginV, maxUnits, fontName: BURN_FONT };
}

/** libass force_style 串（逗号分隔，外层由调用方加单引号）。 */
export function burnForceStyle(st) {
  return 'FontName=' + st.fontName + ',FontSize=' + st.fontSize + ',PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=' + st.outline + ',Shadow=0.6,BackColour=&H80000000,MarginV=' + st.marginV + ',WrapStyle=2';
}
