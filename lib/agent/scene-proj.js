// 场景图投影法（12-05 总导定 d，旧的逐镜 H3 改图退役，cfg.sceneMv.engine='legacy' 可回退）。
// 原理：每个地点先定 4–6 张锚点图（覆盖各面墙，站位一次验收），墙地顶这层「壳」按白模几何从锚点投影到各机位，
// 同一份外观、按原理一致；家具和锚点没拍到的地方，用中性白模起图、带家具参考图和母本写死的家具规格重画，壳像素原样贴回。
// 试点证据：运行记录/验证_20261204/scene-mv方法试点/（P1 留一法、P2/P3 出图与出片对比）。
// - 锚点（kind=anchor）：从已验收锚点＋本轮前面的锚点投影，没覆盖到的壳也重画（第一张锚点整张重画）。
// - 机位图（shot / view）：壳必须来自锚点；没覆盖到的壳超过上限，不让模型猜，报「要补锚点」（写明是哪面墙）。
// - 审图只看家具和人能不能放下，不审墙窗门（壳不是模型画的）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { generateTask, uploadTaskInput, downloadTaskOutput } from '../core/backend.js';
import { buildVisionUserMessage, extractJson } from '../core/llm.js';
import { imageToDataUrl } from '../core/index.js';
import { brainChat } from './brain.js';

export const PROJ = Object.freeze({
  unet: 'qwen_image_edit_2511_fp8mixed.safetensors', clip: 'qwen_2.5_vl_7b_fp8_scaled.safetensors', vae: 'qwen_image_vae.safetensors',
  lora: 'Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors', depth: 'qwen_image_depth_diffsynth_controlnet.safetensors', canny: 'qwen_image_canny_diffsynth_controlnet.safetensors',
  steps: 4, depthStrength: 0.9, edgeStrength: 0.6, shift: 3.1,
  maxUncovered: 0.08,   // 机位图里锚点没覆盖到的壳占画面超过这个比例，就报「要补锚点」
  erode: 5, maxTries: 2,
  // 重画引擎：h3（默认，12-05 自测：Qwen 4 步重画、从白模起画的锚点都像 3D 渲染；H3 在投影合成图上 0.7 降噪重画像照片）| qwen
  redraw: 'h3', h3Denoise: 0.7, h3AnchorFirstDenoise: 1.0,
  // 家具区只给位置（12-05 站位）：机位图的家具区膨胀＋羽化后填平糊开，在遮罩里满降噪重画，款式看家具参考图＋写死的规格
  furnFree: true, furnDenoise: 1.0, furnDilate: 12, furnFeather: 10,
  // 近处家具保粗形状（站位 12-05 提，默认关 furnNear:0）：H3 试了三种都不行——满降噪丢形状、DifferentialDiffusion 灰度遮罩几乎不重画、两遍低降噪照抄糊块；待改用深度 ControlNet
  furnNear: 0, furnNearLevel: 1.0, furnNearBlur: 3,
  anchorRealism: true, realismDenoise: 0.35,   // 锚点重画后再用 H3 低降噪过一遍「照片化」（12-05 自测：从白模起画的锚点像 3D 渲染，机位图跟着发 CG）
});
export const REALISM_PROMPT = 'Turn this into a real photograph taken with a real camera in natural daylight: real materials, real textures, subtle imperfections, natural light falloff and soft shadows. Keep the exact same room layout, camera angle, every wall, window, door, partition, desk, monitor and chair in exactly the same place and size; do not add or remove anything. No people, no text.';
const arr = (x) => (Array.isArray(x) ? x : []);
const dataUrl = (abs) => { const im = abs && fs.existsSync(abs) ? imageToDataUrl(abs) : null; return im ? 'data:' + im.mimeType + ';base64,' + im.data : ''; };

