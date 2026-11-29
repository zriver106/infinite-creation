// Explicit, shot-local repair provenance. Reading/validation never changes acceptance.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Shots, projectDir } from './index.js';
import { rigOf } from './camera-rig.js';
import { mvDir, mvRel, loadAccepted, shotCam, shotCamId } from './scene-mv.js';

const fail = (message) => { throw new Error('material-local：' + message); };
export function fullMvCamera(cam) {
  if (!cam || !Array.isArray(cam.pos) || cam.pos.length !== 2 || !cam.pos.every(Number.isFinite)
    || !['eye', 'yaw', 'pitch', 'lens_mm', 'roll'].every((k) => Number.isFinite(cam[k]))) fail('机位必须包含完整 pos/eye/yaw/pitch/lens_mm/roll');
  return { pos: [...cam.pos], eye: cam.eye, yaw: cam.yaw, pitch: cam.pitch, lens_mm: cam.lens_mm, roll: cam.roll };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function repairImageReceipt(file, abs) {
  const bytes = fs.readFileSync(abs);
  return { file, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}
const within = (root, file) => { const rel = path.relative(root, file); return rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep); };

/** repair = {mode, geometry_checked:true, source:{file,size,sha256}, cam:{...including roll}}. */
export function validateMaterialLocalRepair(projectId, sceneId, shotId, repair, note) {
  if (repair?.mode !== 'material-local') fail('仅支持显式 material-local 模式');
  if (!shotId || shotId === 'overview') fail('只支持单镜 shot，不支持总览');
  if (repair.geometry_checked !== true) fail('必须明确确认该源图几何已核对');
  if (!String(note || '').trim()) fail('必须提供具体材质返修意见');
  const shot = Shots.get(shotId);
  const rig = shot && rigOf(shot);
  if (!shot || shot.project_id !== projectId || shot.status === 'obsolete' || rig?.scene_id !== sceneId) fail('分镜不属于当前项目/场景或已作废');
  const current = fullMvCamera(shotCam(shot, rig));
  const requested = fullMvCamera(repair.cam);
  if (!same(current, requested)) fail('提交机位与当前分镜机位不一致');
  const rec = loadAccepted(projectId, sceneId).shots?.[shotId];
  const id = shotCamId(shotId);
  if (!rec || rec.id !== id || !rec.cam) fail('缺少该分镜候选图与机位记录');
  // Old receipts omit roll: the actual whitebox camera supplies it, never assume zero.
  const dir = mvDir(projectId, sceneId);
  const whiteAbs = path.join(dir, '白模', id, '白模.png');
  let white;
  try { white = fullMvCamera(JSON.parse(fs.readFileSync(path.join(dir, '白模', id, '机位.json'), 'utf8'))); }
  catch (e) { fail('白模完整机位凭证不可用：' + e.message); }
  if (!same(current, white)) fail('白模机位与当前分镜机位不一致');
  if (!same(fullMvCamera({ ...rec.cam, roll: rec.cam.roll ?? white.roll }), white)) fail('候选图记录机位与白模不一致');
  const source = repair.source;
  if (!source || source.file !== rec.file || !Number.isInteger(source.size) || source.size <= 0 || !/^[a-f0-9]{64}$/i.test(String(source.sha256 || ''))) fail('源图 file/size/sha256 凭证不完整或不是该镜当前候选');
  if (source.file !== mvRel(sceneId, '定稿', id + '.png')) {
    // A prior local result uses a unique path, whose receipt must bind it to this shot.
    if (rec.repair?.mode !== 'material-local' || !rec.repair.receipt
      || path.posix.dirname(rec.repair.receipt) !== path.posix.dirname(source.file)
      || path.posix.basename(source.file) !== 'result.png') fail('源图文件名与本镜标识不对应');
    const receiptAbs = path.resolve(projectDir(projectId), rec.repair.receipt);
    if (!within(path.resolve(dir), receiptAbs)) fail('既有返修凭证越出场景目录');
    let prior;
    try { prior = JSON.parse(fs.readFileSync(receiptAbs, 'utf8')); } catch { fail('既有返修凭证不可读取'); }
    if (prior.shot_id !== shotId || !same(fullMvCamera(prior.cam), current)) fail('既有返修凭证不属于本镜/机位');
  }
  const sourceAbs = path.resolve(projectDir(projectId), source.file);
  if (!within(path.resolve(dir), sourceAbs)) fail('源图路径不在本场景 mv 目录内');
  let actual;
  try {
    if (!within(fs.realpathSync(dir), fs.realpathSync(sourceAbs))) fail('源图实际路径越出本场景目录');
    actual = repairImageReceipt(source.file, sourceAbs);
    if (!fs.statSync(whiteAbs).isFile() || fs.statSync(whiteAbs).size <= 8000) fail('同机位白模缺失或不完整');
  } catch (e) { fail('无法核实源图/白模：' + e.message); }
  if (actual.size !== source.size || actual.size !== rec.size || actual.sha256 !== source.sha256.toLowerCase()) fail('源图大小或 SHA256 已变更');
  if (rec.sha256 && rec.sha256 !== actual.sha256) fail('源图与保存记录的 SHA256 不一致');
  return { id, shot_id: shotId, cam: current, source: actual, sourceAbs, whiteAbs, note: String(note).slice(0, 1000) };
}

/** Copy verified bytes to a unique directory before any edit; retain original paths as well. */
export function snapshotMaterialLocalRepair(projectId, sceneId, shotId, repair, note) {
  const verified = validateMaterialLocalRepair(projectId, sceneId, shotId, repair, note);
  const parent = path.join(mvDir(projectId, sceneId), '返修');
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, verified.id + '_'));
  const sourceAbs = path.join(dir, 'source' + path.extname(verified.sourceAbs));
  const whiteAbs = path.join(dir, 'white.png');
  fs.copyFileSync(verified.sourceAbs, sourceAbs);
  fs.copyFileSync(verified.whiteAbs, whiteAbs);
  const rel = (file) => mvRel(sceneId, '返修', path.basename(dir), file);
  const sourceCopy = repairImageReceipt(rel(path.basename(sourceAbs)), sourceAbs);
  if (sourceCopy.sha256 !== verified.source.sha256 || sourceCopy.size !== verified.source.size) fail('备份期间源图发生变化');
  const receipt = { mode: 'material-local', shot_id: shotId, at: Date.now(), geometry_checked: true, cam: verified.cam,
    source: verified.source, source_copy: sourceCopy, white: repairImageReceipt(rel('white.png'), whiteAbs), note: verified.note };
  const receiptRel = rel('receipt.json');
  fs.writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify(receipt, null, 2));
  return { ...verified, dir, sourceAbs, whiteAbs, receipt: receiptRel, resultAbs: path.join(dir, 'result.png'), resultRel: rel('result.png') };
}
