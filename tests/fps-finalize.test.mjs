// 成片帧率收尾（总导 11-26）：1088 裁 1080；按项目设置插 30 帧（RIFE 独立版）；RIFE 不可用 / 不插时只裁、写明原因。不碰显卡。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-fps-'));
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' }, rife: { root: path.join(tmp, 'no_rife_here') } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = cfgPath;
let core; let F;
before(async () => { core = await import('../lib/core/index.js'); F = await import('../lib/core/fps-finalize.js'); });
const clip = (f) => { execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x1088:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', f]); return f; };

test('缺省是 RIFE 独立版；RIFE 不在时只裁 1088→1080、帧率不动、写明原因', async () => {
  const p = core.Projects.create({ name: 'fps' });
  assert.equal(F.interpModeOf(p.id), 'rife');
  assert.equal(F.rifeAvailable(), false);
  const f = clip(path.join(tmp, 'a.mp4'));
  const r = await F.finalizeExport(p.id, f);
  assert.equal(r.cropped, true); assert.equal(r.interp, false); assert.match(r.note, /RIFE 独立版文件不在/);
  const i = await F.probe(f);
  assert.equal(i.height, 1080); assert.ok(Math.abs(i.fps - 24) < 0.1);
});

test('项目设置不插帧：只裁；已经是 1080 / 30 帧的不动', async () => {
  const p = core.Projects.create({ name: 'fps2' });
  core.Projects.setContextKey(p.id, F.EXPORT_INTERP_KEY, 'none');
  const f = clip(path.join(tmp, 'b.mp4'));
  const r = await F.finalizeExport(p.id, f);
  assert.match(r.note, /不插帧/); assert.equal((await F.probe(f)).height, 1080);
  const r2 = await F.finalizeExport(p.id, f);
  assert.equal(r2.cropped, false);
});

test('RIFE 插帧跑失败（比如只跑文本的任务里不许用显卡）：退回只裁，成片照样出', async () => {
  const p = core.Projects.create({ name: 'fps3' });
  const fake = path.join(tmp, 'fake_rife'); fs.mkdirSync(path.join(fake, 'rife-v4.6'), { recursive: true }); fs.writeFileSync(path.join(fake, 'rife-ncnn-vulkan.exe'), 'x');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); cfg.rife = { root: fake }; fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  const f = clip(path.join(tmp, 'c.mp4'));
  const r = await F.finalizeExport(p.id, f, { runGpu: () => Promise.reject(new Error('分镜任务（只跑文本）不能使用显卡')) });
  assert.equal(r.interp, false); assert.match(r.note, /RIFE 插帧没跑成/); assert.equal((await F.probe(f)).height, 1080);
});

test('裁边按标准档：736→720、1088→1080、496→480；标准档和差太多的不动（11-28 跟进2 报 720P 出 736）', async () => {
  assert.equal(F.cropTargetHeight(736), 720); assert.equal(F.cropTargetHeight(1088), 1080); assert.equal(F.cropTargetHeight(496), 480);
  for (const h of [720, 1080, 480, 2160]) assert.equal(F.cropTargetHeight(h), 0);
  assert.equal(F.cropTargetHeight(900), 0, '离下一档 180 行，不是对齐多出来的，不裁');
  const f = path.join(tmp, 'h736.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x736:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', f]);
  const r = await F.finalizeExport(core.Projects.create({ name: 'fps736' }).id, f);
  assert.equal(r.cropped, true); assert.match(r.note, /736→720/);
  assert.equal((await F.probe(f)).height, 720);
});

