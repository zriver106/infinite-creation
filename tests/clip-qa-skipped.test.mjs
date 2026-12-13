// 总导 12-12：验收通道不通时出的片不能悄悄当成通过——记「未验收」，通道恢复后自动补验；补验可只验不记意见；配乐挑曲走主通道。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-qaskip-'));

test('markSkipped → skippedPending 只列还是选用片、没验收文件的；autoRecheckTick 通道不通不动、通了补这几镜', async () => {
  const core = await import('../lib/core/index.js');
  const Q = await import('../lib/agent/clip-qa.js');
  const p = core.Projects.create({ name: '未验收', auto_script: false });
  const shot = { id: 's1', chapter: '第1章', idx: 3 };
  Q.markSkipped(p.id, shot, 'c1', '本机 Claude 登录失效');
  Q.markSkipped(p.id, { id: 's2', chapter: '第1章', idx: 4 }, 'c2', '本机 Claude 登录失效');
  const deps = { shots: [{ ...shot, status: 'done' }, { id: 's2', chapter: '第1章', idx: 4, status: 'done' }],
    selectedForShot: (id) => (id === 's1' ? { id: 'c1', video_path: 'v1.mp4' } : { id: 'c9', video_path: 'v9.mp4' }), has: () => false };
  assert.deepEqual(Q.skippedPending(p.id, deps).map((x) => x.cand), ['c1'], 's2 已换选用片，不算');
  let calls = 0;
  const qa = async () => { calls++; return { verdict: 'pass', failed: [] }; };
  assert.equal(await Q.autoRecheckTick(p.id, {}, { ...deps, unavailable: async () => '本机 Claude 登录失效', qa }), null);
  const r = await Q.autoRecheckTick(p.id, {}, { ...deps, unavailable: async () => '', qa, getShot: () => shot });
  assert.deepEqual(r, { started: true, count: 1 });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(calls, 1);
});

test('recheckClipQa notes:false 只验不记审片意见', async () => {
  const src = fs.readFileSync(new URL('../lib/agent/clip-qa.js', import.meta.url), 'utf8');
  assert.match(src, /deps\.notes !== false\) noteQaFailures/);
  const route = fs.readFileSync(new URL('../app/api/projects/[id]/clip-qa/route.js', import.meta.url), 'utf8');
  assert.match(route, /body\.notes === false \? \{ notes: false \}/);
});

test('导出预检报本章未验收的镜（只提醒）', () => {
  const route = fs.readFileSync(new URL('../app/api/projects/[id]/export/route.js', import.meta.url), 'utf8');
  assert.match(route, /pendingClipQa\(id, chRow\.title\)/); assert.match(route, /unverified_shots/);
  const tools = fs.readFileSync(new URL('../lib/agent/tools.js', import.meta.url), 'utf8');
  assert.match(tools, /有镜未验收/);
});

test('配乐挑曲：给了 cfg 就走主通道（不再要求 llm 配好）', async () => {
  const B = await import('../lib/agent/bgm-default.js');
  const src = fs.readFileSync(new URL('../lib/agent/bgm-default.js', import.meta.url), 'utf8');
  assert.match(src, /brainChat\(cfg \|\| \{ llm: llmCfg \}/);
  assert.doesNotMatch(src, /=> llmChat\(llmCfg, msgs/);
  const map = { tracks: [{ no: '01', title: 'a' }, { no: '02', title: 'b' }] };
  const r = await B.pickDefaultTrack({ map, chapter: { title: '第1章', script: 'x' }, cfg: {} }, { chat: async () => ({ content: '{"no":"02","reason":"r"}' }) });
  assert.equal(r.no, '02'); assert.equal(r.by, 'llm');
});
