// One explicit local candidate, never automatic review/adoption or retries.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Assets, Shots, projectDir } from '../core/index.js';
import { rigOf, keyframeReviewOf, rigRel, validateRig } from '../core/camera-rig.js';
import { getSceneMaster } from '../core/scene-master.js';
import { blockingForShot, completeFixedActorRig, rigBlockingErrorsBeforeCompletion, withBlockingValidation } from '../core/blocking.js';
import { withRigBackground } from '../core/rig-background.js';
import { uiHash, uiImageInfo } from '../core/ui-master.js';
import { uiShotSignature } from '../core/ui-projection.js';
import { validateH3LocalEdit } from '../core/h3-local-edit.js';
import { generateH3Keyframe, h3ReferenceIntegrity } from '../core/keyframe-h3.js';
import { renderRig } from '../core/scene-render.js';
import { reviewKeyframe } from './keyframe-review.js';
import { buildKeyframeReviewContext, reviewCastOfShot } from './keyframe-rig.js';
import { prepareLocalPoseGuide, createLocalPoseGuide } from './keyframe-local-pose.js';

const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
function ownedFile(projectId, file) {
  if (typeof file !== 'string' || !file || file.includes('\\') || file.includes(':') || path.isAbsolute(file) || file.split('/').some((p) => !p || p === '.' || p === '..')) throw new Error('仅接受项目内规范相对文件路径');
  const root = fs.realpathSync(projectDir(projectId)); const expected = path.resolve(root, file);
  const inside = path.relative(root, expected);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) throw new Error('文件越出本项目');
  const real = fs.realpathSync(expected);
  const same = process.platform === 'win32' ? real.toLowerCase() === expected.toLowerCase() : real === expected;
  if (!same || !fs.statSync(real).isFile()) throw new Error('候选或绑定引用不能通过链接替换实际来源');
  return real;
}
function identityOf(projectId, shot, role) {
  if (role === undefined) return null;
  if (typeof role !== 'string' || !role.trim()) throw new Error('identity_role必须为本镜绑定人物的完整名称');
  const assets = Assets.list(projectId);
  const matches = assets.filter((a) => a.category === 'character' && (shot.character_ids || []).includes(a.id) && a.name === role);
  if (matches.length !== 1) throw new Error('identity_role未唯一绑定到本镜人物');
  const actor = matches[0];
  const costumes = assets.filter((a) => a.category === 'costume' && a.parent_id === actor.id && (shot.costume_ids || []).includes(a.id));
  if (costumes.length > 1) throw new Error('本镜该人物服装绑定有歧义，不能猜身份参考');
  const asset = costumes.length ? costumes[0] : actor;
  if (!asset.image_path) throw new Error(costumes.length ? '本镜已绑定当期服装但缺参考图，不能退回基础人像' : '本镜绑定人物缺参考图');
  const abs = ownedFile(projectId, asset.image_path);
  return { role, character_id: actor.id, reference_asset_id: asset.id, file: asset.image_path, abs, ...uiImageInfo(abs) };
}
function sameCameraDerivation(projectId, shot, rig) {
  const camera = cam => {
    if (!cam || !Array.isArray(cam.pos) || cam.pos.length !== 2 || [...cam.pos, ...['eye', 'yaw', 'pitch', 'lens_mm'].map(k => cam[k]), has(cam, 'roll') ? cam.roll : 0].some(n => typeof n !== 'number' || !Number.isFinite(n)) || cam.lens_mm <= 0) throw new Error('同机尾帧派生需要完整有效的首尾camera参数');
    return { pos: [...cam.pos], eye: cam.eye, yaw: cam.yaw, pitch: cam.pitch, roll: cam.roll ?? 0, lens_mm: cam.lens_mm };
  };
  const first = camera(rig.first), last = camera(rig.last);
  if (JSON.stringify(first) !== JSON.stringify(last)) throw new Error('首尾camera参数必须完全同机，不能跨机位派生');
  if (!shot.first_frame_path) throw new Error('同机尾帧派生需要本镜当前已采用首帧');
  const info = uiImageInfo(ownedFile(projectId, shot.first_frame_path));
  return { source_which: 'first', target_which: 'last', adopted_first: { file: shot.first_frame_path, source: shot.first_frame_source, ...info },
    same_camera: { exact: true, first, last, desc_compared: false, omitted_roll: 0 } };
}
function currentContext(projectId, sid, which, identityRole, sourceWhich) {
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== projectId) throw new Error('分镜不属于本项目');
  const rig = rigOf(shot); if (!rig?.scene_id) throw new Error('本镜缺当前机位');
  const sm = getSceneMaster(projectId, rig.scene_id); if (!sm) throw new Error('当前场景母本不存在');
  const blocking = blockingForShot(projectId, shot);
  const before = rigBlockingErrorsBeforeCompletion(blocking, rig, shot);
  const effective = completeFixedActorRig(shot, rig, blocking);
  if (!effective[which]) throw new Error('本镜缺请求端点机位');
  const validation = withBlockingValidation(validateRig(sm.master, withRigBackground(sm.master, effective, blocking), { shot }), blocking, effective);
  if (before.length || !validation.ok) throw new Error('当前机位/权威站位校验未过：' + [...before, ...validation.errors].join('；'));
  const identity = identityOf(projectId, shot, identityRole);
  const derivation = sourceWhich === 'first' ? sameCameraDerivation(projectId, shot, effective) : null;
  const bindingIds = [...new Set(['character_ids', 'costume_ids', 'prop_ids', 'scene_ids'].flatMap((k) => shot[k] || []))];
  const bindings = bindingIds.map((id) => Assets.get(id)).filter(Boolean).map((a) => ({ id: a.id, project_id: a.project_id, category: a.category, name: a.name, description: a.description, image_path: a.image_path, parent_id: a.parent_id }));
  const signature = uiHash({ spatial: uiShotSignature(shot, { master: sm.master, blocking }), duration: shot.duration, dialogue: shot.dialogue, mode: shot.mode, bindings, identity, ...(derivation ? { derivation } : {}) });
  return { shot, rig: effective, master: sm.master, blocking, identity, signature, validation, ...(derivation ? { derivation } : {}) };
}

