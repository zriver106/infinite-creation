// 文字许可来自缺图要求中的明确内容，不由资产名、UI 车道或 kind 推断。
export const ASSET_TEXT_RULE = '画面文字规则：仅保留缺图单/本单要求明确指定的剧情 UI、道具实物文字及本格规定的标注，逐字保留原语言、数字和标点，不翻译、不改写、不杜撰姓名、金额、账号或其他文字。禁止额外字幕、水印、流程字、资产名和视图标签。人物/场景没有明确文字要求时不添字；仅名称含 UI/屏幕不代表允许猜写内容。';

/** 只解析显式文字清单或文字声明后紧接的引号内容，不从名称或叙事引号猜画面文字。
 * 可用格式：【画面文字逐字清单】["韩子骁","添加到通讯录"]；屏幕文字：“韩子骁”。
 * 未结构化的描述仍交给改写员理解，不能冒称完成了自然语言的全部文字抽取。
 */
export function requiredAssetLiterals(text) {
  const labels = '画面文字逐字清单|画面文字|界面文字|屏幕文字|道具文字|招牌文字|按钮文字|字面文本|literals?';
  const re = new RegExp('(?:^|[\\n。；])\\s*(?:【要画什么】)?(?:【(?:' + labels + ')】|(?:' + labels + ')\\s*[:：])\\s*([^\\n\\r]*)', 'gi');
  const values = [];
  for (const m of String(text || '').matchAll(re)) {
    const body = m[1].trim();
    if (body.startsWith('[')) {
      // JSON 清单按整行声明，避免引号、逗号及转义被改写。
      try { const a = JSON.parse(body); if (Array.isArray(a)) values.push(...a.filter((x) => typeof x === 'string' && x.length)); } catch { /* 非清单交给语义规则，不猜内容 */ }
    } else {
      let rest = body;
      while (rest) {
        const q = /^(?:“([^”]+)”|「([^」]+)」|"([^"\n]+)"|'([^'\n]+)')/.exec(rest);
        if (!q) break;
        values.push(q.slice(1).find((v) => v !== undefined));
        rest = rest.slice(q[0].length).replace(/^[\s、,，]+/, '');
      }
    }
  }
  return [...new Set(values)];
}

export function assetTextNote(requirement) {
  const literals = requiredAssetLiterals(requirement);
  return ASSET_TEXT_RULE + (literals.length ? '\n【画面文字逐字清单】' + JSON.stringify(literals) : '');
}

export function validateAssetTextRewrite(prompt, dispatch) {
  const missing = requiredAssetLiterals(dispatch).filter((literal) => !String(prompt).includes(literal));
  if (missing.length) throw Object.assign(new Error('提示词改写丢失明确画面文字（须原语言逐字保留）：' + JSON.stringify(missing)), { code: 'ASSET_TEXT_LOST', missing });
}
