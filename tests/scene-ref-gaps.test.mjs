// 点出片时列出没有场景图的镜（总导 12-11）：只提醒不拦；判断和出片实际送的图同一段代码。临时库，开着上线窗口所以任务只排队。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-gap-')); fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
const { installGpuGuard, writeTempIcConfig } = await import('./helpers/gpu-guard.mjs');
installGpuGuard(); writeTempIcConfig(tmp);
const { Assets, Jobs, Projects, Shots, projectDir } = await import('../lib/core/index.js');
const mv = await import('../lib/core/scene-mv.js'); const dw = await import('../lib/core/deploy-window.js');
const sg = await import('../lib/agent/scene-ref-gaps.js'); const runner = await import('../lib/agent/job-runner.js'); const g = await import('../lib/core/render-gate.js');
const { idxRanges, sceneGapText } = await import('../studio/src/lib/sceneGaps.js');
fs.writeFileSync(dw.deployWindowFile(), JSON.stringify({ by: 't', until: Date.now() + 3600e3 })); after(() => fs.rmSync(dw.deployWindowFile(), { force: true }));
const p = Projects.create({ name: 'gap' }); const ch = '第1章';
const put = (rel) => { const f = path.join(projectDir(p.id), rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'img'); return rel; };
const scene = (name, rel, params) => { const a = Assets.create(p.id, { category: 'scene', name }); Assets.update(a.id, { image_path: rel ? put(rel) : '', status: rel ? 'done' : 'pending', ...(params ? { params } : {}) }); return Assets.get(a.id); };
const man = Assets.create(p.id, { category: 'character', name: '甲' }); Assets.update(man.id, { image_path: put('a/m.png'), status: 'done' });
const ov = scene('会场·多视角总图', 'scene_master/H1/mv/总图.png', { kind: mv.MV_KIND.overview, scene_id: 'H1', key: 'H1' });
const ok = scene('走廊', 'a/ok.png'); const no = scene('天台', '');
const mk = (idx, ids, f = {}) => { const s = Shots.create(p.id, { idx, chapter: ch }); Shots.update(s.id, { scene_ids: ids, character_ids: [man.id], video_prompt: 'x', ...f }); return s; };
mk(1, [ov.id]); mk(2, [ov.id]); mk(3, [ok.id]); mk(4, [no.id]); mk(5, []); mk(6, [ov.id]); mk(7, [ov.id], { mode: 'ui_insert' });
const acc = (x) => mv.saveAccepted(p.id, 'H1', { overview: x, shots: {}, failed: {} });
const run = async () => (await sg.sceneRefGaps(p.id, Shots.list(p.id)));

test('按地点＋原因归并；有场景图、没绑场景、屏幕插入镜不列', async () => {
  acc({ file: 'scene_master/H1/mv/总图.png', size: 3, site_ok: false, site_note: '陈设不一致' });
  const r = await run(); assert.equal(r.count, 4);
  assert.deepEqual(r.groups.map((x) => [x.place, x.idx]), [['会场·多视角总图', [1, 2, 6]], ['天台', [4]]]);
  assert.match(r.groups[0].reason, /站位验收没过：陈设不一致/); assert.equal(r.groups[1].reason, '场景还没出图');
});
test('其余原因写得出来：没过审、没验收、换过图', async () => {
  for (const [x, re] of [[null, /还没过审/], [{ file: 'scene_master/H1/mv/总图.png', size: 3 }, /还没做站位验收/], [{ file: 'scene_master/H1/mv/总图.png', size: 9, site_ok: true }, /被换过/], [{ file: 'scene_master/H1/mv/没有.png', size: 9, site_ok: true }, /文件不在/]]) { acc(x); assert.match((await run()).groups[0].reason, re); }
});
test('点出片：任务照建照排，提醒写进任务记录；验收过了再算就清掉', async () => {
  acc({ file: 'scene_master/H1/mv/总图.png', size: 3, site_ok: false }); const said = [];
  const job = runner.startChapterVideoJob({ projectId: p.id, chapter: ch, onProgress: (x) => said.push(x) });
  const got = await sg.jobWithSceneNote(job); assert.equal(Jobs.get(job.id).status, 'queued', '不拦'); assert.equal(got.checkpoint.sceneRefGaps.count, 4);
  assert.deepEqual(got.checkpoint.resubmit, { kind: 'chapter-video', chapter: ch }); assert.ok(said.some((x) => x.sceneRefGaps));
  assert.match(sceneGapText(got), /这 4 镜没有场景图/); assert.match(sceneGapText(got), /第 1–2、6 镜 · 会场·多视角总图 · 多视角总图站位验收没过/);
  Assets.update(no.id, { image_path: put('a/no.png') }); for (const s of Shots.list(p.id)) if ([1, 2, 6].includes(s.idx)) Shots.update(s.id, { scene_ids: [ok.id] });
  await sg.noteSceneRefGaps(job, Shots.list(p.id)); assert.equal(sceneGapText(Jobs.get(job.id)), ''); g.cancelQueuedJob(job.id);
});
test('只改提示词不提醒；单镜出片提醒；镜号写成区间', async () => {
  const s = mk(9, [ov.id]); const a = runner.startRegenerateJob({ projectId: p.id, shotId: s.id, render: false }); const b = runner.startRegenerateJob({ projectId: p.id, shotId: s.id, append: true });
  assert.equal((await sg.jobWithSceneNote(a)).checkpoint.sceneRefGaps, undefined); assert.deepEqual((await sg.jobWithSceneNote(b)).checkpoint.sceneRefGaps.groups[0].idx, [9]);
  g.cancelQueuedJob(a.id); g.cancelQueuedJob(b.id); assert.equal(idxRanges([3, 1, 2, 7, 9, 10]), '1–3、7、9–10'); assert.equal(sceneGapText(null), '');
});
