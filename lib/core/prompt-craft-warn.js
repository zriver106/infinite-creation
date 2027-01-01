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

// ⑤ 规则 8（EP26 #24 / EP30 #36）与规则 12（EP29 #11 / EP26 #25）：安静氛围下 overall_soundscape 出现否定噪音词或高响度金属/机械/铃声诱发词
const QUIET_AMBIENCE_RE = /\b(?:quiet|silent|whisper[- ]quiet|peaceful|hushed|serene|calm|stillness)\b/i;
const AUDIO_NEG_NOISE_RE = /\b(?:no|zero|without|never)\b[^.;,:)\n]{0,36}\b(?:rumbl(?:e|ing)|slam(?:s|ming)?|bang(?:s|ing)?|crash(?:es|ing)?|clank(?:s|ing)?|clang(?:s|ing)?|roar(?:s|ing)?|buzz(?:es|ing)?|hum(?:s|ming)?|motor(?:s|ized)?|electric|metallic|thud(?:s|ding)?|clunk(?:s|ing)?|squeak(?:s|ing)?|creak(?:s|ing)?|ring(?:ing|tone)?|dial\s+tone|chime(?:s|ing)?|connecting\s+(?:chimes?|tones?)|door\s+slam)\b/gi;
const AUDIO_LOUD_MECH_RE = /\b(?:gate\s+(?:latch|hinges?)|heavy\s+(?:door|gate|metal|iron)|electric\s+(?:gate|motor)|metal(?:lic)?\s+(?:thud|clunk|slam|clang|latch|gate)|thud(?:s|ding)?|clunk(?:s|ing)?|clang(?:s|ing)?|slam(?:s|ming)?)\b/gi;

// ⑤b 规则 12 补充：剧本未写关门/摔门却写 door slams/closes；安静/倾听拍中写了剧本未要求的 nod
const SB_DOOR_CLOSE_RE = /(?:关门|摔门|推门|带上门|门关|门甩|砰地关|合上)/;
const POS_DOOR_CLOSE_RE = /\b(?:door|doors|gate|gates)\s+(?:slams?|closes?)\b/gi;
const DOOR_NEG_CTX_RE = /\b(?:no|zero|without|never|not|doesn'?t|does\s+not)\b[^.;,\n]{0,24}$/i;
const SB_NOD_RE = /(?:点头|点点头|颔首)/;
const SILENT_NOD_RE = /\b(?:listens?|silent(?:ly)?|still|without speaking|no dialogue|says nothing)\b[^.\n]{0,40}\b(?:nods?|nodding)\b|\b(?:nods?|nodding)\b[^.\n]{0,40}\b(?:silent(?:ly)?|lips? closed|without speaking|says nothing)\b/i;

// ⑤c 规则 13（EP26 #39 / EP14 #16/#17）：单字+句号硬断、单人对话镜时长明显过长
const D_TAG_RE = /<d>\s*(?:\[[^\]]*\]\s*)?([\s\S]*?)\s*<\/d>/gi;
const ONE_CHAR_PERIOD_RE = /(?:^|[。！？!?])([\u4e00-\u9fff]。)/g;

// ⑥ 规则 9a（EP26 #24）：对称双开门要求单手只推一扇、另一扇紧闭（易触发另一扇幽灵自开）
const DOUBLE_DOOR_RE = /\bdouble\s+(?:doors?|gates?)\b/i;
const SINGLE_LEAF_RE = /\b(?:only one (?:leaf|door|side|panel)|other (?:leaf|door|side|panel) (?:stays?|remains?) (?:closed|shut|still)|leaves? the other (?:leaf|door|panel) (?:closed|shut)|single[- ]hand(?:edly)? (?:pushes?|opens?) (?:one|the (?:left|right)) (?:leaf|door))\b/i;

// ⑦ 规则 9b（EP30 #36）：单镜内同一手臂/取放循环动作 >=4 次（H3 存在 N=3 上限，易拖慢或提前停摆）
const REPEAT_FOUR_PLUS_RE = /\b(?:(?:four|[4-9]|\d{2,})\s+(?:times|reps?|repetitions?|gold bars?|bars?|ingots?|boxes?|bags?|cups?|items?|pieces?)\b[^.\n]{0,40}\b(?:one by one|in a row|repeatedly|lift|lifts|lifting|pick|picks|picking|pull|pulls|pulling|place|places|placing|stack|stacks|stacking|put|puts|putting|load|loads|loading|drop|drops|dropping)\b|(?:pulls?|lifts?|places?|stacks?|puts?|drops?|loads?|repeats?|taps?|knocks?)\b[^.\n]{0,40}\b(?:four|[4-9]|\d{2,})\s+(?:times|bars?|ingots?|pieces?|items?|bags?|cups?)\b|one,\s*two,\s*three,\s*four)/gi;

