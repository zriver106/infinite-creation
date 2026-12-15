// 场景多视角编排（手册 13 号第六、八节；总导 11-28）：一个地点从母本到「场景多视角总图」+「镜头机位场景图」入库。
//   ① 机位表：四角俯视总览 O1–O4（core/scene-mv overviewCams）+ 本地点各镜 camera_rig.first（没落机位的先 planRig）。
//   ② Blender 白模（tools/scene_render/run_whitebox.py，材质底色模式）：各机位单张 + 平面/正/左/右正交。CPU，不占 GPU。
//   ③ 白模对照母本：机位过 validateRig、白模图确实渲出来（不是空图）才往下走。
//   ④ H3-Image 美术加工：白模当编辑输入，不喂材质参考图，材质写在提示词（母本 finish）；逐面写墙和门窗（viewNote）。
//   ⑤ 逐张和白模比结构（视觉模型审）：不过按毛病修——实墙补窗 → 同模型二次编辑抹窗；取景被拉远 → 白模编码起步、只重画一部分；其余换种子。最多 4 次。
//   ⑥ 统一调色（以 O1 为准，只校色温）→ ⑦ 四角总览 + 平面图合成总图（3+2）。
//   ⑧ 入库：过审的写 _审过记录.json，资产库里建 / 更新「<地点>·多视角总图」「<地点>·第N章第M镜机位场景图」（params.kind 区分）。
// 出片时 refs.js 只认过审记录里登记过、文件大小对得上的图；没过审的不送，也不准绑（shot-write 硬检查）。
import fs from 'node:fs';
import { loadBlocking } from '../core/blocking.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Shots, Assets, Jobs, imageToDataUrl, projectDir } from '../core/index.js';
import { nextRun, runSeed } from '../core/seed.js';
import { getSceneMaster } from '../core/scene-master.js';
import { rigOf, validateRig, nearBlockRatio, NEAR_BLOCK_MAX, dirOf } from '../core/camera-rig.js';
import { rigPython, masterFileFor } from '../core/scene-render.js';
import { generateTask, uploadTaskInput, downloadTaskOutput } from '../core/backend.js';
import { getDefaultSpecById } from '../core/workflow-specs.js';
import { buildWorkflow } from '../core/workflow-runner.js';
import { buildVisionUserMessage, extractJson } from '../core/llm.js';
import { mvDir, mvRel, overviewCams, shotCam, artPrompt, layoutNote, featureNote, countHint, wallFixPrompt, loadAccepted, saveAccepted, finishText, MV_KIND, siteRefsFor, reusePlan, siteShotRef, ensureFeaturesEn, findReuse, ensurePalette, pickAnchor, hasSiteAccepted } from '../core/scene-mv.js';
import { runFfmpeg } from '../core/ffmpeg.js';
import { brainChat } from './brain.js';
import { sceneMasterOfShot, planRig, viewNote } from './keyframe-rig.js';
import { projOne, anchorShell, autoAnchorCams } from './scene-proj.js';

export const SCENE_MV_JOB = 'scene-mv';
// 白模几何版本：建模逻辑改了（例如 12-04 实门做出门框、门扇、中缝、把手）就加 1，旧白模按新几何重渲
export const WHITEBOX_VER = 5;   // 3：材质底色按母本主材（SM_PALETTE）；4：材质光照层吊顶补光；5：玻璃深色、门和墙拉开亮度
const TOOLS = path.join(process.cwd(), 'tools', 'scene_render');
const arr = (x) => (Array.isArray(x) ? x : []);

export function runPy(py, args, { timeoutMs = 1_800_000, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(py, ['-X', 'utf8', ...args], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', ...env } });
    let out = ''; let err = '';
    const t = setTimeout(() => { try { child.kill(); } catch {} reject(new Error('超时（' + Math.round(timeoutMs / 1000) + ' 秒）：' + path.basename(args[0]))); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(t); reject(new Error('启动 python 失败（' + py + '）：' + e.message)); });
    child.on('close', (code) => { clearTimeout(t); if (code !== 0) reject(new Error(path.basename(args[0]) + ' 失败（退出码 ' + code + '）：' + (err || out).slice(-1200))); else resolve(out); });
  });
}

/** 本地点的分镜（没作废的），可按 shotIds / chapters 收窄。 */
export function shotsOfScene(projectId, sceneId, { shotIds = null, chapters = null } = {}) {
  return Shots.listInNarrativeOrder(projectId).filter((s) => s.status !== 'obsolete'
    && (!shotIds || shotIds.includes(s.id))
    && (!chapters || chapters.includes(s.chapter))
    && (() => { const r = rigOf(s); if (r && r.scene_id) return r.scene_id === sceneId; const m = sceneMasterOfShot(projectId, s); return !!m && m.scene_id === sceneId; })());
}

// —— H3-Image 编辑一张（走 backend.generateTask：GPU 闸门 + 端点池，和出片同一套排队）——
export async function h3Edit(cfg, inAbs, outAbs, prompt, { seed = 7, denoise = 1, megapixels = 1.0, jobId, isAborted, deps = {}, mask = '', extra = [] } = {}) {
  const gen = deps.generateTask || generateTask; const up = deps.uploadTaskInput || uploadTaskInput; const dl = deps.downloadTaskOutput || downloadTaskOutput;
  const spec = getDefaultSpecById('minimax_h3_image_edit');
  const tag = 'ic_mv_' + crypto.randomBytes(4).toString('hex');
  const image = await up(cfg, inAbs, tag + path.extname(inAbs).toLowerCase());
  const wf = buildWorkflow(spec, { positive_prompt: prompt, image, seed, filename_prefix: 'ic_scene_mv/' + tag });
  if (wf['56'] && wf['56'].inputs) wf['56'].inputs['resize_type.megapixels'] = megapixels;   // 原工作流 4MP 太慢；白模 1280×720 ≈ 0.9MP
  if (denoise < 1 && wf['38'] && wf['48']) {   // 取景被拉远时：白模编码当起点，只重画一部分，保住机位
    wf['90'] = { class_type: 'VAEEncode', inputs: { pixels: ['48', 0], vae: ['31', 0] } };
    wf['38'].inputs.latent_image = ['90', 0]; wf['38'].inputs.denoise = denoise;
  }
  // 只在遮罩里重画（白＝重画）：起图编码当底，遮罩外原样保留（12-05 家具区按位置重画）
  if (mask && wf['38'] && wf['48']) {
    const mn = await up(cfg, mask, tag + '_mask' + path.extname(mask).toLowerCase());
    if (!wf['90']) { wf['90'] = { class_type: 'VAEEncode', inputs: { pixels: ['48', 0], vae: ['31', 0] } }; }
    wf['91'] = { class_type: 'LoadImage', inputs: { image: mn } };
    wf['92'] = { class_type: 'ImageToMask', inputs: { image: ['91', 0], channel: 'red' } };
    wf['93'] = { class_type: 'SetLatentNoiseMask', inputs: { samples: ['90', 0], mask: ['92', 0] } };
    wf['38'].inputs.latent_image = ['93', 0]; wf['38'].inputs.denoise = denoise;
  }
  // 附加参考图：images.image_2、image_3 …（提示词里是 Picture 2、Picture 3）
  let n = 2;
  for (const ex of (Array.isArray(extra) ? extra : []).filter((x) => x && fs.existsSync(x))) {
    if (!wf['32']) break;
    const en = await up(cfg, ex, tag + '_ref' + n + path.extname(ex).toLowerCase());
    const k = String(100 + n);
    wf[k] = { class_type: 'LoadImage', inputs: { image: en } };
    wf[k + '1'] = { class_type: 'ResizeImageMaskNode', inputs: { resize_type: 'scale total pixels', 'resize_type.megapixels': 1.0, scale_method: 'area', input: [k, 0] } };
    wf['32'].inputs['images.image_' + n] = [k + '1', 0];
    n++;
  }
  const r = await gen(cfg, wf, { jobId, isAborted });
  const img = (r.outputs || []).find((o) => /\.(png|jpe?g|webp)$/i.test(o.filename || ''));
  if (!img) throw new Error('H3-Image 没有产出图片');
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, await dl(cfg, img));
  return outAbs;
}

