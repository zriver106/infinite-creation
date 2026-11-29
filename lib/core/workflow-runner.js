import { transitionOfShot } from './shot-transition.js';
import { assertWorkflowVoiceReferences } from './voice-reference-contract.js';
import fs from 'node:fs';
import path from 'node:path';
import { WORKFLOWS_DIR } from './config.js';
import { Queue } from './db.js';
import { queueEnabled, runInQueue, poolOfKind } from './scheduler.js';
import { generateTask, downloadTaskOutput, freeBackend } from './backend.js';
import { logger } from './logger.js';
import { runRenderSlot, withGpuAccess } from './render-gate.js';
import { VIDEO_MODES, VIDEO_RESOLUTION_MP, videoSizeFor } from '../shared/index.js';

// 通用工作流运行器：由「工作流规格」驱动，无需逐工作流手写 builder。
// spec 结构见 lib/shared/index.js 的 WORKFLOW_SPEC_SCHEMA。
// params 键 = spec.roles 的语义角色名（positive_prompt / negative_prompt / width / height / seed / seconds / resolution / aspect_ratio / image / filename_prefix），
// 额外支持 references = [{ type:'image'|'audio'|'video', filename }]，由 spec.media 绑定。

function loadSpecSource(sourceFile) {
  const p = path.join(WORKFLOWS_DIR, sourceFile);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function cloneSpecSource(sourceFile) {
  return JSON.parse(JSON.stringify(loadSpecSource(sourceFile)));
}

const MEDIA_LOADERS = {
  image: { class: 'LoadImage', field: 'image' },
  audio: { class: 'LoadAudio', field: 'audio' },
  // H3 的 ref_videos 要 IMAGE 帧序列（音轨另走 ref_video_audios），LoadVideo 只输出 VIDEO，
  // 所以中间插一个 GetVideoComponents 拆帧（输出 0 = images，1 = audio）
  video: { class: 'LoadVideo', field: 'file', bridge: { class: 'GetVideoComponents', audioSlot: 1 } },
};

function setInput(wf, nodeId, field, value) {
  const node = wf[nodeId];
  if (!node || !node.inputs) {
    logger.warn('工作流节点不存在，跳过写入', { node: nodeId, field });
    return;
  }
  node.inputs[field] = value;
}

function isLinkRef(v) {
  return Array.isArray(v) && typeof v[0] === 'string';
}

// 删除 spec.prune 点名的节点，以及从 spec.outputs 保存节点出发不可达的节点。
// 模板里自带硬编码文件名的占位参考图/音、以及被覆盖掉 prompt 的 LLM 改写链都要清掉：
// ComfyUI 会校验整张图，留着会因「文件不存在」或改写链缺依赖而拒绝整条 prompt。
function pruneWorkflow(wf, spec) {
  for (const id of spec.prune || []) delete wf[id];
  const roots = Object.keys(wf).filter((id) => (spec.outputs || []).includes(wf[id].class_type));
  if (!roots.length) return;
  const keep = new Set();
  const stack = [...roots];
  while (stack.length) {
    const id = stack.pop();
    if (keep.has(id) || !wf[id]) continue;
    keep.add(id);
    for (const v of Object.values(wf[id].inputs || {})) {
      if (isLinkRef(v) && wf[v[0]]) stack.push(v[0]);
    }
  }
  for (const id of Object.keys(wf)) {
    if (!keep.has(id)) delete wf[id];
  }
  // 顺带清掉指向已删节点的连线，否则 ComfyUI 校验时报缺失节点
  for (const node of Object.values(wf)) {
    for (const [field, v] of Object.entries(node.inputs || {})) {
      if (isLinkRef(v) && !wf[v[0]]) delete node.inputs[field];
    }
  }
}

// 依据 spec 构建可提交的 ComfyUI 图
export function buildWorkflow(spec, params = {}) {
  const wf = cloneSpecSource(spec.sourceFile);
  const roles = spec.roles || {};
  // 规格自带的固定值（如免转录克隆必须 x_vector_only=true）：先写，params 里同键可覆盖
  for (const [key, val] of Object.entries(spec.fixed || {})) {
    const role = roles[key];
    if (role) setInput(wf, role.node, role.field, val);
  }
  for (const [key, val] of Object.entries(params)) {
    if (key === 'references') continue;
    const role = roles[key];
    if (role && val != null && val !== '') setInput(wf, role.node, role.field, mapRoleValue(role, val));
  }

  const refs = params.references;
  if (spec.media && Array.isArray(refs)) {
    bindMedia(wf, spec.media, refs);
  }
  // 没有 ResolutionSelector 的视频规格（hyperflow t2v/i2v/flf2v）只有 width/height 角色，
  // 不注入就永远用模板里的固定尺寸，与项目的分辨率/宽高比设置脱节。
  if (
    roles.width && roles.height && !roles.resolution
    && params.width == null && params.height == null
    && VIDEO_RESOLUTION_MP[params.resolution]
  ) {
    const [w, h] = videoSizeFor(params.resolution, params.aspect_ratio);
    setInput(wf, roles.width.node, roles.width.field, w);
    setInput(wf, roles.height.node, roles.height.field, h);
  }
  if (Array.isArray(params.keyframes) && params.keyframes.length) {
    injectKeyframes(wf, spec, params.keyframes);
  }
  pruneWorkflow(wf, spec);
  return wf;
}

// ic27 首尾帧衔接：keyframes = [{ filename（已上传到 ComfyUI input）, frame_idx（0=首帧，-1=尾帧） }]。
// 每张图一个 LoadImage + 一个 MiniMaxH3AddGuide，串在 spec.keyframes.conditioning 与 consumers 之间。
// 工作流规格没声明 keyframes（RunningHub / AMD GGUF 版）→ 直接报错，不静默丢掉首帧。
export const KEYFRAME_NODE_BASE = 3000;
export function injectKeyframes(wf, spec, keyframes) {
  const kc = spec.keyframes;
  if (!kc) throw new Error('当前视频工作流（' + (spec.id || spec.kind) + '）不支持首/尾帧锚定；请切到本地 MiniMax H3（minimax_h3_r2v）或清空本镜首帧槽位');
  for (const ref of [kc.conditioning, kc.latent, kc.vae]) {
    if (!wf[ref[0]]) throw new Error('工作流缺少首帧锚定所需节点：' + ref[0]);
  }
  let positive = kc.conditioning;
  keyframes.forEach((kf, i) => {
    // 承接上一镜 22 帧（lead-in.js）：片段 = LoadVideo → GetVideoComponents（帧批次 + 音频）→ AddGuide（vae + audio_vae）
    if (kf && kf.clip) {
      if (!kc.audioVae || !wf[kc.audioVae[0]]) throw new Error('当前视频工作流不支持片段 + 声音锚定（规格缺 keyframes.audioVae）');
      const loadId = String(KEYFRAME_NODE_BASE + 100 + i * 3);
      const compId = String(KEYFRAME_NODE_BASE + 101 + i * 3);
      const guideId = String(KEYFRAME_NODE_BASE + 102 + i * 3);
      wf[loadId] = { inputs: { file: kf.clip }, class_type: 'LoadVideo', _meta: { title: 'IC 承接上一镜片段' } };
      wf[compId] = { inputs: { video: [loadId, 0] }, class_type: 'GetVideoComponents', _meta: { title: 'IC 承接片段拆帧和声音' } };
      wf[guideId] = {
        inputs: { positive, latent: kc.latent, vae: kc.vae, audio_vae: kc.audioVae, image: [compId, 0], audio: [compId, 1], frame_idx: Number.isFinite(Number(kf.frame_idx)) ? Math.trunc(Number(kf.frame_idx)) : 0 },
        class_type: 'MiniMaxH3AddGuide',
        _meta: { title: 'IC 锚定承接片段' },
      };
      positive = [guideId, 0];
      return;
    }
    if (!kf || !kf.filename) throw new Error('首/尾帧缺少已上传的文件名');
    const loadId = String(KEYFRAME_NODE_BASE + i * 2);
    const guideId = String(KEYFRAME_NODE_BASE + i * 2 + 1);
    wf[loadId] = { inputs: { image: kf.filename }, class_type: 'LoadImage', _meta: { title: 'IC ' + (kf.frame_idx === -1 ? '尾帧' : '首帧') } };
    wf[guideId] = {
      inputs: { positive, latent: kc.latent, vae: kc.vae, image: [loadId, 0], frame_idx: Number.isFinite(Number(kf.frame_idx)) ? Math.trunc(Number(kf.frame_idx)) : 0 },
      class_type: 'MiniMaxH3AddGuide',
      _meta: { title: 'IC 锚定' + (kf.frame_idx === -1 ? '尾帧' : '首帧') },
    };
    positive = [guideId, 0];
  });
  for (const c of kc.consumers || []) setInput(wf, c.node, c.field, positive);
}

// role.map：把应用层的枚举值翻译成目标节点认识的枚举（如 '16:9' → '16:9 (Widescreen)'、'480P' → 0.5）
// role.frames：秒 → 帧数，24 fps 且对齐 17n+5（H3 的 length 步进 17），与旧 r2v 工作流里
// ComfyMathExpression 的 `max(5, round(a*24)) + (5 - (max(5, round(a*24)) % 17)) % 17` 逐位一致
function mapRoleValue(role, val) {
  if (role.frames) {
    const f = Math.max(5, Math.round(Number(val) * 24));
    // (5 - f % 17) 可能为负，JS 的 % 会保留符号，先加 17 再取模才能对齐到 17n+5
    return f + ((5 - (f % 17) + 17) % 17);
  }
  return role.map && role.map[val] !== undefined ? role.map[val] : val;
}

function bindMedia(wf, media, references) {
  // 固定媒体槽（hyperflow i2v 的 first_frame / flf2v 的 first_frame+last_frame / 数字人的图+音频）：
  // 槽位按顺序消费引用；slot.type 指定类型时只匹配该类型（缺省则按顺序取下一个），
  // 缺引用时把该槽的 loader 节点整个删掉，多余引用无处可放、直接丢弃。
  if (media.slots) {
    const queue = (references || []).slice();
    media.slots.forEach((slot) => {
      const idx = slot.type ? queue.findIndex((r) => r.type === slot.type) : 0;
      const ref = idx >= 0 ? queue.splice(idx, 1)[0] : null;
      if (ref) setInput(wf, slot.node, slot.field, ref.filename);
      else delete wf[slot.node];
    });
    return;
  }
  const targetNode = wf[media.targetNode];
  if (!targetNode?.inputs) throw new Error('工作流缺少 media 承载节点：' + media.targetNode);
  const inputs = targetNode.inputs;
  // 两种字段命名：mediaField/typeField 是「第 n 个媒体 + 第 n 个类型」；fieldsByType 是按类型各有前缀
  // （MiniMax H3 的 Autogrow 输入：ref_images.ref_image_0 / ref_audios.ref_audio_0 …，各自独立编号）
  const fieldsByType = media.fieldsByType || null;
  const mediaField = media.mediaField || 'media_';
  const typeField = media.typeField ?? 'media_type_';
  const fieldPrefixes = (type) => {
    const v = fieldsByType?.[type];
    if (!v) return null;
    return Array.isArray(v) ? v : [v];
  };
  // 记录模板自带的占位 loader 节点，供后面清理（模板如 LoadAudio/LoadImage 带硬编码文件名）
  const originalLoaders = new Set();
  for (const arr of Object.values(media.reusePool || {})) for (const n of arr) originalLoaders.add(String(n));
  // 清理旧 media 字段
  const allPrefixes = fieldsByType
    ? [...new Set(Object.values(fieldsByType).flatMap((v) => (Array.isArray(v) ? v : [v])))]
    : [mediaField, typeField].filter(Boolean);
  for (const k of Object.keys(inputs)) {
    if (k === 'media' || allPrefixes.some((p) => k.startsWith(p))) delete inputs[k];
  }

  const loaders = media.loaders || MEDIA_LOADERS;
  const reusePool = media.reusePool || { image: [], audio: [], video: [] };
  const usedCount = { image: 0, audio: 0, video: 0 };
  const usedNodes = new Set();

  references.forEach((ref, i) => {
    const n = i + 1;
    const type = loaders[ref.type] ? ref.type : 'image';
    const loader = loaders[type];
    const pool = reusePool[type] || [];
    const prefixes = fieldPrefixes(type);
    // 该工作流不支持这种媒体类型（如只给图片槽的 r2v 收到 video）：跳过，不占编号
    if (fieldsByType && !prefixes.length) return;
    let nodeId;
    if (usedCount[type] < pool.length) {
      nodeId = pool[usedCount[type]];
      setInput(wf, nodeId, loader.field, ref.filename);
      usedNodes.add(nodeId);
    } else {
      nodeId = String(1000 + i);
      wf[nodeId] = { inputs: { [loader.field]: ref.filename }, class_type: loader.class, _meta: { title: loader.class } };
      usedNodes.add(nodeId);
    }
    usedCount[type]++;
    // 需要桥接的 loader（LoadVideo → GetVideoComponents）：帧走主前缀，音轨走 videoAudio 前缀
    let src = nodeId;
    if (loader.bridge) {
      src = String(2000 + i);
      wf[src] = { inputs: { video: [nodeId, 0] }, class_type: loader.bridge.class, _meta: { title: loader.bridge.class } };
    }
    if (prefixes) {
      // 按类型各自编号，编号从 0 起（对应 ref_images.ref_image_0）
      for (const prefix of prefixes) inputs[prefix + (usedCount[type] - 1)] = [src, 0];
      const audioPrefixes = fieldPrefixes('videoAudio');
      if (loader.bridge?.audioSlot != null && audioPrefixes) {
        for (const p of audioPrefixes) inputs[p + (usedCount[type] - 1)] = [src, loader.bridge.audioSlot];
      }
    } else {
      inputs[mediaField + n] = [nodeId, 0];
      if (typeField) inputs[typeField + n] = type;
    }
  });

  // 删除未再引用的模板占位 loader 节点（避免 ComfyUI 校验模板里的占位音/图导致整图被拒）
  for (const nodeId of originalLoaders) {
    if (!usedNodes.has(nodeId) && wf[nodeId]) delete wf[nodeId];
  }
}

// —— 生成维护：所有 ComfyUI 生成共用的显存释放计数 ——
// AMD Dynamic VRAM 的显存累积退化不只在视频生成触发：文生图/图生图/换装/音色连续生成同样会逐步变慢
//（Comfy-Org/comfyui #13087、patientx-cfz/comfyui-rocm #114），所以在 runWorkflow（全部渲染任务的
// 必经出口）统一计数：每成功/失败跑完 N 个生成任务调一次 ComfyUI /free。
// /free 的清理实际发生在下一个任务跑完后（flag 机制），所以「每 N 个生成清一次」正好让下一批从头开始。
// N=0 / 未配置 = 关闭。读取优先新键 freeAfterEvery，兼容旧键 videoFreeAfterEvery。
// 计数器挂在 globalThis：Next 会为不同 route 各打包一份本模块，模块级变量在多个实例间不共享，
// 各自计数会让「每 N 个生成清一次」的实际频率漂移（与 job-runner / ws 的共享状态同一处置）。
const freeState = (globalThis.__icRendersSinceFree = globalThis.__icRendersSinceFree || { n: 0 });
export async function maybeFreeComfy(cfg) {
  const N = Number(cfg.generation?.freeAfterEvery ?? cfg.generation?.videoFreeAfterEvery) || 0;
  if (N <= 0) return;
  freeState.n += 1;
  if (freeState.n < N) return;
  freeState.n = 0;
  try {
    await freeBackend(cfg);
    logger.info('已调用 ComfyUI /free 释放显存（每 ' + N + ' 个生成任务一次）');
  } catch (e) {
    logger.warn('调用 ComfyUI /free 失败，继续生成（不影响当前结果）', { error: e.message });
  }
}

// 生成并返回 { prompt_id, outputs, kind }，kind 取 spec.outputs 对应的产物类别
//
// 这里是**所有渲染的唯一收口点**，所以渲染槽位在这里获取（而不是在各个工具里）：
// 一次提交占一个槽，槽位上限由 lib/core/render-gate.js 的 concurrencyLimit() 决定
// （RunningHub = runninghubConcurrency，本地 ComfyUI 恒为 1）。
// 调用方通过 opts 传 jobId / unitId / isAborted，用于排队归属与取消。
//
// 双队列硬条件：整次「提交 → 等完成 → /free 计数」包在 withGpuAccess 里。文本通道（只拆分镜 job）
// 走到这里会先按次重新拿任务闸门（与出片 job 同一把），再拿渲染项闸门——锁顺序与出片 job 一致；
// 文本 job 的 MCP 子进程直接拒绝。出片 job / 其它调用方原样执行。
export function runWorkflow(cfg, spec, params, opts = {}) {
  // Build and inspect the actual payload before acquiring GPU access. Pass that same
  // object through the queue so the checked binding cannot be rebuilt differently.
  const checkedWorkflow = params.voice_reference_contract ? buildWorkflow(spec, params) : null;
  if (checkedWorkflow) assertWorkflowVoiceReferences(checkedWorkflow, spec, params);
  return withGpuAccess(() => runWorkflowInner(cfg, spec, params, opts, checkedWorkflow), { jobId: opts.jobId, what: 'ComfyUI 工作流 ' + (spec?.id || spec?.kind || '') });
}

async function runWorkflowInner(cfg, spec, params, opts = {}, checkedWorkflow = null) {
  try {
    const wf = checkedWorkflow || buildWorkflow(spec, params);
    // RunningHub 云端：每一次真正的生成都进公平队列（按用户轮转、按池保底），
    // 而不是让整条流水线占住槽位。本地 ComfyUI 保持原来的整批串行闸门（见 job-runner）。
    let result;
    const kind = spec?.kind || '';
    if (queueEnabled(cfg)) {
      result = await runInQueue(
        {
          jobId: opts.jobId,
          projectId: opts.projectId,
          pool: poolOfKind(spec?.kind),
          kind,
          chapter: opts.chapter || '',
          subject: opts.subject || '',
          isAborted: opts.isAborted,
          onQueue: opts.onQueue,
          waitMaxMs: opts.queueTimeoutMs,
          dedupeKey: opts.dedupeKey || '',
          payload: { spec: spec?.id || '', kind: spec?.kind || '' },
        },
        (item) =>
          generateTask(cfg, wf, {
            ...opts,
            // 记下远端 taskId：停止/对账时要用（取消走 runninghubCancel）
            onSubmitted: (pid) => {
              Queue.setRemote(item.id, pid);
              if (opts.onSubmitted) opts.onSubmitted(pid);
            },
          }),
      );
    } else {
      // 本地 ComfyUI：渲染项级闸门，保证同一时刻只有一个提交；
      // 任务级串行由 job-runner 的 runExclusiveVideo 负责。
      result = await runRenderSlot(
        () => generateTask(cfg, wf, opts),
        { jobId: opts.jobId, unitId: opts.unitId, isAborted: opts.isAborted, onQueue: opts.onQueue },
      );
    }
    const { prompt_id, outputs } = result;
    return { prompt_id, outputs };
  } finally {
    // 无论成功失败都计数：失败的残留更值得清
    await maybeFreeComfy(cfg);
  }
}

// 从 outputs 里挑出目标类别（image/video/audio）
export function pickOutput(outputs, kind) {
  return outputs.find((o) => o.kind === kind);
}

export async function downloadToFile(cfg, out, localAbsPath) {
  const buf = await downloadTaskOutput(cfg, out);
  fs.mkdirSync(path.dirname(localAbsPath), { recursive: true });
  fs.writeFileSync(localAbsPath, buf);
  return localAbsPath;
}

// 分镜未显式指定 mode 时的确定性推断兜底。
// 2026-11-17 起不再根据「1~2 张参考图、无音视频」推断为首尾帧 / 图生。
// 已知事故：空 mode + 1 张人物图 + 1 张场景图 → H3 mode=image，场景图被当成尾帧。
// 规则：
//  - 显式 mode（且在 VIDEO_MODES 值域内）由 resolveShotVideoMode 直用
//  - 未显式指定、但分镜同时带了用户上传的 first_frame_path 与 last_frame_path → first_last
//  - 0 媒体 → text（文生；不再把空素材推断成 image）
//  - 其余（含 1~2 张人物/场景/道具参考图）→ reference
export function resolveShotVideoMode(shot) {
  if (transitionOfShot(shot).type === 'cut') return 'reference';
  const mode = shot && shot.mode != null ? String(shot.mode) : '';
  if (mode && VIDEO_MODES.includes(mode)) return mode;
  // ic27：卡片首/尾帧槽位（first_frame_source / last_frame_source 非空）是叠加在参考图上的锚定，不是 first_last 两图模式
  if (shot && shot.first_frame_path && shot.last_frame_path && !shot.first_frame_source && !shot.last_frame_source) return 'first_last';
  return '';
}

export function inferVideoMode(references) {
  const refs = Array.isArray(references) ? references : [];
  const hasMedia = refs.some((r) => r && (r.type === 'image' || r.type === 'video' || r.type === 'audio' || r.filename));
  if (!hasMedia) return 'text';
  return 'reference';
}