/** 家具规格（母本写死；各镜一字不差地用同一段，12-05 试点：显示器单屏双屏、文件夹颜色两次不一样就是没写死）。 */
export function furnitureSpec(M) {
  if (!M) return '';
  if (M.furniture_spec) return String(M.furniture_spec);
  const parts = [];
  if (M.workstations && M.workstations.detail) parts.push('每个工位一模一样：' + M.workstations.detail + '；只有一台显示器，不要双屏，不要彩色文件夹');
  if (M.office && M.office.detail) parts.push((M.office.name || '独立办公室') + '：' + M.office.detail + '（是玻璃隔断，不是实墙，不涂成色墙）');
  for (const it of arr(M.items).filter((x) => x && x.spec)) parts.push(String(it.name || '') + '：' + it.spec);
  // 没写 spec 的家具也要报出品类（站位 12-05：L02 金店没 spec、没家具参考，H3 只看到剪影，把柜台画成餐桌、办公桌）
  const cnt = new Map();
  for (const it of arr(M.items).filter((x) => x && !x.spec && x.name && !/^(门|窗|柱|台阶|地台|灯)/.test(String(x.name)))) { const n = String(it.name).replace(/（[^）]*）|\([^)]*\)/g, '').replace(/[·・].*$/, '').replace(/\s*[×x]\s*\d+\s*$/, '').replace(/[\s_-]*\d+$/, '').trim(); if (n) cnt.set(n, (cnt.get(n) || 0) + 1); }
  if (cnt.size) parts.push('家具品类只有这些，照名字画，不换成别的家具：' + [...cnt].map(([n, k]) => n + (k > 1 ? ' ×' + k : '')).join('、'));
  return parts.join('；');
}

/** 工位排布一句话（排×列、过道），按母本算，各镜一样。 */
export function layoutSpec(M) {
  const ws = M && M.workstations;
  if (!ws || !Array.isArray(ws.rows) || !Array.isArray(ws.cols)) return '';
  return ws.rows.length + ' rows x ' + ws.cols.length + ' columns of identical workstations' + (ws.aisle ? ', ' + ws.aisle : ', with a walkway between the column groups');
}

/** 家具区只给位置的提示词：Picture 1 家具区是糊开的空位，Picture 2（有的话）是本地点已验收的家具。 */
export function furnFreePrompt(M, { hasRef = false, note = '', finish = '' } = {}) {
  const lay = layoutSpec(M);
  return ['Picture 1 is a real photo of this room; the blurred area is where the furniture stands. Paint real furniture into that blurred area as a real photograph taken with a real camera: real materials, fabric, metal, wood grain, natural light and soft contact shadows.',
    'Keep the walls, windows, doors, floor and ceiling outside the blurred area exactly as they are.',
    finish ? 'Room materials: ' + finish + '.' : '',
    'Furniture specification (identical in every shot): ' + furnitureSpec(M) + '.' + (lay ? ' Layout: ' + lay + '.' : ''),
    hasRef ? 'Picture 2 shows this room\'s approved furniture from another camera: same partitions, desks, monitors, chairs and their style, colours and materials.' : '',
    note ? 'Fix from the last review: ' + note : '',
    'No people, no text, no logos.'].filter(Boolean).join(' ');
}

/** 重画提示词。kind：anchor（壳也可能要画）/ shot（壳不动，只画家具）。 */
/** H3 重画提示词（整张图生图，壳靠事后贴回保证不变）。 */
export function projH3Prompt(M, { kind = 'shot', note = '', finish = '' } = {}) {
  return ['Turn this into a real photograph taken with a real camera in natural daylight: real materials, textures and soft shadows.',
    kind === 'anchor' ? 'Keep the camera angle and every wall, window, door and big object exactly where they are.' : 'Keep the walls, windows, doors, floor and ceiling exactly as they are.',
    finish ? 'Room materials: ' + finish + '.' : '',
    'Paint the grey blocks as real furniture in exactly the same places and sizes. Furniture specification (identical in every shot): ' + furnitureSpec(M) + '.',
    'Dark or tinted grey blocks are glass partitions or furniture, never a painted coloured wall.',
    note ? 'Fix from the last review: ' + note : '',
    'No people, no text, no logos.'].filter(Boolean).join(' ');
}

