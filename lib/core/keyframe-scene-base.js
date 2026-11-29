import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { projectDir } from './index.js';
import { loadAccepted, mvDir, shotCamId } from './scene-mv.js';
import { sameCamera, isLockedCameraShot } from './actor-end-state.js';

const complete = (c) => !!c && Array.isArray(c.pos) && c.pos.length === 2 && c.pos.every(Number.isFinite)
  && ['eye', 'yaw', 'pitch', 'lens_mm', 'roll'].every((k) => Number.isFinite(c[k]));
const currentCamera = (c) => c && ({ ...c, eye: c.eye ?? 1.45, pitch: c.pitch ?? 0, roll: c.roll ?? 0, lens_mm: c.lens_mm ?? 28 });
const within = (root, file) => { const rel = path.relative(root, file); return !!rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep); };

/** Optional init only: missing/drifted provenance falls back to the normal current gray model. */
export function acceptedKeyframeSceneBase(projectId, sceneId, shot, rig, which) {
  if (!['first', 'last'].includes(which)) return null;
  if (which === 'last' && (!isLockedCameraShot(shot) || !sameCamera(rig.first, rig.last))) return null;
  const current = currentCamera(rig[which]);
  if (!complete(current)) return null;
  const e = loadAccepted(projectId, sceneId).shots?.[shot.id];
  // A byte count alone cannot prove the identity of a legacy approved image.
  if (e?.site_ok !== true || !e.file || !Number.isInteger(e.size) || !/^[a-f0-9]{64}$/i.test(String(e.sha256 || ''))) return null;
  if (e.id !== shotCamId(shot.id)) return null;
  try {
    const dir = mvDir(projectId, sceneId);
    const abs = path.resolve(projectDir(projectId), e.file);
    if (!within(path.resolve(dir), abs) || !within(fs.realpathSync(dir), fs.realpathSync(abs))) return null;
    let saved = e.cam;
    // Some historical receipts omit roll. Their saved optical fields must agree
    // with the actual whitebox camera; its roll supplies the missing evidence.
    if (saved && saved.roll == null) {
      const white = JSON.parse(fs.readFileSync(path.join(dir, '白模', e.id, '机位.json'), 'utf8'));
      if (!complete(white)) return null;
      saved = { ...saved, roll: white.roll };
      if (!complete(saved) || !sameCamera(saved, white)) return null;
    }
    if (!complete(saved) || !sameCamera(saved, current)) return null;
    const bytes = fs.readFileSync(abs);
    if (bytes.length !== e.size || crypto.createHash('sha256').update(bytes).digest('hex') !== e.sha256.toLowerCase()) return null;
    return { abs, rel: e.file, cam: saved };
  } catch { return null; }
}