test('RIFE 切镜保护：双公式映射覆盖 k*N/M 与 k*(N-1)/(M-1) 漂移边界及跨切替换', () => {
  const map = F.rifeOutputFrameMap(16, 20);
  assert.equal(map.length, 20);
  assert.equal(map[0].t, 0);
  assert.equal(map[19].t, 15);
  assert.equal(map[9].i, 7);
  assert.ok(Math.abs(map[9].frac - (135 / 19 - 7)) < 1e-9);
  const plan = F.planRifeCutReplacements([7], 16, 20);
  assert.equal(plan.cutsProtected, 1);
  assert.deepEqual(plan.replacements.map((x) => [x.k, x.srcIdx]), [[9, 7], [10, 8]]);
  assert.deepEqual(F.planRifeCutReplacements([2], 16, 20).cutsProtected, 1);

  // 复现 EP6 Bug A 漂移边界（N=7702, M=9628）：
  // k=3759 时 t_nm1=3006.9657 < 3007 < t_nm=3007.0438；
  // k=6708 时 t_nm1=5365.9819 < 5366 < t_nm=5366.1213；
  // k=4664 时 t_nm1=3730.9093 < 3731 < t_nm=3731.0062（frac 仅 0.0062）。
  const ep6Plan = F.planRifeCutReplacements([3007, 3731, 5366], 7702, 9628);
  const byK = new Map(ep6Plan.replacements.map((x) => [x.k, x.srcIdx]));
  assert.equal(byK.get(3759), 3007, 'f3759 必须被映射到干净帧 3007');
  assert.equal(byK.get(4664), 3731, 'f4664 (frac=0.0062) 必须被映射到干净帧 3731');
  assert.equal(byK.get(6708), 5366, 'f6708 必须被映射到干净帧 5366');
});