export function projPrompt(M, { kind = 'shot', hasRef = false, note = '', finish = '' } = {}) {
  const style = (M && M.finish && M.finish.style) || 'photorealistic interior';
  const keep = kind === 'anchor'
    ? 'Areas outside the mask come from already approved photos of this same room: keep them exactly. Inside the mask paint the rest of the room so it matches them: same wall finish, floor, ceiling, doors and windows exactly where the grey geometry shows them.'
    : 'Keep everything outside the masked area exactly as in Picture 1: the walls, floor, ceiling, doors and windows must not change at all. Inside the masked area paint only the furniture, exactly where the grey blocks are.';
  return ['Photorealistic real photo, real camera, natural light, ' + style + '.', keep,
    finish ? 'Room materials: ' + finish + '.' : '',
    'Furniture specification (follow exactly, identical in every shot): ' + furnitureSpec(M) + '.',
    'Dark or tinted grey blocks are glass partitions or furniture, never a painted coloured wall.',
    hasRef ? 'Picture 2 shows this room\'s furniture already approved from another camera: copy its partitions, desks, monitors, chairs, cabinets and objects exactly.' : '',
    note ? 'Fix from the last review: ' + note : '',
    'No people, no text, no logos, no watermark.'].filter(Boolean).join(' ');
}

/** 纯函数：拼 ComfyUI 工作流。init/mask/depth/edge/ref 是已上传的文件名。 */
export function projWorkflow({ prompt, init, mask, depth, edge, ref = '', seed = 7, prefix = 'ic_scene_proj/x', opt = {} }) {
  const o = { ...PROJ, ...opt };
  const w = {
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
    40: { class_type: 'LoadImage', inputs: { image: init } },
    41: { class_type: 'LoadImage', inputs: { image: mask } },
    42: { class_type: 'ImageToMask', inputs: { image: ['41', 0], channel: 'red' } },
    43: { class_type: 'VAEEncode', inputs: { pixels: ['40', 0], vae: ['5', 0] } },
    44: { class_type: 'SetLatentNoiseMask', inputs: { samples: ['43', 0], mask: ['42', 0] } },
    30: { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['6', 0], prompt, vae: ['5', 0], image1: ['40', 0] } },
    31: { class_type: 'FluxKontextMultiReferenceLatentMethod', inputs: { conditioning: ['30', 0], reference_latents_method: 'index_timestep_zero' } },
    32: { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['6', 0], prompt: '', vae: ['5', 0] } },
    33: { class_type: 'FluxKontextMultiReferenceLatentMethod', inputs: { conditioning: ['32', 0], reference_latents_method: 'index_timestep_zero' } },
    50: { class_type: 'KSampler', inputs: { model: ['22', 0], positive: ['31', 0], negative: ['33', 0], latent_image: ['44', 0], seed, steps: o.steps, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
    51: { class_type: 'VAEDecode', inputs: { samples: ['50', 0], vae: ['5', 0] } },
    53: { class_type: 'InvertMask', inputs: { mask: ['42', 0] } },
    52: { class_type: 'ImageCompositeMasked', inputs: { destination: ['51', 0], source: ['40', 0], x: 0, y: 0, resize_source: false, mask: ['53', 0] } },   // 壳像素原样贴回
    9: { class_type: 'SaveImage', inputs: { images: ['52', 0], filename_prefix: prefix } },
  };
  if (ref) {
    w[60] = { class_type: 'LoadImage', inputs: { image: ref } };
    w[61] = { class_type: 'ImageScaleToTotalPixels', inputs: { image: ['60', 0], upscale_method: 'lanczos', megapixels: 1, resolution_steps: 1 } };
    w[30].inputs.image2 = ['61', 0];
  }
  return Object.fromEntries(Object.entries(w).map(([k, v]) => [String(k), v]));
}

/** 投影统计 → 要不要补锚点（只对机位图；锚点自己可以画没覆盖的地方）。返回说明文字或 ''。 */
export function needAnchorNote(stats, { kind = 'shot', anchors = 0, maxUncovered = PROJ.maxUncovered } = {}) {
  if (kind === 'anchor') return '';
  if (!anchors) return '这个地点还没有站位验收过的锚点图，先出锚点（4–6 张覆盖各面墙）再出机位图';
  if (stats && Number(stats.uncovered_shell) > maxUncovered) {
    return '锚点没拍到这一镜里 ' + Math.round(Number(stats.uncovered_shell) * 100) + '% 画面的墙地顶（' + arr(stats.walls_uncovered).slice(0, 3).join('、') + '），不让模型猜：请补一张朝向这面墙的锚点';
  }
  return '';
}

