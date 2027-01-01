import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { carryLeadInVoice } from '../lib/core/lead-in.js';
import { mergeVideos, TRUE_PEAK_LIMITER_FILTER } from '../lib/core/ffmpeg.js';

function hasFfmpeg() {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

describe('Rule 23A — carryLeadInVoice 禁止向插入镜回叠 lead-in 人声', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-rule23-'));
  const touch = (n) => { const p = path.join(dir, n); fs.writeFileSync(p, 'x'); return p; };
  const raw = { a: touch('a.mp4'), ui: touch('ui.mp4'), fl: touch('fl.mp4'), b: touch('b.mp4') };
  const makeDeps = (leadMap, mixCalls) => ({
    resolve: (rel) => raw[rel],
    leadFramesOf: (s) => leadMap[s.idx] || 0,
    probe: async () => ({ duration: 2.0, hasAudio: true }),
    measure: async (_abs, start) => (start === 0 ? -12 : -55),
    mix: async (prev) => { mixCalls.push(prev); return prev + '#jcut'; },
  });

  test('EP31 场景：前镜为 ui_insert / visual 插入 / first_last 时，不回叠 lead-in 音轨且保留前镜原样', async () => {
    for (const prevShot of [
      { idx: 3, mode: 'ui_insert', video_path: 'ui' },
      { idx: 3, mode: '', visual: '插入：委托单特写', video_path: 'ui' },
      { idx: 3, mode: 'first_last', video_path: 'fl' },
    ]) {
      const mixCalls = [];
      const shots = [
        { idx: 2, mode: 'normal', video_path: 'a' },
        prevShot,
        { idx: 4, mode: 'normal', video_path: 'b' },
      ];
      const inputs = [raw.a, prevShot.mode === 'first_last' ? raw.fl : raw.ui, raw.b];
      const res = await carryLeadInVoice(shots, inputs, makeDeps({ 4: 22 }, mixCalls));
      assert.equal(res.moved.length, 0);
      assert.equal(mixCalls.length, 0);
      assert.deepEqual(res.inputs, inputs);
    }
  });

  test('对照：普通前镜（非插入镜）仍照常挪入安静尾段', async () => {
    const mixCalls = [];
    const shots = [
      { idx: 2, mode: 'normal', video_path: 'a' },
      { idx: 3, mode: 'normal', video_path: 'b' },
    ];
    const res = await carryLeadInVoice(shots, [raw.a, raw.b], makeDeps({ 3: 22 }, mixCalls));
    assert.equal(res.moved.length, 1);
    assert.equal(res.moved[0].idx, 3);
    assert.equal(mixCalls.length, 1);
    assert.equal(res.inputs[0], raw.a + '#jcut');
  });
});

describe('Rule 23B — mergeVideos 混音末级真峰值保护（-1.0 dB alimiter）', () => {
  test('导出的滤镜参数严格含 limit=0.891 与 level=false（严禁自动增益）', () => {
    assert.equal(TRUE_PEAK_LIMITER_FILTER, 'alimiter=limit=0.891:attack=3:release=50:level=false');
    const src = fs.readFileSync(new URL('../lib/core/ffmpeg.js', import.meta.url), 'utf8');
    assert.match(src, /TRUE_PEAK_LIMITER_FILTER/);
  });

  test('真机 ffmpeg：amix 满幅叠加被压制至 <= -0.5 dBFS，静音/极低底噪不被抬升', { skip: hasFfmpeg() ? false : '本机没有 ffmpeg' }, async () => {
    const { spawnSync } = await import('node:child_process');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-rule23-ff-'));
    const loud = path.join(tmp, 'loud.mp4');
    const bgm = path.join(tmp, 'bgm.wav');
    const quiet = path.join(tmp, 'quiet.mp4');
    const outLoud = path.join(tmp, 'out_loud.mp4');
    const outQuiet = path.join(tmp, 'out_quiet.mp4');
    const ff = (a) => {
      const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    };
    const maxDb = (p) => {
      const r = spawnSync('ffmpeg', ['-hide_banner', '-i', p, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
      const m = /max_volume:\s*(-?[\d.]+|-inf)\s*dB/.exec(r.stderr);
      return m ? (m[1] === '-inf' ? -200 : Number(m[1])) : -200;
    };
    // 0 dBFS 正弦 + 满幅同相 BGM，若无 alimiter 则 amix normalize=0 后达 +6 dBFS 并削波到 0.0 dBFS
    ff(['-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-af', 'volume=0.95', '-t', '1', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', loud]);
    ff(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-af', 'volume=0.95', '-t', '1', '-c:a', 'pcm_s16le', bgm]);
    await mergeVideos([loud], outLoud, { music: { path: bgm, volume: 0.9 }, canvas: 'source' });
    const loudMax = maxDb(outLoud);
    assert.ok(loudMax <= -0.5, '预期峰值压制到 <= -0.5 dBFS，实测 ' + loudMax + ' dBFS');

    // -45 dBFS 轻音输入：level=false 严禁抬升
    ff(['-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-af', 'volume=-45dB', '-t', '1', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', quiet]);
    await mergeVideos([quiet], outQuiet, { canvas: 'source' });
    const quietMax = maxDb(outQuiet);
    assert.ok(quietMax <= -43, '预期轻音不被自动增益抬升，实测 ' + quietMax + ' dBFS');
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
