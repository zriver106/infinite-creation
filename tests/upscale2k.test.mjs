// ic31 升级2K：纯逻辑单测（不起服务、不调火山、不跑 ffmpeg）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-up2k-'));
process.env.IC_DATA_DIR = tmp;
const m = await import('../lib/core/upscale2k.js');

test('2K 判定按短边：1440 起为 2K，2160 起为 4K，竖屏同理', () => {
  assert.equal(m.resolutionTier(854, 480), '');
  assert.equal(m.resolutionTier(1920, 1080), '');
  assert.equal(m.resolutionTier(2594, 1440), '2K');
  assert.equal(m.resolutionTier(1440, 2560), '2K');
  assert.equal(m.resolutionTier(3840, 2160), '4K');
  assert.equal(m.resolutionTier(0, 0), '');
});

test('设置：保存 Key 后公开设置只给 configured，不含 Key；本地缺模型时拒绝切换', () => {
  const KEY = 'unit-test-key-abcdef123';
  const pub = m.saveUpscaleSettings({ provider: 'volc', volc: { apiKey: KEY } });
  assert.equal(pub.volc.configured, true);
  assert.ok(!JSON.stringify(pub).includes(KEY));
  assert.ok(!JSON.stringify(m.publicUpscaleSettings()).includes(KEY));
  assert.equal(m.readUpscaleSettings().volc.apiKey, KEY);
  const prevModelEnv = process.env.IC_LOCAL_UPSCALE_MODEL;
  process.env.IC_LOCAL_UPSCALE_MODEL = path.join(tmp, 'does-not-exist.pth');
  try {
    assert.throws(() => m.saveUpscaleSettings({ provider: 'local' }), /暂未就绪|缺少/);
  } finally {
    if (prevModelEnv === undefined) delete process.env.IC_LOCAL_UPSCALE_MODEL;
    else process.env.IC_LOCAL_UPSCALE_MODEL = prevModelEnv;
  }
  // 留空不覆盖
  m.saveUpscaleSettings({ volc: { apiKey: '' } });
  assert.equal(m.readUpscaleSettings().volc.apiKey, KEY);
  // 打码：key、Bearer、签名 URL
  const red = m.redactSecrets('Authorization: Bearer ' + KEY + ' url https://x.volcvideo.com/a.mp4?auth_key=SECRET ' + KEY);
  assert.ok(!red.includes(KEY) && !red.includes('SECRET'));
  m.saveUpscaleSettings({ volc: { clearKey: true } });
  assert.equal(m.publicUpscaleSettings().volc.configured, false);
});

test('新旧片关系：rootOf / selectedOf 回退规则', () => {
  const v = { files: { 'a_2k.mp4': { upscaled_from: 'a.mp4' } }, selected: {} };
  assert.equal(m.rootOf(v, 'a_2k.mp4'), 'a.mp4');
  assert.equal(m.rootOf(v, 'a.mp4'), 'a.mp4');
  assert.equal(m.selectedOf(v, 'a.mp4', new Set(['a.mp4', 'a_2k.mp4'])), 'a.mp4');
  v.selected['a.mp4'] = 'a_2k.mp4';
  assert.equal(m.selectedOf(v, 'a.mp4', new Set(['a.mp4', 'a_2k.mp4'])), 'a_2k.mp4');
  // 选用的 2K 被删 → 回退原片
  assert.equal(m.selectedOf(v, 'a.mp4', new Set(['a.mp4'])), 'a.mp4');
  assert.equal(m.chapterTitleFromExportName('项目_第12章_abcd1234_2k.mp4'), '第12章');
  assert.equal(m.chapterTitleFromExportName('项目_试验.mp4'), '');
});

