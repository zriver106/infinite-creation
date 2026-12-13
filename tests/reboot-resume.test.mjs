// 意外重启自动续接（总导 12-11）：中断的排最前、只补没出的、最多续 2 次、半截文件挪走；排队的按原顺序。临时库，窗口开着所以只排队不出片。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-reboot-')); fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
const { installGpuGuard, writeTempIcConfig } = await import('./helpers/gpu-guard.mjs');
installGpuGuard(); writeTempIcConfig(tmp);
const core = await import('../lib/core/index.js'); const { Jobs, Projects, Shots, ShotVideos, projectDir } = core;
const dw = await import('../lib/core/deploy-window.js');
const rr = await import('../lib/agent/reboot-resume.js'); const wr = await import('../lib/agent/window-resubmit.js');
const runner = await import('../lib/agent/job-runner.js'); const g = await import('../lib/core/render-gate.js');
fs.writeFileSync(dw.deployWindowFile(), JSON.stringify({ by: 't', until: Date.now() + 3600e3 }));
after(() => fs.rmSync(dw.deployWindowFile(), { force: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const decode = async (f) => !fs.readFileSync(f, 'utf8').startsWith('坏');
const put = (pid, rel, txt = '好') => { const f = path.join(projectDir(pid), rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); return rel; };
const done = (pid, s, rel, txt) => { put(pid, rel, txt); const v = ShotVideos.create(pid, s.id, { idx: 0, video_path: rel }); ShotVideos.setSelected(s.id, v.id); Shots.update(s.id, { status: 'done', video_path: rel, video_prompt: 'p', video_prompt_used: 'p' }); };
async function reboot() {   // 旧进程没了：先记下、再清理、再取排队的，和 server.js 同顺序
  for (const j of Jobs.list()) { globalThis.__icLiveJobIds.delete(j.id); }
  const since = Date.now() + 10000; const interrupted = rr.snapshotInterrupted(); core.startupCleanup({});
  const queued = wr.takeQueuedJobs({ since }); const n = queued.length; for (const j of queued) g.cancelQueuedJob(j.id);
  const r = await rr.resumeAfterReboot({ interrupted, queued, decode }); return { r, interrupted, queued: n };
}
const run = (j) => { g.cancelQueuedJob(j.id); };
const revive = async (id) => { await sleep(10); Jobs.update(id, { status: 'running', finishedAt: null, error: '' }); };

test('整章出到一半断电：中断的排最前只补没出的，半截文件挪走，后面的保持原顺序；第三次断就不再续', async () => {
  const p = Projects.create({ name: 'r1' }); const ch = '第21章';
  const ss = [1, 2, 3, 4].map((i) => Shots.create(p.id, { idx: i, chapter: ch }));
  const j = runner.startChapterVideoJob({ projectId: p.id, chapter: ch }); await sleep(5);
  const q1 = runner.startChapterVideoJob({ projectId: p.id, chapter: '第22章' }); await sleep(5);
  const q2 = runner.startRegenerateJob({ projectId: p.id, shotId: Shots.create(p.id, { idx: 9, chapter: '第23章', video_prompt: 'x' }).id, append: true });
  run(j); await revive(j.id);
  done(p.id, ss[0], 'shots/shot1_a.mp4'); done(p.id, ss[1], 'shots/shot2_b.mp4', '坏的');
  Shots.update(ss[2].id, { status: 'generating' });
  put(p.id, 'shots/shot3_half.mp4', '坏'); put(p.id, 'shots/shot3_x.mp4.part'); put(p.id, 'shots/shot30_other.mp4'); const fr = 'frames/shot3_' + ss[2].id.slice(0, 8) + '_first.png'; put(p.id, fr, '坏图'); put(p.id, 'frames/shot3_' + ss[2].id.slice(0, 8) + '_ok.png');
  const { r } = await reboot();
  const to = r.map((x) => Jobs.get(x.to)); assert.ok(to.every((x) => x && x.status === 'queued'), JSON.stringify(r));
  assert.deepEqual(to.map((x) => x.checkpoint.chapter || x.type), [ch, '第22章', 'regenerate']);
  assert.equal(r[1].from, q1.id); assert.equal(r[2].from, q2.id);
  const res = to[0].checkpoint.resume; assert.equal(res.count, 1); assert.deepEqual(new Set(res.redoShots), new Set([ss[1].id, ss[2].id]));
  assert.equal(to[1].checkpoint.resume, undefined, '没开始过的不算续接');
  const ls = (d) => fs.readdirSync(path.join(projectDir(p.id), d)).sort();
  assert.deepEqual(ls(rr.INTERRUPTED_DIR), ['shot2_b.mp4', 'shot3_' + ss[2].id.slice(0, 8) + '_first.png', 'shot3_half.mp4', 'shot3_x.mp4.part'].sort());
  assert.ok(ls('shots').includes('shot1_a.mp4') && ls('shots').includes('shot30_other.mp4')); assert.equal(ls('frames').length, 1);
  assert.equal(Shots.get(ss[0].id).status, 'done'); assert.equal(Shots.get(ss[1].id).status, 'pending'); assert.equal(Shots.get(ss[1].id).video_path, '');
  let cur = to[0].id; run({ id: cur }); await revive(cur);
  let x = (await reboot()).r.find((y) => y.from === cur); assert.equal(x.count, 2); cur = x.to; run({ id: cur }); await revive(cur);
  x = (await reboot()).r.find((y) => y.from === cur); assert.equal(x.skipped, 'max'); assert.match(Jobs.get(cur).error, /已自动续过 2 次/);
});

test('单镜：出到一半的重来，意见不再改第二遍；已经出完的不重出；续接过又没轮到的不加次数', async () => {
  const p = Projects.create({ name: 'r2' }); const a = Shots.create(p.id, { idx: 1, chapter: '第5章' }); const b = Shots.create(p.id, { idx: 2, chapter: '第5章' });
  done(p.id, a, 'shots/shot1_old.mp4');
  const ja = runner.startRegenerateJob({ projectId: p.id, shotId: a.id, feedback: '换机位', append: true }); run(ja); await revive(ja.id); Shots.update(a.id, { status: 'generating' });
  let { r } = await reboot(); let t = Jobs.get(r.find((x) => x.from === ja.id).to);
  assert.deepEqual(t.checkpoint.resubmit, { kind: 'regenerate', shotId: a.id, append: true }); assert.equal(t.checkpoint.resume.count, 1);
  assert.equal(Shots.get(a.id).video_path, 'shots/shot1_old.mp4', '旧片还在');
  r = (await reboot()).r; const t2 = Jobs.get(r.find((x) => x.from === t.id).to); assert.equal(t2.checkpoint.resume.count, 1); run(t2);
  const jb = runner.startRegenerateJob({ projectId: p.id, shotId: b.id }); run(jb); await revive(jb.id); done(p.id, b, 'shots/shot2_new.mp4');
  r = (await reboot()).r; assert.equal(r.find((x) => x.from === jb.id).skipped, 'finished'); assert.equal(Jobs.get(jb.id).status, 'done');
});

test('只有线上后端自动续；副本库、测试端口不续', () => {
  assert.equal(rr.rebootResumeOn({}), false); assert.equal(rr.rebootResumeOn({ PORT: '4610' }), true); assert.equal(rr.rebootResumeOn({ PORT: '4610', IC_DATA_DIR: 'x' }), false);
  assert.equal(rr.rebootResumeOn({ PORT: '4699', IC_REBOOT_RESUME: '1' }), true); assert.equal(rr.rebootResumeOn({ PORT: '4610', IC_REBOOT_RESUME: '0' }), false);
});
test('开机前就开着的上线窗口不算数', () => {
  const T = 1e12; assert.equal(dw.ownerless({ opened_at: T - 5000 }, T, T - 1000), true); assert.equal(dw.ownerless({ opened_at: T - 500 }, T, T - 1000), false); assert.equal(dw.ownerless({}, T, T - 1000), false);
});
