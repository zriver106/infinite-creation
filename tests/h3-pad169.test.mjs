// 底图垫横版 16:9（站位 12-05：竖版底图让 H3 人物板连出竖版）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { padTo169, promptRequest } from '../lib/core/h3-thread.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-pad-'));
const mk = (n, s) => { const f = path.join(tmp, n); execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=' + s, '-frames:v', '1', f]); return f; };
const dim = (f) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', f], { encoding: 'utf8' }).trim();

test('竖版底图左右补白到 16:9，横版不动', () => {
  const tall = mk('tall.png', '768x1312');
  const out = padTo169(tall, path.join(tmp, 'o'));
  assert.notEqual(out, tall); assert.equal(dim(out), '2332x1312');
  const wide = mk('wide.png', '1344x768');
  assert.equal(padTo169(wide, path.join(tmp, 'o')), wide);
  const pano = mk('pano.png', '2000x600');
  assert.equal(dim(padTo169(pano, path.join(tmp, 'o'))), '2000x1126');
});

test('人物板派单要求面部特写表情放松、不眯眼', () => {
  assert.match(promptRequest('二十七岁男', { kind: 'character' }), /表情放松.*不眯眼/);
});
