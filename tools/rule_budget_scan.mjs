// 规则预算扫描（总导 12-12）：读一份镜头清单（JSON：{ shots, projects }），按 --ic 下的规则书算每镜要读的规则字数，
// 报出超过预算一定比例（默认 90%）的镜。只读，不碰数据库；镜头清单由 rulebook_build.py 从 ic.db 只读导出。
// 用法：node tools/rule_budget_scan.mjs <shots.json> [ratio=0.9]
import fs from 'node:fs';
const [, , file, ratioArg] = process.argv;
const ratio = Number(ratioArg) || 0.9;
const RB = await import('../lib/core/rule-book.js');
const { expressionSwitchValues } = await import('../lib/shared/index.js');
const { shots = [], projects = {} } = JSON.parse(fs.readFileSync(file, 'utf8'));
const idx = RB.loadRuleIndex('h3-prompt-writing');
if (!idx) { console.log(JSON.stringify({ error: '读不到规则书索引' })); process.exit(0); }
const B = Number(idx.budget_chars) || 0;
const extra = RB.promptExtraIndexes();
const hits = [];
let max = null;
for (const s of shots) {
  const p = projects[s.project_id] || {};
  let n = 0;
  try { n = RB.requiredRanges(idx, s, p, { switches: expressionSwitchValues(p), extraIndexes: extra }).required_chars || 0; } catch { continue; }
  const row = { project: p.name || s.project_id, chapter: s.chapter, idx: s.idx, chars: n };
  if (!max || n > max.chars) max = row;
  if (n > B * ratio) hits.push(row);
}
hits.sort((a, b) => b.chars - a.chars);
console.log(JSON.stringify({ budget: B, ratio, total: shots.length, max, over_budget: hits.filter((h) => h.chars > B).length, hits }));