/** Synchronous preflight; invalid requests neither start work nor replace review. */
export function prepareKeyframeLocalEdit(ctx, sid, input) {
  const allowed = ['action', 'which', 'source', 'source_which', 'prompt', 'localEdit', 'seed', 'identity_role', 'pose_guide_role', 'source_sha256', 'source_context_sha256', 'apply'];
  if (!input || Object.keys(input).some((k) => !allowed.includes(k))) throw new Error('local_edit含未支持字段；不接受任意身份路径或输出路径');
  if (has(input, 'apply') && input.apply !== false) throw new Error('local_edit仅生成待审候选，拒绝apply:true');
  if (!['first', 'last'].includes(input.which)) throw new Error('which必须为first或last');
  if (has(input, 'source_which') && (input.source_which !== 'first' || input.which !== 'last')) throw new Error('source_which只允许first派生同机last，不支持其他跨端方向');
  if (has(input, 'source_which') && !/^[a-f0-9]{64}$/.test(input.source_sha256 || '')) throw new Error('同机尾帧派生必须明确提供已采用首帧source_sha256');
  if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 8000) throw new Error('需明确且有界的局部修改prompt');
  if (!Number.isSafeInteger(input.seed) || input.seed < 0) throw new Error('seed必须显式提供非负安全整数');
  const prefix = rigRel(sid, 'cand') + '/';
  if (typeof input.source !== 'string' || !input.source.startsWith(prefix) || !new RegExp('^' + (input.source_which || input.which) + '_[^/]+\\.(png|jpe?g|webp)$', 'i').test(input.source.slice(prefix.length))) throw new Error('source必须为本项目本镜此来源端点的cand相对路径');
  const abs = ownedFile(ctx.projectId, input.source); const image = uiImageInfo(abs);
  if (input.source_sha256 !== undefined && input.source_sha256 !== image.sha256) throw new Error('请求source SHA与当前文件不符');
  const localSpec = validateH3LocalEdit(input.localEdit, image);
  const sourceContext = currentContext(ctx.projectId, sid, input.which, input.identity_role, input.source_which);
  if (input.source_which && sourceContext.derivation.adopted_first.file !== input.source) throw new Error('source不是本镜当前已采用首帧，不能派生尾帧');
  if (input.source_which && sourceContext.derivation.adopted_first.sha256 !== input.source_sha256) throw new Error('已采用首帧SHA在准备期间变化，不能派生尾帧');
  if (input.source_context_sha256 !== undefined && input.source_context_sha256 !== sourceContext.signature) throw new Error('请求shot/rig/source签名已过期');
  const poseGuide = has(input, 'pose_guide_role') ? prepareLocalPoseGuide(ctx.projectId, sourceContext, input.which, input.pose_guide_role, image) : null;
  return { id: crypto.randomUUID(), project_id: ctx.projectId, shot_id: sid, which: input.which,
    prompt: input.prompt.trim(), seed: input.seed, localEdit: structuredClone(input.localEdit), local_spec: localSpec,
    ...(input.identity_role === undefined ? {} : { identity_role: input.identity_role }),
    ...(input.source_which ? { source_which: input.source_which, derivation: sourceContext.derivation } : {}),
    ...(poseGuide ? { pose_guide_role: input.pose_guide_role, pose_guide: poseGuide } : {}),
    source: { file: input.source, abs, ...image }, source_context_sha256: sourceContext.signature,
    source_context: sourceContext, at: Date.now() };
}

