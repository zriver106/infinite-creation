// 屏幕插入镜（lib/core/ui-insert.js，总导 12-04）：母版图做全屏推近片、声音底子取相邻无台词镜、校验、后期不静音不剪。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as UI from '../lib/core/ui-insert.js';
import { VIDEO_MODES } from '../lib/shared/index.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-uiins-'));
const assets = [{ id: 'm', name: '手机短信·UI 母版', image_path: 'assets/props/sms.png' }, { id: 'ph', name: '江澈的手机', image_path: 'assets/props/ph.png' }];

test('mode 值域含 ui_insert；校验：只绑 1 张母版、1–2.5 秒、不写台词', () => {
  assert.ok(VIDEO_MODES.includes('ui_insert'));
  assert.deepEqual(UI.uiInsertProblems({ mode: 'ui_insert', prop_ids: ['m', 'ph'], duration: 1.5 }, assets), []);
  const bad = UI.uiInsertProblems({ mode: 'ui_insert', prop_ids: ['ph'], duration: 4, dialogue: '江澈：哇' }, assets);
  assert.equal(bad.length, 3);
  assert.deepEqual(UI.uiInsertProblems({ mode: 'reference', prop_ids: ['ph'] }, assets), []);
  assert.equal(UI.uiMasterOfShot({ prop_ids: ['ph', 'm'] }, assets).id, 'm');
});

test('声音底子：上一镜没台词取它结尾；上一镜有台词取下一镜开头；两边都有台词用静音', () => {
  const shots = [{ idx: 1, video_path: 'a.mp4', dialogue: '' }, { idx: 2, mode: 'ui_insert' }, { idx: 3, video_path: 'c.mp4', dialogue: '甲：嗯' }];
  assert.deepEqual(UI.pickBedSource(shots[1], shots), { shot: shots[0], from: 'tail' });
  const s2 = [{ idx: 1, video_path: 'a.mp4', dialogue: '甲：嗯' }, { idx: 2, mode: 'ui_insert' }, { idx: 3, video_path: 'c.mp4', dialogue: '' }];
  assert.deepEqual(UI.pickBedSource(s2[1], s2), { shot: s2[2], from: 'head' });
  const s3 = [{ idx: 1, video_path: 'a.mp4', dialogue: '甲：嗯' }, { idx: 2, mode: 'ui_insert' }];
  assert.equal(UI.pickBedSource(s3[1], s3), null);
});

test('真跑 ffmpeg：母版铺满 16:9 全屏 + 相邻镜原声 → 1920x1080、24fps、时长对、有音轨；母版不是横版会报出来', async () => {
  const dir = path.join(tmp, 'p'); fs.mkdirSync(path.join(dir, 'assets', 'props'), { recursive: true }); fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=540x960', '-frames:v', '1', path.join(dir, 'assets', 'props', 'sms.png')]);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=320x180:d=3', '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', path.join(dir, 'shots', 'prev.mp4')]);
  const shot = { idx: 2, mode: 'ui_insert', duration: 1.6, prop_ids: ['m'] };
  const r = await UI.makeUiInsertClip({ projectDirAbs: dir, shot, assets, chapterShots: [{ idx: 1, video_path: 'shots/prev.mp4', dialogue: '' }, shot], resolvePath: (rel) => path.join(dir, rel), uid: () => 't' });
  assert.equal(r.bed, 'shot 1 tail'); assert.match(r.warn || '', /不是 16:9/);
  const out = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate', '-of', 'json', path.join(dir, r.rel)]).toString());
  const v = out.streams.find((s) => s.codec_type === 'video');
  assert.equal(v.width, 1920); assert.equal(v.height, 1080); assert.equal(v.r_frame_rate, '24/1');
  assert.ok(out.streams.some((s) => s.codec_type === 'audio'));
  assert.ok(Math.abs(Number(out.format.duration) - 1.6) < 0.1);
  await assert.rejects(() => UI.makeUiInsertClip({ projectDirAbs: dir, shot: { idx: 3, mode: 'ui_insert', prop_ids: ['ph'] }, assets: [assets[1]], chapterShots: [], resolvePath: (rel) => path.join(dir, rel) }), /没绑 UI 母版/);
});
