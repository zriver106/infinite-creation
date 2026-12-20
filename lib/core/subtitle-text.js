// 字幕用成片实念的字（总导 12-11：「我去」字幕打成「我cy」）。
// 台词栏现在直接写实念字；旧镜台词栏还是屏幕字、实念写在画面的「配音：「X」读作「Y」」里——出字幕和配音时按读作换掉；
// 没写读作的旧写法用内置对照兜底。字幕里汉字夹小写字母只提醒。
import { parseVoiceSubs, applyVoiceSubs, shotVoiceText, SLANG_SPOKEN, slangSpoken } from './dialogue-d-gate.js';
export { SLANG_SPOKEN };


/**
 * 清洗字幕里的拟声词前缀（如「叮——」「滴——」不入台词字幕，但不伤「叮嘱」等正常词）、
 * 异常全角空格（\u3000 → 逗号）及读屏透传货币符号（如「转账 ¥600.00　辛苦了」→「转账600元，辛苦了」）。
 * 纯拟声行返回空串，由调用方跳过不生成字幕条；不影响提示词 <d> 发声。
 */
const SFX_LEAD_RE = /^(?:[（(\[【]\s*)?(?:叮|滴|嘀|嘟|嗡|咚|嘭|砰|咔嚓|咔嗒|啪|哗|轰)(?:[—\-～~]+|[！!。…]+(?=\s|$)|(?=\s*[）)\]】]?\s*$))(?:\s*[）)\]】])?\s*/;
const CURRENCY_READ_RE = /[¥￥]\s*(\d+(?:,\d{3})*)(?:\.00|(\.\d+))?(?![\d.])/g;

export function stripSubtitleSfx(text) {
  let t = String(text || '').trim();
  if (!t) return '';
  // 剥离行首/独立拟声词（可连续出现如「叮——滴——」）
  let prev;
  do {
    prev = t;
    t = t.replace(SFX_LEAD_RE, '').trim();
  } while (t !== prev && t);
  if (!t) return '';
  // 读屏透传货币符号：¥600.00 → 600元，¥398.5 → 398.5元（去多余空格与千分位前空格）
  t = t.replace(CURRENCY_READ_RE, (_m, intPart, frac) => intPart.replace(/,/g, '') + (frac || '') + '元');
  // 异常全角空格：两侧是正文时换中文逗号，句首/句尾直接去掉
  t = t.replace(/^\u3000+|\u3000+$/g, '').replace(/\u3000+/g, '，');
  // 去掉「转账 600元」中汉字与数字间因删货币符号残留的多余空格
  t = t.replace(/([一-龥])\s+(\d)/g, '$1$2').replace(/([，。！？；：、])\s+/g, '$1').trim();
  return t;
}

export function spokenTextOf(text, shot) {
  let t = applyVoiceSubs(String(text || ''), shot ? parseVoiceSubs(shotVoiceText(shot)) : []);
  return stripSubtitleSfx(slangSpoken(t));
}

/** 汉字紧挨小写拉丁字母（谐音缩写进了字幕）：返回命中片段，没有返回 ''。 */
export function latinInChinese(text) {
  const m = /[一-鿿][a-z]+|[a-z]+[一-鿿]/.exec(String(text || ''));
  return m ? m[0] : '';
}
