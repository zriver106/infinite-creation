import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Assets, Shots, Jobs } from '../core/db.js';
import { projectDir } from '../core/config.js';
import { rigOf, keyframeReviewOf, rigRel, validateRig } from '../core/camera-rig.js';
import { getSceneMaster } from '../core/scene-master.js';
import { blockingForShot, withBlockingValidation } from '../core/blocking.js';
import { setUploadedFrame } from '../core/first-frame.js';
import { uiMasterOf, uiHash, uiImageInfo, assertUiFingerprint, containedUiFile, uiReviewError } from '../core/ui-master.js';
import { uiCamera, uiShotSignature, uiProjectionPlan, renderUiProjection } from '../core/ui-projection.js';
import { reviewKeyframe, normalizeReview } from './keyframe-review.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function owning(ctx, sid, which, aid) {
  const shot = Shots.get(sid), asset = Assets.get(aid);
  if (!shot || shot.project_id !== ctx.projectId || !['first', 'last'].includes(which)) throw new Error('UI 投影分镜或端点不存在');
  if (['generating', 'queued'].includes(shot.status)) throw new Error('正在出片，不能变更屏幕锚帧');
  const rig = rigOf(shot), sm = rig && getSceneMaster(ctx.projectId, rig.scene_id);
  if (!sm) throw new Error('UI 候选缺当前原生机位/场景母本');
  const blocking = blockingForShot(ctx.projectId, shot, { sceneId: rig.scene_id });
  const validation = withBlockingValidation(validateRig(sm.master, rig, { shot }), blocking, rig);
  if (!validation.ok) throw new Error('机位校验没过：' + validation.errors.join('；'));
  if (!asset || asset.project_id !== ctx.projectId || !shot.prop_ids.includes(aid)) throw new Error('UI 资产不属于本镜已绑道具');
  const spec = uiMasterOf(asset), adopted = asset.params?.ui_master?.adopted;
  if (!spec?.targets.some((t) => t.shot_id === sid && t.which === which)) throw new Error('UI 母版未配置给本镜此端点');
  if (!adopted || adopted.file !== asset.image_path || adopted.semantic_sha256 !== uiHash(spec) || Jobs.get(adopted.review_job)?.status !== 'done') throw new Error('UI 母版尚未完成原生逐字审图及采用');
  const base = projectDir(ctx.projectId), masterAbs = containedUiFile(base, adopted.file);
  assertUiFingerprint(masterAbs, adopted, true);
  const cam = uiCamera(rigOf(shot)?.[which]);
  return { shot, asset, spec, adopted, masterAbs, base, cam, sourceSignature: uiShotSignature(shot, { master: sm.master, blocking }) };
}
function nativeCandidate(shot, which, file) {
  const candidate = keyframeReviewOf(shot)?.[which]?.candidates?.find((x) => x.rel === file && x.source?.file === file && x.review_context);
  if (!candidate || !candidate.camera || !candidate.source_context_sha256) throw new Error('只能使用本镜此端点已登记来源/机位的原生真实候选，不接受外部图片');
  return candidate;
}
function validateCandidate(o, which, source, camera) {
  const candidate = nativeCandidate(o.shot, which, source.file);
  if (!same(uiCamera(candidate.camera), o.cam) || !same(uiCamera(camera), o.cam) || candidate.source_context_sha256 !== o.sourceSignature) throw new Error('候选机位、分镜、母本或权威站位依据已变化，重新核对实际锚帧');
  const abs = containedUiFile(o.base, source.file);
  assertUiFingerprint(abs, candidate.source);
  assertUiFingerprint(abs, source, true);
  return { candidate, abs };
}

