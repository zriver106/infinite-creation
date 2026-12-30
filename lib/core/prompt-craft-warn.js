// 提示词存盘提醒（只报不拦，12-12 审片规则时序核对：规则书读到了、写稿没照写的两类）
//   ① 群演只写了否定句（「every background guest wears other colours」）：F-001／群演服色规则要逐人写颜色和款式，只写否定模型照样撞衫
//   ② 画里有玻璃、窗、镜子，没写倒影里有什么（FX-022）：倒影成第二个人
const CROWD = /\b(background|extras?|guests?|passers?-?by|crowd|bystanders?|onlookers?|diners?|customers?|classmates)\b/i;
const NEG = /\b(other colou?rs?|not (?:wearing|dressed in|in)|never wears?|no one (?:else )?(?:wears?|is dressed)|none of them wears?|avoid(?:s|ing)? (?:his|her|their) colou?rs?)\b/i;
const COLOUR = /\b(red|blue|navy|green|olive|grey|gray|beige|brown|tan|white|black|yellow|purple|pink|orange|khaki|cream|maroon|teal)\b/i;
// 只认会映出人的大面反光：镜子、玻璃墙/门、落地窗、橱窗，或人紧挨着窗、玻璃（普通「房间有窗」不提醒）
const GLASS = /\b(mirrors?|glass (?:wall|door|partition|panel)s?|floor-to-ceiling windows?|french windows?|shop windows?|display windows?|(?:in front of|by|against|beside|next to|facing) the (?:window|glass))\b/i;
const REFLECT = /\b(reflect(?:s|ed|ion|ions)?|shows only|no one is reflected|nobody is reflected)\b/i;

// ③ 否定句里点名衣服、颜色，又和窗外、玻璃、倒影写在一起（12-12 第13章：「no second white T-shirt or light-blue shirt ever appears outside」，六镜窗外全是白T人影）
const NEG_WORD = /\b(no|never|nobody|neither|nor|not)\b/i;
const CLOTH = /\b(t-?shirt|shirt|jacket|coat|dress|suit|hoodie|polo|uniform|sweater)\b/i;
const OUTSIDE = /\b(outside|window|glass|reflect\w*|mirror|garden|yard)\b/i;

// ④ 反“粉红大象”克隆禁词 `never a second <Name>`（只提醒不回退，避免老稿返修批量反弹；新稿按 FX-039 改正向单人描述）
const NEVER_SECOND_NAME_RE = /\bnever a second [A-Z][a-z]+\b/g;

export function promptCraftWarnings(text) {
  const t = String(text || '');
  const sents = t.split(/(?<=[.;!?。；])\s+|\n+/).filter(Boolean);
  const out = [];
  const crowdNeg = sents.filter((s) => CROWD.test(s) && NEG.test(s));
  const crowdPos = sents.some((s) => CROWD.test(s) && COLOUR.test(s) && !NEG.test(s));
  if (crowdNeg.length && !crowdPos) out.push('群演只写了否定句（「' + crowdNeg[0].trim().slice(0, 60) + '」）：逐人写颜色和款式（如 a man in a navy polo, a woman in a beige dress），只写「穿别的颜色」模型照样撞衫');
  const glassS = sents.find((s) => GLASS.test(s));
  if (glassS && !REFLECT.test(t)) out.push('画里有玻璃、窗或镜子（「' + glassS.trim().slice(0, 50) + '」），没写倒影（FX-022）：写一句 the glass shows only …; no person is reflected，或者让机位避开');
  const negCloth = sents.find((s) => NEG_WORD.test(s) && CLOTH.test(s) && OUTSIDE.test(s));
  if (negCloth) out.push('否定句里点名了衣服（「' + negCloth.trim().slice(0, 60) + '」）：模型会照着画出来。改成正面写玻璃里、窗外是什么（照场景图），衣服只在人物定义句里写（FX-022）');
  const nsHits = [...new Set([...t.replace(/<d>[\s\S]*?<\/d>/g, ' ').matchAll(NEVER_SECOND_NAME_RE)].map((m) => m[0]))];
  if (nsHits.length) out.push('反粉红大象（FX-039，只提醒）：出现负向克隆禁词（' + nsHits.slice(0, 3).join(' / ') + '），建议新稿改为正向单人清晰描述');
  return out;
}