/** 审图（只看家具和人能不能放下；墙窗门是投影来的，不审）。 */
export function projReviewPrompt(M) {
  return ['这张是某个房间的一个机位空场图。墙、地、顶、门窗是从已验收照片投影过来的，位置不用审，但缺块、描边要报。只审下面四条，每条给 ok:true/false 和一句 note：',
    '1. furniture：家具位置、大小和第二张深度图（近白远黑，只有形状、没有颜色）对得上，规格照这一段：' + furnitureSpec(M) + '；每件家具的品类要和规格里的名字对得上（柜台就是柜台，不能画成餐桌、办公桌或空柜子）；没有多出、少掉、变形的大件。第二张图没有颜色，不要拿颜色去比，颜色只按规格判。',
    '2. people_room：画面里留出了人能站、能坐的地方（椅子、通道没被东西堵住）。',
    '3. clean：画面里没有人、没有可读文字、没有 logo、没有水印。',
    '4. photo：像真实照片，不像 CG 或插画；没有糊成一片或明显拼接痕迹；家具四周没有白色或半透明的剪影描边，天花、墙面没有缺块、破洞或色块。',
    '只输出 JSON：{"items":[{"key":"furniture","ok":true,"note":""},…]}'].join('\n');
}
export async function reviewProjImage(cfg, M, artAbs, shapeAbs, deps = {}) {
  const chat = deps.brainChat || brainChat;
  const r = await chat(cfg, [{ role: 'system', content: '你是场景美术审图员，只按给的四条判，只输出 JSON。' },
    buildVisionUserMessage(projReviewPrompt(M), [dataUrl(artAbs), dataUrl(shapeAbs)].filter(Boolean))], { json: true, temperature: 0.1, maxTokens: 800 });
  let p = null; try { p = extractJson(r.content || ''); } catch { p = null; }
  const items = arr(p && p.items).map((x) => ({ key: String(x.key || ''), ok: x.ok === true, note: String(x.note || '') }));
  if (!items.length) return { verdict: 'fail', items: [], failed: ['unreadable'] };
  const failed = items.filter((x) => !x.ok).map((x) => x.key);
  return { verdict: failed.length ? 'fail' : 'pass', items, failed };
}

/**
 * 出一张（锚点或机位图）。cam：{ id, kind }；whiteDir：本机位白模目录（白模.png / 深度.png / 深度_米.png / 线稿.png）。
 * anchors：[{ id, cam, z, img }]（绝对路径）。furnRef：家具参考图绝对路径或 ''。
 * 返回 { ok, file, tries, stats, need_anchor? }。
 */
export const WHITE_FIX_PROMPT = 'The masked areas are blank white patches that were left unpainted. Paint what really belongs there so it continues the surrounding photo naturally: the wall, floor, counter or furniture around it, same materials and light. No white patches, no outlines, no people, no text.';

/** 重画区里的大块白斑：{ blobs:[[x,y,w,h]], white_frac, mask }（mask 是白斑区膨胀后的遮罩，没有白斑时为空）。 */
async function whiteBlobs(deps, regionMask, img, base) {
  const job = base + '.json'; const out = base + '_mask.png';
  fs.writeFileSync(job, JSON.stringify({ white: { img, mask: regionMask, out_mask: out } }));
  try {
    const r = JSON.parse(String(await deps.runPy(deps.py, [path.join(deps.tools, 'proj_shell.py'), job])).trim().split('\n').pop());
    return { blobs: arr(r.blobs), white_frac: Number(r.white_frac) || 0, mask: arr(r.blobs).length && fs.existsSync(out) ? out : '' };
  } catch { return null; }
}

