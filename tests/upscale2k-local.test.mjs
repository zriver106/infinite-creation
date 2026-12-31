// iter-1224-local-upscale：本地 GPU AI 超分（Real-ESRGAN / spandrel）单元测试 + CPU 小视频端到端验证（绝不触碰 CUDA / 8189）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-local-up-'));
process.env.IC_DATA_DIR = tmp;
process.env.IC_LOCAL_UPSCALE_DEVICE = 'cpu';

const { projectDir } = await import('../lib/core/config.js');
const m = await import('../lib/core/upscale2k.js');

after(() => {
  m.setLocalUpscaleHooksForTest(null);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('localUpscaleSettings：动态可用性检测、切换 provider=local 与参数校验', () => {
  // 缺模型时不可用
  const fakeMissing = path.join(tmp, 'missing-model.pth');
  process.env.IC_LOCAL_UPSCALE_MODEL = fakeMissing;
  try {
    const stBad = m.localUpscaleStatus();
    assert.equal(stBad.available, false);
    assert.ok(stBad.missing.some((x) => x.includes('模型')));
    const provBad = m.upscaleProviders();
    assert.equal(provBad.find((p) => p.id === 'local').available, false);
    assert.throws(() => m.saveUpscaleSettings({ provider: 'local' }), /暂未就绪/);
  } finally {
    delete process.env.IC_LOCAL_UPSCALE_MODEL;
  }

  // 造假桩文件模拟本地就绪环境（不依赖机器路径，CI 也能过）
  const stubPy = path.join(tmp, 'py.exe');
  const stubSc = path.join(tmp, 'local_upscale.py');
  const stubModel = path.join(tmp, 'model.pth');
  fs.writeFileSync(stubPy, 'stub');
  fs.writeFileSync(stubSc, 'stub');
  fs.writeFileSync(stubModel, 'stub');
  process.env.IC_LOCAL_UPSCALE_PYTHON = stubPy;
  process.env.IC_LOCAL_UPSCALE_SCRIPT = stubSc;
  process.env.IC_LOCAL_UPSCALE_MODEL = stubModel;
  try {
    assert.equal(m.localUpscaleAvailable(), true);
    const pub = m.saveUpscaleSettings({
      provider: 'local',
      local: { resolution: '1080p', enhanceStyle: 'clear', model: 'RealESRGAN_x2plus', tile: 512, batch: 4 },
    });
    assert.equal(pub.provider, 'local');
    assert.equal(pub.local.available, true);
    assert.equal(pub.local.resolution, '1080p');
    assert.equal(pub.local.enhanceStyle, 'clear');
    assert.equal(pub.local.model, 'RealESRGAN_x2plus');
    assert.equal(pub.local.tile, 512);
    assert.equal(pub.local.batch, 4);
    assert.equal(pub.providers.find((p) => p.id === 'local').available, true);
    assert.deepEqual(pub.localModels.map((x) => x.id), ['realesr-general-x4v3', 'RealESRGAN_x2plus']);

    // 参数边界校验
    assert.throws(() => m.saveUpscaleSettings({ local: { model: 'unknown-model' } }), /未知的本地超分模型/);
    assert.throws(() => m.saveUpscaleSettings({ local: { tile: 32 } }), /tile/);
    assert.throws(() => m.saveUpscaleSettings({ local: { batch: 32 } }), /batch/);
    assert.throws(() => m.saveUpscaleSettings({ local: { resolution: '4k' } }), /不支持的目标分辨率/);

    // tile=0（整帧）合法
    const pub0 = m.saveUpscaleSettings({ local: { tile: 0, model: 'realesr-general-x4v3', enhanceStyle: 'balanced', batch: 2 } });
    assert.equal(pub0.local.tile, 0);

    // 宽高比方向计算
    assert.deepEqual(m.targetDimensionsFor(1280, 720, '1080p'), { width: 1920, height: 1080 });
    assert.deepEqual(m.targetDimensionsFor(720, 1280, '1080p'), { width: 1080, height: 1920 });
    assert.deepEqual(m.targetDimensionsFor(1280, 720, '2k'), { width: 2560, height: 1440 });
  } finally {
    delete process.env.IC_LOCAL_UPSCALE_PYTHON;
    delete process.env.IC_LOCAL_UPSCALE_SCRIPT;
    delete process.env.IC_LOCAL_UPSCALE_MODEL;
  }
});

test('enqueueUpscale + runLocalTask：无需 Volc Key，经 GPU 闸门与 /free 钩子落盘 *_1080p.mp4 并写 .ic-versions.json', async () => {
  const stubPy = path.join(tmp, 'py2.exe');
  const stubSc = path.join(tmp, 'sc2.py');
  const stubModel = path.join(tmp, 'm2.pth');
  fs.writeFileSync(stubPy, 'stub');
  fs.writeFileSync(stubSc, 'stub');
  fs.writeFileSync(stubModel, 'stub');
  process.env.IC_LOCAL_UPSCALE_PYTHON = stubPy;
  process.env.IC_LOCAL_UPSCALE_SCRIPT = stubSc;
  process.env.IC_LOCAL_UPSCALE_MODEL = stubModel;

  const ex = path.join(projectDir('p-local'), 'exports');
  fs.mkdirSync(ex, { recursive: true });
  const srcAbs = path.join(ex, 'ep1_720p.mp4');
  fs.writeFileSync(srcAbs, 'fake-720p-bytes');
  const st = fs.statSync(srcAbs);
  (globalThis.__icUpscaleProbe ||= new Map()).set(srcAbs + '|' + st.size + '|' + st.mtimeMs, { width: 1280, height: 720, duration: 10.0 });

  const events = [];
  let capturedArgs = null;
  m.setLocalUpscaleHooksForTest({
    runGpu: async (fn, opts) => {
      events.push('gpu_enter:' + (opts && opts.jobId ? 'ok' : 'no'));
      try { return await fn(); } finally { events.push('gpu_exit'); }
    },
    freeVram: async () => { events.push('free_vram'); },
    runLocal: async (opts) => {
      events.push('run_local');
      capturedArgs = opts;
      if (opts.onProgress) {
        opts.onProgress({ progress: 0.5, done: 120, total: 240, fps: 48.0 });
        opts.onProgress({ progress: 1.0, done: 240, total: 240, fps: 50.0 });
      }
      fs.writeFileSync(opts.output, 'fake-1080p-bytes');
    },
    probe: async (abs) => {
      if (abs === srcAbs) return { width: 1280, height: 720, duration: 10.0 };
      return { width: 1920, height: 1080, duration: 10.0 };
    },
  });

  try {
    // 明确清空 Volc Key 并切到 local，确认不依赖 Volc Key
    m.saveUpscaleSettings({ provider: 'local', volc: { clearKey: true }, local: { resolution: '1080p', enhanceStyle: 'balanced', model: 'realesr-general-x4v3', tile: 640, batch: 2 } });
    const res = await m.enqueueUpscale('p-local', ['ep1_720p.mp4']);
    assert.equal(res.tasks.length, 1);
    assert.equal(res.tasks[0].provider, 'local');
    assert.equal(res.tasks[0].resolution, '1080p');

    // 等待异步任务完成
    const deadline = Date.now() + 10_000;
    let task;
    while (Date.now() < deadline) {
      task = m.listUpscaleTasks('p-local').find((x) => x.id === res.tasks[0].id);
      if (task && (task.status === 'done' || task.status === 'failed')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(task.status, 'done', task.error || '应成功完成');
    assert.equal(task.target, 'ep1_720p_1080p.mp4');
    assert.equal(task.remote_progress, 100);
    assert.deepEqual(task.result, { width: 1920, height: 1080, duration: 10.0 });
    assert.deepEqual(events, ['gpu_enter:ok', 'free_vram', 'run_local', 'gpu_exit']);
    assert.equal(capturedArgs.width, 1920);
    assert.equal(capturedArgs.height, 1080);
    assert.equal(capturedArgs.denoise, 0.35);
    assert.equal(capturedArgs.tile, 640);
    assert.equal(capturedArgs.batch, 2);

    // 核对落盘文件与 .ic-versions.json
    const outAbs = path.join(ex, 'ep1_720p_1080p.mp4');
    assert.ok(fs.existsSync(outAbs));
    const v = m.readVersions('p-local');
    assert.equal(v.files['ep1_720p_1080p.mp4'].upscaled_from, 'ep1_720p.mp4');
    assert.equal(v.files['ep1_720p_1080p.mp4'].provider, 'local');
    assert.equal(v.files['ep1_720p_1080p.mp4'].width, 1920);
    assert.equal(v.files['ep1_720p_1080p.mp4'].height, 1080);
    assert.equal(v.selected['ep1_720p.mp4'], 'ep1_720p_1080p.mp4');
  } finally {
    m.setLocalUpscaleHooksForTest(null);
    delete process.env.IC_LOCAL_UPSCALE_PYTHON;
    delete process.env.IC_LOCAL_UPSCALE_SCRIPT;
    delete process.env.IC_LOCAL_UPSCALE_MODEL;
  }
});

test('tools/local_upscale.py：CPU 真实 2 帧 64×36→192×108 含音轨真超分端到端校验（不碰 GPU）', (t) => {
  const st = m.localUpscaleStatus();
  if (!st.available) {
    t.skip('本机未就绪本地超分环境：' + st.missing.join(', '));
    return;
  }
  const work = fs.mkdtempSync(path.join(tmp, 'e2e-cpu-'));
  const inMp4 = path.join(work, 'in.mp4');
  const outMp4 = path.join(work, 'out.mp4');
  const env = { ...process.env, CUDA_VISIBLE_DEVICES: '' };

  // 生成 2 帧 64×36 带音频测试 mp4
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=24:duration=0.1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    inMp4,
  ], { env, windowsHide: true });

  // 1) --self-check
  const chk = JSON.parse(execFileSync(st.paths.python, [
    '-X', 'utf8', st.paths.script, '--self-check', '--model', st.paths.model,
    ...(st.paths.wdn && fs.existsSync(st.paths.wdn) ? ['--wdn', st.paths.wdn] : []),
  ], { env, windowsHide: true, encoding: 'utf8' }));
  assert.equal(chk.ok, true);

  // 2) CPU 真实超分（带 tile 与 wdn）
  execFileSync(st.paths.python, [
    '-X', 'utf8', st.paths.script,
    '--input', inMp4, '--output', outMp4,
    '--width', '192', '--height', '108',
    '--model', st.paths.model,
    ...(st.paths.wdn && fs.existsSync(st.paths.wdn) ? ['--wdn', st.paths.wdn] : []),
    '--denoise', '0.35', '--batch', '2', '--tile', '32', '--device', 'cpu',
  ], { env, windowsHide: true });

  const probed = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'stream=codec_type,width,height,r_frame_rate,nb_frames',
    '-show_entries', 'format=duration', '-of', 'json', outMp4,
  ], { env, windowsHide: true, encoding: 'utf8' }));
  const vStream = (probed.streams || []).find((s) => s.codec_type === 'video');
  const aStream = (probed.streams || []).find((s) => s.codec_type === 'audio');
  assert.ok(vStream, '应包含视频流');
  assert.ok(aStream, '应无损保留音频流');
  assert.equal(Number(vStream.width), 192);
  assert.equal(Number(vStream.height), 108);
  assert.equal(vStream.r_frame_rate, '24/1');
  assert.equal(Number(vStream.nb_frames), 2);
});

