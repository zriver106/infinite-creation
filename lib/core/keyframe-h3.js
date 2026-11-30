import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { h3Render } from './h3-thread.js';
import { generateTask, uploadTaskInput } from './backend.js';
import { resolveProjectPath } from './refs.js';
import { rigRel } from './camera-rig.js';
import { uiImageInfo } from './ui-master.js';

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

/** Explicit H3 full-frame editing route. Never pretends to apply Qwen's mask. */
export async function generateH3Keyframe(cfg, projectId, shotId, which, views, {
  prompt, refAbs = [], seed = 7, jobId, isAborted, init = '', visibleLiterals = [], deps = {},
} = {}) {
  const checkCancelled = () => { if (isAborted?.()) throw new Error('H3 关键帧已取消'); };
  checkCancelled();
  if (!Number.isFinite(Number(seed))) throw new Error('H3 关键帧 seed 无效');
  seed = Number(seed);
  if (!['first', 'last'].includes(which) || !views?.gray || refAbs.length > 1) throw new Error('H3 关键帧缺少合法端点/布局，或人物身份图多于一张');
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
  if (refAbs.length) {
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
  const assertReferences = () => {
    checkCancelled();
    for (const role of roles) {
      const actual = fingerprint(role.snapshot);
      if (actual.sha256 !== role.sha256 || actual.size !== role.size) throw new Error('H3 关键帧参考图在提交期间变化：' + role.snapshot);
    }
  };
  const upload = deps.uploadTaskInput || uploadTaskInput;
  const generate = deps.generateTask || generateTask;
  const text = [prompt, '这是单张影视关键帧的整图编辑，不是人物设定板、拼贴或三视图。仅文字限定编辑对象，不存在矩形硬遮罩。',
    ...roles.map((r, i) => '<Picture ' + (i + 1) + '>：' + r.purpose),
    visibleLiterals.length ? '【画面文字逐字清单】' + JSON.stringify(visibleLiterals) : '',
  ].filter(Boolean).join('\n');
  const result = await (deps.h3Render || h3Render)({ text, kind: 'scene', images: roles.map((r) => r.snapshot),
    outFile: 'keyframes/' + runId + '/main.png', seed, jobId, isAborted,
    strictInputs: true, overwrite: false, rewriteMaxTokens: 3000,
  }, { ...deps, cfg,
    uploadTaskInput: async (...args) => { assertReferences(); const value = await upload(...args); assertReferences(); return value; },
    generateTask: async (...args) => { assertReferences(); return generate(...args); },
  });
  checkCancelled();
  if (!result?.file || !result.prompt || !result.workflow) throw new Error('H3 关键帧缺少实际产物或工作流回执');
  const info = uiImageInfo(result.file);
  const rel = rigRel(shotId, 'cand', which + '_h3_s' + seed + '_' + runId + path.extname(result.file));
  const dest = resolveProjectPath(projectId, rel);
  if (!dest) throw new Error('H3 关键帧输出路径无效');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(result.file, dest, fs.constants.COPYFILE_EXCL);
  const actual = fingerprint(dest);
  if (actual.sha256 !== info.sha256 || actual.size !== info.size) throw new Error('H3 关键帧复制期间产物变化');
  const receipt = runDir + '/receipt.json';
  const output = { rel, seed, W: info.width, H: info.height, ...actual, prompt: result.prompt, prompt_id: result.prompt_id || '',
    engine: 'h3', edit_scope: 'full-frame', workflow: result.workflow, workflow_id: result.workflow_id,
    receipt, reference_integrity: h3ReferenceIntegrity(roles),
    reference_roles: roles, controls: { mode: 'semantic-layout', edge_strength: 0, depth_strength: 0 } };
  fs.writeFileSync(resolveProjectPath(projectId, receipt), JSON.stringify(output, null, 2), { flag: 'wx' });
  return output;
}