/** 以画面中心推进裁切（焦段变长 = 视场按比例变窄），再缩回原尺寸。crop=1 原样复制。 */
export async function cropZoom(inAbs, outAbs, crop = 1) {
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  if (!(crop < 0.999)) { fs.copyFileSync(inAbs, outAbs); return outAbs; }
  const f = Math.max(0.2, Math.min(1, crop));
  await runFfmpeg(['-y', '-i', inAbs, '-vf', 'crop=trunc(iw*' + f + '/2)*2:trunc(ih*' + f + '/2)*2,scale=1280:720:flags=lanczos', '-frames:v', '1', outAbs]);
  return outAbs;
}

// —— Qwen-Image-Edit-2511 ＋ DiffSynth 深度 / 线稿 ControlNet（站位 12-04：H3-Image 图生图锁不住几何，11 镜 6 次都不过；
//    手册 13 号五·五：正解是 ControlNet）。几何由白模的深度图、线稿锁死；材质和陈设照参考图（同地点已过站位验收、机位最近的一镜 ＋ 总图），
//    不再只靠提示词。8189 上有 qwen_image_{depth,canny}_diffsynth_controlnet 两个 model patch 和 Edit-2511 Lightning 4 步 LoRA。——
export const QWEN_CN = Object.freeze({ unet: 'qwen_image_edit_2511_fp8mixed.safetensors', clip: 'qwen_2.5_vl_7b_fp8_scaled.safetensors', vae: 'qwen_image_vae.safetensors',
  lora: 'Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors', depth: 'qwen_image_depth_diffsynth_controlnet.safetensors', canny: 'qwen_image_canny_diffsynth_controlnet.safetensors',
  steps: 4, depthStrength: 0.9, edgeStrength: 0.6, shift: 3.1 });
/** 纯函数：拼 API 格式工作流。depth / edge / refs 是已上传到 ComfyUI 的文件名；refs 最多 2 张（参考镜、总图）。 */
export function qwenCnWorkflow({ prompt, depth, edge, refs = [], seed = 7, width = 1280, height = 720, prefix = 'ic_scene_mv/cn', opt = {} }) {
  const o = { ...QWEN_CN, ...opt };
  const wf = {
    1: { class_type: 'UNETLoader', inputs: { unet_name: o.unet, weight_dtype: 'default' } },
    2: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: o.lora, strength_model: 1 } },
    3: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['2', 0], shift: o.shift } },
    4: { class_type: 'CFGNorm', inputs: { model: ['3', 0], strength: 1 } },
    5: { class_type: 'VAELoader', inputs: { vae_name: o.vae } },
    6: { class_type: 'CLIPLoader', inputs: { clip_name: o.clip, type: 'qwen_image', device: 'default' } },
    10: { class_type: 'LoadImage', inputs: { image: depth } },
    11: { class_type: 'ModelPatchLoader', inputs: { name: o.depth } },
    12: { class_type: 'QwenImageDiffsynthControlnet', inputs: { model: ['4', 0], model_patch: ['11', 0], vae: ['5', 0], image: ['10', 0], strength: o.depthStrength } },
    20: { class_type: 'LoadImage', inputs: { image: edge } },
    21: { class_type: 'ModelPatchLoader', inputs: { name: o.canny } },
    22: { class_type: 'QwenImageDiffsynthControlnet', inputs: { model: ['12', 0], model_patch: ['21', 0], vae: ['5', 0], image: ['20', 0], strength: o.edgeStrength } },
    40: { class_type: 'EmptySD3LatentImage', inputs: { width, height, batch_size: 1 } },
    50: { class_type: 'KSampler', inputs: { model: ['22', 0], positive: ['31', 0], negative: ['33', 0], latent_image: ['40', 0], seed, steps: o.steps, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
    51: { class_type: 'VAEDecode', inputs: { samples: ['50', 0], vae: ['5', 0] } },
    9: { class_type: 'SaveImage', inputs: { images: ['51', 0], filename_prefix: prefix } },
  };
  const pos = { clip: ['6', 0], prompt, vae: ['5', 0] };
  refs.slice(0, 2).forEach((name, i) => {
    const n = 60 + i * 2;
    wf[n] = { class_type: 'LoadImage', inputs: { image: name } };
    wf[n + 1] = { class_type: 'ImageScaleToTotalPixels', inputs: { image: [String(n), 0], upscale_method: 'lanczos', megapixels: 1, resolution_steps: 1 } };
    pos['image' + (i + 1)] = [String(n + 1), 0];
  });
  wf[30] = { class_type: 'TextEncodeQwenImageEditPlus', inputs: pos };
  wf[31] = { class_type: 'FluxKontextMultiReferenceLatentMethod', inputs: { conditioning: ['30', 0], reference_latents_method: 'index_timestep_zero' } };
  wf[32] = { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['6', 0], prompt: '', vae: ['5', 0] } };
  wf[33] = { class_type: 'FluxKontextMultiReferenceLatentMethod', inputs: { conditioning: ['32', 0], reference_latents_method: 'index_timestep_zero' } };
  return Object.fromEntries(Object.entries(wf).map(([k, v]) => [String(k), v]));
}
/** 参考图怎么用的那句（有参考图才加）。 */
export function cnRefNote(n) {
  if (!n) return '';
  return ' Image 1' + (n > 1 ? ' and image 2 show' : ' shows') + ' this same room already approved from other camera positions: copy their floor, wall finish, wall features (alcoves, lift lobby, feature walls), furniture, decor and colours exactly, so this view looks like the same room. Do not copy their camera angle or framing; the structure and framing come only from the control images. No people, no readable text, no logo.';
}
export async function qwenCnEdit(cfg, { depthAbs, edgeAbs, refAbs = [], outAbs, prompt, seed = 7, width = 1280, height = 720, jobId, isAborted, deps = {} }) {
  const gen = deps.generateTask || generateTask; const up = deps.uploadTaskInput || uploadTaskInput; const dl = deps.downloadTaskOutput || downloadTaskOutput;
  const tag = 'ic_mvcn_' + crypto.randomBytes(4).toString('hex');
  const depth = await up(cfg, depthAbs, tag + '_d.png');
  const edge = await up(cfg, edgeAbs, tag + '_e.png');
  const refs = [];
  for (const [i, r] of refAbs.filter((x) => x && fs.existsSync(x)).slice(0, 2).entries()) refs.push(await up(cfg, r, tag + '_r' + i + path.extname(r).toLowerCase()));
  const wf = qwenCnWorkflow({ prompt: prompt + cnRefNote(refs.length), depth, edge, refs, seed, width, height, prefix: 'ic_scene_mv/' + tag, opt: (cfg && cfg.sceneMv && cfg.sceneMv.qwenCn) || {} });
  const r = await gen(cfg, wf, { jobId, isAborted });
  const img = (r.outputs || []).find((o) => /\.(png|jpe?g|webp)$/i.test(o.filename || ''));
  if (!img) throw new Error('Qwen ControlNet 没有产出图片');
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, await dl(cfg, img));
  return outAbs;
}

