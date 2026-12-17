// 画面用甲候选、声音用乙候选（总导 12-17 第1集第23镜）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-voice-'));
const core = await import('../lib/core/index.js');
const TV = await import('../lib/core/take-voice.js');
const { FFMPEG } = await import('../lib/core/ffmpeg.js').then((m) => ({ FFMPEG: m.FFMPEG || 'ffmpeg' }));
const ff = (...a) => execFileSync(FFMPEG, ['-v', 'error', ...a], { encoding: 'buffer' });

function setup(dialogue = '甲（心声）：系统，打开面板！') {
  const p = core.Projects.create({ name: 'v' + Math.random() }); const dir = path.join(core.projectDir(p.id), 'shots'); fs.mkdirSync(dir, { recursive: true });
  // 甲：红画面 3 秒、没声；乙：蓝画面 3.75 秒，1–3 秒有音
  ff('-y', '-f', 'lavfi', '-i', 'color=red:s=64x64:r=24:d=3', '-f', 'lavfi', '-i', 'anullsrc=r=32000:cl=stereo', '-t', '3', '-c:v', 'libx264', '-c:a', 'aac', path.join(dir, 'a.mp4'));
  ff('-y', '-f', 'lavfi', '-i', 'color=blue:s=64x64:r=24:d=3.75', '-f', 'lavfi', '-i', "aevalsrc='if(between(t,1,3),0.4*sin(2*PI*440*t),0)':s=32000:d=3.75", '-c:v', 'libx264', '-c:a', 'aac', '-shortest', path.join(dir, 'b.mp4'));
  const s = core.Shots.create(p.id, { chapter: '第1章', idx: 1, dialogue, status: 'done', video_path: 'shots/b.mp4' });
  const a = core.ShotVideos.create(p.id, s.id, { idx: 0, video_path: 'shots/a.mp4', seed: 7 }); const b = core.ShotVideos.create(p.id, s.id, { idx: 1, video_path: 'shots/b.mp4' });
  core.ShotVideos.setSelected(s.id, b.id);
  return { p, s, a, b };
}
const rms = (abs, from, to) => { const x = ff('-ss', String(from), '-to', String(to), '-i', abs, '-ac', '1', '-f', 'f32le', '-'); const f = new Float32Array(x.buffer.slice(x.byteOffset, x.byteOffset + x.length - (x.length % 4))); return Math.sqrt(f.reduce((n, v) => n + v * v, 0) / f.length); };

test('画面逐字节照甲，乙的那句从片头叠上去；原来两条不动，默认不选用', async () => {
  const { p, s, a, b } = setup();
  const r = await TV.makeVoiceTake(p.id, s.id, a.id, { from_video_id: b.id });
  const abs = path.join(core.projectDir(p.id), r.video.video_path); const pic = path.join(core.projectDir(p.id), 'shots/a.mp4');
  const md5 = (f) => ff('-i', f, '-map', '0:v', '-f', 'md5', '-').toString();
  assert.equal(md5(abs), md5(pic));
  assert.ok(Math.abs(r.voice.start - 0.92) < 0.1 && Math.abs(r.voice.end - 3.08) < 0.1, JSON.stringify(r.voice));
  assert.ok(rms(abs, 0.2, 2) > 0.2, '有声'); assert.ok(rms(abs, 2.4, 2.9) < 0.01, '后面安静');
  assert.equal(r.video.selected, false); assert.equal(core.ShotVideos.listByShot(s.id).length, 3); assert.equal(core.ShotVideos.selectedForShot(s.id).id, b.id);
});

test('放不下、落在要剪的片头里、要动嘴的台词、不是本镜候选：都报错，不出片', async () => {
  const { p, s, a, b } = setup(); const go = (o) => TV.makeVoiceTake(p.id, s.id, a.id, { from_video_id: b.id, ...o });
  await assert.rejects(go({ start: 0, end: 3.5 }), /放不下/); await assert.rejects(go({ from_video_id: a.id }), /另一条候选/);
  core.ShotVideos.setTrimHead(a.id, 12); await assert.rejects(go({ at: 0.1 }), /片头/);
  const r = await go({}); assert.equal(r.video.trim_head_frames, 12); assert.ok(r.voice.at > 0.5);
  const t = setup('甲：你好'); await assert.rejects(TV.makeVoiceTake(t.p.id, t.s.id, t.a.id, { from_video_id: t.b.id }), /要动嘴/);
  assert.equal(TV.voiceSwapBlocker({ dialogue: '系统：叮！\n甲（心声）：好' }), '');
  assert.match(TV.voiceSwapBlocker({ dialogue: '甲（心声）：好\n甲（笑）：走' }), /要动嘴/);
});
