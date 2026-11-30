import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { imageFingerprint } from './person-board-layout.js';

export const uiHash = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
export function uiMasterSpec(input) {
  if (!input || input.kind !== 'screen-ui') throw new Error('UI 需明确 kind=screen-ui，不按资产名字猜类型');
  const width = Number(input.width ?? 768), height = Number(input.height ?? 1536);
  if (![width, height].every((n) => Number.isInteger(n) && n >= 256 && n <= 3072 && n % 32 === 0) || width * height > 4194304) throw new Error('UI 设计尺寸须为 32 的倍数，256–3072，最多 4MP');
  const literals = Array.isArray(input.literals) ? input.literals.map((x) => String(x).trim()) : [];
  if (!literals.length || literals.length > 20 || literals.some((s) => !s || s.length > 100) || new Set(literals).size !== literals.length) throw new Error('UI 需逐字文字清单，不得空白或重复');
  const state = String(input.state || '').trim(), basis = String(input.basis || '').trim();
  if (!state || !basis) throw new Error('UI 需明确剧情状态和文字/版式依据');
  const targets = Array.isArray(input.targets) ? input.targets.map((t) => ({ shot_id: String(t.shot_id || ''), which: t.which })) : [];
  if (!targets.length || targets.some((t) => !t.shot_id || !['first', 'last'].includes(t.which))) throw new Error('UI 需指定使用分镜及 first/last 端点');
  return { version: 1, kind: 'screen-ui', width, height, literals, state, basis, targets, design_size_not_measurement: true };
}
export const uiMasterOf = (asset) => asset?.params?.ui_master?.spec ? uiMasterSpec(asset.params.ui_master.spec) : null;
export function uiMasterNote(spec) {
  if (!spec) return '';
  // width/height and basis are production/audit metadata, not drawable page content.
  return '\n【单一正视屏幕 UI 母版】只画平面屏幕内容，不画外壳、手、人物、透视或预制遮挡。\n【画面文字逐字清单】' + JSON.stringify(spec.literals) + '\n剧情状态：' + spec.state + '\n仅保留清单文字，不补账号、金额、二维码或未经要求的成功状态；其它图标不得冒充新人物头像。';
}

/** UI-only boundary: legacy dispatch/review notes and rewritten prompts can repeat
 * canvas metadata. Strip technical declarations, never explicitly drawable literals.
 * The complete spec/basis remains unchanged for audit and workflow dimensions.
 */
export function uiSemanticText(text, spec) {
  if (!spec) return String(text || '');
  let out = String(text || '');
  const literals = [...spec.literals].filter((s) => !/^\d+(?:[.,]\d+)?$/.test(s)).sort((a, b) => b.length - a.length);
  let tag = '\uE000UI_LITERAL_'; while (out.includes(tag)) tag += '_';
  literals.forEach((s, i) => { out = out.split(s).join(tag + i + '\uE001'); });
  out = out.replace(/(^|\n)\s*(?:文字\/版式依据|【文字\/版式依据】)\s*[:：]?[^\r\n]*/g, '$1');
  // Recognize technical pairs without introducing their numeric values into a negative prompt.
  out = out.replace(/(?:\bon\s+|\bat\s+|\bwith\s+)?(?:an?\s+)?\b\d{2,5}\s*(?:px|pixels?|像素)?\s*[×xX＊*]\s*\d{2,5}\s*(?:px|pixels?|像素)?(?:\s*(?:design\s+)?(?:canvas|resolution))?/gi, '')
    .replace(/(?:\b(?:canvas\s+|design\s+)?(?:width|height|resolution)|画布宽度|画布高度|画布尺寸|设计尺寸|分辨率)\s*[:=：为]?\s*\d{2,5}\s*(?:px|pixels?|像素)?/gi, '')
    .replace(/(?:\b(?:design\s+)?(?:aspect\s+)?ratio|画布比例|设计比例|长宽比|宽高比)\s*(?:of\s+|is\s+|[:=：为])?\s*\d+(?:\.\d+)?(?:\s*[:：/]\s*\d+(?:\.\d+)?)?/gi, '')
    .replace(/\b\d+(?:\.\d+)?\s*[:/]\s*\d+(?:\.\d+)?\s*(?:aspect\s+ratio|design\s+ratio|(?:design\s+)?canvas)\b/gi, '');
  literals.forEach((s, i) => { out = out.split(tag + i + '\uE001').join(s); });
  return out.trim();
}
export function uiReviewError(review, spec, { projected = false } = {}) {
  if (!spec) return '';
  if (!review || review.state !== spec.state || review.state_ok !== true || (!projected && review.flat_screen !== true) || review.no_extra !== true) return 'UI 需核对真实状态、平面母版和无额外文字/状态';
  if (projected && (review.geometry_ok !== true || review.occlusion_ok !== true || review.ownership_ok !== true || review.readable !== true)) return '屏幕投影需核透视、遮挡、手机归属及中文可读性';
  if (!Array.isArray(review.literals) || review.literals.length !== spec.literals.length) return 'UI 必须逐项回报实际读到的文字';
  for (const literal of spec.literals) {
    const matches = review.literals.filter((x) => x.expected === literal);
    if (matches.length !== 1 || matches[0].observed !== literal || matches[0].ok !== true) return 'UI 文字不符：' + literal;
  }
  return '';
}
export function uiImageInfo(file) {
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file], { encoding: 'utf8', timeout: 30000 }));
  const { width, height } = probe.streams?.[0] || {};
  if (!Number.isInteger(width) || !Number.isInteger(height)) throw new Error('图片尺寸不可读');
  return { ...imageFingerprint(file), width, height };
}
export function assertUiFingerprint(file, expected, dimensions = false) {
  const actual = dimensions ? uiImageInfo(file) : imageFingerprint(file);
  if (!expected || ['size', 'sha256', ...(dimensions ? ['width', 'height'] : [])].some((key) => actual[key] !== expected[key])) throw new Error('UI 来源指纹或尺寸已变化');
  return actual;
}
export function containedUiFile(root, rel) {
  if (!rel || path.isAbsolute(rel)) throw new Error('只接受本项目相对文件路径');
  const base = fs.realpathSync(root), file = fs.realpathSync(path.resolve(root, rel));
  const inside = path.relative(base, file);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) throw new Error('UI 文件越出本项目');
  return file;
}
