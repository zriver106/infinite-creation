// 底图垫横版 16:9（站位 12-05：竖版底图让 H3 人物板连出竖版）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-pad-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_MEDIA_DIR = path.join(tmp, 'data', 'projects');
process.env.IC_DB_SQLITE_PATH = path.join(tmp, 'data', 'ic.db');
process.env.IC_CONFIG = path.join(tmp, 'config.json');
fs.writeFileSync(process.env.IC_CONFIG, '{}');
const { padTo169, blankCanvas, promptRequest } = await import('../lib/core/h3-thread.js');
const mk = (n, s) => { const f = path.join(tmp, n); execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=' + s, '-frames:v', '1', f]); return f; };
const dim = (f) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', f], { encoding: 'utf8' }).trim();

test('竖版底图左右补白到 16:9，横版不动', () => {
  const tall = mk('tall.png', '768x1312');
  const out = padTo169(tall, path.join(tmp, 'o'));
  assert.notEqual(out, tall); assert.equal(dim(out), '2336x1314');
  const wide = mk('wide.png', '1536x864');
  assert.equal(padTo169(wide, path.join(tmp, 'o')), wide);
  const pano = mk('pano.png', '2000x600');
  assert.equal(dim(padTo169(pano, path.join(tmp, 'o'))), '2016x1134');
});

test('旧的 1344×768 底图也修正为精确 16:9，空白画布保持同一比例', () => {
  const legacy = mk('legacy.png', '1344x768');
  const padded = padTo169(legacy, path.join(tmp, 'o'));
  assert.notEqual(padded, legacy);
  assert.equal(dim(padded), '1376x774');
  assert.equal(dim(legacy), '1344x768', '不改原底图');
  assert.equal(dim(blankCanvas(path.join(tmp, 'blank'))), '1536x864');
});

test('人物板派单要求面部特写表情放松、不眯眼', () => {
  assert.match(promptRequest('二十七岁男', { kind: 'character' }), /表情放松.*不眯眼/);
});