test('RIFE 切镜保护 v2 Python：光流畸变兜底、正常高运动零误伤、原片孤立鬼影 ghost_in 净化', async () => {
  const work = fs.mkdtempSync(path.join(tmp, 'scdet_v2_'));
  const script = path.join(work, 'test_v2.py');
  const modPath = F.scdetFixScriptPath().replace(/\\/g, '/');
  fs.writeFileSync(script, `
import os, sys, json, tempfile, shutil
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(${JSON.stringify(modPath)}))
import rife_scdet_fix as S

def save_arr(path, arr):
    Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode='RGB').save(path)

def make_stripe(shift, color_a, color_b, w=160, h=90):
    arr = np.zeros((h, w, 3), dtype=np.float32)
    xs = (np.arange(w) + shift) % 40
    mask = xs < 20
    arr[:, mask, :] = color_a
    arr[:, ~mask, :] = color_b
    return arr

# 1) 验证原片孤立单帧鬼影 ghost_in 净化（绝不当干净替换源）
d1 = tempfile.mkdtemp()
in1, out1 = os.path.join(d1, 'in'), os.path.join(d1, 'out')
os.makedirs(in1); os.makedirs(out1)
img_a = np.full((90, 160, 3), [240, 20, 20], dtype=np.float32)
img_b = np.full((90, 160, 3), [20, 20, 240], dtype=np.float32)
img_ghost = 0.4 * img_a + 0.6 * img_b
for i in range(16):
    if i < 7: arr = img_a
    elif i == 7: arr = img_ghost
    else: arr = img_b
    save_arr(os.path.join(in1, f'{i+1:08d}.png'), arr)
for k in range(20):
    if k < 9: arr = img_a
    elif k in (9, 10): arr = img_ghost
    else: arr = img_b
    save_arr(os.path.join(out1, f'{k+1:08d}.png'), arr)
r1 = S.fix_rife_cuts(in1, out1)
assert r1['ghost_in_cleaned'] == 1, r1
assert len(r1['ghost_in']) == 1 and r1['ghost_in'][0]['frame'] == 8, r1
for k in range(1, 21):
    px = np.asarray(Image.open(os.path.join(out1, f'{k:08d}.png')).convert('RGB'), dtype=np.float32).mean(axis=(0, 1))
    assert (px[0] > 230 and px[2] < 30) or (px[2] > 230 and px[0] < 30), f'frame {k} still ghost: {px}'

# 2) 验证非线性的光流畸变兜底（d_blend/d_min ≈ 0.95，线性校验抓不到但 flow_warp 能抓住）
d2 = tempfile.mkdtemp()
in2, out2 = os.path.join(d2, 'in'), os.path.join(d2, 'out')
os.makedirs(in2); os.makedirs(out2)
a2 = make_stripe(0, [200, 180, 160], [40, 50, 60])
b2 = np.full((90, 160, 3), [20, 160, 220], dtype=np.float32)
# 制造仅改动 1/4 区域的强几何畸变（与 a2 的 MSE ~ 1500，与 b2 的 MSE ~ 10000，d_blend 接近 d_min）
warp2 = a2.copy()
warp2[:30, :, :] = [10, 240, 10]
for i in range(16):
    save_arr(os.path.join(in2, f'{i+1:08d}.png'), a2 if i < 8 else b2)
for k in range(20):
    if k == 8:
        arr = warp2
    else:
        arr = a2 if k < 9 else b2
    save_arr(os.path.join(out2, f'{k+1:08d}.png'), arr)
r2 = S.fix_rife_cuts(in2, out2)
assert any(x['k'] == 8 and x['kind'] == 'flow_warp' for x in r2['ghost_replaced']), r2
fixed8 = np.asarray(Image.open(os.path.join(out2, '00000009.png')).convert('RGB'), dtype=np.float32)
assert float(np.mean((fixed8 - a2) ** 2)) < 1.0, 'warped frame 8 should be replaced with clean a2'

# 3) 验证正常连续高运动零误杀
d3 = tempfile.mkdtemp()
in3, out3 = os.path.join(d3, 'in'), os.path.join(d3, 'out')
os.makedirs(in3); os.makedirs(out3)
for i in range(16):
    save_arr(os.path.join(in3, f'{i+1:08d}.png'), make_stripe(i * 4, [200, 190, 180], [60, 70, 80]))
for k in range(20):
    save_arr(os.path.join(out3, f'{k+1:08d}.png'), make_stripe(int(round(k * 4 * 16 / 20)), [200, 190, 180], [60, 70, 80]))
r3 = S.fix_rife_cuts(in3, out3)
assert r3['cuts_protected'] == 0 and r3['ghost_in_cleaned'] == 0 and r3['total_replaced'] == 0, r3

shutil.rmtree(d1, ignore_errors=True)
shutil.rmtree(d2, ignore_errors=True)
shutil.rmtree(d3, ignore_errors=True)
print(json.dumps({'ok': True, 'r1': r1['ghost_in_cleaned'], 'r2': len(r2['ghost_replaced']), 'r3': r3['total_replaced']}))
`, 'utf8');
  const { execFile } = await import('node:child_process');
  const { stdout } = await new Promise((resolve, reject) => {
    execFile('python', ['-X', 'utf8', script], { windowsHide: true }, (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve({ stdout: out })));
  });
  const j = JSON.parse(String(stdout).trim());
  assert.equal(j.ok, true);
  assert.equal(j.r1, 1);
  assert.ok(j.r2 >= 1);
  assert.equal(j.r3, 0);
});