/** CPU preview only. Input paths are looked up in the owning native candidate list. */
export async function previewUiProjection(ctx, sid, input) {
  const o = owning(ctx, sid, input.which, input.asset_id);
  if (!same(input.master, { file: o.adopted.file, size: o.adopted.size, sha256: o.adopted.sha256 })) throw new Error('请求的UI母版与当前采用 SHA 不符');
  const { candidate, abs } = validateCandidate(o, input.which, input.source || {}, input.camera);
  const plan = uiProjectionPlan({ ...input, width: input.source.width, height: input.source.height });
  if (Math.abs(plan.viewport.aspect - o.adopted.width / o.adopted.height) > 1e-6) throw new Error('实测屏幕视口比例与 UI 母版不符；须先按核准比例原生制备对应母版，不拉伸文字或透出旧页面');
  const requestHash = uiHash({ asset_id: input.asset_id, which: input.which, source: input.source, master: input.master, camera: o.cam, plan });
  const kr = keyframeReviewOf(o.shot) || {};
  const existing = (kr.ui_candidates || []).find((x) => x.request_sha256 === requestHash);
  if (existing) return { ...existing, reused: true, applied: !!existing.applied };
  const relDir = rigRel(sid, 'ui', crypto.randomUUID()), directory = path.join(o.base, relDir);
  // rigRel uses the DB-owned shot UUID, never a client-supplied output path.
  fs.mkdirSync(path.dirname(directory), { recursive: true });
  containedUiFile(o.base, path.relative(o.base, path.dirname(directory)));
  const made = renderUiProjection({ source: { ...input.source, abs }, master: { ...o.adopted, abs: o.masterAbs }, outputDirectory: directory, plan });
  const relative = (file) => path.relative(o.base, file).replace(/\\/g, '/');
  const receipt = {
    version: 1, operation: 'ui_screen_projection', project_id: ctx.projectId, shot_id: sid, which: input.which, asset_id: input.asset_id,
    request_sha256: requestHash, camera: o.cam, source_context_sha256: candidate.source_context_sha256,
    source: input.source, source_snapshot: relative(made.source_snapshot), master: { ...o.adopted, snapshot: relative(made.master_snapshot) }, spec: o.spec,
    output: { file: relative(made.output), ...made.fingerprint }, mask: { ...made.mask, file: relative(made.mask.file), source_sha256: input.source.sha256 }, transform: made.transform,
    review_context: candidate.review_context, acceptance: 'pending native full-frame review', created_at: Date.now(),
  };
  const receiptFile = path.join(directory, 'receipt.json'); fs.writeFileSync(receiptFile, JSON.stringify(receipt, null, 2));
  const entry = { receipt: relative(receiptFile), receipt_sha256: uiHash(fs.readFileSync(receiptFile, 'utf8')), request_sha256: requestHash, asset_id: input.asset_id, which: input.which, output: receipt.output, status: 'pending_review' };
  Shots.setRigFields(sid, { keyframe_review: { ...kr, ui_candidates: [...(kr.ui_candidates || []), entry] } });
  return { ...entry, applied: false, note: '仅投影候选，未挂槽；需原生整帧复审' };
}

function receiptOf(ctx, sid, receiptPath) {
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== ctx.projectId) throw new Error('分镜不存在');
  const kr = keyframeReviewOf(shot), entry = kr?.ui_candidates?.find((x) => x.receipt === receiptPath);
  if (!entry) throw new Error('投影回执不属于本镜原生候选');
  const file = containedUiFile(projectDir(ctx.projectId), receiptPath), raw = fs.readFileSync(file, 'utf8');
  if (uiHash(raw) !== entry.receipt_sha256) throw new Error('投影回执已变化');
  const receipt = JSON.parse(raw), o = owning(ctx, sid, receipt.which, receipt.asset_id);
  if (receipt.project_id !== ctx.projectId || receipt.shot_id !== sid || receipt.master.sha256 !== o.adopted.sha256 || receipt.master.semantic_sha256 !== o.adopted.semantic_sha256) throw new Error('投影采用来源已变化');
  validateCandidate(o, receipt.which, receipt.source, receipt.camera);
  const outputAbs = containedUiFile(o.base, receipt.output.file);
  assertUiFingerprint(outputAbs, receipt.output, true);
  assertUiFingerprint(containedUiFile(o.base, receipt.source_snapshot), receipt.source, true);
  assertUiFingerprint(containedUiFile(o.base, receipt.master.snapshot), receipt.master, true);
  assertUiFingerprint(containedUiFile(o.base, receipt.mask.file), receipt.mask, true);
  return { ...o, kr, entry, receipt, outputAbs };
}