export async function projOne(ctx, M, cam, whiteDir, outBase, { anchors = [], furnRef = '', note = '', seed0 = 7, finish = '' } = {}, deps = {}) {
  const smc = (ctx.cfg && ctx.cfg.sceneMv) || {};
  const opt = { ...PROJ, ...(smc.proj || {}) };
  const kind = cam.kind === 'anchor' ? 'anchor' : 'shot';
  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  const z = path.join(whiteDir, '深度_米.png');
  if (!fs.existsSync(z)) throw new Error('白模缺米制深度（深度_米.png），要用新版白模重渲：' + whiteDir);
  const jobFile = outBase + '_proj.json'; const init = outBase + '_init.png'; const mask = outBase + '_mask.png';
  fs.writeFileSync(jobFile, JSON.stringify({ W: 1280, H: 720, room: M.exterior ? null : M.room, exterior: !!M.exterior, erode: opt.erode,
    target: { cam: { pos: cam.pos, eye: cam.eye, yaw: cam.yaw, pitch: cam.pitch, roll: cam.roll || 0, lens_mm: cam.lens_mm }, z, white: path.join(whiteDir, '白模.png') },
    anchors, out_init: init, out_mask: mask }));
  const stats = JSON.parse(String(await deps.runPy(deps.py, [path.join(deps.tools, 'proj_shell.py'), jobFile])).trim().split('\n').pop());
  const need = needAnchorNote(stats, { kind, anchors: anchors.length, maxUncovered: opt.maxUncovered });
  if (need) return { ok: false, need_anchor: true, note: need, stats, tries: [] };
  const gen = deps.generateTask || generateTask; const up = deps.uploadTaskInput || uploadTaskInput; const dl = deps.downloadTaskOutput || downloadTaskOutput;
  const tag = 'ic_proj_' + crypto.randomBytes(4).toString('hex');
  const names = {};
  if (!(opt.redraw === 'h3' && deps.h3Edit)) for (const [k, f] of Object.entries({ init, mask, depth: path.join(whiteDir, '深度.png'), edge: path.join(whiteDir, '线稿.png'), ...(furnRef && fs.existsSync(furnRef) ? { ref: furnRef } : {}) })) names[k] = await up(ctx.cfg, f, tag + '_' + k + path.extname(f).toLowerCase());
  const tries = [];
  let last = null;
  for (let n = 0; n < Math.max(1, opt.maxTries); n++) {
    const seed = seed0 + n * 4;
    const hint = [note, ...tries.flatMap((t) => arr(t.review.items).filter((x) => !x.ok && x.note).map((x) => x.note))].filter(Boolean).slice(0, 4).join('; ');
    let f = outBase + '_p' + seed + '.png';
    if (opt.redraw === 'h3' && deps.h3Edit) {
      // H3 整张图生图（第一张锚点没有可投影的，降噪 1.0；其余 0.7），再把壳像素贴回（各机位墙地顶一模一样）
      const raw = outBase + '_h' + seed + '.png';
      if (opt.furnFree && kind === 'shot' && stats.kept > 0.02) {
        const cond = outBase + '_cond.png'; const fmask = outBase + '_fmask.png'; const bj = outBase + '_blank.json';
        if (!fs.existsSync(cond)) {
          fs.writeFileSync(bj, JSON.stringify({ blank: { init, mask, out_cond: cond, out_mask: fmask, dilate: opt.furnDilate, feather: opt.furnFeather, ...(opt.furnNear > 0 ? { depth: z } : {}), near: opt.furnNear, near_level: opt.furnNearLevel, near_blur: opt.furnNearBlur } }));
          await deps.runPy(deps.py, [path.join(deps.tools, 'proj_shell.py'), bj]);
        }
        const ref = furnRef && fs.existsSync(furnRef) ? [furnRef] : [];
        await deps.h3Edit(ctx.cfg, cond, raw, furnFreePrompt(M, { hasRef: !!ref.length, note: hint, finish }), { seed, denoise: opt.furnDenoise, mask: fmask, extra: ref, megapixels: 1.0, jobId: ctx.jobId, isAborted: ctx.isAborted });
      } else await deps.h3Edit(ctx.cfg, init, raw, projH3Prompt(M, { kind, note: hint, finish }), { seed, denoise: stats.kept > 0.02 ? opt.h3Denoise : opt.h3AnchorFirstDenoise, megapixels: 1.0, jobId: ctx.jobId, isAborted: ctx.isAborted });
      const pj = outBase + '_paste.json';
      fs.writeFileSync(pj, JSON.stringify({ paste: { gen: raw, init, mask, out: f } }));
      await deps.runPy(deps.py, [path.join(deps.tools, 'proj_shell.py'), pj]);
    } else {
      const wf = projWorkflow({ prompt: projPrompt(M, { kind, hasRef: !!names.ref, note: hint, finish }), init: names.init, mask: names.mask, depth: names.depth, edge: names.edge, ref: names.ref || '', seed, prefix: 'ic_scene_proj/' + tag + '_' + n, opt });
      const r = await gen(ctx.cfg, wf, { jobId: ctx.jobId, isAborted: ctx.isAborted });
      const img = (r.outputs || []).find((o) => /\.(png|jpe?g|webp)$/i.test(o.filename || ''));
      if (!img) throw new Error('投影重画没有产出图片');
      fs.writeFileSync(f, await dl(ctx.cfg, img));
    }
    // Qwen 重画的锚点：再照片化一遍（低降噪，布局不动）
    if (opt.redraw !== 'h3' && kind === 'anchor' && opt.anchorRealism !== false && deps.h3Edit) {
      const real = outBase + '_p' + seed + '_real.png';
      try { await deps.h3Edit(ctx.cfg, f, real, REALISM_PROMPT, { seed, denoise: opt.realismDenoise, megapixels: 1.0, jobId: ctx.jobId, isAborted: ctx.isAborted }); if (fs.existsSync(real)) f = real; } catch { /* 照片化失败就用重画的原图 */ }
    }
    // 重画区里的大块白斑：程序检（看图的模型拦不住，12-05 L02 6/6 全过）。有就对白斑区再补画一遍，补完还有就判这张不过
    let white = null;
    if (opt.redraw === 'h3' && deps.h3Edit && kind === 'shot') {
      white = await whiteBlobs(deps, mask, f, outBase + '_white' + seed);
      if (white && white.blobs.length) {
        const fixed = outBase + '_p' + seed + '_w.png';
        try {
          await deps.h3Edit(ctx.cfg, f, fixed, WHITE_FIX_PROMPT + ' ' + furnitureSpec(M), { seed: seed + 1, denoise: 1, mask: white.mask, megapixels: 1.0, jobId: ctx.jobId, isAborted: ctx.isAborted });
          if (fs.existsSync(fixed)) { f = fixed; white = await whiteBlobs(deps, mask, f, outBase + '_white' + seed + 'b'); }
        } catch { /* 补画失败就按原图判 */ }
      }
    }
    // 审图用深度图（只有形状、没有颜色）：白模的占位色（红椅子、蓝屏幕）会让审图拿颜色去比（12-05 自测全部误判）
    let review = await (deps.reviewProj || reviewProjImage)(ctx.cfg, M, f, path.join(whiteDir, '深度.png'), deps);
    if (white && white.blobs.length) {
      const item = { key: 'clean', ok: false, note: '画面里有 ' + white.blobs.length + ' 块大白斑（占 ' + Math.round(white.white_frac * 1000) / 10 + '%），家具后面或地面整块发白，没画出东西' };
      review = { verdict: 'fail', items: [...arr(review.items).filter((x) => x.key !== 'clean'), item], failed: [...new Set([...arr(review.failed).filter((k) => k !== 'clean'), 'clean'])] };
    }
    tries.push({ how: 'proj' + seed, file: f, review });
    last = f;
    if (review.verdict === 'pass') break;
  }
  const ok = !!tries.length && tries[tries.length - 1].review.verdict === 'pass';
  return { ok, file: ok ? last : '', stats,
    tries: tries.map((t) => ({ how: t.how, file: path.basename(t.file), verdict: t.review.verdict, failed: t.review.failed, notes: arr(t.review.items).filter((x) => !x.ok).map((x) => x.key + '：' + x.note) })) };
}