// 2026-11-26（主会话 seq2025）：火山轮询状态原文落盘——不带结果下载链接、不带密钥，状态和进度取得到
test('remoteSnapshot：记状态、进度、去掉 result 的原文', () => {
  const s = m.remoteSnapshot({ status: 'running', progress: 42, task_id: 'amk-1', result: { video_url: 'https://x/y.mp4?sig=abc' } });
  assert.equal(s.status, 'running');
  assert.equal(s.progress, 42);
  assert.ok(!s.raw.includes('video_url') && !s.raw.includes('sig=abc'));
  assert.ok(s.raw.includes('amk-1'));
  const q = m.remoteSnapshot({ status: 'queued' });
  assert.equal(q.progress, null);
  assert.equal(m.remoteSnapshot(null).status, '');
  assert.ok(m.remoteSnapshot({ status: 'running', note: 'x'.repeat(1000) }).raw.length <= 300);
});

test('1080p 与 2K 目标分辨率配置、阈值校验与输出文件名后缀（iter-1223-upscale-1080p）', () => {
  // 1) 公开设置默认 2k 且含 resolutions 列表
  const pub0 = m.publicUpscaleSettings();
  assert.equal(pub0.volc.resolution, '2k');
  assert.deepEqual(pub0.resolutions, m.UPSCALE_RESOLUTIONS);
  assert.deepEqual(pub0.resolutions.map((r) => r.id), ['1080p', '2k']);

  // 2) saveUpscaleSettings 支持 1080p / 2k，拒绝非法值
  const pub1080 = m.saveUpscaleSettings({ volc: { resolution: '1080p' } });
  assert.equal(pub1080.volc.resolution, '1080p');
  assert.equal(m.readUpscaleSettings().volc.resolution, '1080p');
  const pub2k = m.saveUpscaleSettings({ volc: { resolution: '2K' } });
  assert.equal(pub2k.volc.resolution, '2k');
  assert.throws(() => m.saveUpscaleSettings({ volc: { resolution: '4k' } }), /不支持的目标分辨率/);
  assert.throws(() => m.saveUpscaleSettings({ volc: { resolution: '720p' } }), /不支持的目标分辨率/);
  assert.throws(() => m.saveUpscaleSettings({ volc: { resolution: '' } }), /不支持的目标分辨率/);

  // 3) meetsUpscaleTarget 按目标档位判定（不破坏 resolutionTier(1920, 1080) === ''）
  assert.equal(m.resolutionTier(1920, 1080), '');
  assert.equal(m.meetsUpscaleTarget(1280, 720, '1080p'), false);
  assert.equal(m.meetsUpscaleTarget(854, 480, '1080p'), false);
  assert.equal(m.meetsUpscaleTarget(1920, 1080, '1080p'), true);
  assert.equal(m.meetsUpscaleTarget(1080, 1920, '1080p'), true);
  assert.equal(m.meetsUpscaleTarget(2560, 1440, '1080p'), true);
  assert.equal(m.meetsUpscaleTarget(1920, 1080, '2k'), false);
  assert.equal(m.meetsUpscaleTarget(2560, 1440, '2k'), true);
  assert.equal(m.meetsUpscaleTarget(3840, 2160, '2k'), true);
  assert.equal(m.meetsUpscaleTarget(0, 0, '1080p'), false);

  // 4) 输出文件名后缀与重名递推
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-up-name-'));
  try {
    assert.equal(m.targetNameFor(outDir, 'ep1_demo.mp4', '1080p'), 'ep1_demo_1080p.mp4');
    assert.equal(m.targetNameFor(outDir, 'ep1_demo.mp4', '2k'), 'ep1_demo_2k.mp4');
    assert.equal(m.targetNameFor(outDir, 'ep1_demo.mp4'), 'ep1_demo_2k.mp4');
    fs.writeFileSync(path.join(outDir, 'ep1_demo_1080p.mp4'), 'x');
    assert.equal(m.targetNameFor(outDir, 'ep1_demo.mp4', '1080p'), 'ep1_demo_1080p_2.mp4');
    fs.writeFileSync(path.join(outDir, 'ep1_demo_2k.mp4'), 'x');
    assert.equal(m.targetNameFor(outDir, 'ep1_demo.mp4', '2k'), 'ep1_demo_2k_2.mp4');
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});
