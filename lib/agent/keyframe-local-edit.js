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
function currentContext(projectId, sid, which, identityRole) {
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
  const bindingIds = [...new Set(['character_ids', 'costume_ids', 'prop_ids', 'scene_ids'].flatMap((k) => shot[k] || []))];
  const bindings = bindingIds.map((id) => Assets.get(id)).filter(Boolean).map((a) => ({ id: a.id, project_id: a.project_id, category: a.category, name: a.name, description: a.description, image_path: a.image_path, parent_id: a.parent_id }));
  const signature = uiHash({ spatial: uiShotSignature(shot, { master: sm.master, blocking }), duration: shot.duration, dialogue: shot.dialogue, mode: shot.mode, bindings, identity });
  return { shot, rig: effective, master: sm.master, blocking, identity, signature, validation };
}

/** Synchronous preflight; invalid requests neither start work nor replace review. */
export function prepareKeyframeLocalEdit(ctx, sid, input) {
  const allowed = ['action', 'which', 'source', 'prompt', 'localEdit', 'seed', 'identity_role', 'source_sha256', 'source_context_sha256', 'apply'];
  if (!input || Object.keys(input).some((k) => !allowed.includes(k))) throw new Error('local_edit含未支持字段；不接受任意身份路径或输出路径');
  if (has(input, 'apply') && input.apply !== false) throw new Error('local_edit仅生成待审候选，拒绝apply:true');
  if (!['first', 'last'].includes(input.which)) throw new Error('which必须为first或last');
  if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 8000) throw new Error('需明确且有界的局部修改prompt');
  if (!Number.isSafeInteger(input.seed) || input.seed < 0) throw new Error('seed必须显式提供非负安全整数');
  const prefix = rigRel(sid, 'cand') + '/';
  if (typeof input.source !== 'string' || !input.source.startsWith(prefix) || !new RegExp('^' + input.which + '_[^/]+\\.(png|jpe?g|webp)$', 'i').test(input.source.slice(prefix.length))) throw new Error('source必须为本项目本镜此端点的cand相对路径');
  const abs = ownedFile(ctx.projectId, input.source); const image = uiImageInfo(abs);
  if (input.source_sha256 !== undefined && input.source_sha256 !== image.sha256) throw new Error('请求source SHA与当前文件不符');
  const localSpec = validateH3LocalEdit(input.localEdit, image);
  const sourceContext = currentContext(ctx.projectId, sid, input.which, input.identity_role);
  if (input.source_context_sha256 !== undefined && input.source_context_sha256 !== sourceContext.signature) throw new Error('请求shot/rig/source签名已过期');
  return { id: crypto.randomUUID(), project_id: ctx.projectId, shot_id: sid, which: input.which,
    prompt: input.prompt.trim(), seed: input.seed, localEdit: structuredClone(input.localEdit), local_spec: localSpec,
    ...(input.identity_role === undefined ? {} : { identity_role: input.identity_role }),
    source: { file: input.source, abs, ...image }, source_context_sha256: sourceContext.signature,
    source_context: sourceContext, at: Date.now() };
}

/** GET must not advertise an old candidate as usable after later edits. */
export function localEditReviewOf(projectId, shot) {
  const review = keyframeReviewOf(shot);
  if (review?.action !== 'local_edit' || review.status !== 'needs_review') return review;
  const stale = [];
  try {
    if (currentContext(projectId, shot.id, review.which, review.identity_role).signature !== review.source_context_sha256) stale.push('current source context changed');
    const source = uiImageInfo(ownedFile(projectId, review.source.file));
    if (source.sha256 !== review.source.sha256 || source.size !== review.source.size) stale.push('source image changed');
    const output = uiImageInfo(ownedFile(projectId, review.candidate.rel));
    if (output.sha256 !== review.candidate.sha256 || output.size !== review.candidate.size) stale.push('candidate image changed');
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
    source_context_sha256: p.source_context_sha256, ...(p.identity_role === undefined ? {} : { identity_role: p.identity_role }), at: p.at, applied: false };
  Shots.setRigFields(p.shot_id, { keyframe_review: { ...base, verdict: 'running', status: 'running' } });
  return (async () => {
  let result;
  try {
    const before = currentContext(p.project_id, p.shot_id, p.which, p.identity_role);
    if (before.signature !== p.source_context_sha256 || uiImageInfo(ownedFile(p.project_id, p.source.file)).sha256 !== p.source.sha256) throw new Error('局部编辑启动前源版本已变化');
    const generated = await (deps.generateH3Keyframe || generateH3Keyframe)(ctx.cfg, p.project_id, p.shot_id, p.which, {}, {
      prompt: p.prompt, init: p.source.abs, refAbs: before.identity ? [before.identity.abs] : [],
      localEdit: p.localEdit, seed: p.seed, jobId: ctx.jobId, isAborted: ctx.isAborted,
    });
    const stale = [];
    try {
      if (currentContext(p.project_id, p.shot_id, p.which, p.identity_role).signature !== p.source_context_sha256) stale.push('shot/rig/master/blocking/binding changed');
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
  Shots.setRigFields(p.shot_id, { keyframe_review: result });
  return result;
  })();
}
