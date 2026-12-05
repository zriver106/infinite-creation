// 长文本三种看法（Andy 12-05：剧本里的 markdown 纯文本读起来费劲）：编辑 / MD（渲染标题、表格、加粗，只读）/ 阅读（去掉 markdown 符号的干净排版）。
// 剧本弹窗、分镜描述、戏份说明、提示词这类长文本统一用它。不引第三方库，只渲染剧本里常见的几种写法。
import { useState } from 'react';
import { Segmented, Textarea } from './ui.jsx';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/** 极简 markdown → HTML：# 标题、**加粗**、`代码`、| 表格 |、- 列表、--- 分隔线、空行分段。 */
export function mdToHtml(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = cells(l); i++; const body = [];
      while (i + 1 < lines.length && /^\s*\|.*\|\s*$/.test(lines[i + 1])) { i++; body.push(cells(lines[i])); }
      out.push('<table><thead><tr>' + head.map((c) => '<th>' + inline(c) + '</th>').join('') + '</tr></thead><tbody>' + body.map((r) => '<tr>' + r.map((c) => '<td>' + inline(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table>');
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (h) { out.push('<h' + h[1].length + '>' + inline(h[2]) + '</h' + h[1].length + '>'); continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { out.push('<hr/>'); continue; }
    const li = /^\s*[-*]\s+(.*)$/.exec(l);
    if (li) { out.push('<li>' + inline(li[1]) + '</li>'); continue; }
    if (!l.trim()) { out.push('<div class="h-2"></div>'); continue; }
    out.push('<p>' + inline(l) + '</p>');
  }
  return out.join('\n');
}

/** 去掉 markdown 符号：标题井号、加粗星号、表格竖线（改成空格对齐）、列表符号、分隔线。 */
export function mdToPlain(md) {
  return String(md || '').replace(/\r\n/g, '\n').split('\n')
    .filter((l) => !/^\s*\|?\s*:?-{2,}[-|:\s]*$/.test(l) && !/^\s*(-{3,}|\*{3,})\s*$/.test(l))
    .map((l) => l.replace(/^#{1,6}\s+/, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/^\s*[-*]\s+/, '· ')
      .replace(/^\s*\|(.*)\|\s*$/, (m, x) => x.split('|').map((c) => c.trim()).join('　')))
    .join('\n');
}

/**
 * value / onChange：编辑模式用；readOnly 时只有 MD 和阅读两种。defaultMode：'edit' | 'md' | 'plain'。
 */
export default function LongText({ value, onChange, readOnly = false, defaultMode, rows = 18, placeholder, className = '' }) {
  const [mode, setMode] = useState(defaultMode || (readOnly ? 'md' : 'edit'));
  const opts = [...(readOnly ? [] : [{ value: 'edit', label: '编辑' }]), { value: 'md', label: 'MD' }, { value: 'plain', label: '阅读' }];
  return (
    <div className="flex flex-col gap-2">
      <Segmented value={mode} onChange={setMode} options={opts} className="self-start" />
      {mode === 'edit' && !readOnly ? (
        <Textarea rows={rows} value={value} onChange={onChange} placeholder={placeholder} className={'min-h-[320px] font-mono text-[12.5px] leading-relaxed ' + className} />
      ) : mode === 'md' ? (
        <div className="longtext-md max-h-[60vh] min-h-[200px] overflow-y-auto rounded-lg border border-[var(--line)] p-3 text-[13px] leading-relaxed [&_h1]:text-[17px] [&_h1]:font-semibold [&_h2]:text-[15px] [&_h2]:font-semibold [&_h3]:text-[14px] [&_h3]:font-semibold [&_p]:my-0.5 [&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-[var(--line)] [&_td]:p-1.5 [&_th]:border [&_th]:border-[var(--line)] [&_th]:bg-white/[0.04] [&_th]:p-1.5 [&_th]:text-left [&_li]:ml-4 [&_li]:list-disc [&_hr]:my-3 [&_hr]:border-[var(--line)]"
          dangerouslySetInnerHTML={{ __html: mdToHtml(value) }} />
      ) : (
        <div className="max-h-[60vh] min-h-[200px] overflow-y-auto whitespace-pre-wrap rounded-lg border border-[var(--line)] p-3 text-[14px] leading-[1.9]">{mdToPlain(value)}</div>
      )}
    </div>
  );
}