test('finalizeExport：scdet 返回 ghost_in_cleaned 时 note 与进度包含原片鬼影净化数', async () => {
  const p = core.Projects.create({ name: 'fps-ghost-note' });
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  delete cfg.rife;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  if (!F.rifeAvailable()) return;
  const f = path.join(tmp, 'ghost_note.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=24:d=0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f]);
  const r = await F.finalizeExport(p.id, f, {
    scdetFix: async () => ({ ok: true, cuts_protected: 3, total_replaced: 5, ghost_in_cleaned: 1 }),
  });
  assert.equal(r.interp, true);
  assert.match(r.note, /已防护 3 处切镜防闪（替换 5 帧，净化 1 帧原片鬼影）/);
});

test('RIFE 切镜保护 v2：贴切点单帧潜空间缝合怪 latent_splice 净化且正常硬切零误伤', async () => {
  const work = fs.mkdtempSync(path.join(tmp, 'scdet_splice_'));
  const script = path.join(work, 'test_splice.py');
  const modPath = F.scdetFixScriptPath().replace(/\\/g, '/');
  fs.writeFileSync(script, `
import os, sys, json, tempfile, shutil
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(${JSON.stringify(modPath)}))
import rife_scdet_fix as S

def save_arr(p, a):
    Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), mode='RGB').save(p)

# 1) 复现 EP14 #25 f136：两侧极其平稳，中间插入非线性潜空间缝合怪
d1 = tempfile.mkdtemp()
in1, out1 = os.path.join(d1, 'in'), os.path.join(d1, 'out')
os.makedirs(in1); os.makedirs(out1)
a = np.full((90, 160, 3), [30, 40, 50], dtype=np.float32)
b = np.full((90, 160, 3), [220, 210, 200], dtype=np.float32)
# 缝合怪：上 1/4 与色相剧变区（与 a 的 MAD≈15-25、与 b 的 MAD≈60+、非线性混合）
splice = a.copy()
splice[:20, :, :] = [250, 240, 20]
for i in range(12):
    if i < 5: arr = a
    elif i == 5: arr = splice
    else: arr = b
    save_arr(os.path.join(in1, f'{i+1:08d}.png'), arr)
for k in range(15):
    if k < 6: arr = a
    elif k == 6: arr = splice
    else: arr = b
    save_arr(os.path.join(out1, f'{k+1:08d}.png'), arr)
r1 = S.fix_rife_cuts(in1, out1)
assert any(x['kind'] == 'latent_splice' and x['frame'] == 6 for x in r1['ghost_in']), r1
assert r1['ghost_in_cleaned'] == 1, r1
for k in range(1, 16):
    px = np.asarray(Image.open(os.path.join(out1, f'{k:08d}.png')).convert('RGB'), dtype=np.float32)
    assert min(float(np.mean((px - a)**2)), float(np.mean((px - b)**2))) < 1.0, f'out {k} still splice'

# 2) 正常干净硬切（无中间缝合帧）：ghost_in 必须为 0
d2 = tempfile.mkdtemp()
in2, out2 = os.path.join(d2, 'in'), os.path.join(d2, 'out')
os.makedirs(in2); os.makedirs(out2)
for i in range(12):
    save_arr(os.path.join(in2, f'{i+1:08d}.png'), a if i < 6 else b)
for k in range(15):
    save_arr(os.path.join(out2, f'{k+1:08d}.png'), a if k < 7 else b)
r2 = S.fix_rife_cuts(in2, out2)
assert r2['ghost_in_cleaned'] == 0 and len(r2['ghost_in']) == 0, r2

shutil.rmtree(d1, ignore_errors=True)
shutil.rmtree(d2, ignore_errors=True)
print(json.dumps({'ok': True}))
`, 'utf8');
  const { execFile } = await import('node:child_process');
  const { stdout } = await new Promise((resolve, reject) => {
    execFile('python', ['-X', 'utf8', script], { windowsHide: true }, (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve({ stdout: out })));
  });
  assert.equal(JSON.parse(String(stdout).trim()).ok, true);
});

test('RIFE 切镜保护 Python 脚本端到端：16→20 红切蓝净替换后 0 混色帧', async () => {
  const work = fs.mkdtempSync(path.join(tmp, 'scdet_py_'));
  const inDir = path.join(work, 'in');
  const outDir = path.join(work, 'out');
  fs.mkdirSync(inDir);
  fs.mkdirSync(outDir);
  // 用 ffmpeg 生成纯红 / 纯蓝 / 混色紫色测试帧，避免依赖额外 JS 图像库
  for (let i = 1; i <= 8; i++) execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xff0000:s=160x90:d=1', '-frames:v', '1', path.join(inDir, String(i).padStart(8, '0') + '.png')]);
  for (let i = 9; i <= 16; i++) execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x0000ff:s=160x90:d=1', '-frames:v', '1', path.join(inDir, String(i).padStart(8, '0') + '.png')]);
  for (let k = 1; k <= 9; k++) fs.copyFileSync(path.join(inDir, '00000001.png'), path.join(outDir, String(k).padStart(8, '0') + '.png'));
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xee0010:s=160x90:d=1', '-frames:v', '1', path.join(outDir, '00000010.png')]);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x1000ee:s=160x90:d=1', '-frames:v', '1', path.join(outDir, '00000011.png')]);
  for (let k = 12; k <= 20; k++) fs.copyFileSync(path.join(inDir, '00000009.png'), path.join(outDir, String(k).padStart(8, '0') + '.png'));
  const res = await F.runRifeScdetFix(inDir, outDir);
  assert.equal(res.ok, true);
  assert.equal(res.cuts_protected, 1);
  assert.equal(res.total_replaced, 2);
  // 替换后第 10 帧应与纯红输入帧字节一致，第 11 帧应与纯蓝输入帧字节一致
  assert.ok(fs.readFileSync(path.join(outDir, '00000010.png')).equals(fs.readFileSync(path.join(inDir, '00000008.png'))));
  assert.ok(fs.readFileSync(path.join(outDir, '00000011.png')).equals(fs.readFileSync(path.join(inDir, '00000009.png'))));
});

