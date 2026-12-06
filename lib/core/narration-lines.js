// 旁白改 H3 直出（12-06 Andy EP1 1-18「这个没心声也没语音」）：台词门、音轨核对把旁白当正常台词查。
/** 台词门要查的全部台词：dialogue 加上旁白（narration 每行记成「旁白：原文」，已带说话人的行原样）。 */
export function withNarration(dialogue, narration) {
  const nar = String(narration || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
    .map((x) => (/^[^：:]{1,40}[：:]/.test(x) ? x : '旁白：' + x));
  return [String(dialogue || '').trim(), ...nar].filter(Boolean).join('\n');
}
