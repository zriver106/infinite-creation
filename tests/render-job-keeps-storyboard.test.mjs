// 出片任务只出片（总导 12-10：第11章 create 重拆了提示词撰写按场装好的分镜）。临时 IC_DATA_DIR。
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-render-only-'));
process.env.IC_DATA_DIR = TMP;
const core = await import('../lib/core/index.js');
const { createToolRuntime, runTool, renderOnlyBlock } = await import('../lib/agent/tools.js');
const { Projects, Chapters, Shots, Jobs, withWriteContext } = core;
test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

function setup({ type = 'create', storyboardOnly = false, renderDisabled = false, shots = 0, seg = 0 } = {}) {
  const p = withWriteContext('test', () => Projects.create({ name: 'render-only' }));
  if (!Chapters.list(p.id).find((c) => c.title === '第11章')) withWriteContext('test', () => Chapters.create(p.id, { title: '第11章', script: 'x' }));
  const made = [];
  for (let i = 1; i <= shots; i++) made.push(withWriteContext('test', () => Shots.create(p.id, { idx: i, chapter: '第11章', visual: 'v', video_prompt: 'p' })));
  if (seg) for (const s of made) Shots.setPlanFields(s.id, { segment_no: seg, blocking: { start: [], moves: [] }, pending_names: '' });
  const job = Jobs.create({ projectId: p.id, type, checkpoint: { chapter: '第11章', ...(storyboardOnly ? { storyboardOnly: true } : {}) } });
  const ctx = createToolRuntime({ projectId: p.id, jobId: job.id, chapter: '第11章', renderDisabled });
  return { p, ctx, made };
}

test('出片任务：本章已按场分段 → set_storyboard 被拦（不写入）；没分段的旧章照旧可拆', async () => {
  assert.equal(renderOnlyBlock(setup({ shots: 3 }).ctx, 'set_storyboard', { chapter: '第11章' }), null);
  const { p, ctx } = setup({ shots: 3, seg: 1 });
  const out = JSON.parse(await runTool(ctx, 'set_storyboard', { chapter: '第11章', segments: [] }));
  assert.equal(out.blocked, true); assert.equal(out.rule, 'render-job-keeps-storyboard');
  assert.equal(Shots.list(p.id).filter((s) => s.chapter === '第11章').length, 3);
});

test('出片任务：按场分段的镜不逐镜写提示词；没分段的旧镜照旧放行', () => {
  const a = setup({ shots: 1, seg: 2 });
  assert.ok(renderOnlyBlock(a.ctx, 'write_shot_video_prompt', { shot_id: a.made[0].id }));
  const b = setup({ shots: 1 });
  assert.equal(renderOnlyBlock(b.ctx, 'write_shot_video_prompt', { shot_id: b.made[0].id }), null);
});

test('放行：本章还没分镜的出片任务、只拆分镜任务、生成分镜（renderDisabled）、非 create 任务', () => {
  assert.equal(renderOnlyBlock(setup({ shots: 0 }).ctx, 'set_storyboard', { chapter: '第11章' }), null);
  assert.equal(renderOnlyBlock(setup({ shots: 2, seg: 1, storyboardOnly: true }).ctx, 'set_storyboard', { chapter: '第11章' }), null);
  assert.equal(renderOnlyBlock(setup({ shots: 2, seg: 1, renderDisabled: true }).ctx, 'set_storyboard', { chapter: '第11章' }), null);
  assert.equal(renderOnlyBlock(setup({ shots: 2, seg: 1, type: 'prompt-write' }).ctx, 'set_storyboard', { chapter: '第11章' }), null);
});