/** GET must not advertise an old candidate as usable after later edits. */
export function localEditReviewOf(projectId, shot) {
  let review = keyframeReviewOf(shot);
  if (review?.action !== 'local_edit') return review;
  // A durable completed receipt can outlive a failed final DB update. Never
  // advertise the stale running row as healthy or silently adopt that result.
  if (['running', 'reviewing'].includes(review.status) && review.receipt?.startsWith(rigRel(shot.id, 'local_edits') + '/')) {
    try {
      const saved = JSON.parse(fs.readFileSync(ownedFile(projectId, review.receipt), 'utf8'));
      if (saved.action === 'local_edit' && saved.run_id === review.run_id && saved.finished_at) return { ...saved, status: 'persistence_error', verdict: 'error', usable_for_review: false, applied: false, persistence_error: '结果回执已保存，数据库状态未成功更新；需人工恢复后再继续。' };
    } catch { /* still running, or no durable completion */ }
  }
  if (!['needs_review', 'reviewed'].includes(review.status)) return review;
  const stale = [];
  try {
    if (currentContext(projectId, shot.id, review.which, review.identity_role, review.source_which).signature !== review.source_context_sha256) stale.push('current source context changed');
    const source = uiImageInfo(ownedFile(projectId, review.source.file));
    if (source.sha256 !== review.source.sha256 || source.size !== review.source.size) stale.push('source image changed');
    const output = uiImageInfo(ownedFile(projectId, review.candidate.rel));
    if (output.sha256 !== review.candidate.sha256 || output.size !== review.candidate.size) stale.push('candidate image changed');
    if (review.review_references && !h3ReferenceIntegrity(review.review_references).ok) stale.push('review evidence changed');
    const refs = review.candidate.reference_roles;
    if (!Array.isArray(refs) || !refs.length || !h3ReferenceIntegrity(refs).ok) stale.push('frozen references changed or missing');
  } catch (e) { stale.push(e.message); }
  return stale.length ? { ...review, status: 'stale', verdict: 'stale', usable_for_review: false, stale, note: 'GET复核发现当前来源已变化；保留历史候选和回执，不作为可用结果。' } : review;
}

// Archive synchronously before returning the async task: route can reject a
// failed archive without replacing an old pass or claiming work has started.
export function runKeyframeLocalEdit(ctx, prepared, deps = {}) {
  const p = prepared;
  if (ctx.projectId !== p.project_id) throw new Error('local_edit任务项目不匹配');
  const directory = path.join(projectDir(p.project_id), rigRel(p.shot_id, 'local_edits', p.id));
  fs.mkdirSync(directory, { recursive: true });
  const receipt = rigRel(p.shot_id, 'local_edits', p.id, 'result.json');
  fs.writeFileSync(path.join(directory, 'request.json'), JSON.stringify({ ...p, previous_keyframe_review: keyframeReviewOf(p.source_context.shot) }, null, 2), { flag: 'wx' });
  const base = { action: 'local_edit', run_id: p.id, which: p.which, receipt, source: p.source,
    ...(p.source_which ? { source_which: p.source_which, derivation: p.derivation } : {}),
    ...(p.pose_guide ? { pose_guide_role: p.pose_guide_role, pose_guide_receipt: rigRel(p.shot_id, 'local_edits', p.id, 'pose-guide.json') } : {}),
    source_context_sha256: p.source_context_sha256, ...(p.identity_role === undefined ? {} : { identity_role: p.identity_role }), at: p.at, applied: false };
  Shots.setRigFields(p.shot_id, { keyframe_review: { ...base, verdict: 'running', status: 'running' } });
  return (async () => {
  let result;
  try {
    const before = currentContext(p.project_id, p.shot_id, p.which, p.identity_role, p.source_which);
    if (before.signature !== p.source_context_sha256 || uiImageInfo(ownedFile(p.project_id, p.source.file)).sha256 !== p.source.sha256) throw new Error('局部编辑启动前源版本已变化');
    const pose = p.pose_guide ? await createLocalPoseGuide(ctx, p, directory, deps) : undefined;
    if (pose && (currentContext(p.project_id, p.shot_id, p.which, p.identity_role, p.source_which).signature !== p.source_context_sha256 || uiImageInfo(ownedFile(p.project_id, p.source.file)).sha256 !== p.source.sha256)) throw new Error('CPU姿态图准备期间源版本已变化，拒绝提交生图');
    const generated = await (deps.generateH3Keyframe || generateH3Keyframe)(ctx.cfg, p.project_id, p.shot_id, p.which, {}, {
      prompt: pose ? p.prompt + '\n' + pose.instruction : p.prompt, init: p.source.abs, refAbs: before.identity ? [before.identity.abs] : [],
      localEdit: p.localEdit, seed: p.seed, jobId: ctx.jobId, isAborted: ctx.isAborted,
      ...(pose ? { localPoseGuide: pose.guide } : {}),
    });
    const stale = [];
    try {
      if (currentContext(p.project_id, p.shot_id, p.which, p.identity_role, p.source_which).signature !== p.source_context_sha256) stale.push('shot/rig/master/blocking/binding/adopted-first changed');
      const current = uiImageInfo(ownedFile(p.project_id, p.source.file));
      if (current.sha256 !== p.source.sha256 || current.size !== p.source.size) stale.push('source pixels changed');
    } catch (e) { stale.push(e.message); }
    if (generated.reference_integrity?.ok !== true) stale.push('consumed references changed or lack integrity evidence');
    const cancelled = !!ctx.isAborted?.();
    const status = cancelled ? 'cancelled' : stale.length ? 'stale' : 'needs_review';
    result = { ...base, status, verdict: status, usable_for_review: status === 'needs_review', stale,
      candidate: generated, finished_at: Date.now(), note: '局部编辑候选未审、未采用；旧图pass不继承。仅新候选与实际回执供复核。' };
  } catch (e) {
    const status = ctx.isAborted?.() ? 'cancelled' : 'error';
    result = { ...base, status, verdict: status, usable_for_review: false, error: e.message, finished_at: Date.now() };
  }
  fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
  return persistLocalResult(p.project_id, p.shot_id, result);
  })();
}

