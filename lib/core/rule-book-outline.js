// 规则书目录（Andy 12-06：流水线编排每个环节加「规则手册」展示列表）：分册 + 分册里每条规则的编号和标题，只读。
import fs from 'node:fs';
import path from 'node:path';
import { loadRuleIndex, ruleBookDir } from './rule-book.js';

const HEAD_RE = /^#{2,5}\s*〔([^〕]+)〕\s*(.*)$/;

/** 返回 { skill, version, sections:[{ id, title, tier, when, rules:[{ id, title }] }] }；没有规则书返回 null。 */
export function ruleBookOutline(skill) {
  const idx = loadRuleIndex(skill);
  if (!idx) {
    // 没有规则书布局的技能（整本 SKILL.md）：只给名字，全文走 ruleBookText
    const f = ruleBookFile(skill);
    return f ? { skill, version: '', whole: true, file: path.basename(f), sections: [] } : null;
  }
  const dir = ruleBookDir(skill);
  let lines = [];
  try { lines = fs.readFileSync(path.join(dir, idx.file || '规则全文.md'), 'utf8').replace(/^﻿/, '').split(/\r?\n/); } catch { lines = []; }
  const sections = idx.sections.map((s) => {
    const rules = [];
    for (let i = Number(s.start) - 1; i < Math.min(lines.length, Number(s.end)); i++) {
      const m = HEAD_RE.exec(lines[i] || '');
      if (m) rules.push({ id: m[1], title: m[2].replace(/【[^】]*】/g, '').trim().slice(0, 80), line: i + 1 });
    }
    return { id: s.id, title: s.title, tier: s.tier, when: s.when || [], chars: s.chars || 0, rules };
  });
  return { skill, version: idx.version || '', sections };
}

/** 规则书全文所在文件：有规则书布局读 规则全文.md，否则读 SKILL.md；技能名只许字母数字和连字符。 */
export function ruleBookFile(skill) {
  if (!/^[A-Za-z0-9_-]+$/.test(String(skill || ''))) return '';
  const dir = ruleBookDir(skill);
  for (const n of ['规则全文.md', 'SKILL.md']) { const f = path.join(dir, n); if (fs.existsSync(f)) return f; }
  return '';
}
export function ruleBookText(skill) {
  const f = ruleBookFile(skill);
  return f ? { file: path.basename(f), text: fs.readFileSync(f, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n') } : null;
}
