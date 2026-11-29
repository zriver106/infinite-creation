import fs from 'node:fs';
import { projectDir } from './config.js';
import { Jobs } from './db.js';
import { keyframeReviewOf, rigOf } from './camera-rig.js';
import { blockingForShot, rigBlockingErrors } from './blocking.js';
import { getSceneMaster } from './scene-master.js';
import { uiMasterOf, uiHash, containedUiFile, assertUiFingerprint, uiReviewError } from './ui-master.js';
import { uiShotSignature } from './ui-projection.js';

/** A screen master is not an ordinary multi-view prop image. Production consumes
 * the reviewed screen pixels through the existing first/last frame LoadImage. */
export function assertUiReferenceReady(projectId, shot, asset) {
  const spec = uiMasterOf(asset);
  if (!spec) return;
  const targets = spec.targets.filter((t) => t.shot_id === shot.id), kr = keyframeReviewOf(shot);
  if (!targets.length) throw new Error('本镜绑定的 UI 母版没有配置使用端点');
  const adopted = asset.params.ui_master.adopted, root = projectDir(projectId);
  const rig = rigOf(shot), blocking = blockingForShot(projectId, shot, { sceneId: rig?.scene_id }), master = rig && getSceneMaster(projectId, rig.scene_id)?.master;
  const stateErrors = rigBlockingErrors(blocking, rig);
  if (stateErrors.length) throw new Error('UI 锚帧站位已失效：' + stateErrors.join('；'));
  if (!adopted || adopted.file !== asset.image_path || adopted.semantic_sha256 !== uiHash(spec) || Jobs.get(adopted.review_job)?.status !== 'done') throw new Error('UI 母版缺原生采用凭据');
  assertUiFingerprint(containedUiFile(root, adopted.file), adopted, true);
  for (const t of targets) {
    const e = kr?.ui_projections?.[t.which];
    if (!e?.applied || e.asset_id !== asset.id || e.review?.verdict !== 'pass' || uiReviewError(e.review.ui, spec, { projected: true })) throw new Error('UI 待本镜屏幕投影整帧复审并挂槽：' + t.which);
    const receiptRaw = fs.readFileSync(containedUiFile(root, e.receipt), 'utf8');
    if (uiHash(receiptRaw) !== e.receipt_sha256) throw new Error('UI 投影回执 SHA 不符');
    const r = JSON.parse(receiptRaw);
    if (r.shot_id !== shot.id || r.project_id !== projectId || r.asset_id !== asset.id || r.which !== t.which || r.master.sha256 !== adopted.sha256 || r.source_context_sha256 !== uiShotSignature(shot, { master, blocking }) || shot[t.which + '_frame_path'] !== r.output.file) throw new Error('UI 投影和当前机位、母版、分镜、场景母本、站位或实际锚帧不匹配');
    assertUiFingerprint(containedUiFile(root, r.output.file), r.output, true);
    const reviewRaw = fs.readFileSync(containedUiFile(root, e.review_file), 'utf8');
    if (uiHash(reviewRaw) !== e.review_sha256) throw new Error('UI 整帧审图凭据 SHA 不符');
    const reviewed = JSON.parse(reviewRaw);
    if (uiHash(reviewed) !== uiHash(e.review) || reviewed.verdict !== 'pass' || !['openings', 'costume', 'faces', 'props', 'positions'].every((key) => reviewed.items?.some((i) => i.key === key && i.ok === true))) throw new Error('UI 整帧审图必核项或采用记录不符');
  }
}
