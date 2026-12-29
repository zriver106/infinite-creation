// 机位底图（Andy 12-17「一会一个样」）：一个机位一张底图，同机位的镜共用；后排同事写死；同机位相邻镜合成一镜；副本带指定镜。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-plate-'));
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = cfgPath;
const core = await import('../lib/core/index.js');
const CP = await import('../lib/core/camera-plate.js');
const PE = await import('../lib/agent/camera-plate-edit.js');
const SS = await import('../lib/core/shot-split.js');

const CAM = '中近景，前台一侧朝门口，平视，固定';
const BG = '左后第一桌，寸头中年男人，淡黄色衬衫；右后第二桌，齐肩直发女人，驼色开衫';
async function setup() {
  const p = core.Projects.create({ name: 'plate' + Math.random() }); const ch = core.Chapters.list(p.id)[0].title;
  const dir = core.projectDir(p.id); fs.mkdirSync(path.join(dir, 'assets'), { recursive: true }); fs.writeFileSync(path.join(dir, 'assets', 'a.png'), 'x');
  const mk = (idx, o) => core.Shots.create(p.id, { chapter: ch, idx, scene_name: '大堂', duration: 3, status: 'done', video_prompt: 'old', ...o });
  const s1 = mk(1, { visual: '直接切。甲抬头。', camera: '中景', sub_shots: '0-3s：直接切。甲抬头。｜中景｜甲：来了', dialogue: '甲：来了' });
  const s2 = mk(2, { visual: '同一镜头继续。甲笑。', camera: '中景，略俯', sub_shots: '0-4s：同一镜头继续。甲笑。｜中景，略俯｜甲：坐', dialogue: '甲：坐', duration: 4 });
  const s3 = mk(3, { visual: '直接切。乙走开。', camera: '全景', sub_shots: '0-3s：直接切。乙走开。｜全景' });
  const s4 = mk(4, { sub_shots: '0-2s：甲坐着。｜中景\n2-5s：直接切。乙的脸。｜特写', duration: 5 });
  const plate = await CP.createPlate(p.id, { name: '前台朝门口', camera: CAM, background: BG, source: { path: 'assets/a.png' } }, { ffmpeg: async (a) => fs.writeFileSync(a[a.length - 1], 'img') });
  return { p, ch, s1, s2, s3, s4, plate };
}

test('没审过不能挂；审过后同机位的镜首帧是同一张图，机位统一，后排名单写进画面，提示词清空，不接上一镜', async () => {
  const { p, s1, s3, s4, plate } = await setup();
  assert.throws(() => CP.applyPlate(p.id, plate.id, [s1.id]), /还没审过/);
  assert.throws(() => CP.approvePlate(p.id, plate.id, 'assets/a.png', 'x'), /自己的候选/);
  assert.throws(() => CP.approvePlate(p.id, plate.id, plate.source.rel, ''), /谁审过/);
  CP.approvePlate(p.id, plate.id, plate.source.rel, '审图人');
  const dry = CP.applyPlate(p.id, plate.id, [s1.id, s3.id, s4.id], { dry: true });
  assert.equal(dry.applied.length, 2); assert.match(dry.skipped[0].why, /切了机位/);
  assert.equal(core.Shots.get(s1.id).video_prompt, 'old', 'dry 不落库');
  CP.applyPlate(p.id, plate.id, [s1.id, s3.id]); CP.applyPlate(p.id, plate.id, [s1.id]);   // 再挂一次，名单不重复
  const a = core.Shots.get(s1.id); const b = core.Shots.get(s3.id);
  assert.equal(a.first_frame_path, plate.source.rel); assert.equal(b.first_frame_path, a.first_frame_path);
  assert.equal(a.first_frame_source, 'upload'); assert.equal(a.camera, CAM); assert.equal(b.camera, CAM);
  assert.equal(a.video_prompt, ''); assert.equal(JSON.parse(a.cut_in).state, 'none');
  assert.equal(a.visual.split('后排同事固定不变').length, 2); assert.ok(a.sub_shots.includes('驼色开衫')); assert.ok(a.sub_shots.endsWith('｜甲：来了'));
  assert.match(CP.plateLockLine(p.id, a), /^Opening-frame lock:/); assert.equal(CP.plateLockLine(p.id, core.Shots.get(s4.id)), '');
});

