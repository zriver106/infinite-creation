// 提示词存盘提醒（只报不拦，12-12 审片规则时序核对：规则书读到了、写稿没照写的两类）
//   ① 群演只写了否定句（「every background guest wears other colours」）：F-001／群演服色规则要逐人写颜色和款式，只写否定模型照样撞衫
//   ② 画里有玻璃、窗、镜子，没写倒影里有什么（FX-022）：倒影成第二个人
const CROWD = /\b(background|extras?|guests?|passers?-?by|crowd|bystanders?|onlookers?|diners?|customers?|classmates)\b/i;
const NEG = /\b(other colou?rs?|not (?:wearing|dressed in|in)|never wears?|no one (?:else )?(?:wears?|is dressed)|none of them wears?|avoid(?:s|ing)? (?:his|her|their) colou?rs?)\b/i;
const COLOUR = /\b(red|blue|navy|green|olive|grey|gray|beige|brown|tan|white|black|yellow|purple|pink|orange|khaki|cream|maroon|teal)\b/i;
// 只认会映出人的大面反光：镜子、玻璃墙/门、落地窗、橱窗，或人紧挨着窗、玻璃（普通「房间有窗」不提醒）
const GLASS = /\b(mirrors?|glass (?:wall|door|partition|panel)s?|floor-to-ceiling windows?|french windows?|shop windows?|display windows?|(?:in front of|by|against|beside|next to|facing) the (?:window|glass))\b/i;
const REFLECT = /\b(reflect(?:s|ed|ion|ions)?|shows only|no one is reflected|nobody is reflected)\b/i;

export function promptCraftWarnings(text) {
  const t = String(text || '');
  const sents = t.split(/(?<=[.;!?。；])\s+|\n+/).filter(Boolean);
  const out = [];
  const crowdNeg = sents.filter((s) => CROWD.test(s) && NEG.test(s));
  const crowdPos = sents.some((s) => CROWD.test(s) && COLOUR.test(s) && !NEG.test(s));
  if (crowdNeg.length && !crowdPos) out.push('群演只写了否定句（「' + crowdNeg[0].trim().slice(0, 60) + '」）：逐人写颜色和款式（如 a man in a navy polo, a woman in a beige dress），只写「穿别的颜色」模型照样撞衫');
  const glassS = sents.find((s) => GLASS.test(s));
  if (glassS && !REFLECT.test(t)) out.push('画里有玻璃、窗或镜子（「' + glassS.trim().slice(0, 50) + '」），没写倒影（FX-022）：写一句 the glass shows only …; no person is reflected，或者让机位避开');
  return out;
}
