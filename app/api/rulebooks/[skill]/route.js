// 规则书全文（只读，直接读 skills/<技能>/规则全文.md，没有就读 SKILL.md；不另存一份）
import { ruleBookText } from '@/lib/core/rule-book-outline.js';

export const dynamic = 'force-dynamic';

export async function GET(_req, { params }) {
  const { skill } = await params;
  const r = ruleBookText(skill);
  if (!r) return new Response('没有这本规则书', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return new Response(r.text, { headers: { 'content-type': 'text/plain; charset=utf-8', 'x-rulebook-file': encodeURIComponent(r.file), 'cache-control': 'no-store' } });
}