// ———— 投影法 B 版（12-05 总导定）：锚点＝照片级空房间 ————
// 空壳白模（SM_SHELL=1：去掉家具陈设，只留墙地顶门窗灯和建筑件）→ 多模态模型看图、按母本 finish 写照片级描述 → H3 降噪 0.8、两个种子
// → 几何校验（geo_check.py：空壳线稿被锚点边缘覆盖的比例、竖直线单算）→ 挑过了的里最好的一张交站位验收。家具一律在出机位图时按白模剪影重画。

/** 新地点自动定锚点机位：每面墙一张，站在对面墙前约 0.8 米、正对这面墙，平视广角。 */
export function autoAnchorCams(M) {
  const R = M && M.room; if (!R || M.exterior) return [];
  const cx = (R.x0 + R.x1) / 2; const cy = (R.y0 + R.y1) / 2; const d = 0.8;
  return [
    { pos: [cx, R.y0 + d], yaw: 0, wall: '北墙' }, { pos: [cx, R.y1 - d], yaw: 180, wall: '南墙' },
    { pos: [R.x0 + d, cy], yaw: 90, wall: '东墙' }, { pos: [R.x1 - d, cy], yaw: 270, wall: '西墙' },
  ].map((c, i) => ({ id: 'A_' + (i + 1), pos: [+c.pos[0].toFixed(2), +c.pos[1].toFixed(2)], eye: 1.6, yaw: c.yaw, pitch: -3, lens_mm: 20, wall: c.wall }));
}

