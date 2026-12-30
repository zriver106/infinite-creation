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

// ⑤ 规则 8（EP26 #24 / EP30 #36）：安静氛围下 overall_soundscape 出现否定噪音词或高响度金属/机械诱发词
const QUIET_AMBIENCE_RE = /\b(?:quiet|silent|whisper[- ]quiet|peaceful|hushed|serene|calm|stillness)\b/i;
const AUDIO_NEG_NOISE_RE = /\b(?:no|zero|without|never)\b[^.;,\n]{0,36}\b(?:rumbl(?:e|ing)|slam(?:s|ming)?|bang(?:s|ing)?|crash(?:es|ing)?|clank(?:s|ing)?|clang(?:s|ing)?|roar(?:s|ing)?|buzz(?:es|ing)?|hum(?:s|ming)?|motor(?:s|ized)?|electric|metallic|thud(?:s|ding)?|clunk(?:s|ing)?|squeak(?:s|ing)?|creak(?:s|ing)?)\b/gi;
const AUDIO_LOUD_MECH_RE = /\b(?:gate\s+(?:latch|hinges?)|heavy\s+(?:door|gate|metal|iron)|electric\s+(?:gate|motor)|metal(?:lic)?\s+(?:thud|clunk|slam|clang|latch|gate)|thud(?:s|ding)?|clunk(?:s|ing)?|clang(?:s|ing)?|slam(?:s|ming)?)\b/gi;

// ⑥ 规则 9a（EP26 #24）：对称双开门要求单手只推一扇、另一扇紧闭（易触发另一扇幽灵自开）
const DOUBLE_DOOR_RE = /\bdouble\s+(?:doors?|gates?)\b/i;
const SINGLE_LEAF_RE = /\b(?:only one (?:leaf|door|side|panel)|other (?:leaf|door|side|panel) (?:stays?|remains?) (?:closed|shut|still)|leaves? the other (?:leaf|door|panel) (?:closed|shut)|single[- ]hand(?:edly)? (?:pushes?|opens?) (?:one|the (?:left|right)) (?:leaf|door))\b/i;

// ⑦ 规则 9b（EP30 #36）：单镜内同一手臂/取放循环动作 >=4 次（H3 存在 N=3 上限，易拖慢或提前停摆）
const REPEAT_FOUR_PLUS_RE = /\b(?:(?:four|[4-9]|\d{2,})\s+(?:times|reps?|repetitions?|gold bars?|bars?|ingots?|boxes?|bags?|cups?|items?|pieces?)\b[^.\n]{0,40}\b(?:one by one|in a row|repeatedly|lift|lifts|lifting|pick|picks|picking|pull|pulls|pulling|place|places|placing|stack|stacks|stacking|put|puts|putting|load|loads|loading|drop|drops|dropping)\b|(?:pulls?|lifts?|places?|stacks?|puts?|drops?|loads?|repeats?|taps?|knocks?)\b[^.\n]{0,40}\b(?:four|[4-9]|\d{2,})\s+(?:times|bars?|ingots?|pieces?|items?|bags?|cups?)\b|one,\s*two,\s*three,\s*four)/gi;

function soundscapeSection(text) {
  const m = String(text || '').match(/overall_soundscape\s*:\s*([\s\S]*?)(?=\n\s*(?:non_diegetic_music|background\s+music|```)|\n\n|$)/i);
  return m ? m[1].trim() : '';
}

export function promptCraftWarnings(text) {
  const t = String(text || '');
  const noD = t.replace(/<d>[\s\S]*?<\/d>/g, ' ');
  const sents = t.split(/(?<=[.;!?。；])\s+|\n+/).filter(Boolean);
  const out = [];
  const crowdNeg = sents.filter((s) => CROWD.test(s) && NEG.test(s));
  const crowdPos = sents.some((s) => CROWD.test(s) && COLOUR.test(s) && !NEG.test(s));
  if (crowdNeg.length && !crowdPos) out.push('群演只写了否定句（「' + crowdNeg[0].trim().slice(0, 60) + '」）：逐人写颜色和款式（如 a man in a navy polo, a woman in a beige dress），只写「穿别的颜色」模型照样撞衫');
  const glassS = sents.find((s) => GLASS.test(s));
  if (glassS && !REFLECT.test(t)) out.push('画里有玻璃、窗或镜子（「' + glassS.trim().slice(0, 50) + '」），没写倒影（FX-022）：写一句 the glass shows only …; no person is reflected，或者让机位避开');
  const negCloth = sents.find((s) => NEG_WORD.test(s) && CLOTH.test(s) && OUTSIDE.test(s));
  if (negCloth) out.push('否定句里点名了衣服（「' + negCloth.trim().slice(0, 60) + '」）：模型会照着画出来。改成正面写玻璃里、窗外是什么（照场景图），衣服只在人物定义句里写（FX-022）');
  const nsHits = [...new Set([...noD.matchAll(NEVER_SECOND_NAME_RE)].map((m) => m[0]))];
  if (nsHits.length) out.push('反粉红大象（FX-039，只提醒）：出现负向克隆禁词（' + nsHits.slice(0, 3).join(' / ') + '），建议新稿改为正向单人清晰描述');
  const sc = soundscapeSection(t);
  if (sc && QUIET_AMBIENCE_RE.test(sc)) {
    const aHits = [...new Set([
      ...[...sc.matchAll(AUDIO_NEG_NOISE_RE)].map((m) => m[0].trim()),
      ...[...sc.matchAll(AUDIO_LOUD_MECH_RE)].map((m) => m[0].trim()),
    ])];
    if (aHits.length) {
      out.push('音频诱发词（E-016，只提醒）：overall_soundscape 要求安静氛围却出现否定噪音或金属/机械强响词（' + aHits.slice(0, 3).join(' / ') + '），易诱发低频轰鸣或尖峰硬削波；请仅写纯正向轻柔环境音');
    }
  }
  if (DOUBLE_DOOR_RE.test(noD) && SINGLE_LEAF_RE.test(noD)) {
    out.push('双开门单推风险（H1-007，只提醒）：双开门要求只推一扇、另一扇紧闭易触发另一扇幽灵自开；建议改为双手对称平推两扇或换用单开门');
  }
  const repHits = [...new Set([...noD.matchAll(REPEAT_FOUR_PLUS_RE)].map((m) => m[0].trim().slice(0, 50)))];
  if (repHits.length) {
    out.push('动作重复上限提醒（H1-007，只提醒）：单镜未切分时同一手臂循环动作建议 ≤3 次（命中：' + repHits.slice(0, 2).join(' / ') + '），≥4 次易拖慢或提前停摆；建议改双机位 2+2 或拆镜，且勿在装填镜尾加扶手待机拍');
  }
  return out;
}
