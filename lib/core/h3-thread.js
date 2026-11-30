// 本机 H3-Image 线程（总导 11-28：资产出图默认走它，am 留作备用）：派单、审图、入库这套编排不动，只把「出图的人」从 am（Mac 上的 Muse）
// 换成本机 ComfyUI 上的 MiniMax-H3-Image。
//   · 工作区：<数据目录>/h3_workspace/，目录结构和 am 工作区一样（outDir / refDir），收图那一步把两边的文件合起来看。
//   · 派单：同一份派单文字先交给大模型改写成一段英文生图提示词（派单里的路径、交图格式这类不进提示词），再出图：
//     有底图 / 已审过的格 / 上一轮原图时走编辑（第一张当 <Picture 1>），没有就文生图。人物、服装是横版设定板（16:9）。
//   · 一张出完写进工作区 outDir/<派单里的文件名>；下一拍收图、起审图，和 am 回图一样。出错写同名 .error.txt，日志里记一条，不自动重派。
//   · 同一时间只出一张（按顺序排队），GPU 走 backend.generateTask（和出片同一套闸门）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, loadConfig } from './config.js';
import { logger } from './logger.js';
import { generateTask, uploadTaskInput, downloadTaskOutput } from './backend.js';
import { getDefaultSpecById } from './workflow-specs.js';
import { buildWorkflow } from './workflow-runner.js';
import { assetTextNote, validateAssetTextRewrite } from './asset-text.js';
import { uiMasterSpec, uiMasterNote, uiSemanticText, uiImageInfo } from './ui-master.js';
import { validateH3LocalEdit, applyH3LocalEdit, createH3ProtectionMask } from './h3-local-edit.js';

export const H3_SESSION_PREFIX = 'h3:';
export const isH3Thread = (th) => !!th && (th.kind === 'h3' || String(th.session || '').startsWith(H3_SESSION_PREFIX));
export const h3Root = () => path.join(DATA_DIR, 'h3_workspace');
const IMG = /\.(png|jpe?g|webp)$/i;

/** 资产出图的本机 H3 线程（每个车道一个）。config.assetImage.h3 === false 时不用。 */
export function h3Threads(cfg = loadConfig()) {
  if (cfg && cfg.assetImage && cfg.assetImage.h3 === false) return [];
  return [
    { name: 'H3·人物', session: H3_SESSION_PREFIX + 'person', lane: 'person', kind: 'h3' },
    { name: 'H3·场景', session: H3_SESSION_PREFIX + 'scene', lane: 'scene', kind: 'h3' },
    { name: 'H3·道具UI', session: H3_SESSION_PREFIX + 'prop', lane: 'prop', kind: 'h3' },
  ];
}
/** am 线程还用不用：缺省只当备用（config.assetImage.amAlso === true 才和 H3 一起派新单）。 */
export const amAlso = (cfg = loadConfig()) => !!(cfg && cfg.assetImage && cfg.assetImage.amAlso === true) || h3Threads(cfg).length === 0;

const safeRel = (remote) => { const r = String(remote || '').replace(/\\/g, '/').replace(/^\/+/, ''); if (!r || r.split('/').includes('..')) throw new Error('工作区路径不对：' + remote); return r; };
const abs = (remote) => path.join(h3Root(), safeRel(remote));