const SIDE_ZH = { north: '北', east: '东', south: '南', west: '西' };
const KIND_ZH = { window: '窗', glass_door: '玻璃门', door: '门', opening: '无门洞口（只是墙上开的洞，不画门板）' };
/**
 * 机位朝向 → 画面里看得到哪几面墙（yaw 0=朝北、90=朝东、180=朝南、270=朝西）。
 * 返回 { front, left, right, back }，值是 north/east/south/west；cam 缺就返回 null。
 */
export function wallsInView(cam) {
  if (!cam || !Number.isFinite(+cam.yaw)) return null;
  const order = ['north', 'east', 'south', 'west'];
  const i = ((Math.round(+cam.yaw / 90) % 4) + 4) % 4;
  return { front: order[i], right: order[(i + 1) % 4], back: order[(i + 2) % 4], left: order[(i + 3) % 4] };
}
/** 门窗按机位分「正对／左侧／右侧／镜头背后」写，带母本原名（门的颜色材质在名字里）。 */
export function openingsByView(M, cam) {
  const v = wallsInView(cam); const ops = arr(M && M.openings);
  const one = (o) => (o.name || o.kind) + '（' + (KIND_ZH[o.kind] || o.kind) + '）';
  if (!v) return { text: ops.map((o) => one(o) + '（' + (SIDE_ZH[o.side] || o.side) + '墙）').join('、'), back: '' };
  const part = (side, tag) => { const xs = ops.filter((o) => o.side === side).map(one); return tag + '（' + SIDE_ZH[side] + '墙）：' + (xs.length ? xs.join('、') : '实墙，没有门窗'); };
  const backOps = ops.filter((o) => o.side === v.back).map((o) => o.name || o.kind);
  return { text: [part(v.front, '正对镜头'), part(v.left, '画面左侧'), part(v.right, '画面右侧')].join('；'),
    back: SIDE_ZH[v.back] + '墙在镜头背后，画面里看不到' + (backOps.length ? '，它上面的' + backOps.join('、') + '一律不要画进画面' : '') };
}
/** 多模态模型看空壳图、按母本写照片级空房间描述（中文）。cam 给了就按机位朝向只写看得到的墙和门窗（12-05 站位：背后的南墙玻璃被画到正前方）。 */
export async function describeShell(cfg, M, litAbs, deps = {}, cam = null) {
  const chat = deps.brainChat || brainChat;
  const fin = M && M.finish ? Object.entries(M.finish).filter(([k, v]) => typeof v === 'string' && !/source|来源/.test(k)).map(([k, v]) => k + '：' + v).join('；') : '';
  const ov = openingsByView(M, cam);
  const ask = ['图里是一个房间的空壳白模（只有墙、地、顶、门窗和灯，家具还没放）。写一段给图像模型的改图描述（中文，150–250 字）：',
    '把这张白模改成一张照片级写实的室内实拍照片，房间是空的、家具还没进场；镜头、墙角线、门窗的位置和大小一律照白模不动。',
    '材质照这一段：' + fin + '。门窗按镜头方向：' + ov.text + '。' + (ov.back ? ov.back + '；材质里提到的这面墙的东西也不要写成在正前方。' : ''),
    '描述按「正对镜头的是什么 → 左右两侧 → 地面和顶」的顺序写，门要写清颜色和材质（照门窗名字里的原话）。深灰的大块是玻璃（窗或玻璃隔断），画成真实的玻璃和窗外景；暗褐色的洞是无门洞口，画成通往别处的开口，不画门板。',
    '写清光线（自然日光从窗进来）、材质纹理、真实相机质感；不要人、不要家具、不要文字和 logo。只输出这段描述。'].join('\n');
  const r = await chat(cfg, [buildVisionUserMessage(ask, [dataUrl(litAbs)].filter(Boolean))], { temperature: 0.3, maxTokens: 700 });
  const t = String((r && r.content) || '').trim();
  return t || ('照片级写实的室内实拍照片：' + ((M && M.name) || '房间') + '，空房间，家具还没进场。材质：' + fin + '。镜头、墙角线、门窗位置和大小照原图不动。自然日光，真实材质纹理，不要人和文字。');
}

