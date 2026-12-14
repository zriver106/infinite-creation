// 存稿检查（总导 12-14「规则有了但没落到检查」第一批）：B-002、E-014、E-008、E-012。
// 每个函数只读提示词文本（E-008 另读本镜参考素材），返回问题列表；空数组＝过。由 save_shot_video_prompt 退回。

const D_RE = /<d>([\s\S]*?)<\/d>/g;

/** E-012：<d> 里念出来的数字写汉字，不写阿拉伯数字、百分号、货币符号。返回含这些字符的台词。 */
export function digitsInDialogue(text) {
  const out = [];
  for (const m of String(text || '').matchAll(D_RE)) {
    const body = m[1].replace(/^\s*\[[^\]]*\]\s*/, '');
    if (/[0-9０-９%％¥￥$€£]/.test(body)) out.push(body.trim().slice(0, 40));
  }
  return out;
}

// E-014 禁用的音高、音色词（rising / trembling / flat 是语调，可用；tinny 是听筒，可用）
const PITCH_RE = /\b(low-pitched|(?:low|deep|high|sharp) (?:voice|pitch|tone|register)|deep-voiced|high-pitched|husky|raspy|gravelly|throaty|bright|young (?:male|female|man's|woman's) voice)\b|低沉|沙哑|尖细/i;
/** E-014：<d> 前（同一句里、说话人 ID 之后）不写音高、音色词。系统声固定句（D-002）除外。返回命中的词。 */
export function pitchWordsBeforeDialogue(text) {
  const raw = String(text || '');
  const out = [];
  for (const m of raw.matchAll(D_RE)) {
    const before = raw.slice(0, m.index);
    const start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('\n'), before.lastIndexOf('</d>'), before.lastIndexOf(': '));
    const clause = before.slice(start + 1);
    if (/\bsystem\b/i.test(clause)) continue;   // D-002 系统声固定句
    const w = clause.match(PITCH_RE);
    if (w) out.push(w[0].toLowerCase());
  }
  return [...new Set(out)];
}

/**
 * B-002：(Sx) 按本镜开口顺序编号：第一句台词的说话人是 S1，之后新出现的声音依次 S2、S3；
 * 音色句 `… voice (Sk)` 的 k 要在台词里用过。返回问题描述。
 */
export function speakerIdProblems(text) {
  const raw = String(text || '');
  const out = [];
  const order = [];
  for (const m of raw.matchAll(D_RE)) {
    const before = raw.slice(Math.max(0, m.index - 400), m.index);
    const ids = [...before.matchAll(/\(S(\d+)\)/g)];
    if (!ids.length) continue;
    const id = Number(ids[ids.length - 1][1]);
    if (!order.includes(id)) order.push(id);
  }
  order.forEach((id, i) => { if (id !== i + 1) out.push('第 ' + (i + 1) + ' 个开口的声音写成了 (S' + id + ')，应为 (S' + (i + 1) + ')'); });
  const used = new Set(order);
  for (const m of raw.matchAll(/__MINIMAX_H3_REF_\d+__ is [^.\n]{0,80}?voice[^.\n]{0,40}?\(S(\d+)\)/g)) {
    if (order.length && !used.has(Number(m[1]))) out.push('音色句用了 (S' + m[1] + ')，台词里没有这个编号');
  }
  return [...new Set(out)];
}

const zhName = (label) => String(label || '').replace(/的声音[\s\S]*$/, '').split(/[（(·：:\s]/)[0].trim();
/** 提示词里把第 n 个参考当音色用的地方（只认明确写法）：`REF_n is X's voice`、`REF_n is the voice of`、`in the voice of REF_n`、`Voice of X: REF_n`、`REF_n, voice reference`。 */
export function voiceUsesOf(text, n) {
  const R = '__MINIMAX_H3_REF_' + n + '__';
  const pats = [
    R + ' is [^.\\n]{0,60}?[\'’]s voice\\b(?!-)',
    R + ' is (?:the )?voice (?:of|for)\\b',
    'in the voice of ' + R,
    '\\bvoice of [^:\\n]{1,40}: ' + R,
    R + ',? (?:is )?(?:a |the )?voice reference\\b',
    R + ' is [^.\\n]{0,40}\\bvoice reference\\b',
    '\\bvoice referenced from ' + R,
  ];
  return pats.reduce((a, p) => a + [...String(text || '').matchAll(new RegExp(p, 'gi'))].length, 0);
}
/**
 * E-008：音色参考编号按 IC 装配顺序。存稿时对照本镜参考素材（顺序＝占位符编号）：
 * 图片参考不能当音色用；每个音色参考至少当音色用一次。返回问题描述。
 */
export function voiceRefProblems(text, references = []) {
  const out = [];
  references.forEach((r, i) => {
    if (!r) return;
    const uses = voiceUsesOf(text, i + 1);
    if (r.type !== 'audio' && uses) out.push('__MINIMAX_H3_REF_' + (i + 1) + '__ 是图片（' + zhName(r.label) + '），不能当音色写');
    if (r.type === 'audio' && !uses) out.push('__MINIMAX_H3_REF_' + (i + 1) + '__ 是' + zhName(r.label) + '的声音，提示词没有当音色用（写 `__MINIMAX_H3_REF_' + (i + 1) + '__ is <名字>\'s voice (Sx)`）');
  });
  return out;
}
