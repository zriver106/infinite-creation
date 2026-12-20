// 机位底图的局部改图：Qwen-Image-Edit 只重画框里那一块，框外用原图像素贴回，一个像素都不动。和出片同一套排队（generateTask）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { generateTask, uploadTaskInput, downloadTaskOutput } from '../core/backend.js';
import { resolveProjectPath } from '../core/refs.js';
import { projectDir } from '../core/config.js';
import { keyframeSettings } from '../core/keyframe-gen.js';
import { getPlate, savePlate, plateDepthPrompt, PLATE_DIR, MAX_TRIES } from '../core/camera-plate.js';

const snap = (v, n = 16) => Math.max(n, Math.round(v / n) * n);
/** region：[x0,y0,x1,y1]，0–1。refs：人物定妆图（≤2）。 */
export function buildPlateEditWorkflow({ image, refs = [], prompt, region, seed, W, H, prefix }, S) {
  const [x0, y0, x1, y1] = region; const bx = Math.round(x0 * W), by = Math.round(y0 * H);
  const bw = Math.min(W - bx, Math.max(16, Math.round((x1 - x0) * W))), bh = Math.min(H - by, Math.max(16, Math.round((y1 - y0) * H)));
  const wf = {
    1: { class_type: 'UNETLoader', inputs: { unet_name: S.unet, weight_dtype: 'default' } },
    2: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: S.lora, strength_model: 1.0 } },
    3: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['2', 0], shift: S.shift } },
    4: { class_type: 'CLIPLoader', inputs: { clip_name: S.clip, type: 'qwen_image', device: 'default' } },
    5: { class_type: 'VAELoader', inputs: { vae_name: S.vae } },
    6: { class_type: 'LoadImage', inputs: { image } },
    7: { class_type: 'ImageScale', inputs: { image: ['6', 0], upscale_method: 'lanczos', width: W, height: H, crop: 'center' } },
    9: { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['4', 0], prompt, vae: ['5', 0], image1: ['7', 0] } },
    10: { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['4', 0], prompt: '' } },
    16: { class_type: 'VAEEncode', inputs: { pixels: ['7', 0], vae: ['5', 0] } },
    40: { class_type: 'SolidMask', inputs: { value: 0.0, width: W, height: H } },
    41: { class_type: 'SolidMask', inputs: { value: 1.0, width: bw, height: bh } },
    42: { class_type: 'MaskComposite', inputs: { destination: ['40', 0], source: ['41', 0], x: bx, y: by, operation: 'add' } },
    43: { class_type: 'SetLatentNoiseMask', inputs: { samples: ['16', 0], mask: ['42', 0] } },
    12: { class_type: 'KSampler', inputs: { model: ['3', 0], positive: ['9', 0], negative: ['10', 0], latent_image: ['43', 0], seed, steps: S.steps, cfg: S.cfg, sampler_name: 'euler', scheduler: 'simple', denoise: 1.0 } },
    13: { class_type: 'VAEDecode', inputs: { samples: ['12', 0], vae: ['5', 0] } },
    44: { class_type: 'FeatherMask', inputs: { mask: ['41', 0], left: bx > 0 ? 12 : 0, top: by > 0 ? 12 : 0, right: bx + bw < W ? 12 : 0, bottom: by + bh < H ? 12 : 0 } },
    45: { class_type: 'MaskComposite', inputs: { destination: ['40', 0], source: ['44', 0], x: bx, y: by, operation: 'add' } },
    46: { class_type: 'ImageCompositeMasked', inputs: { destination: ['7', 0], source: ['13', 0], x: 0, y: 0, resize_source: false, mask: ['45', 0] } },
    14: { class_type: 'SaveImage', inputs: { images: ['46', 0], filename_prefix: prefix } },
  };
  refs.slice(0, 2).forEach((name, i) => { wf[30 + i] = { class_type: 'LoadImage', inputs: { image: name } }; wf[9].inputs['image' + (i + 2)] = [String(30 + i), 0]; });
  return wf;
}

/** 改一次底图，存成候选。from 不给就从来源图改；给候选就接着改。最多 MAX_TRIES 次，用完报出来，不再抽。 */
export async function editPlate(ctx, plateId, { prompt, region, refAbs = [], from = '', seed = 0 } = {}, deps = {}) {
  const p = getPlate(ctx.projectId, plateId); if (!p) throw new Error('底图不存在');
  if (p.tries >= MAX_TRIES) throw Object.assign(new Error('这张底图已经改了 ' + MAX_TRIES + ' 次，不再抽，报给审图的人'), { code: 'TRIES_USED' });
  if (!String(prompt || '').trim()) throw new Error('要写改什么');
  if (!Array.isArray(region) || region.length !== 4 || !region.every((v) => Number(v) >= 0 && Number(v) <= 1) || region[2] <= region[0] || region[3] <= region[1]) throw new Error('region 要是 [x0,y0,x1,y1]，0–1');
  const base = from || p.source.rel;
  if (![p.source.rel, ...p.candidates.map((c) => c.rel)].includes(base)) throw new Error('from 只能是来源图或自己的候选');
  const gen = deps.generateTask || generateTask, up = deps.uploadTaskInput || uploadTaskInput, dl = deps.downloadTaskOutput || downloadTaskOutput;
  const S = keyframeSettings(ctx.cfg); const abs = resolveProjectPath(ctx.projectId, base);
  const { W, H } = deps.size || await sizeOf(abs);
  const n = p.tries + 1; const tag = plateId + '_' + n + '_' + crypto.randomBytes(3).toString('hex'); const sd = Number(seed) || crypto.randomInt(1, 2 ** 31);
  savePlate(ctx.projectId, { ...p, tries: n });   // 先记次数：中途失败也算用掉一次
  const image = await up(ctx.cfg, abs, tag + '.png'); const refs = [];
  for (const [i, a] of refAbs.slice(0, 2).entries()) refs.push(await up(ctx.cfg, a, tag + '_ref' + i + path.extname(a).toLowerCase()));
  const wideOrBg = (Number(region[2]) - Number(region[0]) >= 0.6) || /背景|后排|同事|群演|background|colleague|crowd|far row/i.test(String(prompt || ''));
  const editPrompt = wideOrBg ? plateDepthPrompt(prompt, { hasBackgroundCrowd: Boolean(p.background) }) : String(prompt || '').trim();
  const r = await gen(ctx.cfg, buildPlateEditWorkflow({ image, refs, prompt: editPrompt, region: region.map(Number), seed: sd, W, H, prefix: 'ic_plate/' + tag }, S), { jobId: ctx.jobId, isAborted: ctx.isAborted });
  const img = (r.outputs || []).find((o) => /\.(png|jpe?g|webp)$/i.test(o.filename || '')); if (!img) throw new Error('改图没有产出');
  const rel = PLATE_DIR + '/' + plateId + '/cand_' + n + '.png';
  fs.writeFileSync(path.join(projectDir(ctx.projectId), rel), await dl(ctx.cfg, img));
  const cur = getPlate(ctx.projectId, plateId);
  return savePlate(ctx.projectId, { ...cur, candidates: [...cur.candidates, { rel, n, from: base, prompt, region, seed: sd, at: Date.now() }] });
}
async function sizeOf(abs) {
  const { probeVideoInfo } = await import('../core/ffmpeg.js'); const i = await probeVideoInfo(abs);
  const k = Math.max(1, 1280 / i.width); return { W: snap(i.width * k), H: snap(i.height * k) };
}