/**
 * 出一张 B 版锚点。shellDir：空壳白模目录（材质光照.png / 线稿.png / 深度_米.png）。
 * 返回 { ok, file, geo, tries:[{ how, file, verdict, failed, notes }] }：两个种子都出，几何校验过了的里取 recall+vrecall 最高的。
 */
export async function anchorShell(ctx, M, cam, shellDir, outBase, { note = '', seeds = [7, 11] } = {}, deps = {}) {
  const smc = (ctx.cfg && ctx.cfg.sceneMv) || {};
  const opt = { ...PROJ, ...(smc.proj || {}) };
  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  const lit = path.join(shellDir, '材质光照.png'); const lines = path.join(shellDir, '线稿.png');
  if (!fs.existsSync(lit)) throw new Error('空壳白模缺材质光照图：' + shellDir);
  const desc = await (deps.describeShell || describeShell)(ctx.cfg, M, lit, deps, cam);
  fs.writeFileSync(outBase + '_desc.txt', desc);
  const tries = [];
  for (const seed of seeds) {
    const f = outBase + '_s' + seed + '.png';
    await deps.h3Edit(ctx.cfg, lit, f, desc + (note ? ' 上一轮退回意见：' + note : ''), { seed, denoise: opt.anchorDenoise || 0.8, megapixels: 1.0, jobId: ctx.jobId, isAborted: ctx.isAborted });
    let geo = { ok: true, recall: 1, vrecall: 1, note: '没有线稿，未校验' };
    if (fs.existsSync(lines)) geo = JSON.parse(String(await deps.runPy(deps.py, [path.join(deps.tools, 'geo_check.py'), f, lines])).trim().split('\n').pop());
    tries.push({ how: 'shell' + seed, file: f, geo });
  }
  const passed = tries.filter((t) => t.geo.ok).sort((a, b) => (b.geo.recall + b.geo.vrecall) - (a.geo.recall + a.geo.vrecall));
  const best = passed[0] || null;
  return { ok: !!best, file: best ? best.file : '', geo: best ? best.geo : null,
    tries: tries.map((t) => ({ how: t.how, file: path.basename(t.file), verdict: t.geo.ok ? 'pass' : 'fail', failed: t.geo.ok ? [] : ['geometry'], notes: t.geo.ok ? [] : ['geometry：墙角线、门窗框和空壳对不上（线稿覆盖 ' + t.geo.recall + '，竖线 ' + t.geo.vrecall + '）'] })) };
}
