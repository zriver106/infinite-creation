// 规则书目录（只读，Andy 12-06）：GET → { stages: STAGE_RULEBOOKS, books: { <技能名>: { version, sections:[{ id, title, tier, rules:[{id,title}] }] } } }
import { NextResponse } from 'next/server';
import { ruleBookOutline } from '@/lib/core/rule-book-outline.js';
import { STAGE_RULEBOOKS } from '@/lib/shared/index.js';

export const dynamic = 'force-dynamic';

export async function GET() {
  const names = [...new Set(Object.values(STAGE_RULEBOOKS).flat().map((x) => x[0]))];
  const books = {};
  for (const n of names) { const o = ruleBookOutline(n); if (o) books[n] = o; }
  return NextResponse.json({ stages: STAGE_RULEBOOKS, books });
}