/** A final DB write failure must not cause an unhandled detached rejection.
 * The immutable receipt remains discoverable from the previous running row. */
function persistLocalResult(projectId, shotId, result) {
  try { Shots.setRigFields(shotId, { keyframe_review: result }); return result; }
  catch (e) {
    const failed = { ...result, status: 'persistence_error', verdict: 'error', usable_for_review: false, applied: false, persistence_error: e.message };
    try { fs.writeFileSync(path.join(projectDir(projectId), result.receipt + '.persistence-error.json'), JSON.stringify(failed, null, 2), { flag: 'wx' }); } catch { /* original receipt is retained */ }
    return failed;
  }
}
export function recordLocalTaskError(projectId, shotId, error) {
  // Detached route catch must itself never reject, including repeated DB faults.
  try {
    const old = keyframeReviewOf(Shots.get(shotId));
    persistLocalResult(projectId, shotId, { ...old, action: 'local_edit', status: 'error', verdict: 'error', applied: false, usable_for_review: false, error: error.message, finished_at: Date.now() });
  } catch { /* no durable row available; do not create a false success */ }
}

export function prepareKeyframeLocalReview(ctx, sid, input) {
  if (!input || Object.keys(input).some((k) => !['action', 'run_id', 'apply'].includes(k)) || (has(input, 'apply') && input.apply !== false)) throw new Error('review_local只接受run_id，拒绝采用或任意图片/审图上下文');
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== ctx.projectId) throw new Error('分镜不属于本项目');
  const previous = localEditReviewOf(ctx.projectId, shot);
  if (previous?.action !== 'local_edit' || previous.status !== 'needs_review' || !previous.usable_for_review || previous.run_id !== input.run_id) throw new Error('需要本镜当前未过期needs_review局部候选及匹配run_id');
  const sourceContext = currentContext(ctx.projectId, sid, previous.which, previous.identity_role, previous.source_which);
  const cast = reviewCastOfShot(ctx.projectId, shot);
  // Reject path escapes/symlink substitutions for every bound identity too.
  for (const c of cast) ownedFile(ctx.projectId, path.relative(projectDir(ctx.projectId), c.refAbs).split(path.sep).join('/'));
  return { id: crypto.randomUUID(), project_id: ctx.projectId, shot_id: sid, previous, source_context: sourceContext, cast, at: Date.now() };
}