test('finalizeExport：RIFE 完成后调用切镜防闪保护并写入 note/scdet', async () => {
  const p = core.Projects.create({ name: 'fps-scdet' });
  if (F.rifeAvailable({ rife: {} })) {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    delete cfg.rife;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg));
    const f = path.join(tmp, 'cut24.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=24:d=0.5',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24:d=0.5',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f]);
    const reports = [];
    const r = await F.finalizeExport(p.id, f, { report: (d) => reports.push(d) });
    assert.equal(r.interp, true);
    assert.equal(r.scdet.cuts_protected, 1);
    assert.ok(r.scdet.total_replaced >= 1);
    assert.match(r.note, /已防护 1 处切镜防闪/);
    assert.ok(reports.some((x) => /已防护 1 处切镜防闪/.test(x.detail)));
  }
});

test('Rule 15A: 先对无字幕母带 _nosub.mp4 跑 RIFE，再在 30fps 编码压硬字幕（CPU 端到端，零 GPU）', async () => {
  const p = core.Projects.create({ name: 'fps-clean-sub' });
  const fake = path.join(tmp, 'fake_rife_r15');
  fs.mkdirSync(path.join(fake, 'rife-v4.6'), { recursive: true });
  fs.writeFileSync(path.join(fake, 'rife-ncnn-vulkan.exe'), 'stub');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.rife = { root: fake };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));

  const dir = path.join(tmp, 'r15_exp');
  fs.mkdirSync(dir, { recursive: true });
  const mainAbs = path.join(dir, 'ep26.mp4');
  const nosubAbs = path.join(dir, 'ep26_nosub.mp4');
  const srtAbs = path.join(dir, 'ep26.srt');
  assert.deepEqual(F.sidecarPathsFor(mainAbs), { isNosub: false, nosubAbs, srtAbs });
  assert.deepEqual(F.sidecarPathsFor(nosubAbs), { isNosub: true, nosubAbs, srtAbs });

  // ep26_nosub.mp4: 纯红底（无字幕）；ep26.mp4: 红底+底部绿条（模拟旧版 24fps 已烧字幕画面）
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x101010:s=640x360:r=24:d=0.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', nosubAbs]);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x101010:s=640x360:r=24:d=0.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5',
    '-vf', 'drawbox=x=120:y=290:w=400:h=50:color=0x00ff00:t=fill',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', mainAbs]);
  fs.writeFileSync(srtAbs, '1\n00:00:00,000 --> 00:00:00,450\nTEST SUBTITLE\n', 'utf8');

  let sawGreenInRife = false;
  let rifeCalls = 0;
  const mockRife = async (inDir, outDir, target) => {
    rifeCalls++;
    const inFiles = fs.readdirSync(inDir).sort();
    // 验证送进 RIFE 的第 1 帧底部区域不含 ep26.mp4 的绿条（证明 RIFE 吃的是干净 _nosub.mp4）
    const rgb = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', path.join(inDir, inFiles[0]), '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
    for (let y = 295; y < 335; y++) {
      for (let x = 200; x < 440; x++) {
        const off = (y * 640 + x) * 3;
        if (rgb[off + 1] > 180 && rgb[off] < 80) sawGreenInRife = true;
      }
    }
    for (let k = 0; k < target; k++) {
      const si = Math.min(inFiles.length - 1, Math.floor((k * inFiles.length) / target));
      fs.copyFileSync(path.join(inDir, inFiles[si]), path.join(outDir, String(k + 1).padStart(8, '0') + '.png'));
    }
  };

  const countBrightBottom = (videoAbs) => {
    const rgb = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', videoAbs, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
    let white = 0; let green = 0;
    for (let y = 280; y < 355; y++) {
      for (let x = 100; x < 540; x++) {
        const off = (y * 640 + x) * 3;
        if (rgb[off] > 200 && rgb[off + 1] > 200 && rgb[off + 2] > 200) white++;
        if (rgb[off + 1] > 180 && rgb[off] < 80 && rgb[off + 2] < 80) green++;
      }
    }
    return { white, green };
  };

  const res = await F.finalizeExport(p.id, mainAbs, { rifeRun: mockRife, scdetFix: false });
  assert.equal(res.interp, true);
  assert.equal(res.usedCleanSource, true);
  assert.equal(res.burnedSubtitles, true);
  assert.equal(rifeCalls, 1);
  assert.equal(sawGreenInRife, false, 'RIFE 绝不能看到旧版 24fps 烧录的字幕像素');
  assert.match(res.note, /先插帧后压锐利硬字幕/);

  const mainInfo = await F.probe(mainAbs);
  const nosubInfo = await F.probe(nosubAbs);
  assert.ok(Math.abs(mainInfo.fps - 30) < 0.2);
  assert.ok(Math.abs(nosubInfo.fps - 30) < 0.2);

  const mainPx = countBrightBottom(mainAbs);
  const nosubPx = countBrightBottom(nosubAbs);
  assert.ok(mainPx.white > 100, '30fps 主成片必须压入清晰白字字幕，实际 white=' + mainPx.white);
  assert.equal(mainPx.green, 0, '旧版 24fps 绿条画面必须被干净母带替换');
  assert.equal(nosubPx.white, 0, '30fps _nosub 母带必须保持无字幕');

  // 紧接着再对 _nosub.mp4 调 finalizeExport：已是 30fps，直接跳过不重复跑 GPU
  const resNosub = await F.finalizeExport(p.id, nosubAbs, { rifeRun: mockRife, scdetFix: false });
  assert.equal(resNosub.interp, false);
  assert.equal(rifeCalls, 1);

  // _nosub 已是 30fps 时重跑主成片（比如仅改了字幕）：直接 CPU 压硬字幕，0 次 RIFE 调用
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x101010:s=640x360:r=24:d=0.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mainAbs]);
  const resReburn = await F.finalizeExport(p.id, mainAbs, { rifeRun: mockRife, scdetFix: false });
  assert.equal(resReburn.interp, true);
  assert.equal(resReburn.usedCleanSource, true);
  assert.equal(resReburn.burnedSubtitles, true);
  assert.equal(rifeCalls, 1, '_nosub 已 30fps 时不应重复触发 RIFE');
  assert.ok(Math.abs((await F.probe(mainAbs)).fps - 30) < 0.2);
  assert.ok(countBrightBottom(mainAbs).white > 100);

  // 缺少 _nosub.mp4 的存量已烧字幕成片：照常插帧并在 note 明确告警
  const legacyAbs = path.join(dir, 'legacy.mp4');
  const legacySrt = path.join(dir, 'legacy.srt');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x101010:s=320x180:r=24:d=0.4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', legacyAbs]);
  fs.writeFileSync(legacySrt, '1\n00:00:00,000 --> 00:00:00,350\nLEGACY\n', 'utf8');
  const resLegacy = await F.finalizeExport(p.id, legacyAbs, { rifeRun: mockRife, scdetFix: false });
  assert.equal(resLegacy.usedCleanSource, false);
  assert.match(resLegacy.note, /未找到无字幕母带 _nosub\.mp4/);
});