/** Same native whole-frame review as runKeyframeRig; never calls image generation. */
export async function reviewUiProjection(ctx, sid, input, deps = {}) {
  const o = receiptOf(ctx, sid, input.receipt);
  if (o.entry.review) return { ...o.entry, reused: true, applied: !!o.entry.applied };
  const rc = o.receipt.review_context;
  const grayAbs = containedUiFile(o.base, rc.gray);
  const costumes = (rc.costumes || []).map((c) => {
    if (!c.refAbs) return c;
    const rel = path.relative(o.base, c.refAbs);
    return { ...c, refAbs: containedUiFile(o.base, rel) };
  });
  const rv = await (deps.reviewKeyframe || reviewKeyframe)(ctx, { ...rc, costumes, grayAbs, imageAbs: o.outputAbs, uiProjection: { spec: o.spec, plan: o.receipt.transform.plan, masterAbs: o.masterAbs, sourceAbs: containedUiFile(o.base, o.receipt.source_snapshot) } });
  const review = { ...normalizeReview(rv), ui: rv.ui, at: Date.now() };
  const problem = uiReviewError(review.ui, o.spec, { projected: true });
  if (problem) { review.verdict = 'fail'; review.failed.push(problem); }
  // Recheck after the asynchronous reviewer. A changed source cannot be accepted.
  const fresh = receiptOf(ctx, sid, input.receipt);
  const reviewFile = path.join(path.dirname(containedUiFile(o.base, input.receipt)), 'review.json');
  fs.writeFileSync(reviewFile, JSON.stringify(review, null, 2), { flag: 'wx' });
  const entry = { ...fresh.entry, status: review.verdict === 'pass' ? 'reviewed' : 'needs_human', review, review_file: path.relative(o.base, reviewFile).replace(/\\/g, '/'), review_sha256: uiHash(fs.readFileSync(reviewFile, 'utf8')) };
  Shots.setRigFields(sid, { keyframe_review: { ...fresh.kr, ui_candidates: fresh.kr.ui_candidates.map((x) => x.receipt === input.receipt ? entry : x) } });
  return { ...entry, applied: false };
}

export function applyUiProjection(ctx, sid, input) {
  const o = receiptOf(ctx, sid, input.receipt), e = o.entry;
  if (e.review?.verdict !== 'pass' || uiReviewError(e.review.ui, o.spec, { projected: true })) throw new Error('投影尚未通过原生完整审图，不能挂槽');
  const file = containedUiFile(o.base, e.review_file);
  if (uiHash(fs.readFileSync(file, 'utf8')) !== e.review_sha256) throw new Error('投影审图回执已变化');
  const currentReview = normalizeReview(e.review);
  if (currentReview.verdict !== 'pass') throw new Error('整帧必核项未全通过');
  setUploadedFrame(ctx.projectId, sid, o.receipt.which, o.receipt.output.file);
  const entry = { ...e, applied: true, applied_at: Date.now() };
  const which = o.receipt.which;
  const next = { ...o.kr, [which]: { ...o.kr[which], chosen: o.receipt.output.file, ui_pending: [] }, ui_candidates: o.kr.ui_candidates.map((x) => x.receipt === e.receipt ? entry : x), ui_projections: { ...o.kr.ui_projections, [which]: entry } };
  next.verdict = ['first', 'last'].every((k) => !next.want?.[k] || next[k]?.chosen) ? 'pass' : 'fail';
  // Applying this endpoint must never silently apply or replace the other endpoint.
  next.applied = ['first', 'last'].every((k) => !next.want?.[k] || Shots.get(sid)[k + '_frame_path'] === next[k]?.chosen);
  Shots.setRigFields(sid, { keyframe_review: next });
  return { ...entry, note: '静态锚帧已挂槽；不代表视频内文字、遮挡连续性或完整声画验收' };
}