// —— 审图：美术图 vs 同机位白模 ——
export const MV_REVIEW_KEYS = Object.freeze(['framing', 'structure', 'openings', 'clean', 'material']);
export function mvReviewPrompt(M, cam, walls, { hasRef = false } = {}) {
  return [
    '你是场景美术审图员，只看图、按下面五条判，任何一条不过就整张不过。图 1 是待审的美术图，图 2 是同一机位从空间母本渲出的白模（结构、取景以它为准）。场景：' + (M.name || '') + '。',
    '1. 取景（framing）：机位、朝向、取景范围、透视和白模一致；拉远成全景、换了角度、裁掉白模里的主体，都不过。',
    '2. 结构（structure）：墙、门、窗、桌椅、柜台、柱子、吊灯这些大件的数量、位置、朝向和白模一致；多出或少掉大件、桌椅转了方向，都不过。小摆设不算。白模里每个体块是什么，按第 3 条列的陈设名称和画面位置认（例如那里写着酒水备餐柜，白模的棕色长方体画成带酒格的柜子就是对的），不按形状猜成别的东西；第 3 条写了某面墙在画面哪一侧，以它为准。',
    '3. 门窗（openings）：画面里每面墙是什么照下面这段为准：' + (walls || '（室外场景：只核门和大件）') + ' 实墙上出现窗、玻璃外是室外景，都不过。',
    '4. 干净（clean）：画面里没有人，没有可读文字、招牌字、logo。',
    '5. 材质和陈设（material）：材质和档次符合：' + finishText(M) + '。明显不符（例如写字楼画成酒店、档次明显不对）才不过。' + (hasRef ? '图 3 是同一地点已经过站位验收的一张（机位相近时优先）：地面、墙面、家具的材质和颜色要和它一致（例如它是红底花纹地毯，这张却是米色地面，或者地面整体偏暖黄，就不过）；两张都看得到的墙面造型和陈设（电梯厅口、壁龛、背景墙、花艺台、沙发组）要一样，一张是电梯厅、一张成了木饰面壁龛，就不过；母本里写圆形的件画成方的，算结构不过。还要比细节和写实度：地毯纹样、吊顶造型和灯带、墙面硬包分格和木线、椅子造型都要和它一样细，平涂一块颜色、黑色平板吊顶、方块椅子这种 CG 感明显的，放在它旁边切过去会跳，就不过。' : '明显是平涂 CG（地面一块纯色没有纹样、吊顶是黑色平板、家具是方块）也不过。'),
    '只输出 JSON：{"verdict":"pass|fail","items":[{"key":"framing|structure|openings|clean|material","ok":true|false,"note":"一句话，写在画面哪里、错成什么"}]}',
  ].join('\n');
}
export function normalizeMvReview(raw) {
  const items = arr(raw && raw.items);
  const byKey = new Map(items.filter((x) => x && MV_REVIEW_KEYS.includes(x.key)).map((x) => [x.key, { key: x.key, ok: x.ok === true, note: String(x.note || '') }]));
  const out = MV_REVIEW_KEYS.map((k) => byKey.get(k) || { key: k, ok: false, note: '审图没给这一项的结论' });
  return { verdict: out.every((x) => x.ok) ? 'pass' : 'fail', items: out, failed: out.filter((x) => !x.ok).map((x) => x.key) };
}
const dataUrl = (abs) => { const im = abs && fs.existsSync(abs) ? imageToDataUrl(abs) : null; return im ? 'data:' + im.mimeType + ';base64,' + im.data : ''; };
export async function reviewMvImage(cfg, M, cam, walls, artAbs, whiteAbs, deps = {}, refAbs = '') {
  const chat = deps.brainChat || brainChat;
  const r = await chat(cfg, [
    { role: 'system', content: '你是场景美术审图员。严格按给出的五条判，只输出 JSON。' },
    buildVisionUserMessage(mvReviewPrompt(M, cam, walls, { hasRef: !!refAbs }), [dataUrl(artAbs), dataUrl(whiteAbs), refAbs ? dataUrl(refAbs) : ''].filter(Boolean)),
  ], { json: true, temperature: 0.1, maxTokens: 1200 });
  let parsed = null;
  try { parsed = extractJson(r.content || ''); } catch { parsed = null; }
  if (!parsed) return { verdict: 'fail', items: [], failed: ['unreadable'], raw: String(r.content || '').slice(0, 300) };
  return normalizeMvReview(parsed);
}

/**
 * 一张：出图 → 审 → 按毛病修，最多 4 次。返回 { ok, file, tries:[{how, file, review}] }。
 */
export async function artOne(ctx, M, cam, whiteAbs, outBase, deps = {}, refAbs = '', { maxTries = 4, fallback = false, note = '', seed0 = 7, engine = '', genRefs = [] } = {}) {
  // 美术引擎：h3_edit（原来的白模图生图）或 qwen_cn（深度＋线稿 ControlNet 锁几何，参考镜＋总图定材质陈设）。默认读 cfg.sceneMv.artEngine
  const eng = engine || ((ctx.cfg && ctx.cfg.sceneMv) || {}).artEngine || 'h3_edit';
  const wdir = path.dirname(whiteAbs);
  const cnOk = eng === 'qwen_cn' && fs.existsSync(path.join(wdir, '深度.png')) && fs.existsSync(path.join(wdir, '线稿.png'));
  const walls = viewNote(M, cam);
  const layout = layoutNote(M, cam);
  const features = featureNote(M, cam, deps.namesEn || {});
  const edit = deps.h3Edit || h3Edit; const review = deps.review || reviewMvImage;
  // 美术输入（站位 12-04「先上基础材质和灯光再送 H3，让 H3 少发挥；降噪调低让画面贴住白模」）：
  //   有 材质光照.png 就用它当输入、按 sceneMv.artDenoise（默认 0.7）只重画一部分；没有就照旧用白模、全量重画。
  //   审图的结构基准仍是白模.png。
  const smc = (ctx.cfg && ctx.cfg.sceneMv) || {};
  const litAbs = path.join(wdir, '材质光照.png');
  const lit = !cnOk && smc.artInput !== 'white' && fs.existsSync(litAbs);
  const artIn = lit ? litAbs : whiteAbs;
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) <= 1 ? Number(v) : d);
  const den = lit ? num(smc.artDenoise, 0.7) : 1;
  const frameDen = num(smc.framingDenoise, lit ? 0.55 : 0.8);
  // 站位验收退回的意见（重出时带上）
  const base = artPrompt(M, { walls, layout, features, lit }) + (note ? ' Fix from the last review, must be corrected this time: ' + note : '');
  const tries = [];
  const run = async (how, inAbs, prompt, opt) => {
    const f = outBase + '_' + how + '.png';
    if (cnOk && inAbs === artIn) await (deps.qwenCnEdit || qwenCnEdit)(ctx.cfg, { depthAbs: path.join(wdir, '深度.png'), edgeAbs: path.join(wdir, '线稿.png'), refAbs: genRefs, outAbs: f, prompt, seed: opt.seed, jobId: ctx.jobId, isAborted: ctx.isAborted, deps });
    else await edit(ctx.cfg, inAbs, f, prompt, { ...opt, jobId: ctx.jobId, isAborted: ctx.isAborted });
    // 前几张审出来的毛病带给这一张的审图逐条核对（站位 12-04：lit7 审出「中部多出白色弧形接待台」，lit11 同一张台还在却判 pass——
    // 每张独立审、重试到过为止，审图偶尔漏看一次错图就放过去了）
    const known = [...new Set(tries.flatMap((t) => arr(t.review && t.review.items).filter((x) => x && !x.ok && x.note).map((x) => x.note)))].slice(0, 6);
    const mustCheck = known.length ? '前几张审图已经指出这些毛病，这一张逐条核对是否还在，还在就判不过：' + known.join('；') : '';
    const rv = await review(ctx.cfg, M, cam, [walls, layout, features, countHint(M), mustCheck].filter(Boolean).join(' '), f, whiteAbs, {}, refAbs);
    tries.push({ how, file: f, review: rv });
    return rv;
  };
  const tag = cnOk ? 'cn' : lit ? 'lit' : 's';
  let rv = await run(tag + seed0, artIn, base, { seed: seed0, denoise: den });
  for (let n = 1; n < maxTries && rv.verdict !== 'pass'; n++) {
    const last = tries[tries.length - 1];
    const failed = new Set(rv.failed);
    const fix = wallFixPrompt(M, cam);
    if (failed.size === 1 && failed.has('openings') && fix && !last.how.includes('wallfix')) rv = await run(last.how + '_wallfix', last.file, fix, { seed: seed0 + 1 });
    else if (!cnOk && failed.has('framing') && !tries.some((t) => t.how.startsWith('dn'))) rv = await run('dn' + Math.round(frameDen * 100), artIn, artPrompt(M, { walls, layout, closeUp: true, lit }), { seed: seed0 + 2, denoise: frameDen });
    else {
      // 换种子重出时也把审出来的毛病写进出图提示，别再画同样的东西
      const avoid = [...new Set(tries.flatMap((t) => arr(t.review && t.review.items).filter((x) => x && !x.ok && x.note).map((x) => x.note)))].slice(0, 4);
      rv = await run(tag + (seed0 + 4 * n), artIn, base + (avoid.length ? ' Earlier attempts had these errors, do not repeat them: ' + avoid.join('; ') : ''), { seed: seed0 + 4 * n, denoise: den });
    }
  }
  let ok = rv.verdict === 'pass'; let file = ok ? tries[tries.length - 1].file : ''; let fb = false;
  // 补图兜底（总导 11-28「每镜都要有本机位空场图，缺了由流程自动补，不靠拦截」）：都没过审时取毛病最少、取景没错的一张，
  // 标 fallback，交站位验收时重点看；站位不认就退回重出。
  if (!ok && fallback && tries.length) {
    const score = (t) => (t.review.failed.includes('framing') ? 10 : 0) + (t.review.failed.includes('structure') ? 3 : 0) + t.review.failed.length;
    const best = [...tries].sort((a, b) => score(a) - score(b))[0];
    if (!best.review.failed.includes('framing')) { ok = true; fb = true; file = best.file; }
  }
  return { ok, fallback: fb, file, tries: tries.map((t) => ({ how: t.how, file: path.basename(t.file), verdict: t.review.verdict, failed: t.review.failed, notes: arr(t.review.items).filter((x) => !x.ok).map((x) => x.key + '：' + x.note) })) };
}