test('Rule 16: alpha=0.834 轻度跨切鬼影、双帧连续烘焙溶镜（EP30 #6 f=1451）与同场景轴线硬切净化且高运动零误杀', async () => {
  const work = fs.mkdtempSync(path.join(tmp, 'scdet_r16_'));
  const script = path.join(work, 'test_r16.py');
  const modPath = F.scdetFixScriptPath().replace(/\\/g, '/');
  fs.writeFileSync(script, `
import os, sys, json, tempfile, shutil
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(${JSON.stringify(modPath)}))
import rife_scdet_fix as S

def save_arr(p, a):
    Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), mode='RGB').save(p)

def make_zoom_frame(scale, w=160, h=90):
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    cx, cy = w / 2.0, h / 2.0
    r = np.sqrt(((xs - cx) / scale) ** 2 + ((ys - cy) / scale) ** 2)
    arr = np.zeros((h, w, 3), dtype=np.float32)
    arr[:, :, 0] = 60 + 120 * ((np.sin(r * 0.25) + 1) * 0.5)
    arr[:, :, 1] = 80 + 100 * ((np.cos(r * 0.18) + 1) * 0.5)
    arr[:, :, 2] = 100 + 80 * ((np.sin(r * 0.12) + 1) * 0.5)
    return arr

a = np.full((90, 160, 3), [35, 45, 60], dtype=np.float32)
b = np.full((90, 160, 3), [175, 165, 155], dtype=np.float32)

# 1) Step 2 直接验证 alpha=0.834（16.6% 轻度跨切线性混合鬼影，d_min/cut_mse=0.0276 < 0.12）
d1 = tempfile.mkdtemp()
in1, out1 = os.path.join(d1, 'in'), os.path.join(d1, 'out')
os.makedirs(in1); os.makedirs(out1)
ghost_834 = 0.166 * a + 0.834 * b
for i in range(16):
    save_arr(os.path.join(in1, f'{i+1:08d}.png'), a if i < 8 else b)
for k in range(20):
    # 把 alpha=0.834 鬼影放到切点邻帧 k=8（绕开 Step 1 的 k=9,10，专测 Step 2 兜底！）
    if k == 8:
        arr = ghost_834
    else:
        arr = a if k < 10 else b
    save_arr(os.path.join(out1, f'{k+1:08d}.png'), arr)
r1 = S.fix_rife_cuts(in1, out1)
assert any(x['k'] == 8 and x['kind'] == 'linear_ghost' for x in r1['ghost_replaced']), r1
out8 = np.asarray(Image.open(os.path.join(out1, '00000009.png')).convert('RGB'), dtype=np.float32)
assert float(np.mean((out8 - b) ** 2)) < 1.0, 'alpha=0.834 frame must be snapped to clean b'

# 2) 双帧连续烘焙溶镜（复现 EP30 #6 raw 121+122：alpha=0.216 后接 alpha=0.678）
d2 = tempfile.mkdtemp()
in2, out2 = os.path.join(d2, 'in'), os.path.join(d2, 'out')
os.makedirs(in2); os.makedirs(out2)
g1 = 0.784 * a + 0.216 * b
g2 = 0.322 * a + 0.678 * b
for i in range(16):
    if i < 7: arr = a
    elif i == 7: arr = g1
    elif i == 8: arr = g2
    else: arr = b
    save_arr(os.path.join(in2, f'{i+1:08d}.png'), arr)
for k in range(20):
    if k < 9: arr = a
    elif k == 9: arr = g1
    elif k == 10: arr = g2
    else: arr = b
    save_arr(os.path.join(out2, f'{k+1:08d}.png'), arr)
r2 = S.fix_rife_cuts(in2, out2)
assert r2['ghost_in_cleaned'] == 2, r2
for k in range(1, 21):
    px = np.asarray(Image.open(os.path.join(out2, f'{k:08d}.png')).convert('RGB'), dtype=np.float32)
    assert min(float(np.mean((px - a) ** 2)), float(np.mean((px - b) ** 2))) < 1.0, f'out {k} still blended'

# 3) 对称双帧溶镜（alpha=0.25 + 0.75，单帧 pass 两边均不过 200 时也能抓住）
d2b = tempfile.mkdtemp()
in2b, out2b = os.path.join(d2b, 'in'), os.path.join(d2b, 'out')
os.makedirs(in2b); os.makedirs(out2b)
c1 = np.full((90, 160, 3), [70, 80, 90], dtype=np.float32)
c2 = np.full((90, 160, 3), [120, 130, 140], dtype=np.float32)
gs1 = 0.75 * c1 + 0.25 * c2
gs2 = 0.25 * c1 + 0.75 * c2
for i in range(16):
    if i < 7: arr = c1
    elif i == 7: arr = gs1
    elif i == 8: arr = gs2
    else: arr = c2
    save_arr(os.path.join(in2b, f'{i+1:08d}.png'), arr)
for k in range(20):
    arr = c1 if k < 9 else (gs1 if k == 9 else (gs2 if k == 10 else c2))
    save_arr(os.path.join(out2b, f'{k+1:08d}.png'), arr)
r2b = S.fix_rife_cuts(in2b, out2b)
assert r2b['ghost_in_cleaned'] == 2, r2b

# 4) 同场景轴线硬切（MSE ~ 650, hd >= 0.08, local_med ~ 4）必须检出
d3 = tempfile.mkdtemp()
in3, out3 = os.path.join(d3, 'in'), os.path.join(d3, 'out')
os.makedirs(in3); os.makedirs(out3)
base_room = np.full((90, 160, 3), [90, 95, 100], dtype=np.float32)
axis_room = base_room.copy()
axis_room[:, :48, :] = [138, 143, 148]
axis_room[:, 112:, :] = [42, 47, 52]
for i in range(16):
    save_arr(os.path.join(in3, f'{i+1:08d}.png'), base_room if i < 8 else axis_room)
for k in range(20):
    save_arr(os.path.join(out3, f'{k+1:08d}.png'), base_room if k < 10 else axis_room)
r3 = S.fix_rife_cuts(in3, out3)
assert r3['cuts_protected'] == 1, r3

# 5) 连续推拉镜/高速缩放零误杀
d4 = tempfile.mkdtemp()
in4, out4 = os.path.join(d4, 'in'), os.path.join(d4, 'out')
os.makedirs(in4); os.makedirs(out4)
for i in range(16):
    save_arr(os.path.join(in4, f'{i+1:08d}.png'), make_zoom_frame(1.0 + i * 0.08))
for k in range(20):
    save_arr(os.path.join(out4, f'{k+1:08d}.png'), make_zoom_frame(1.0 + k * 0.08 * 16.0 / 20.0))
r4 = S.fix_rife_cuts(in4, out4)
assert r4['cuts_protected'] == 0 and r4['ghost_in_cleaned'] == 0 and r4['total_replaced'] == 0, r4

for d in (d1, d2, d2b, d3, d4):
    shutil.rmtree(d, ignore_errors=True)
print(json.dumps({'ok': True, 'r1_ghost': len(r1['ghost_replaced']), 'r2_cleaned': r2['ghost_in_cleaned'], 'r2b_cleaned': r2b['ghost_in_cleaned'], 'r3_cuts': r3['cuts_protected'], 'r4_fp': r4['total_replaced']}))
`, 'utf8');
  const { execFile } = await import('node:child_process');
  const { stdout } = await new Promise((resolve, reject) => {
    execFile('python', ['-X', 'utf8', script], { windowsHide: true }, (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve({ stdout: out })));
  });
  const j = JSON.parse(String(stdout).trim());
  assert.equal(j.ok, true);
  assert.ok(j.r1_ghost >= 1);
  assert.equal(j.r2_cleaned, 2);
  assert.equal(j.r2b_cleaned, 2);
  assert.equal(j.r3_cuts, 1);
  assert.equal(j.r4_fp, 0);
});
