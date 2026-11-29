// Deterministic layout repair. All content comes from four explicitly reviewed
// rectangles in one candidate; no model call, inferred crop, or asset adoption.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const names = ['portrait', 'front', 'side', 'back'];
const fail = (message) => { throw new Error(message); };
export const imageFingerprint = (file) => {
  const bytes = fs.readFileSync(file);
  return { size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
};
const contained = (dir, file) => {
  const rel = path.relative(fs.realpathSync(dir), fs.realpathSync(file));
  return rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
};
const probe = (file) => {
  const p = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file], { encoding: 'utf8', timeout: 30000 }));
  return p.streams?.[0] || {};
};

export function personLayoutPlan(width, height, panels) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 90 || height < 60 || width > 8192 || height > 8192) fail('不支持的画布尺寸');
  const rects = names.map((name) => {
    const r = panels?.[name];
    if (!r || !['x', 'y', 'width', 'height'].every((k) => Number.isInteger(r[k])) || r.x < 0 || r.y < 0 || r.width < 2 || r.height < 2 || r.x + r.width > width || r.y + r.height > height) fail('需明确四个有效源区域：' + name);
    return { name, x: r.x, y: r.y, width: r.width, height: r.height };
  });
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i], b = rects[j];
    if (Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x) && Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y)) fail('源区域重叠，会复制人物内容');
  }
  // One vertical range and scale preserve relative heights and ground lines.
  const bodies = rects.slice(1);
  if (!bodies.every((r) => r.y === bodies[0].y && r.height === bodies[0].height)) fail('三个全身源区域须共用纵向范围');
  const split = Math.floor(width / 3), cellWidth = Math.floor((width - split) / 3);
  const margin = Math.max(2, Math.round(Math.min(width, height) * 0.015));
  const bodyScale = Math.min(1, (height - 2 * margin) / bodies[0].height, ...bodies.map((r) => (cellWidth - 2 * margin) / r.width));
  const targets = rects.map((r, i) => {
    const scale = i ? bodyScale : Math.min(1, (split - 2 * margin) / r.width, (height - 2 * margin) / r.height);
    const w = Math.max(1, Math.floor(r.width * scale)), h = Math.max(1, Math.floor(r.height * scale));
    const cellLeft = i ? split + (i - 1) * cellWidth : 0;
    const cell = i ? cellWidth : split;
    return { ...r, target: { x: cellLeft + Math.floor((cell - w) / 2), y: Math.floor((height - h) / 2), width: w, height: h }, scale };
  });
  return { width, height, split, margin, panels: targets };
}

export function relayoutPersonBoard({ sourceFile, roundsDirectory, expected, panels, outputFile, background = 'white' }) {
  if (!['white', 'lightgray'].includes(background)) fail('背景只支持白或浅灰');
  if (!contained(roundsDirectory, sourceFile)) fail('源图不属于本资产的原生轮次目录');
  if (!['.png', '.jpg', '.jpeg', '.webp'].includes(path.extname(sourceFile).toLowerCase())) fail('源图格式不支持');
  const current = imageFingerprint(sourceFile);
  if (!expected || current.size !== expected.size || current.sha256 !== expected.sha256) fail('源图指纹已变化，重新核对后再修');
  const { width, height } = probe(sourceFile);
  if (width !== expected.width || height !== expected.height) fail('源图尺寸与审查记录不符');
  const plan = personLayoutPlan(width, height, panels);
  const outDir = path.dirname(outputFile);
  const outRelative = path.relative(path.resolve(roundsDirectory), path.resolve(outDir));
  if (!outRelative || path.isAbsolute(outRelative) || outRelative === '..' || outRelative.startsWith('..' + path.sep)) fail('输出目录不属于本资产');
  fs.mkdirSync(outDir, { recursive: true });
  if (!contained(roundsDirectory, outDir)) fail('输出目录不属于本资产');
  if (fs.existsSync(outputFile)) fail('不覆盖既有输出');
  const snapshot = path.join(outDir, 'source' + path.extname(sourceFile).toLowerCase());
  fs.copyFileSync(sourceFile, snapshot, fs.constants.COPYFILE_EXCL);
  if (imageFingerprint(snapshot).sha256 !== expected.sha256) fail('复制期间源图变化');
  const filters = ['[0:v]format=rgb24,split=4[p0][p1][p2][p3]'];
  for (const [i, r] of plan.panels.entries()) {
    filters.push(`[p${i}]crop=${r.width}:${r.height}:${r.x}:${r.y},scale=${r.target.width}:${r.target.height}:flags=lanczos,setsar=1[c${i}]`);
  }
  filters.push(`color=c=${background}:s=${width}x${height},format=rgb24[bg]`);
  for (const [i, r] of plan.panels.entries()) filters.push(`[${i ? 'o' + (i - 1) : 'bg'}][c${i}]overlay=${r.target.x}:${r.target.y}:shortest=1:format=rgb[o${i}]`);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-n', '-i', snapshot, '-filter_complex', filters.join(';'), '-map', '[o3]', '-frames:v', '1', '-update', '1', outputFile], { timeout: 60000 });
  const manifest = { operation: 'person_board_layout', source: { file: sourceFile, snapshot, ...current, width, height }, output: { file: outputFile, ...imageFingerprint(outputFile) }, background, plan, created_at: new Date().toISOString(), acceptance: 'pending native full-image review' };
  fs.writeFileSync(path.join(outDir, 'layout.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}