/** Review an existing full image. CPU layout only; never generate or attach. */
export function reviewKeyframeLocalEdit(ctx, prepared, deps = {}) {
  const p = prepared, previous = p.previous;
  if (ctx.projectId !== p.project_id) throw new Error('review_local任务项目不匹配');
  const dirRel = rigRel(p.shot_id, 'local_edits', previous.run_id, 'reviews', p.id);
  const directory = path.join(projectDir(p.project_id), dirRel);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'request.json'), JSON.stringify(p, null, 2), { flag: 'wx' });
  const base = { ...previous, review_id: p.id, generation_receipt: previous.receipt, receipt: dirRel + '/result.json', status: 'reviewing', verdict: 'reviewing', usable_for_review: false, applied: false };
  Shots.setRigFields(p.shot_id, { keyframe_review: base });
  return (async () => {
    let result, scene = null, final = null;
    const references = [];
    const checkCancelled = () => { if (ctx.isAborted?.()) throw new Error('局部候选审查已取消'); };
    const freeze = (source, role) => {
      const info = uiImageInfo(source);
      const snapshot = path.join(directory, 'references', references.length + '_' + role + path.extname(source));
      fs.mkdirSync(path.dirname(snapshot), { recursive: true });
      fs.copyFileSync(source, snapshot, fs.constants.COPYFILE_EXCL);
      const ref = { slot: role, source, snapshot, sha256: info.sha256, size: info.size };
      references.push(ref);
      if (!h3ReferenceIntegrity([ref]).ok) throw new Error('冻结审图文件时来源变化：' + role);
      return snapshot;
    };
    const checkSources = () => {
      const now = currentContext(p.project_id, p.shot_id, previous.which, previous.identity_role, previous.source_which);
      if (now.signature !== previous.source_context_sha256) throw new Error('审图期间shot/rig/master/blocking/绑定源版本变化');
      for (const item of [previous.source, { ...previous.candidate, file: previous.candidate.rel }]) {
        const info = uiImageInfo(ownedFile(p.project_id, item.file));
        if (info.sha256 !== item.sha256 || info.size !== item.size) throw new Error('审图原图或候选已变化');
      }
      if (!h3ReferenceIntegrity(previous.candidate.reference_roles).ok || !h3ReferenceIntegrity(references).ok) throw new Error('审图或生成参考文件已变化');
    };
    try {
      checkCancelled(); checkSources();
      const imageAbs = freeze(ownedFile(p.project_id, previous.candidate.rel), 'candidate');
      const cast = p.cast.map((c, i) => ({ ...c, refAbs: freeze(c.refAbs, 'identity' + i) }));
      const sc = p.source_context;
      const refsByName = new Map(cast.map((c) => [c.name, c.refAbs]));
      const rig = withRigBackground(sc.master, { ...sc.rig, people: (sc.rig.people || []).map((a) => refsByName.has(a.role) ? { ...a, ref: refsByName.get(a.role) } : a) }, sc.blocking);
      const rendered = await (deps.renderRig || renderRig)(p.project_id, p.shot_id, rig, { cfg: ctx.cfg });
      const input = buildKeyframeReviewContext({ projectId: p.project_id, shot: sc.shot, rig, master: sc.master, blocking: sc.blocking, rendered, which: previous.which, cast });
      input.grayAbs = freeze(input.grayAbs, 'layout');
      const reviewInput = { ...input, imageAbs };
      fs.writeFileSync(path.join(directory, 'context.json'), JSON.stringify({ source_context_sha256: previous.source_context_sha256, reviewInput, references }, null, 2), { flag: 'wx' });
      checkCancelled(); checkSources();
      const review = deps.reviewKeyframe || reviewKeyframe;
      scene = await review(ctx, { ...reviewInput, stage: 'scene', costumes: [] });
      checkCancelled(); checkSources();
      if (scene.verdict === 'pass') {
        final = await review(ctx, { ...reviewInput, stage: 'final' });
        checkCancelled(); checkSources();
      }
      const verdict = scene.verdict === 'pass' && final?.verdict === 'pass' ? 'pass' : 'fail';
      result = { ...base, status: 'reviewed', verdict, finished_at: Date.now(), note: '对现有完整候选实际场景审及全部绑定身份复审；不继承旧pass，不生成、不自动采用。' };
    } catch (e) {
      let stale = false;
      try { checkSources(); } catch { stale = true; }
      const status = ctx.isAborted?.() ? 'cancelled' : stale ? 'stale' : 'error';
      result = { ...base, status, verdict: status, error: e.message, finished_at: Date.now() };
    }
    result = { ...result, scene_review: scene, final_review: final, review_references: references, reference_integrity: h3ReferenceIntegrity(references), applied: false, usable_for_review: false };
    fs.writeFileSync(path.join(directory, 'result.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
    return persistLocalResult(p.project_id, p.shot_id, result);
  })();
}
