import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { uiHash, uiImageInfo, assertUiFingerprint } from './ui-master.js';
import { rigOf } from './camera-rig.js';

export function uiCamera(cam) {
  if (!cam || !Array.isArray(cam.pos) || cam.pos.length !== 2) throw new Error('UI 投影缺完整机位');
  const out = { pos: cam.pos.map(Number), eye: Number(cam.eye), yaw: Number(cam.yaw), pitch: Number(cam.pitch), lens_mm: Number(cam.lens_mm), roll: Number(cam.roll ?? 0) };
  if (![...out.pos, out.eye, out.yaw, out.pitch, out.lens_mm, out.roll].every(Number.isFinite) || out.lens_mm <= 0) throw new Error('UI 机位参数不可用');
  return out;
}
export function uiShotSignature(shot, { master, blocking } = {}) {
  const rig = rigOf(shot);
  return uiHash({ camera: shot.camera, visual: shot.visual, sub_shots: shot.sub_shots, character_ids: shot.character_ids, costume_ids: shot.costume_ids, prop_ids: shot.prop_ids, scene_ids: shot.scene_ids, rig: rig && { scene_id: rig.scene_id, first: rig.first, last: rig.last, people: rig.people }, master: master || null, blocking: blocking || null });
}
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
const area = (p) => p.reduce((s, a, i) => s + a[0] * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * a[1], 0) / 2;
const point = (p, w, h) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && p[0] >= 0 && p[1] >= 0 && p[0] < w && p[1] < h;
export function uiProjectionPlan({ width, height, quad, viewport, occlusion, opacity = 1, calibration_note }) {
  if (!Array.isArray(quad) || quad.length !== 4 || !quad.every((p) => point(p, width, height)) || !quad.every((p, i) => cross(p, quad[(i + 1) % 4], quad[(i + 2) % 4]) > 0)) throw new Error('屏幕四角须按 TL/TR/BR/BL 顺时针给出，凸四边形且在原图内');
  const a = area(quad);
  if (a < 16 || a > width * height * .5) throw new Error('此手机局部投影入口仅支持画面内可辨、面积不超过半帧的屏幕');
  const ratio = Number(viewport?.aspect);
  if (!Number.isFinite(ratio) || ratio < .2 || ratio > 2 || !String(viewport?.basis || '').trim()) throw new Error('需核准屏幕视口纵横比及依据，不用斜四边形边长冒充正视比例');
  if (!String(calibration_note || '').trim()) throw new Error('需记录实看原图后的像素四角标定说明');
  const polygons = occlusion?.polygons;
  if (!Array.isArray(polygons) || polygons.length > 20) throw new Error('需明确手指/前景遮挡多边形，无遮挡传空数组和说明');
  if (!polygons.length && !String(occlusion.none_reason || '').trim()) throw new Error('无遮挡需可复核说明，不能默认为无遮挡');
  for (const poly of polygons) {
    if (!Array.isArray(poly) || poly.length < 3 || poly.length > 40 || !poly.every((p) => point(p, width, height) && quad.every((q, i) => cross(q, quad[(i + 1) % 4], p) >= -1e-5))) throw new Error('遮挡多边形只能圈本屏幕内部的前景像素，不接受任意画面遮罩');
  }
  if (opacity !== 1) throw new Error('单一 UI 母版必须完全替换屏内可见内容，不用半透明混入旧页面文字');
  return { width, height, quad, viewport: { aspect: ratio, basis: viewport.basis }, occlusion: { polygons, none_reason: occlusion.none_reason || '' }, opacity, calibration_note, origin: 'top-left pixels of exact native candidate', interpolation: 'BICUBIC', fit: 'matched aspect only (uniform scale, no padding or text stretching)', measurement: 'client-reviewed screen calibration; not inferred from rig prose' };
}
export function renderUiProjection({ source, master, outputDirectory, plan }) {
  if (fs.existsSync(outputDirectory)) throw new Error('投影输出目录已存在，不覆盖既有候选');
  assertUiFingerprint(source.abs, source, true); assertUiFingerprint(master.abs, master, true);
  fs.mkdirSync(outputDirectory, { recursive: true });
  const base = path.join(outputDirectory, 'source' + path.extname(source.abs));
  const ui = path.join(outputDirectory, 'master' + path.extname(master.abs));
  fs.copyFileSync(source.abs, base, fs.constants.COPYFILE_EXCL); fs.copyFileSync(master.abs, ui, fs.constants.COPYFILE_EXCL);
  assertUiFingerprint(base, source, true); assertUiFingerprint(ui, master, true);
  const output = path.join(outputDirectory, 'projected.png'), mask = path.join(outputDirectory, 'occlusion.png');
  const manifest = path.join(outputDirectory, 'transform.json');
  const input = path.join(outputDirectory, 'request.json');
  fs.writeFileSync(input, JSON.stringify({ base, master: ui, output, mask, manifest, plan }));
  execFileSync('python', [fileURLToPath(new URL('../../tools/ui_projection.py', import.meta.url)), input], { timeout: 60000, encoding: 'utf8' });
  const transform = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  return { output, fingerprint: uiImageInfo(output), source_snapshot: base, master_snapshot: ui, mask: { file: mask, ...uiImageInfo(mask) }, transform };
}
