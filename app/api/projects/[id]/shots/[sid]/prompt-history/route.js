// 本镜提示词的历史稿。GET 列出每一稿（新的在前，带和上一稿的差别）；POST { id } 恢复到某一稿：
// 过和存盘同样的检查才恢复，恢复也记进历史，不出片、不动已出的视频。
import { NextResponse } from 'next/server';
import { Shots, Jobs, withWriteContext } from '@/lib/core/index.js';
import { promptVersions, promptEditDiff } from '@/lib/core/prompt-edit.js';
import { checkPromptForShot } from '@/lib/agent/prompt-write-mcp.js';
import { activeJobOfChapter } from '@/lib/agent/index.js';

export const dynamic = 'force-dynamic';

const shotOf = async (params) => { const { id, sid } = await params; const s = Shots.get(sid); return s && s.project_id === id ? { id, s } : { id, s: null }; };
const LABEL = { 'agent:save_shot_video_prompt': '写稿任务', restore_prompt: '恢复旧稿' };

export async function GET(_req, { params }) {
  const { s } = await shotOf(params);
  if (!s) return NextResponse.json({ error: '分镜不存在' }, { status: 404 });
  const list = promptVersions(s.id);
  const reqOf = (jobId) => { try { const j = jobId ? Jobs.get(jobId) : null; const m = j && j.checkpoint && j.checkpoint.rewriteRequirements; return (m && String(m[s.id] || '')) || ''; } catch { return ''; } };
  return NextResponse.json({ current: s.video_prompt || '', versions: list.map((v, i) => {
    const requirement = reqOf(v.job_id); const prev = list[i + 1]; const d = prev ? promptEditDiff(prev.video_prompt, v.video_prompt, requirement) : null;
    return { ...v, label: LABEL[v.source] || (/^PATCH/.test(v.source) ? '手动修改' : '系统写入'), requirement, is_current: v.video_prompt === s.video_prompt, diff: d ? { total: d.total, changed: d.changed.length, lost: d.lost } : null };
  }) });
}

export async function POST(req, { params }) {
  const { id, s } = await shotOf(params);
  if (!s) return NextResponse.json({ error: '分镜不存在' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const v = promptVersions(s.id).find((x) => x.id === String(body.id || ''));
  if (!v) return NextResponse.json({ error: '没有这一稿' }, { status: 404 });
  if (['generating', 'queued', 'obsolete'].includes(String(s.status || ''))) return NextResponse.json({ error: '第' + s.idx + '镜正在排队、生成或已作废，现在不能换提示词' }, { status: 409 });
  if (activeJobOfChapter(id, s.chapter)) return NextResponse.json({ error: '「' + s.chapter + '」已有任务在跑或排队，等它结束再恢复', code: 'CHAPTER_BUSY' }, { status: 409 });
  if (v.video_prompt === s.video_prompt) return NextResponse.json({ error: '现在用的就是这一稿' }, { status: 400 });
  const chk = await checkPromptForShot(id, s, v.video_prompt);
  if (!chk.ok) return NextResponse.json({ error: '这一稿过不了现在的检查，没恢复：' + chk.errors.join('；') }, { status: 400 });
  withWriteContext('restore_prompt', () => Shots.update(s.id, { video_prompt: v.video_prompt, error: '' }), { restored_from: v.id });
  return NextResponse.json(Shots.get(s.id));
}