test('副本从原项目取来源图，图落在副本自己目录', async () => {
  const { p } = await setup(); const q = core.Projects.create({ name: 'copy' + Math.random() });
  const o = { name: 'n', camera: CAM, background: BG }; const deps = { ffmpeg: async (a) => fs.copyFileSync(a[a.indexOf('-i') + 1], a[a.length - 1]) };
  await assert.rejects(CP.createPlate(q.id, { ...o, source: { path: 'assets/a.png' } }, deps), /不在项目目录/);
  const r = await CP.createPlate(q.id, { ...o, source: { path: 'assets/a.png', project_id: p.id } }, deps);
  assert.ok(fs.existsSync(path.join(core.projectDir(q.id), r.source.rel)));
});

test('局部改图：框外贴回原像素；最多 3 次，失败也算一次，第 4 次报错', async () => {
  const { p, plate } = await setup(); let wf = null; let boom = true;
  const deps = { size: { W: 1280, H: 720 }, uploadTaskInput: async (_c, _a, n) => n, downloadTaskOutput: async () => Buffer.from('png'), generateTask: async (_c, w) => { wf = w; if (boom) throw new Error('断了'); return { outputs: [{ filename: 'x.png' }] }; } };
  const ctx = { projectId: p.id, cfg: {} }; const ask = { prompt: 'change the shirt', region: [0.25, 0.2, 0.5, 0.6] };
  await assert.rejects(PE.editPlate(ctx, plate.id, ask, deps), /断了/); boom = false;
  await PE.editPlate(ctx, plate.id, ask, deps); const r = await PE.editPlate(ctx, plate.id, { ...ask, from: CP.getPlate(p.id, plate.id).candidates[0].rel }, deps);
  assert.equal(r.tries, 3); assert.equal(r.candidates.length, 2);
  assert.equal(wf[14].inputs.images[0], '46'); assert.deepEqual(wf[46].inputs.destination, ['7', 0]); assert.equal(wf[42].inputs.x, 320);
  await assert.rejects(PE.editPlate(ctx, plate.id, ask, deps), /改了 3 次/);
  await assert.rejects(PE.editPlate(ctx, (await setup()).plate.id, ask, deps), /不存在/);
});

test('同机位相邻两镜合成一镜：时间轴相接、机位统一不算切、后面镜号往前挪；开头写了切的不合', async () => {
  const { p, s1, s2, s3 } = await setup();
  assert.throws(() => SS.mergeAdjacentShots(p.id, [s2.id, s3.id]), /切镜/);
  assert.throws(() => SS.mergeAdjacentShots(p.id, [s1.id, s3.id]), /相邻/);
  const { merged } = SS.mergeAdjacentShots(p.id, [s1.id, s2.id]);
  assert.equal(merged.idx, 1); assert.equal(merged.duration, 7); assert.equal(merged.dialogue, '甲：来了\n甲：坐'); assert.equal(merged.video_prompt, '');
  assert.match(merged.sub_shots, /^0-3s：.*甲：来了\n3-7s：同一镜头继续/); assert.equal(CP.plateBlocker(merged), '');
  assert.equal(core.Shots.get(s3.id).idx, 2); assert.equal(core.Shots.get(s1.id).status, 'obsolete');
});

test('复制项目可以只带指定镜：内容和绑定带过去（资产换新 id），不带视频和提示词，镜号从 1 排', async () => {
  const { copyProjectForTest } = await import('../lib/core/project-copy.js');
  const { p, ch, s3 } = await setup(); const c = core.withWriteContext('t', () => core.Assets.create(p.id, { category: 'character', name: '甲' }));
  core.Shots.update(s3.id, { character_ids: [c.id], video_path: 'shots/3.mp4' });
  const r = copyProjectForTest(p.id, { name: '副本' + Math.random(), shots: { [ch]: [3, 4] } });
  const ss = core.Shots.list(r.project_id); assert.deepEqual(ss.map((s) => s.idx), [1, 2]); assert.equal(r.shots, 2);
  assert.equal(ss[0].video_path, ''); assert.equal(ss[0].video_prompt, ''); assert.equal(ss[0].visual, '直接切。乙走开。');
  assert.equal(core.Assets.get(ss[0].character_ids[0]).project_id, r.project_id);
});