function soundscapeSection(text) {
  const m = String(text || '').match(/overall_soundscape\s*:\s*([\s\S]*?)(?=\n\s*(?:non_diegetic_music|background\s+music|```)|\n\n|$)/i);
  return m ? m[1].trim() : '';
}

function speakerCountOfDialogue(dialogue) {
  const names = new Set();
  for (const line of String(dialogue || '').split(/\r?\n/)) {
    const m = line.match(/^\s*([^：:（(\n]{1,16})(?:\s*[（(][^）)]*[）)])?\s*[：:]/);
    if (m && m[1].trim()) names.add(m[1].trim());
  }
  return names.size;
}

export function promptCraftWarnings(text, { duration = 0, dialogue = '', storyboard = '' } = {}) {
  const t = String(text || '');
  const noD = t.replace(/<d>[\s\S]*?<\/d>/g, ' ');
  const sb = String(storyboard || '');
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
      out.push('音频诱发词（E-016，只提醒）：overall_soundscape 要求安静氛围却出现否定噪音或金属/机械/铃声强响词（' + aHits.slice(0, 3).join(' / ') + '），易诱发低频轰鸣、铃声或尖峰硬削波；请仅写纯正向轻柔环境音（如 quiet serene room tone）');
    }
  }
  if (sb && !SB_DOOR_CLOSE_RE.test(sb)) {
    const dcHits = [...noD.matchAll(POS_DOOR_CLOSE_RE)]
      .filter((m) => !DOOR_NEG_CTX_RE.test(noD.slice(Math.max(0, m.index - 28), m.index)))
      .map((m) => m[0].trim());
    if (dcHits.length) {
      out.push('反粉红大象（FX-039，只提醒）：分镜未写关门/摔门，提示词出现「' + dcHits[0] + '」，易诱发大门自关砸响；请改为正向静态描述（如 both double door leaves rest completely still and wide open）');
    }
  }
  if (SILENT_NOD_RE.test(noD) && (!sb || !SB_NOD_RE.test(sb))) {
    const nm = noD.match(SILENT_NOD_RE);
    out.push('无必要点头提醒（FX-039，只提醒）：安静/倾听拍中写了 nod（「' + nm[0].trim().slice(0, 48) + '」），易诱发颈部抽搐或静音张嘴；无剧情必要请改为静立注视、眨眼、指尖微动等静态描写');
  }
  const dBodies = [...t.matchAll(D_TAG_RE)].map((m) => m[1].replace(/\s+/g, '').trim()).filter(Boolean);
  const oneCharHits = [...new Set(dBodies.flatMap((b) => [...b.matchAll(ONE_CHAR_PERIOD_RE)].map((m) => m[1])))];
  if (oneCharHits.length) {
    out.push('单字句号停顿提醒（H1-007，只提醒）：台词含单字+句号硬断（' + oneCharHits.slice(0, 3).map((x) => '「' + x + '」').join('') + '），易拉出 0.6–2.1s 死寂真空与僵张嘴；若可改稿，建议 dialogue、<d>、sub_shots 三处同改为逗号或连读');
  }
  const dur = Number(duration) || 0;
  const spkCnt = dialogue ? speakerCountOfDialogue(dialogue) : new Set([...t.matchAll(/\(S(\d+)\)/g)].map((m) => m[1])).size;
  const heavyAction = /(?:光幕|系统|Q版|弹幕|走到|走进|走出|转身走|跑|打|摔|倒|开车|拿|掏|递|翻|打开|手机|屏幕|锁屏|推开|搬|放)/.test(sb);
  if (dur >= 9 && spkCnt === 1 && dBodies.length > 0 && !heavyAction) {
    const han = dBodies.join('').replace(/[^\u4e00-\u9fff]/g, '').length;
    const est = han / 4.2 + Math.max(0, dBodies.length - 1) * 0.4;
    if (han > 0 && dur - est > 5.0) {
      out.push('时长-语速预算提醒（H1-007，只提醒）：单人对话镜时长 ' + dur + 's，预估台词仅 ' + est.toFixed(1) + 's（余量 ' + (dur - est).toFixed(1) + 's），易迫使 H3 拉出长静音或僵张大嘴；建议时长贴近预估语速时长 + 1.5~2.5s');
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