function upsertAsset(projectId, kind, key, name, rel, extra, { review = 'pass' } = {}) {
  const hit = Assets.list(projectId, 'scene').find((a) => a.params && a.params.kind === kind && a.params.key === key);
  const a = hit || Assets.create(projectId, { category: 'scene', name, description: kind === MV_KIND.overview ? '场景多视角总图（四角俯视 + 平面图）：只作空间布局参考，出片时系统自动送' : '镜头机位场景图（本镜机位看到的空场景）：出片时系统自动送' });
  Assets.update(a.id, { name, image_path: rel, status: 'done', source: 'scene_mv', params: { ...(a.params || {}), kind, key, ...extra, review, accepted_at: Date.now() } });
  return a.id;
}

/**
 * 跑一个地点。opts：{ shotIds?, chapters?, plan?: true（没落机位的先落）, skipOverview?: false, deps }
 * 返回 { scene_id, overview:{ok,file}, shots:[{shot_id, idx, ok, file, tries}], failed:[...] }。
 */
export async function runSceneMv(ctx, sceneId, opts = {}) {
  // 每个机位每跑一次换一轮种子（原来固定 7，退回重出固定 31：同机位重出几次都从同一个种子起）；调用方给了 seedBase 就照用（复现某一轮）
  const camSeed = (c) => Number(opts.seedBase) || runSeed('mv:' + sceneId + ':' + c.id, nextRun(path.join(projectDir(ctx.projectId), 'logs', 'seed_runs'), 'mv_' + sceneId + '_' + c.id));
  const deps = opts.deps || {};
  const say = (detail) => { try { ctx.report && ctx.report({ phase: '场景多视角', detail }); } catch {} };
  const sm = getSceneMaster(ctx.projectId, sceneId);
  if (!sm) throw new Error('场景母本不存在：' + sceneId);
  const M = sm.master;
  // 出图方法（12-05 总导定 d）：proj＝锚点投影壳＋家具重画（默认）；legacy＝旧的逐镜 H3 改图（可回退：sceneMv.method='legacy' 或 opts.method）
  const method = opts.method || ((ctx.cfg && ctx.cfg.sceneMv) || {}).method || 'proj';
  // 投影法只用在已经有站位验收过锚点的地点（或这一轮在出锚点）；新地点的锚点怎么出照片级还没定（12-05 总导：暂时走旧路径）
  // 12-05 总导定 B：有锚点（已验收或待验收）→ 投影法；新地点（没锚点、也没有旧路径验收过的机位图）→ 投影法 B，自动出照片级空房间锚点；
  // 有旧路径验收过的图、还没升锚点 → 旧路径照出，并提示先 promote（走方案 A）
  const rec0 = loadAccepted(ctx.projectId, sceneId);
  const anyAnchors = Object.values(rec0.anchors || {}).some((a) => a && a.file);
  const hasLegacy = Object.values(rec0.shots || {}).some((x) => x && x.site_ok === true && x.method !== 'proj');
  const proj = method === 'proj' && (anyAnchors || !hasLegacy || (Array.isArray(opts.anchors) && opts.anchors.length > 0) || opts.method === 'proj');
  if (method === 'proj' && !proj) say('这个地点有旧路径验收过的机位图、还没升锚点：照旧路径出（要用投影法，先 promote 已验收图为锚点）');
  const shellMode = proj && (opts.anchorMode || ((ctx.cfg && ctx.cfg.sceneMv) || {}).anchorMode || 'shell') === 'shell';
  const dir = mvDir(ctx.projectId, sceneId); fs.mkdirSync(dir, { recursive: true });
  const masterFile = masterFileFor(ctx.projectId, sceneId);
  const py = rigPython(ctx.cfg);
  // ① 机位表
  const shots = shotsOfScene(ctx.projectId, sceneId, opts);
  // 站位表因插镜顺延过、站位还没复核（站位 12-04）：照跑，但报出来
  { const chs = [...new Set(shots.map((x) => x.chapter).filter(Boolean))]; const stale = chs.filter((ch) => { const d = loadBlocking(ctx.projectId, ch); return d && Array.isArray(d.review_needed) && d.review_needed.length; });
    if (stale.length) say('注意：' + stale.join('、') + ' 的站位表因插镜自动顺延过、站位还没复核，机位按顺延后的站位表落'); }
  // 投影法不出总图（总图已不影响出片，12-04 站位停掉追总图）；要出就传 opts.overview=true
  const cams = (opts.skipOverview || (proj && opts.overview !== true)) ? [] : overviewCams(M);
  const failed = [];
  const rigBefore = new Map(shots.map((s) => [s.id, String(s.camera_rig || '')]));   // 这次跑之前的机位：没出成过审图的镜要还原
  for (const s of shots) {
    let rig = rigOf(s);
    if ((!rig || !rig.first) && opts.plan !== false) {
      say('第' + s.idx + '镜落机位');
      try { await (deps.planRig || planRig)(ctx, s.id); rig = rigOf(Shots.get(s.id)); } catch (e) { failed.push({ shot_id: s.id, idx: s.idx, step: '落机位', error: e.message }); continue; }
    }
    // 镜头前方被挡（贴着隔断、柜子拍）：沿镜头反方向每次退 0.3 米重落，最多退 2 米；重落的机位要过 validateRig 才写回
    if (rig && rig.first && nearBlockRatio(M, rig.first) > NEAR_BLOCK_MAX) {
      const [dx, dy] = dirOf(rig.first.yaw); let moved = null;
      for (let k = 1; k <= 7 && !moved; k++) {
        const cand = { ...rig, first: { ...rig.first, pos: [+(rig.first.pos[0] - dx * 0.3 * k).toFixed(2), +(rig.first.pos[1] - dy * 0.3 * k).toFixed(2)] } };
        if (nearBlockRatio(M, cand.first) <= NEAR_BLOCK_MAX && validateRig(M, cand).ok) moved = cand;
      }
      if (moved) { say('第' + s.idx + '镜机位贴着东西拍，后退重落'); moved.note = String(rig.note || '') + '｜多视角：首机位前方被挡，沿反方向后退重落'; Shots.setRigFields(s.id, { camera_rig: moved }); rig = moved; }
      else { failed.push({ shot_id: s.id, idx: s.idx, step: '白模对照母本', error: '机位前方被挡（贴着隔断或家具），后退 2 米内找不到能拍的位置，要重新落机位' }); continue; }
    }
    const v = rig ? validateRig(M, rig) : { ok: false, errors: ['没有机位'] };
    if (!v.ok) { failed.push({ shot_id: s.id, idx: s.idx, step: '白模对照母本', error: v.errors.join('；') }); continue; }
    const c = shotCam(s, rig); if (c) cams.push(c);
  }
  fs.writeFileSync(path.join(dir, '机位表.json'), JSON.stringify(cams, null, 1));
  // 新地点先出锚定镜（站位 12-04）：这个地点还没有任何一张过了站位验收的图时，只出看得最全的一镜（或 opts.anchor 指定的），
  // 总览和其余镜等它验收过、能当参考镜了再跑。opts.anchor=false 关掉；sceneMv.anchorFirst=false 全局关。
  let anchor = null;
  const shotCams0 = cams.filter((c) => c.kind === 'shot');
  if (!proj && opts.anchor !== false && !(ctx.cfg && ctx.cfg.sceneMv && ctx.cfg.sceneMv.anchorFirst === false) && shotCams0.length > 1 && !(deps.hasSiteAccepted || hasSiteAccepted)(ctx.projectId, sceneId)) {
    anchor = (typeof opts.anchor === 'string' && shotCams0.find((c) => c.shot_id === opts.anchor || String(c.shot_id).startsWith(opts.anchor))) || pickAnchor(M, shotCams0);
    if (anchor) { cams.splice(0, cams.length, anchor); say('新地点还没有站位验收过的图：只出锚定镜（' + (anchor.chapter || '') + '第' + anchor.idx + '镜），验收过后再跑总览和其余 ' + (shotCams0.length - 1) + ' 镜'); }
  }
  // 锚定视角（站位 12-04：缺图单里「白模锚定」的「空场主视角」行，出图流程不走白模，没有任何路径能产出，后面的变体链全卡住）：
  // opts.views = [{ asset_id, pos:[x,y], yaw, eye?, pitch?, lens_mm? }]，由站位按布局表把那一行写的机位换成坐标传进来；
  // 和机位场景图一样走白模 → 材质光照 → H3 → 审图，过了直接写回那个资产的图。不受「新地点先出锚定镜」限制。
  // 投影法的锚点：opts.anchors=[{ pos:[x,y], yaw, eye?, pitch?, lens_mm?, id? }]，由站位按布局表定 4–6 个覆盖各面墙的机位；
  // 先出锚点，每张从已验收锚点＋本轮前面的锚点投影；出完登记待站位验收（rec.anchors），验收过的才当后面机位图的壳来源
  const recA = loadAccepted(ctx.projectId, sceneId); const nA = Object.keys(recA.anchors || {}).length;
  const anchorCams = proj ? arr(opts.anchors).filter((v) => v && Array.isArray(v.pos) && v.pos.length >= 2 && Number.isFinite(Number(v.yaw)))
    .map((v, i) => ({ id: v.id && /^A_\w+$/.test(String(v.id)) ? String(v.id) : 'A_' + (nA + i + 1), kind: 'anchor', pos: [Number(v.pos[0]), Number(v.pos[1])], eye: Number(v.eye) || 1.6, yaw: Number(v.yaw), pitch: Number(v.pitch) || 0, roll: 0, lens_mm: Number(v.lens_mm) || 24 })) : [];
  if (proj && shellMode && !anchorCams.length && !Object.keys(recA.anchors || {}).length && !hasLegacy && !M.exterior) {
    for (const a of autoAnchorCams(M)) anchorCams.push({ ...a, kind: 'anchor', roll: 0 });
    if (anchorCams.length) say('新地点：自动定 ' + anchorCams.length + ' 张锚点（每面墙一张），出照片级空房间，几何校验过了再交站位验收');
  }
  if (anchorCams.length) { cams.unshift(...anchorCams); say('锚点 ' + anchorCams.length + ' 张：' + anchorCams.map((c) => c.id).join('、')); }
  // 升上来的锚点（已验收图）还没有米制深度：这一轮补渲它们的白模，只取深度、不出图
  const zCams = proj ? Object.values(recA.anchors || {}).filter((a) => a && a.site_ok === true && a.cam && Array.isArray(a.cam.pos) && !a.z)
    .map((a) => ({ id: a.id, kind: 'anchorz', pos: a.cam.pos, eye: a.cam.eye || 1.5, yaw: a.cam.yaw || 0, pitch: a.cam.pitch || 0, roll: 0, lens_mm: a.cam.lens_mm || 28 })) : [];
  if (zCams.length) { cams.push(...zCams); say('补渲 ' + zCams.length + ' 张升上来的锚点的米制深度'); }
  const viewCams = arr(opts.views).filter((v) => v && v.asset_id && Array.isArray(v.pos) && v.pos.length >= 2 && Number.isFinite(Number(v.yaw)))
    .map((v) => ({ id: 'V_' + String(v.asset_id).slice(0, 8), kind: 'view', asset_id: String(v.asset_id), pos: [Number(v.pos[0]), Number(v.pos[1])], eye: Number(v.eye) || 1.6, yaw: Number(v.yaw), pitch: Number(v.pitch) || 0, roll: 0, lens_mm: Number(v.lens_mm) || 28 }));
  if (viewCams.length) { cams.push(...viewCams); say('锚定视角 ' + viewCams.length + ' 张：' + viewCams.map((c) => c.id).join('、')); }
  // ② Blender 白模：只渲没渲过或机位变了的
  const whiteDir = path.join(dir, '白模');
  // 基础材质＋灯光那张（材质光照.png）默认一起渲；设置 sceneMv.lit=false 关掉
  const litOn = !(ctx.cfg && ctx.cfg.sceneMv && ctx.cfg.sceneMv.lit === false);
  // 母本主材底色（站位 12-04：材质光照层白墙白地，H3 低降噪几乎不改，出来是白模质感）：按 finish 主材一次定 RGB，渲染时经 SM_PALETTE 传入；底色变了就重渲
  let palette = {};
  try { palette = await (deps.ensurePalette || ensurePalette)(ctx.projectId, sceneId, M, (msgs) => (deps.brainChat || brainChat)(ctx.cfg, msgs, { json: true, temperature: 0.1, maxTokens: 600 })); } catch (e) { say('材质底色没定成，按默认底色渲：' + e.message); }
  const palSig = Object.keys(palette).length ? JSON.stringify(palette) : '';
  for (const c of cams) c.wb_ver = WHITEBOX_VER + (palSig ? ':' + palSig : '');
  const todo = cams.filter((c) => { if (proj && !fs.existsSync(path.join(whiteDir, c.id, '深度_米.png'))) return true; try { const old = JSON.parse(fs.readFileSync(path.join(whiteDir, c.id, '机位.json'), 'utf8')); return old.wb_ver !== c.wb_ver || ['pos', 'eye', 'yaw', 'pitch', 'lens_mm', 'roll'].some((k) => JSON.stringify(old[k]) !== JSON.stringify(c[k] ?? (k === 'roll' ? 0 : undefined))) || !fs.existsSync(path.join(whiteDir, c.id, '白模.png')) || (litOn && !fs.existsSync(path.join(whiteDir, c.id, '材质光照.png'))); } catch { return true; } });
  const needOrtho = !fs.existsSync(path.join(whiteDir, '平面图', '白模.png'));
  if (todo.length || needOrtho) {
    say('Blender 白模 ' + todo.length + ' 张' + (needOrtho ? ' + 正交四视图' : ''));
    const cf = path.join(dir, '_待渲机位.json'); fs.writeFileSync(cf, JSON.stringify(todo, null, 1));
    const args = [path.join(TOOLS, 'run_whitebox.py'), masterFile, cf, whiteDir, ...(needOrtho ? [] : ['--no-ortho'])];
    if (ctx.cfg && ctx.cfg.sceneMv && ctx.cfg.sceneMv.blender) args.push('--blender', ctx.cfg.sceneMv.blender);
    await (deps.runPy || runPy)(py, args, { env: { SM_MATERIAL: '1', ...(litOn ? { SM_LIT: '1' } : {}), ...(palSig ? { SM_PALETTE: palSig } : {}) } });
  }
  // B 版锚点的空壳白模单独渲（去家具陈设，12-05）
  const whiteShellDir = path.join(dir, '白模_空壳');
  if (shellMode) {
    const sc = cams.filter((c) => c.kind === 'anchor');
    if (sc.length) {
      say('空壳白模 ' + sc.length + ' 张（锚点用，不放家具）');
      const cf2 = path.join(dir, '_待渲空壳.json'); fs.writeFileSync(cf2, JSON.stringify(sc, null, 1));
      const a2 = [path.join(TOOLS, 'run_whitebox.py'), masterFile, cf2, whiteShellDir, '--no-ortho'];
      if (ctx.cfg && ctx.cfg.sceneMv && ctx.cfg.sceneMv.blender) a2.push('--blender', ctx.cfg.sceneMv.blender);
      await (deps.runPy || runPy)(py, a2, { env: { SM_SHELL: '1', SM_MATERIAL: '1', SM_LIT: '1', ...(palSig ? { SM_PALETTE: palSig } : {}) } });   // 空壳也带母本底色：门和墙的颜色在白模里定对，H3 低降噪照搬（站位 12-05）
    }
  }
  // ③ 白模对照母本：图确实渲出来了
  const ready = cams.filter((c) => { const f = path.join(whiteDir, c.id, '白模.png'); const ok = fs.existsSync(f) && fs.statSync(f).size > 8000; if (!ok) failed.push({ shot_id: c.shot_id || '', id: c.id, step: '白模', error: '白模没渲出来' }); return ok; });
  // ④⑤ 美术 + 审
  const artDir = path.join(dir, 'art'); fs.mkdirSync(artDir, { recursive: true });
  // 标志陈设的固定英文描述（每个地点一次译定，各镜逐字复用）
  try { deps.namesEn = await (deps.ensureFeaturesEn || ensureFeaturesEn)(ctx.projectId, sceneId, M, (msgs) => (deps.brainChat || brainChat)(ctx.cfg, msgs, { json: true, temperature: 0.1, maxTokens: 1500 })); } catch (e) { say('标志陈设英文描述没译成，照中文说明写：' + e.message); }
  const results = {}; let noFurnRefSaid = false;
  ready.sort((a, b) => (a.kind === 'anchorz' ? 0 : 1) - (b.kind === 'anchorz' ? 0 : 1));
  for (const [i, c] of ready.entries()) {
    if (ctx.isAborted && ctx.isAborted()) throw new Error('已停止');
    say('美术加工 ' + c.id + '（' + (i + 1) + '/' + ready.length + '）');
    // 材质基准：已有的 O1 定稿（单镜重跑时也和总图一致）；没有就用本轮第一张过了的
    const ref = (ready.find((x) => results[x.id] && results[x.id].ok) || null);
    const o1Final = path.join(dir, '定稿', 'O1.png');
    let refAbs = c.id !== 'O1' && fs.existsSync(o1Final) && !(results.O1) ? o1Final : (ref ? results[ref.id].file : '');
    // 跨镜一致（站位 12-04）：同地点已过站位验收、机位最近的一镜优先当审图对照；出图时它和总图一起送（qwen_cn）
    const sr = c.kind === 'shot' ? (deps.siteRefsFor || siteRefsFor)(ctx.projectId, sceneId, c, { exclude: c.shot_id, M }) : { near: null, overview: '' };
    if (sr.near) refAbs = sr.near.abs;
    const genRefs = [sr.near && sr.near.abs, sr.overview || (c.id !== 'O1' && fs.existsSync(o1Final) ? o1Final : '')].filter(Boolean);
    // 单镜空场图每镜都要有：多试几次，都不过就取毛病最少的一张兜底（标 fallback，站位验收重点看）
    // 机位相同或相近：直接复用已验收的那张（裁切推进到本镜焦段），不再单独重画（站位 12-04）；站位指定「沿用某镜」的照指定
    if (proj && c.kind === 'anchorz') {
      // 补渲的深度存到锚点下，登记进记录（下面的机位图马上就能用）
      const zsrc = path.join(whiteDir, c.id, '深度_米.png');
      if (fs.existsSync(zsrc)) {
        const zrel = mvRel(sceneId, '锚点', c.id + '_z.png'); const zabs = path.join(projectDir(ctx.projectId), zrel);
        fs.mkdirSync(path.dirname(zabs), { recursive: true }); fs.copyFileSync(zsrc, zabs);
        const rz = loadAccepted(ctx.projectId, sceneId); if (rz.anchors && rz.anchors[c.id]) { rz.anchors[c.id].z = zrel; saveAccepted(ctx.projectId, sceneId, rz); }
      } else failed.push({ id: c.id, step: '锚点补渲深度', error: '白模没渲出深度_米.png' });
      continue;
    }
    if (proj) {
      // 投影法：壳来源＝已验收锚点＋本轮前面已出好的锚点；家具参考＝站位定的那张
      const recNow = loadAccepted(ctx.projectId, sceneId);
      const src = [];
      for (const a of Object.values(recNow.anchors || {})) {
        if (!a || a.site_ok !== true || !a.file || !a.z) continue;
        const img = path.join(projectDir(ctx.projectId), a.file); const z = path.join(projectDir(ctx.projectId), a.z);
        if (fs.existsSync(img) && fs.existsSync(z)) src.push({ id: a.id, cam: a.cam, z, img });
      }
      if (c.kind === 'anchor') for (const x of ready) { if (x === c) break; if (x.kind === 'anchor' && results[x.id] && results[x.id].ok) src.push({ id: x.id, cam: { pos: x.pos, eye: x.eye, yaw: x.yaw, pitch: x.pitch, lens_mm: x.lens_mm }, z: path.join(whiteDir, x.id, '深度_米.png'), img: results[x.id].file }); }
      const fr = recNow.furniture_ref && recNow.furniture_ref.file ? path.join(projectDir(ctx.projectId), recNow.furniture_ref.file) : '';
      const pnote = (opts.notes || {})[c.kind === 'shot' ? c.shot_id : c.id] || '';
      if (c.kind !== 'anchor' && !(fr && fs.existsSync(fr)) && !noFurnRefSaid) { noFurnRefSaid = true; say('这个地点还没有家具参考图（furniture_ref）：家具品类只靠母本清单，出完先挑一张对的设成家具参考，再出其余机位'); }
      if (shellMode && c.kind === 'anchor') {
        try { results[c.id] = await (deps.anchorShell || anchorShell)(ctx, M, c, path.join(whiteShellDir, c.id), path.join(artDir, c.id), { note: pnote }, { ...deps, runPy: deps.runPy || runPy, py, tools: TOOLS, h3Edit: deps.h3Edit || h3Edit }); }
        catch (e) { results[c.id] = { ok: false, error: e.message, tries: [] }; }
        if (!results[c.id].ok) failed.push({ id: c.id, step: '锚点几何校验', error: results[c.id].error || arr(results[c.id].tries).map((t) => t.how + '：' + t.notes.join('；')).join(' | ') || '两个种子都没过' });
        continue;
      }
      if (c.kind !== 'anchor' && !src.length) {
        failed.push({ shot_id: c.shot_id || '', id: c.id, step: '要补锚点', error: '这个地点还没有站位验收过的锚点：锚点验收后再出机位图' });
        results[c.id] = { ok: false, need_anchor: true, tries: [] };
        continue;
      }
      try {
        let r = await (deps.projOne || projOne)(ctx, M, c, path.join(whiteDir, c.id), path.join(artDir, c.id), { anchors: src, furnRef: fr && fs.existsSync(fr) ? fr : '', note: pnote, seed0: camSeed(c), finish: finishText(M) },
          { ...deps, runPy: deps.runPy || runPy, py, tools: TOOLS, h3Edit: deps.h3Edit || h3Edit });
        // 机位图审图没过：最后一张当兜底，登记待站位验收（和旧路径一样不标 pass）
        if (!r.ok && !r.need_anchor && c.kind !== 'anchor' && arr(r.tries).length) r = { ...r, ok: true, fallback: true, file: path.join(artDir, r.tries[r.tries.length - 1].file) };
        results[c.id] = r;
      } catch (e) { results[c.id] = { ok: false, error: e.message, tries: [] }; }
      if (!results[c.id].ok) failed.push({ shot_id: c.shot_id || '', id: c.id, step: results[c.id].need_anchor ? '要补锚点' : '投影出图', error: results[c.id].note || results[c.id].error || arr(results[c.id].tries).map((t) => t.how + '：' + t.notes.join('；')).join(' | ') || '没过' });
      continue;
    }
    if (c.kind === 'shot') {
      const smc = (ctx.cfg && ctx.cfg.sceneMv) || {};
      const want = (opts.reuse || {})[c.shot_id];
      const ropt = { reuseLateral: Number(smc.reuseLateral) || 0.3, reuseTurn: Number(smc.reuseTurn) || 10, reuseForward: Number(smc.reuseForward) || 2.5, room: M.exterior ? null : M.room };
      let src = null; let plan = null;
      if (want) {
        src = (deps.siteShotRef || siteShotRef)(ctx.projectId, sceneId, want, c); plan = reusePlan(c, src, { ...ropt, manual: true });
        if (!plan) say(c.id + ' 指定沿用第' + String(want).slice(0, 8) + '镜没用上：' + (!src ? '那一镜没有站位验收过的图' : '本镜焦段 ' + c.lens_mm + 'mm 比它 ' + (src.cam && src.cam.lens_mm) + 'mm 广太多（超过 15%），裁不出') + '，照常重画');
      }
      else { const fr = (deps.findReuse || findReuse)(ctx.projectId, sceneId, c, { ...ropt, exclude: c.shot_id }); if (fr) { src = fr.near; plan = fr.plan; } }
      if (plan) {
        const out = path.join(artDir, c.id + '_reuse.png');
        try {
          await (deps.cropZoom || cropZoom)(src.abs, out, plan.crop);
          results[c.id] = { ok: true, reused_from: plan.from, file: out, tries: [{ how: 'reuse:' + plan.from + (plan.crop < 1 ? '@' + plan.crop : ''), file: path.basename(out), verdict: 'pass', failed: [], notes: [] }] };
          say(c.id + ' 机位和第' + plan.from.slice(0, 8) + '镜相近，复用已验收的场景图' + (plan.crop < 1 ? '（推进裁切 ' + plan.crop + '）' : ''));
          continue;
        } catch (e) { say(c.id + ' 复用失败，照常出图：' + e.message); }
      }
    }
    try { results[c.id] = await artOne(ctx, M, c, path.join(whiteDir, c.id, '白模.png'), path.join(artDir, c.id), deps, refAbs, { ...(c.kind === 'shot' ? { maxTries: 6, fallback: true } : {}), note: (opts.notes || {})[c.kind === 'shot' ? c.shot_id : c.kind === 'view' ? c.id : 'overview'] || '', seed0: camSeed(c), engine: opts.engine || '', genRefs }); } catch (e) { results[c.id] = { ok: false, error: e.message, tries: [] }; }
    if (!results[c.id].ok) failed.push({ shot_id: c.shot_id || '', id: c.id, step: '美术审图', error: results[c.id].error || arr(results[c.id].tries).map((t) => t.how + '：' + t.notes.join('；')).join(' | ') });
  }
  // ⑥ 调色：以 O1 为准（O1 没过就拿第一张过的）
  const passed = ready.filter((c) => results[c.id] && results[c.id].ok);
  const finalDir = path.join(dir, '定稿'); fs.mkdirSync(finalDir, { recursive: true });
  const rec = loadAccepted(ctx.projectId, sceneId); rec.shots = rec.shots || {}; rec.failed = {};
  for (const f of failed) rec.failed[f.id || f.shot_id] = f.step + '：' + String(f.error).slice(0, 300);
  if (passed.length && proj) {
    // 投影法不统一调色：壳来自同一批锚点，本来就一致；调色反而会把壳改掉
    for (const c of passed) fs.copyFileSync(results[c.id].file, path.join(finalDir, c.id + '.png'));
  } else if (passed.length) {
    const named = path.join(dir, '_调色输入'); fs.rmSync(named, { recursive: true, force: true }); fs.mkdirSync(named, { recursive: true });
    for (const c of passed) fs.copyFileSync(results[c.id].file, path.join(named, c.id + '.png'));
    // 调色基准：本轮有 O1 用本轮的；没有（单镜重跑）就用已有的 O1 定稿，和总图对齐
    const oldO1 = path.join(finalDir, 'O1.png');
    const refC = passed.find((c) => c.id === 'O1') || null;
    if (!refC && fs.existsSync(oldO1)) fs.copyFileSync(oldO1, path.join(named, 'O1.png'));
    const refPath = refC ? path.join(named, 'O1.png') : fs.existsSync(path.join(named, 'O1.png')) ? path.join(named, 'O1.png') : path.join(named, passed[0].id + '.png');
    say('统一调色 ' + passed.length + ' 张（以 ' + path.basename(refPath, '.png') + ' 为准）');
    await (deps.runPy || runPy)(py, [path.join(TOOLS, 'color_match.py'), refPath, finalDir, ...passed.map((c) => path.join(named, c.id + '.png')).filter((f) => f !== refPath)]);
  }
  // ⑦ 总图：四张总览都过才合成
  const sname = M.name || sceneId;
  const ovOk = ['O1', 'O2', 'O3', 'O4'].every((k) => results[k] && results[k].ok);
  let overview = { ok: false };
  if (ovOk) {
    const out = path.join(dir, '总图.png');
    const planMarked = path.join(dir, '平面图_门窗.png');   // 平面图标门窗（窗、幕墙蓝线，门棕线，小字名）
    await (deps.runPy || runPy)(py, [path.join(TOOLS, 'plan_marks.py'), masterFile, path.join(whiteDir, '平面图', '白模.png'), planMarked]);
    await (deps.runPy || runPy)(py, [path.join(TOOLS, 'compose_overview.py'), out, planMarked, ...['O1', 'O2', 'O3', 'O4'].map((k) => path.join(finalDir, k + '.png'))]);
    const rel = mvRel(sceneId, '总图.png');
    rec.overview = { file: rel, size: fs.statSync(out).size, at: Date.now(), site_ok: false };   // 新图要等站位验收（site_check）才送出片
    overview = { ok: true, file: rel, asset_id: upsertAsset(ctx.projectId, MV_KIND.overview, sceneId, sname + '·多视角总图', rel, { scene_id: sceneId }) };
  }
  // ⑧ 入库
  // 锚定视角：审图过了只登记待站位验收（rec.views），不写资产；站位 site_check 过了才写回资产的图（站位 12-04：
  // 审图放过了多出接待台的错图、直接写进资产，站位没法退回，也拦不住它当后面那条链的底图）。兜底图不登记。
  const viewOut = [];
  rec.views = rec.views || {};
  for (const c of cams.filter((x) => x.kind === 'view')) {
    const r = results[c.id] || { ok: false, tries: [] };
    let file = '';
    const abs = path.join(finalDir, c.id + '.png');
    if (r.ok && !r.fallback && fs.existsSync(abs)) {
      file = mvRel(sceneId, '定稿', c.id + '.png');
      rec.views[c.id] = { id: c.id, asset_id: c.asset_id, file, size: fs.statSync(abs).size, cam: { pos: c.pos, eye: c.eye, yaw: c.yaw, pitch: c.pitch, lens_mm: c.lens_mm }, at: Date.now(), site_ok: false };
    }
    viewOut.push({ asset_id: c.asset_id, id: c.id, ok: !!(r.ok && !r.fallback), pending_site_check: !!file, file, tries: r.tries });
  }
  // 投影法锚点：出好的登记待站位验收（rec.anchors），米制深度一起存，后面机位图投影要用
  const anchorOut = [];
  rec.anchors = rec.anchors || {};
  for (const c of cams.filter((x) => x.kind === 'anchor')) {
    const r = results[c.id] || { ok: false, tries: [] };
    let file = '';
    const abs = path.join(finalDir, c.id + '.png'); const zsrc = path.join(shellMode ? whiteShellDir : whiteDir, c.id, '深度_米.png');
    if (r.ok && fs.existsSync(abs) && fs.existsSync(zsrc)) {
      file = mvRel(sceneId, '定稿', c.id + '.png');
      const zrel = mvRel(sceneId, '锚点', c.id + '_z.png'); const zabs = path.join(projectDir(ctx.projectId), zrel);
      fs.mkdirSync(path.dirname(zabs), { recursive: true }); fs.copyFileSync(zsrc, zabs);
      rec.anchors[c.id] = { id: c.id, file, size: fs.statSync(abs).size, z: zrel, cam: { pos: c.pos, eye: c.eye, yaw: c.yaw, pitch: c.pitch, lens_mm: c.lens_mm }, at: Date.now(), site_ok: false, ...(r.stats ? { coverage: r.stats } : {}), ...(r.geo ? { geo: r.geo, mode: 'shell' } : {}), ...(c.wall ? { wall: c.wall } : {}) };
    }
    anchorOut.push({ id: c.id, ok: !!file, pending_site_check: !!file, file, stats: r.stats || null, tries: r.tries });
  }
  // 投影法机位图：壳来自已验收锚点，审图（家具、人能否放下）过了就算验收（sceneMv.projAutoSite=false 改回要站位验收）；兜底图仍要站位验收
  const autoSite = proj && !(ctx.cfg && ctx.cfg.sceneMv && ctx.cfg.sceneMv.projAutoSite === false);
  const shotOut = [];
  for (const c of cams.filter((x) => x.kind === 'shot')) {
    const r = results[c.id] || { ok: false, tries: [] };
    let file = '';
    if (r.ok) {
      file = mvRel(sceneId, '定稿', c.id + '.png');
      const abs = path.join(finalDir, c.id + '.png');
      rec.shots[c.shot_id] = { id: c.id, file, size: fs.statSync(abs).size, cam: { pos: c.pos, eye: c.eye, yaw: c.yaw, pitch: c.pitch, lens_mm: c.lens_mm }, at: Date.now(), site_ok: !!r.reused_from || (autoSite && !r.fallback), ...(proj ? { method: 'proj' } : {}), ...(r.reused_from ? { reused_from: r.reused_from } : {}), ...(r.fallback ? { fallback: true } : {}) };
      // 兜底图（都没过审、取毛病最少的一张）只登记待站位验收，不标 review:pass（站位 12-04：兜底白模图被登记成出片资产）；出片只送 site_ok 的
      upsertAsset(ctx.projectId, MV_KIND.shot, c.shot_id, sname + '·' + (c.chapter || '') + '第' + c.idx + '镜机位场景图', file, { scene_id: sceneId, shot_id: c.shot_id, ...(r.fallback ? { fallback: true } : {}) }, { review: r.fallback ? 'fallback' : 'pass' });
    }
    shotOut.push({ shot_id: c.shot_id, idx: c.idx, chapter: c.chapter, ok: r.ok, fallback: !!r.fallback, file, tries: r.tries });
  }
  // 没出成过审机位图（失败、兜底、这次没轮到）的镜：这次新写或挪过的机位还原（12-11 门岗：_MV 没过审，推出来的机位却让出片多送一张白模站位图）
  const passedShots = new Set(shotOut.filter((x) => x.ok && !x.fallback).map((x) => x.shot_id));
  for (const s of shots) {
    if (passedShots.has(s.id)) continue;
    const cur = Shots.get(s.id); const was = rigBefore.get(s.id) || '';
    if (cur && String(cur.camera_rig || '') !== was) { Shots.setRigFields(s.id, { camera_rig: was }); say('第' + s.idx + '镜没出成过审机位图，机位还原到这次跑之前'); }
  }
  saveAccepted(ctx.projectId, sceneId, rec);
  const report = { scene_id: sceneId, at: Date.now(), method, ...(anchor ? { anchor_only: anchor.shot_id } : {}), overview, anchors: anchorOut, need_anchor: failed.filter((f) => f.step === '要补锚点').map((f) => ({ shot_id: f.shot_id, id: f.id, note: f.error })), shots: shotOut, views: viewOut, overviews: ['O1', 'O2', 'O3', 'O4'].map((k) => ({ id: k, ok: !!(results[k] && results[k].ok), tries: (results[k] || {}).tries })), failed };
  fs.writeFileSync(path.join(dir, '运行记录_' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'), JSON.stringify(report, null, 1));
  say(proj ? '完成（投影法）：锚点 ' + anchorOut.filter((x) => x.ok).length + '/' + anchorOut.length + ' 待站位验收；机位场景图 ' + shotOut.filter((x) => x.ok && !x.fallback).length + '/' + shotOut.length + ' 过' + (shotOut.some((x) => x.fallback) ? '，兜底·未过审 ' + shotOut.filter((x) => x.fallback).length + ' 张' : '') + (report.need_anchor.length ? '；' + report.need_anchor.length + ' 镜要补锚点' : '') : '完成：总图' + (overview.ok ? '过' : '未过') + '；机位场景图 ' + shotOut.filter((s) => s.ok && !s.fallback).length + '/' + shotOut.length + ' 过' + (shotOut.some((s) => s.fallback) ? '，兜底·未过审 ' + shotOut.filter((s) => s.fallback).length + ' 张（不送出片，由人定用不用）' : ''));
  return report;
}

/** 后台任务包一层（接口用）：Jobs 里能看到进度和结果。 */
export function startSceneMvJob(projectId, sceneId, cfg, opts = {}) {
  const job = Jobs.create({ projectId, type: SCENE_MV_JOB, checkpoint: { scene_id: sceneId, ...opts, deps: undefined } });
  Jobs.update(job.id, { status: 'running', phase: '场景多视角', detail: sceneId });
  const ctx = { projectId, cfg, jobId: job.id, isAborted: () => { const j = Jobs.get(job.id); return !!(j && j.status === 'cancelled'); }, report: (r) => Jobs.update(job.id, { phase: r.phase, detail: r.detail }) };
  const done = runSceneMv(ctx, sceneId, opts)
    .then((rep) => { Jobs.update(job.id, { status: 'done', phase: '完成', detail: '总图' + (rep.overview.ok ? '过' : '未过') + '；机位场景图 ' + rep.shots.filter((s) => s.ok && !s.fallback).length + '/' + rep.shots.length + ' 过' + (rep.shots.some((s) => s.fallback) ? '，兜底·未过审 ' + rep.shots.filter((s) => s.fallback).length + ' 张（不送出片，由人定用不用）' : '') + (rep.failed.length ? '；不过 ' + rep.failed.length + ' 项（见 mv/运行记录）' : ''), finishedAt: Date.now() }); return rep; })
    .catch((e) => { Jobs.update(job.id, { status: 'failed', phase: '失败', error: e.message, finishedAt: Date.now() }); throw e; });
  return { job_id: job.id, done };
}