test('applyPlate：默认禁止相邻镜（同批次连续 4 镜 & 跨次相邻）重复挂同一静态底图；allowConsecutive 可显式覆盖', async () => {
  const { p, ch, plate } = await setup();
  CP.approvePlate(p.id, plate.id, plate.source.rel, '审图人');
  const mk = (idx, o = {}) => core.Shots.create(p.id, { chapter: ch, idx: 10 + idx, scene_name: '公交', duration: 3, status: 'pending', camera: CAM, visual: '直接切。甲看手机。', sub_shots: '0-3s：甲看手机。｜' + CAM, ...o });
  const a = mk(1); const b = mk(2); const c = mk(3); const d = mk(4); const e = mk(5); const f = mk(6);

  // 同批次连续 4 镜 [a,b,c,d]：仅首镜 a 挂上，b/c/d 全部拦下（不出现 a、c 隔镜偷挂）
  const r1 = CP.applyPlate(p.id, plate.id, [d.id, b.id, c.id, a.id]);
  assert.deepEqual(r1.applied.map((x) => x.shot_id), [a.id]);
  assert.equal(r1.skipped.length, 3);
  assert.ok(r1.skipped.every((x) => /相邻镜/.test(x.why)));
  assert.equal(core.Shots.get(a.id).first_frame_path, plate.source.rel);
  assert.equal(core.Shots.get(b.id).first_frame_path, '');
  assert.equal(core.Shots.get(c.id).first_frame_path, '');

  // 隔开 e 后的非相邻镜 f 允许挂；随后再单挂与 f 相邻的 e 仍被拦
  const r2 = CP.applyPlate(p.id, plate.id, [f.id]);
  assert.deepEqual(r2.applied.map((x) => x.shot_id), [f.id]);
  const r3 = CP.applyPlate(p.id, plate.id, [e.id]);
  assert.equal(r3.applied.length, 0);
  assert.match(r3.skipped[0].why, /第16镜/);

  // 显式 allowConsecutive: true 放行
  const r4 = CP.applyPlate(p.id, plate.id, [b.id], { allowConsecutive: true });
  assert.deepEqual(r4.applied.map((x) => x.shot_id), [b.id]);
});

test('sharedFirstFrameRuns：精准检出连续共用非空静态首帧且未裁头帧的区段，排除已全裁/作废/插入/非相邻', () => {
  const mk = (id, idx, ffp, o = {}) => ({ id, chapter: '第4章', idx, status: 'done', mode: 'reference', first_frame_source: ffp ? 'upload' : '', first_frame_path: ffp, ...o });
  const plateA = 'frames/plates/plate-15ecb2c1/source.png';
  const plateB = 'frames/plates/plate-744bbab7/source.png';
  const shots = [
    mk('s26', 26, plateA),
    mk('s27', 27, plateA),
    mk('s28', 28, plateA),
    mk('s29', 29, plateA),
    mk('s30', 30, '', { mode: 'ui_insert' }),
    mk('s31', 31, plateA), // 与 s29 被 ui_insert 隔开
    mk('s32', 32, plateB),
    mk('s33', 33, plateB),
    mk('s34', 34, plateB, { status: 'obsolete' }),
    mk('s35', 35, plateB),
  ];
  const trims = { s26: 0, s27: 0, s28: 0, s29: 30, s32: 0, s33: 26, s35: 22 };
  const runs = CP.sharedFirstFrameRuns(shots, { trimOf: (s) => trims[s.id] || 0 });
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0].idxs, [26, 27, 28, 29]);
  assert.deepEqual(runs[0].untrimmed_repeat_idxs, [27, 28]);
  const msg = CP.sharedFirstFrameWarnText(runs);
  assert.match(msg, /第4章 #26\/#27\/#28\/#29/);
  assert.match(msg, /plate-15ecb2c1/);
  assert.match(msg, /未裁头帧：#27、#28/);

  // includeTrimmed: true 可看到已全裁的 plateB 区段（32/33/35，跳过作废 34）
  const allRuns = CP.sharedFirstFrameRuns(shots, { trimOf: (s) => trims[s.id] || 0, includeTrimmed: true });
  assert.equal(allRuns.length, 2);
  assert.deepEqual(allRuns[1].idxs, [32, 33, 35]);
  assert.deepEqual(allRuns[1].untrimmed_repeat_idxs, []);
});
