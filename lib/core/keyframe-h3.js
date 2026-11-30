import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { h3Render } from './h3-thread.js';
import { generateTask, uploadTaskInput } from './backend.js';
import { resolveProjectPath } from './refs.js';
import { rigRel } from './camera-rig.js';
import { uiImageInfo } from './ui-master.js';
import { validateH3LocalEdit, verifyH3LocalPixels } from './h3-local-edit.js';

const fingerprint = (file) => {
  const bytes = fs.readFileSync(file);
  return { size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
};

/** Recheck both consumed snapshots and the source version the run was based on. */
export function h3ReferenceIntegrity(roles = []) {
  const changed = [];
  for (const role of roles) for (const kind of ['source', 'snapshot']) {
    try {
      const current = fingerprint(role[kind]);
      if (current.sha256 !== role.sha256 || current.size !== role.size) changed.push({ slot: role.slot, kind, file: role[kind], expected_sha256: role.sha256, actual_sha256: current.sha256 });
    } catch (e) { changed.push({ slot: role.slot, kind, file: role[kind], error: e.message }); }
  }
  return { ok: !changed.length, changed };
}

/** Explicit H3 editing route. Optional pixel composite, never a latent-mask claim. */
export async function generateH3Keyframe(cfg, projectId, shotId, which, views, {
  prompt, refAbs = [], seed = 7, jobId, isAborted, init = '', visibleLiterals = [], localEdit, localPoseGuide, deps = {},
} = {}) {
  const checkCancelled = () => { if (isAborted?.()) throw new Error('H3 关键帧已取消'); };
  checkCancelled();
  if (!Number.isFinite(Number(seed))) throw new Error('H3 关键帧 seed 无效');
  seed = Number(seed);
  const isLocal = localEdit !== undefined;
  // Internal diagnostic input. Provenance is caller-verified against the CPU
  // render receipt, not a claim that this core function has read the live rig.
  if (localPoseGuide !== undefined) {
    const g = localPoseGuide;
    if (!isLocal || !g || typeof g !== 'object' || Array.isArray(g)
      || typeof g.file !== 'string' || !g.file.trim() || g.file.includes('\0') || /^[a-z]+:\/\//i.test(g.file)
      || !/^[a-f0-9]{64}$/.test(g.sha256 || '') || !/^[a-f0-9]{64}$/.test(g.source_rig_sha256 || '')
      || g.project_id !== projectId || g.shot_id !== shotId || g.which !== which
      || typeof g.basis !== 'string' || !g.basis.trim() || g.basis.length > 1500) {
      throw new Error('H3 localPoseGuide 必须用于 localEdit，提供本项目本镜本端点、已核图 SHA、源 rig SHA 和依据');
    }
  }
  if (!['first', 'last'].includes(which) || (!isLocal && !views?.gray) || refAbs.length > 1) throw new Error('H3 关键帧缺少合法端点/布局，或人物身份图多于一张');
  if (isLocal && !init) throw new Error('H3 localEdit 必须显式提供当前编辑底图 init');
  if (refAbs.length && !init) throw new Error('H3 人物编辑必须提供当前合成图');
  const local = (p) => {
    const file = path.isAbsolute(p) ? path.resolve(p) : resolveProjectPath(projectId, p);
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error('H3 关键帧参考图不存在：' + p);
    return file;
  };
  const roles = [];
  const add = (source, role, purpose) => {
    const file = local(source);
    roles.push({ slot: 'image' + (roles.length + 1), role, purpose, source: file, ...fingerprint(file) });
  };
  let localSpec = null;
  if (isLocal) {
    const source = local(init); localSpec = validateH3LocalEdit(localEdit, uiImageInfo(source));
    add(init, 'current', '当前原图的局部上下文裁剪，只执行明确指定的局部修正，包括指令明确要求的人物姿态改变；未明确要求改变的姿势和其他人物保持原样，机位与场景不变，不新增人物。');
    if (refAbs.length) add(refAbs[0], 'identity', '仅指定人物的身份外观，不复制身份图姿势、构图、背景或无关服装。');
    if (localPoseGuide !== undefined) {
      add(localPoseGuide.file, 'pose', '同镜同端点同机位的局部粗模姿态解释图，只解释指令指定人物的粗胸前朝向；不是身份图、完整动作图或硬控制，也不是与Picture 1逐像素配准的替换图。人物原座、位置、占员和摄像机仍以Picture 1与已核指令为准，不复制代理颜色、方块外形或缺失肢体，不推断眼神、手指和接触；未明确要求改变的姿势及其他人物不变。');
      const role = roles.at(-1), info = uiImageInfo(role.source);
      if (role.sha256 !== localPoseGuide.sha256) throw new Error('H3 localPoseGuide 图 SHA 与已核版本不一致');
      role.width = info.width; role.height = info.height;
      role.provenance = { project_id: projectId, shot_id: shotId, which, source_rig_sha256: localPoseGuide.source_rig_sha256, basis: localPoseGuide.basis, verification: 'caller-verified CPU render provenance; core checks identifiers and image bytes, not live rig' };
    }
    roles[0].model_crop = localSpec.context;
    roles[0].model_size = localSpec.workSize;
  } else if (refAbs.length) {
    add(init, 'current', '当前完整画面，只编辑指定人物，其他人物、场景、遮挡和接触保持。');
    add(refAbs[0], 'identity', '仅指定人物的脸、头发和当期服装，不复制身份图的姿势和位置。');
    add(views.gray, 'layout', '同机位布局与身体粗朝向，不保留方块人体或代理颜色。');
  } else {
    add(views.gray, 'layout', '同机位布局，转换成自然人体及真实场景，保持人物原位、姿态、遮挡。');
    if (init) add(init, 'current', '已核准场景材质与环境参考，不覆盖布局和当前人物状态。');
  }
  const runId = crypto.randomUUID();
  const runDir = rigRel(shotId, 'h3_runs', runId);
  const runAbs = resolveProjectPath(projectId, runDir);
  if (!runAbs) throw new Error('H3 关键帧快照目录无效');
  fs.mkdirSync(path.join(runAbs, 'references'), { recursive: true });
  for (const role of roles) {
    role.snapshot = path.join(runAbs, 'references', role.slot + '_' + role.role + path.extname(role.source));
    fs.copyFileSync(role.source, role.snapshot, fs.constants.COPYFILE_EXCL);
    const actual = fingerprint(role.snapshot);
    if (actual.sha256 !== role.sha256 || actual.size !== role.size) throw new Error('H3 参考源在快照期间变化：' + role.source);
  }
  if (localSpec) {
    const size = uiImageInfo(roles[0].snapshot);
    if (size.width !== localSpec.source_size.width || size.height !== localSpec.source_size.height) throw new Error('H3 localEdit 底图尺寸在快照期间变化');
  }
  const assertReferences = () => {
    checkCancelled();
    for (const role of roles) {
      const actual = fingerprint(role.snapshot);
      if (actual.sha256 !== role.sha256 || actual.size !== role.size) throw new Error('H3 关键帧参考图在提交期间变化：' + role.snapshot);
    }
  };
  const upload = deps.uploadTaskInput || uploadTaskInput;
  const generate = deps.generateTask || generateTask;
  const text = [prompt, isLocal
    ? '这是单张影视关键帧的局部上下文编辑，不是人物设定板、拼贴或三视图。Picture 1是原图局部裁剪的放大视图，只执行明确指定的局部修正，包括指令明确要求的人物姿态改变；未明确要求改变的姿势和其他人物保持原样，机位、相对构图与场景不变。工作流随后只将指定内框软边回贴到原图，模型本身没有硬遮罩。不要将裁剪重新构图成完整人物或全景。'
    : '这是单张影视关键帧的整图编辑，不是人物设定板、拼贴或三视图。仅文字限定编辑对象，不存在矩形硬遮罩。',
    ...roles.map((r, i) => '<Picture ' + (i + 1) + '>：' + r.purpose),
    visibleLiterals.length ? '【画面文字逐字清单】' + JSON.stringify(visibleLiterals) : '',
  ].filter(Boolean).join('\n');
  const result = await (deps.h3Render || h3Render)({ text, kind: 'scene', images: roles.map((r) => r.snapshot),
    outFile: 'keyframes/' + runId + '/main.png', seed, jobId, isAborted,
    strictInputs: true, overwrite: false, rewriteMaxTokens: 3000,
    ...(isLocal ? { localEdit } : {}),
  }, { ...deps, cfg,
    uploadTaskInput: async (...args) => { assertReferences(); const value = await upload(...args); assertReferences(); return value; },
    generateTask: async (...args) => { assertReferences(); return generate(...args); },
  });
  checkCancelled();
  if (!result?.file || !result.prompt || !result.workflow) throw new Error('H3 关键帧缺少实际产物或工作流回执');
  const info = uiImageInfo(result.file);
  if (isLocal && (info.width !== localSpec.source_size.width || info.height !== localSpec.source_size.height)) throw new Error('H3 localEdit 最终合成图尺寸与原图不一致，不能采用');
  if (isLocal && (JSON.stringify(result.localEdit) !== JSON.stringify(localSpec) || result.edit_scope !== 'local-pixel-composite')) throw new Error('H3 localEdit 缺少一致的实际区域回执，不能当作局部合成');
  let pixelPreservation = null;
  if (localSpec?.protection) {
    if (!result.protection_mask?.snapshot || !result.protection_mask?.sha256 || !result.protection_mask?.uploaded_name) throw new Error('H3 localEdit缺实际保护mask快照/上传证据');
    roles.push(result.protection_mask); // Composite evidence, NOT a model input.
    pixelPreservation = verifyH3LocalPixels(localSpec, roles[0].snapshot, result.file);
    fs.writeFileSync(path.join(runAbs, 'pixel-verification.json'), JSON.stringify({ ...pixelPreservation, output: { file: result.file, ...info }, source_sha256: localSpec.protection.source_sha256, protection_mask: result.protection_mask, prompt: result.prompt, prompt_id: result.prompt_id || '', workflow: result.workflow }, null, 2), { flag: 'wx' });
    if (!pixelPreservation.ok) throw new Error('H3 localEdit保护区或inner外像素变化，拒绝采用；保留输出与证据：' + runDir + '/pixel-verification.json');
  }
  const rel = rigRel(shotId, 'cand', which + '_h3_s' + seed + '_' + runId + path.extname(result.file));
  const dest = resolveProjectPath(projectId, rel);
  if (!dest) throw new Error('H3 关键帧输出路径无效');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(result.file, dest, fs.constants.COPYFILE_EXCL);
  const actual = fingerprint(dest);
  if (actual.sha256 !== info.sha256 || actual.size !== info.size) throw new Error('H3 关键帧复制期间产物变化');
  const receipt = runDir + '/receipt.json';
  const output = { rel, seed, W: info.width, H: info.height, ...actual, prompt: result.prompt, prompt_id: result.prompt_id || '',
    engine: 'h3', edit_scope: isLocal ? result.edit_scope : 'full-frame', ...(isLocal ? { localEdit: result.localEdit } : {}), workflow: result.workflow, workflow_id: result.workflow_id,
    receipt, reference_integrity: h3ReferenceIntegrity(roles), ...(pixelPreservation ? { pixel_preservation: pixelPreservation, protection_mask: result.protection_mask } : {}),
    reference_roles: roles, controls: { mode: isLocal ? 'local-edit-context' : 'semantic-layout', edge_strength: 0, depth_strength: 0 } };
  fs.writeFileSync(resolveProjectPath(projectId, receipt), JSON.stringify(output, null, 2), { flag: 'wx' });
  return output;
}
