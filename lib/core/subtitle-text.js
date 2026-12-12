// 字幕用成片实念的字（总导 12-11：「我去」字幕打成「我cy」）。
// 台词栏现在直接写实念字；旧镜台词栏还是屏幕字、实念写在画面的「配音：「X」读作「Y」」里——出字幕和配音时按读作换掉；
// 没写读作的旧写法用内置对照兜底。字幕里汉字夹小写字母只提醒。
import { parseVoiceSubs, applyVoiceSubs, shotVoiceText } from './dialogue-d-gate.js';

export const SLANG_SPOKEN = [['我cy', '我去'], ['卧c', '我去']];

export function spokenTextOf(text, shot) {
  let t = applyVoiceSubs(String(text || ''), shot ? parseVoiceSubs(shotVoiceText(shot)) : []);
  for (const [a, b] of SLANG_SPOKEN) if (t.includes(a)) t = t.split(a).join(b);
  return t;
}

/** 汉字紧挨小写拉丁字母（谐音缩写进了字幕）：返回命中片段，没有返回 ''。 */
export function latinInChinese(text) {
  const m = /[一-鿿][a-z]+|[a-z]+[一-鿿]/.exec(String(text || ''));
  return m ? m[0] : '';
}
