// 返修改稿比对、提示词历史稿恢复、片头剪帧
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { installGpuGuard } from './helpers/gpu-guard.mjs';
registerHooks({ resolve(spec, ctx, next) {
  if (spec.startsWith('@/')) return next(pathToFileURL(path.join(process.cwd(), spec.slice(2))).href, ctx);
  if (spec === 'next/server') return next('next/server.js', ctx);
  return next(spec, ctx);
} });
installGpuGuard();
process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-pedit-'));
const { promptEditDiff, promptVersions } = await import('../lib/core/prompt-edit.js');
const core = await import('../lib/core/index.js');

const OLD = '__MINIMAX_H3_REF_1__ is Lin Yuan, a man: white T-shirt, small white sneakers. He stands at screen-left, facing the door. Other guests in casual clothes sit behind.\n0-3s: He says <d>走吧。我们回家。</d>';
const p = core.Projects.create({ name: 'pe' }); const ch = (core.Chapters.list(p.id)[0] || core.Chapters.create(p.id, { title: '第1章' }));
const s = core.Shots.create(p.id, { chapter: ch.title, idx: 1, visual: 'x', duration: 5, mode: 'text' });
const hist = await import('../app/api/projects/[id]/shots/[sid]/prompt-history/route.js');

test('只改点到的句子：不报少东西', () => {
  const d = promptEditDiff(OLD, OLD.replace('Other guests in casual clothes sit behind.', 'Behind sit a man in a pale yellow shirt and a woman in a wine-red top.'), '背景客人写具体衣着');
  assert.equal(d.changed.length, 1); assert.deepEqual(d.lost, []); assert.equal(d.dialogueChanged, false);
});
test('一句台词拆成两段 <d> 不算改', () => {
  assert.equal(promptEditDiff('<d>[Chinese] 走吧，我们回家。</d>', '<d>[Chinese] 走吧，</d> 0-2s <d>[Chinese] 我们回家。</d>').dialogueChanged, false);
});
test('顺手丢了鞋、朝向、台词：列出来；修改要求点名要去掉的不算', () => {
  const bad = OLD.replace(', small white sneakers', '').replace(' at screen-left, facing the door', '').replace('我们回家。', '');
  const l = promptEditDiff(OLD, bad, '背景客人写具体衣着').lost.join('|');
  assert.match(l, /台词/); assert.match(l, /sneakers/); assert.match(l, /screen-left/);
  assert.deepEqual(promptEditDiff(OLD, OLD.replace(', small white sneakers', ''), '去掉 sneakers').lost, []);
});

test('历史稿：每次改都有一稿，恢复后也记一稿；重复写同样的不算新稿', async () => {
  core.withWriteContext('agent:save_shot_video_prompt', () => core.Shots.update(s.id, { video_prompt: 'A one. He walks.' }));
  core.Shots.update(s.id, { video_prompt: 'A one. He walks.' });
  core.withWriteContext('agent:save_shot_video_prompt', () => core.Shots.update(s.id, { video_prompt: 'B two. He runs.' }));
  assert.deepEqual(promptVersions(s.id).map((v) => v.video_prompt), ['B two. He runs.', 'A one. He walks.']);
  const params = Promise.resolve({ id: p.id, sid: s.id }); const post = (id) => hist.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ id }) }), { params });
  const old = promptVersions(s.id)[1];
  assert.equal((await post(old.id)).status, 200);
  assert.equal(core.Shots.get(s.id).video_prompt, 'A one. He walks.');
  const g = await (await hist.GET(null, { params })).json();
  assert.equal(g.versions.length, 3); assert.equal(g.versions[0].label, '恢复旧稿'); assert.equal(g.versions[0].is_current, true);
  assert.equal((await post('没有')).status, 404);
  core.Shots.update(s.id, { status: 'generating' }); assert.equal((await post(g.versions[1].id)).status, 409); core.Shots.update(s.id, { status: 'pending' });
  core.withWriteContext('t', () => core.Shots.update(s.id, { video_prompt: 'C __MINIMAX_H3_REF_1__ bad' })); core.Shots.update(s.id, { video_prompt: 'D ok.' });
  const bad = promptVersions(s.id).find((v) => v.video_prompt.startsWith('C ')); assert.equal((await post(bad.id)).status, 400);
  assert.equal(core.Shots.get(s.id).video_prompt, 'D ok.');
});

test('片头剪帧：和承接的 22 帧一起算进导出要剪的帧数；重出的新候选不带', () => {
  const a = core.ShotVideos.create(p.id, s.id, { idx: 1, video_path: 'a.mp4' }); const b = core.ShotVideos.create(p.id, s.id, { idx: 2, video_path: 'b.mp4', lead_in_frames: 22 });
  core.ShotVideos.setTrimHead(a.id, 9); core.ShotVideos.setTrimHead(b.id, 3);
  assert.equal(core.ShotVideos.leadInOfShot({ id: s.id, video_path: 'a.mp4' }), 9);
  assert.equal(core.ShotVideos.leadInOfShot({ id: s.id, video_path: 'b.mp4' }), 25);
  assert.equal(core.ShotVideos.leadInInfoOfShot({ id: s.id, video_path: 'b.mp4' }).frames, 22);
  assert.equal(core.ShotVideos.leadInOfShot({ id: s.id, video_path: 'c.mp4' }), 0);
});