export function h3Put(local, remote) {
  try { const to = abs(remote); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(local, to); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
}
export function h3List(dir) {
  try {
    const d = abs(dir); if (!fs.existsSync(d)) return { ok: true, files: [] };
    return { ok: true, files: fs.readdirSync(d).filter((n) => fs.statSync(path.join(d, n)).isFile()).map((n) => { const st = fs.statSync(path.join(d, n)); return { name: n, size: st.size, modifiedAt: st.mtime.toISOString(), src: 'h3' }; }) };
  } catch (e) { return { ok: false, error: e.message }; }
}
export const h3Has = (remote) => { try { return fs.existsSync(abs(remote)); } catch { return false; } };
export function h3Get(remote, local) {
  try { fs.mkdirSync(path.dirname(local), { recursive: true }); fs.copyFileSync(abs(remote), local); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
}

/** 派单文字 → 生图提示词（大模型改写）。deps.chat 注入便于测试。 */
export function promptRequest(text, { kind = 'character', images = 0 } = {}) {
  return [
    '下面是一张资产图的派单（原本发给人工美术）。把它改写成给图像生成模型的一段英文提示词；画面中明确要求的文字必须保持原语言原文，不能翻译成英文。只输出提示词本身，不要解释。',
    '要求：照派单里「要画什么」「画风」「格说明」「本格可见」逐条写进去；派单里的文件路径、存图、交图、对照表、轮次这些流程话不写进生图提示词。',
    assetTextNote(text),
    kind === 'character' ? '人物的外观年龄严格照派单写（写成「looks exactly N years old」），照片级写实、皮肤干净自然，不要皱纹、斑点、颗粒、描边，除非派单写了。' : '',
    kind === 'character' ? '人物 / 服装是横版设定板：左边约 1/3 是面部特写，右边约 2/3 是同一个人的全身正面、侧面、背面三视图，比例一致，白或浅灰底。' : '',
    images ? '会附 ' + images + ' 张图：第一张是 <Picture 1>（照它改或照它保持一致），其余依次是 <Picture 2> 起；提示词里按派单的意思写明每张图怎么用（例如「Edit <Picture 1>: ...」「keep the room exactly as in <Picture 2>」）。' : '没有附图，是从零出一张。',
    '派单原文：\n' + String(text || ''),
  ].filter(Boolean).join('\n');
}

let chain = Promise.resolve();

/**
 * 派一张给本机 H3 线程（对应 amSend）：立刻返回已送达，后台排队出图。
 * job：{ text, outFile（工作区里的相对路径）, images:[本机图片路径]（第一张当 <Picture 1>）, kind }
 */
export function h3Dispatch(job, deps = {}) {
  const run = () => h3Render(job, deps).catch((e) => {
    logger.warn('H3 线程出图失败：' + e.message, { out: job.outFile });
    try { const f = abs(job.outFile) + '.error.txt'; fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(e.stack || e.message)); } catch { /* 写不了错误文件就只记日志 */ }
  });
  chain = chain.then(run, run);
  return { ok: true, confirmed: true, queued: chain };
}

export async function h3Render(job, deps = {}) {
  const checkCancelled = () => { if (job.isAborted?.()) throw new Error('H3 出图已取消'); };
  checkCancelled();
  const ui = job.ui_master ? uiMasterSpec(job.ui_master) : null;
  const text = uiSemanticText(String(job.text || ''), ui) + uiMasterNote(ui);
  const cfg = deps.cfg || loadConfig();
  let localEdit = null;
  if (job.localEdit !== undefined) {
    if (ui) throw new Error('H3 localEdit 不与 UI 画布模式混用');
    if (!job.strictInputs || !Array.isArray(job.images) || !job.images.length || job.images.some((f) => !f || !fs.existsSync(f) || !fs.statSync(f).isFile())) throw new Error('H3 localEdit 必须提供 strictInputs 和实际编辑底图/参考图');
    localEdit = validateH3LocalEdit(job.localEdit, uiImageInfo(job.images[0]));
  }
  let protectionMask = null;
  const maskIntegrity = () => {
    const changed = [];
    if (protectionMask) for (const kind of ['source', 'snapshot']) {
      try {
        const bytes = fs.readFileSync(protectionMask[kind]);
        if (bytes.length !== protectionMask.size || crypto.createHash('sha256').update(bytes).digest('hex') !== protectionMask.sha256) changed.push(kind);
      } catch { changed.push(kind); }
    }
    return { ok: !changed.length, changed };
  };
  const assertMask = () => { if (!maskIntegrity().ok) throw new Error('H3 localEdit保护mask来源/快照在提交期间变化'); };
  if (localEdit?.protection) {
    const maskFile = abs(job.outFile) + '.protection_' + crypto.randomUUID() + '.png';
    const mask = createH3ProtectionMask(localEdit, maskFile);
    const snapshot = maskFile + '.snapshot.png';
    fs.copyFileSync(mask.file, snapshot, fs.constants.COPYFILE_EXCL);
    protectionMask = { slot: 'composite_mask', role: 'protection', purpose: 'pixel composite only, never a model image slot', source: mask.file, snapshot, ...mask };
    assertMask();
  }
  const chat = deps.chat || (async (messages) => { const { brainChat } = await import('../agent/brain.js'); return brainChat(cfg, messages, { temperature: 0.3, maxTokens: job.rewriteMaxTokens || 1500 }); });
  if (job.strictInputs && (!Array.isArray(job.images) || job.images.length > 4 || job.images.some((f) => !f || !fs.existsSync(f) || !fs.statSync(f).isFile()))) throw new Error('H3 参考图缺失或数量不支持，不能静默丢图');
  const imgs = (job.images || []).filter((f) => f && fs.existsSync(f)).slice(0, 4);
  if (ui && imgs.length) for (const f of imgs) { const size = uiImageInfo(f); if (size.width !== ui.width || size.height !== ui.height) throw new Error('UI 编辑底图必须与已配置画布同尺寸，不自动拉伸'); }
  const r = await chat([{ role: 'system', content: '你是图像生成提示词改写员。用英文描述画面，但派单明确要求的画面文字必须逐字保留原语言，不翻译、不杜撰；只输出提示词。' }, { role: 'user', content: promptRequest(text, { kind: job.kind, images: imgs.length }) }]);
  checkCancelled();
  if (r?.isError || r?.error || ['length', 'error', 'content_filter', 'cancelled'].includes(r?.finishReason || r?.finish_reason)) throw new Error('H3 提示词改写失败或被截断');
  const prompt = uiSemanticText(String((r && r.content) || '').replace(/^```\w*\s*|```\s*$/g, '').trim(), ui);
  if (!prompt) throw new Error('提示词改写没有输出');
  if (job.strictInputs && /^[\[{]/.test(prompt)) throw new Error('H3 关键帧改写必须返回英文视觉指令，不接受结构化错误或JSON');
  validateAssetTextRewrite(prompt, text);
  const gen = deps.generateTask || generateTask; const up = deps.uploadTaskInput || uploadTaskInput; const dl = deps.downloadTaskOutput || downloadTaskOutput;
  const tag = 'ic_h3a_' + crypto.randomBytes(4).toString('hex');
  const seed = job.strictInputs && Number.isFinite(Number(job.seed)) ? Number(job.seed) : Number(job.seed) || 7;
  let wf;
  if (imgs.length) {
    const spec = getDefaultSpecById('minimax_h3_image_edit');
    const names = []; for (const [i, f] of imgs.entries()) { checkCancelled(); names.push(await up(cfg, f, tag + '_' + (i + 1) + path.extname(f).toLowerCase())); }
    wf = buildWorkflow(spec, { positive_prompt: prompt, image: names[0], seed, filename_prefix: 'ic_h3_asset/' + tag });
    if (wf['56'] && wf['56'].inputs) wf['56'].inputs['resize_type.megapixels'] = ui ? ui.width * ui.height / 1048576 : 1.0;
    // 第二张起作为 <Picture 2>… 接进条件节点（各自缩到约 1MP、32 的倍数）
    names.slice(1).forEach((n, k) => {
      const L = String(100 + k * 3); const S1 = String(101 + k * 3); const S2 = String(102 + k * 3);
      wf[L] = { class_type: 'LoadImage', inputs: { image: n } };
      wf[S1] = { class_type: 'ResizeImageMaskNode', inputs: { input: [L, 0], resize_type: 'scale total pixels', 'resize_type.megapixels': 1.0, scale_method: 'area' } };
      wf[S2] = { class_type: 'ResizeImageMaskNode', inputs: { input: [S1, 0], resize_type: 'scale to multiple', 'resize_type.multiple': 32, scale_method: 'area' } };
      if (wf['32']) wf['32'].inputs['images.image_' + (k + 2)] = [S2, 0];
    });
  } else {
    const spec = getDefaultSpecById('minimax_h3_image_t2i');
    wf = buildWorkflow(spec, { positive_prompt: prompt, width: ui?.width || 1344, height: ui?.height || 768, seed, filename_prefix: 'ic_h3_asset/' + tag });
  }
  checkCancelled();
  if (protectionMask) {
    assertMask();
    protectionMask.uploaded_name = await up(cfg, protectionMask.snapshot, tag + '_protection.png');
    checkCancelled(); assertMask();
  }
  if (localEdit) applyH3LocalEdit(wf, localEdit, { protectionImage: protectionMask?.uploaded_name });
  assertMask();
  const res = await gen(cfg, wf, { jobId: job.jobId, isAborted: job.isAborted });
  checkCancelled();
  const img = (res.outputs || []).find((o) => IMG.test(o.filename || ''));
  if (!img) throw new Error('H3-Image 没有产出图片');
  const to = abs(job.outFile); fs.mkdirSync(path.dirname(to), { recursive: true });
  const bytes = await dl(cfg, img);
  checkCancelled();
  const writeOptions = job.overwrite === false ? { flag: 'wx' } : undefined;
  fs.writeFileSync(to, bytes, writeOptions);
  fs.writeFileSync(to + '.prompt.txt', prompt, writeOptions);
  return { file: to, prompt, prompt_id: res.prompt_id || '', workflow: wf, workflow_id: imgs.length ? 'minimax_h3_image_edit' : 'minimax_h3_image_t2i', ...(localEdit ? { localEdit, edit_scope: localEdit.edit_scope } : {}), ...(protectionMask ? { protection_mask: protectionMask, protection_integrity: maskIntegrity() } : {}) };
}