test('Rule 17A (upscaleFileLocal1080p): 复用同源有效 _1080p.mp4、共享互斥锁防撞显存、runExclusiveVideo 内不死锁', async () => {
  const ex = path.join(tmp, 'data', 'projects', 'p-del17', 'exports');
  fs.mkdirSync(ex, { recursive: true });
  const srcAbs = path.join(ex, 'ep32_720p.mp4');
  const sibAbs = path.join(ex, 'ep32_720p_1080p.mp4');
  fs.writeFileSync(srcAbs, 'src');
  fs.writeFileSync(sibAbs, 'already-1080p');

  let localCalls = 0;
  let active = 0;
  let maxActive = 0;
  m.setLocalUpscaleHooksForTest({
    probe: async (f) => (f === sibAbs ? { width: 1920, height: 1080, duration: 10 } : { width: 1280, height: 720, duration: 10 }),
    freeVram: async () => {},
    runLocal: async ({ output }) => {
      localCalls++;
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 30));
      active--;
      fs.writeFileSync(output, 'new-1080p');
    },
  });
  try {
    // 1) 同源 _1080p.mp4 已有效 → 直接复用，0 次本地超分
    const rReuse = await m.upscaleFileLocal1080p('p-del17', srcAbs);
    assert.equal(rReuse.reused, true);
    assert.equal(rReuse.outputAbs, sibAbs);
    assert.equal(localCalls, 0);

    // 2) 无现成 _1080p.mp4 且在 runExclusiveVideo 内调用 → 不死锁且互斥串行
    const fakeEnv = path.join(tmp, 'fake-del17');
    fs.mkdirSync(fakeEnv, { recursive: true });
    const py = path.join(fakeEnv, 'python.exe');
    const sc = path.join(fakeEnv, 'local_upscale.py');
    const md = path.join(fakeEnv, 'realesr-general-x4v3.pth');
    fs.writeFileSync(py, ''); fs.writeFileSync(sc, ''); fs.writeFileSync(md, '');
    process.env.IC_LOCAL_UPSCALE_PYTHON = py;
    process.env.IC_LOCAL_UPSCALE_SCRIPT = sc;
    process.env.IC_LOCAL_UPSCALE_MODEL = md;

    const aSrc = path.join(ex, 'ep33_720p.mp4');
    const bSrc = path.join(ex, 'ep34_720p.mp4');
    fs.writeFileSync(aSrc, 'a'); fs.writeFileSync(bSrc, 'b');
    m.setLocalUpscaleHooksForTest({
      probe: async (f) => (f.includes('_1080p') ? { width: 1920, height: 1080, duration: 10 } : { width: 1280, height: 720, duration: 10 }),
      freeVram: async () => {},
      runLocal: async ({ output }) => {
        localCalls++;
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 30));
        active--;
        fs.writeFileSync(output, 'new-1080p');
      },
    });
    const { runExclusiveVideo } = await import('../lib/core/render-gate.js');
    const [ra, rb] = await runExclusiveVideo(() => Promise.all([
      m.upscaleFileLocal1080p('p-del17', aSrc),
      m.upscaleFileLocal1080p('p-del17', bSrc),
    ]));
    assert.equal(ra.reused, false);
    assert.equal(rb.reused, false);
    assert.equal(localCalls, 2);
    assert.equal(maxActive, 1, '两个本地超分必须共享互斥锁串行，绝不撞显存');
  } finally {
    m.setLocalUpscaleHooksForTest(null);
    delete process.env.IC_LOCAL_UPSCALE_PYTHON;
    delete process.env.IC_LOCAL_UPSCALE_SCRIPT;
    delete process.env.IC_LOCAL_UPSCALE_MODEL;
  }
});
