// 一镜一机位两种改法验证（总导 12-13）：POST { mode:'A'|'B', shot_ids:[...] } 按规则让 IC 自己拆镜（A）或重写分镜（B），
// 再不带意见写提示词、出片（追加候选、不选用）。GET 看试验名单和过程记录（framing_trial.jsonl）。
// POST { mode:'', shot_ids } 把这些镜移出试验名单（不动已拆的镜；A 要恢复原镜用分镜恢复）。
import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { Assets, Shots, projectDir, withWriteContext } from '@/lib/core/index.js';
import { runFramingTrial, setTrial, trialMap } from '@/lib/core/framing-trial.js';
import { activeJobOfChapter } from '@/lib/agent/index.js';

export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const f = path.join(projectDir(id), 'framing_trial.jsonl');
  const log = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).slice(-200).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
  return NextResponse.json({ trial: trialMap(id), log });
}

export async function POST(req, { params }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const ids = Array.isArray(body.shot_ids) ? body.shot_ids.map(String) : [];
  if (!ids.length) return NextResponse.json({ error: '要给 shot_ids' }, { status: 400 });
  const shots = ids.map((x) => Shots.get(x));
  if (shots.some((s) => !s || s.project_id !== id || s.status === 'obsolete')) return NextResponse.json({ error: 'shot_ids 里有不存在或已作废的镜' }, { status: 400 });
  if (!body.mode) { setTrial(id, ids, ''); return NextResponse.json({ trial: trialMap(id) }); }
  if (body.mode !== 'A' && body.mode !== 'B') return NextResponse.json({ error: 'mode 只能是 A 或 B' }, { status: 400 });
  // A 要拆镜：本章有任务在跑时不拆（和拆镜接口同口径）
  if (body.mode === 'A') {
    const busy = [...new Set(shots.map((s) => s.chapter))].filter((ch) => activeJobOfChapter(id, ch));
    if (busy.length) return NextResponse.json({ error: '这几章有任务在跑，等结束再拆：' + busy.join('、') }, { status: 409 });
  }
  const names = new Map(Assets.list(id).map((a) => [a.id, a.name]));
  return withWriteContext('POST /api/projects/:id/framing-trial', async () => {
    try {
      const r = await runFramingTrial(id, { mode: body.mode, shotIds: ids, nameOf: (x) => names.get(x) || '' });
      return NextResponse.json(r);
    } catch (e) { return NextResponse.json({ error: e.message, code: e.code }, { status: 400 }); }
  });
}
