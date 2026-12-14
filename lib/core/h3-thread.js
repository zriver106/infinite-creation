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
import { execFileSync } from 'node:child_process';
import { DATA_DIR, loadConfig } from './config.js';
import { logger } from './logger.js';
import { generateTask, uploadTaskInput, downloadTaskOutput } from './backend.js';
import { getDefaultSpecById } from './workflow-specs.js';
import { buildWorkflow } from './workflow-runner.js';

export const H3_SESSION_PREFIX = 'h3:';
export const isH3Thread = (th) => !!th && (th.kind === 'h3' || String(th.session || '').startsWith(H3_SESSION_PREFIX));
export const h3Root = () => path.join(DATA_DIR, 'h3_workspace');
const IMG = /\.(png|jpe?g|webp)$/i;
// 精确 16:9，且两边都是 H3 编辑链要求的 32 倍数。按 1MP 缩放再分别取整会变成 1344×768。
const ASSET_WIDTH = 1536;
const ASSET_HEIGHT = 864;

/** 每个车道同时在途几张（12-12 总导：场景车道一条线，一张出图 10–20 秒、审图要几分钟，6 张 _MV 排在后面、8189 大半时间空着）。
 *  出图本身仍按 generateTask 闸门一张一张排，多开的是「出完等审」这段，GPU 闲着时下一张能先出。config.assetImage.h3Lanes 可改。 */
export const H3_LANES_DEFAULT = { person: 2, scene: 3, prop: 2 };
/** 资产出图的本机 H3 线程（每个车道 1–N 条，第一条名字照旧）。config.assetImage.h3 === false 时不用。 */
export function h3Threads(cfg = loadConfig()) {
  if (cfg && cfg.assetImage && cfg.assetImage.h3 === false) return [];
  const n = { ...H3_LANES_DEFAULT, ...((cfg && cfg.assetImage && cfg.assetImage.h3Lanes) || {}) };
  const out = [];
  for (const [lane, label] of [['person', 'H3·人物'], ['scene', 'H3·场景'], ['prop', 'H3·道具UI']]) {
    const k = Math.max(1, Math.min(6, Number(n[lane]) || 1));
    for (let i = 1; i <= k; i++) out.push({ name: label + (i > 1 ? i : ''), session: H3_SESSION_PREFIX + lane + (i > 1 ? i : ''), lane, kind: 'h3' });
  }
  return out;
}
/** am 线程还用不用：缺省只当备用（config.assetImage.amAlso === true 才和 H3 一起派新单）。 */
export const amAlso = (cfg = loadConfig()) => !noAm(cfg) && (!!(cfg && cfg.assetImage && cfg.assetImage.amAlso === true) || h3Threads(cfg).length === 0);
/** 不用 am（Andy 12-13「不用 am，用本地的 minimax image」）：缺省不用；config.assetImage.useAm === true 才把 am 当备用。没有 H3 线程时只能用 am。 */
export const noAm = (cfg = loadConfig()) => h3Threads(cfg).length > 0 && !(cfg && cfg.assetImage && cfg.assetImage.useAm === true);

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

// 派单里写了构图的说法
export const UI_RE = /UI\s*母版|逐字照写在面板上/;
export const FRAMING_RE = /半身|上半身|胸像|胸部以上|腰部以上|头像|肖像|大头|近景|特写|portrait|half[- ]body|bust/i;

/** 派单文字 → 生图提示词（大模型改写）。deps.chat 注入便于测试。 */
/**
 * 底图垫成横版 16:9（站位 12-05：民警丙底图是 V2 竖版，H3 改图沿用底图宽高比，连出两轮竖版）。
 * 原图居中不缩放、不裁切；画布取能容纳原图的精确 16:9 偶数尺寸。已是精确 16:9 时原样返回。
 */
export function padTo169(file, outDir, deps = {}) {
  const probe = deps.probe || ((f) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', f], { encoding: 'utf8' }).trim());
  const [w, h] = String(probe(file)).split('x').map(Number);
  if (!(w > 0 && h > 0)) return file;
  if (w * 9 === h * 16) return file;
  const unit = Math.ceil(Math.max(w / 16, h / 9) / 2) * 2;
  const W = unit * 16; const H = unit * 9;
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, path.basename(file, path.extname(file)) + '_169.png');
  (deps.run || ((args) => execFileSync('ffmpeg', args, { stdio: 'ignore' })))(['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-vf', 'pad=' + W + ':' + H + ':(ow-iw)/2:(oh-ih)/2:color=white', '-frames:v', '1', out]);
  return fs.existsSync(out) ? out : file;
}

/** 精确 16:9 的空白横版画布，只当改图的起点。 */
export function blankCanvas(outDir, deps = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, 'blank_' + ASSET_WIDTH + 'x' + ASSET_HEIGHT + '.png');
  if (!fs.existsSync(out)) (deps.run || ((args) => execFileSync('ffmpeg', args, { stdio: 'ignore' })))(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=' + ASSET_WIDTH + 'x' + ASSET_HEIGHT, '-frames:v', '1', out]);
  return out;
}

/** 变年轻的人物、服装、年龄变体：主图只当长相参考，不当改图底图（名字或要求里写了「年轻时」「比现在年轻」「少年」「童年」「小时候」）。 */
export function youngerVariant(row) {
  if (!row || !['character', 'costume', 'age'].includes(String(row.kind || ''))) return false;
  return /年轻时|比现在年轻|年轻\s*\d+\s*(岁|年)|年轻[约大概]?[一二三四五六七八九十]+[岁年]|少年时|童年|小时候/.test(String(row.name || '') + ' ' + String(row.requirement || ''));
}

const BARE_RE = /赤膊|光膀子|裸露上身|上身赤裸|露出上身|浴巾|泳裤|泳装|bare (?:chest|torso|upper body)|shirtless/i;
export function promptRequest(text, { kind = 'character', images = 0, refOnly = false } = {}) {
  return [
    '下面是一张资产图的派单（原本发给人工美术）。把它改写成给图像生成模型的一段英文提示词，只输出提示词本身，不要解释。',
    '只写要画出来的东西（总导 12-14：提到什么模型就画什么，眼镜、红晕、腹肌都是这么来的）：底图里没有、派单也没要画的东西一个字不提，不写「if any」「if he wears them」「如有」这类条件写法，也不用否定句点名不要的东西（no glasses、no abs 照样会画出来），要去掉的就只写它该是什么样。',
    '要求：照派单里「要画什么」「画风」「格说明」「本格可见」逐条写进去，服装、配饰、胸牌这些细节逐项写全，不要概括成一句「工装」；派单里的文件路径、存图、交图、对照表、轮次这些流程话不写；' + (UI_RE.test(String(text || '')) ? '这是 UI 母版：派单里明确指定的实际画面正文（例如「屏幕字：」「母版字：」）原样逐字写进提示词，写成 the screen shows exactly this Chinese text, character for character: 后接正文，并保留指定的分行。默认不把派单标题、引用正文用的「」或审核意见的【退回】等标记画进图，也不额外添加引号、书名号或方括号。但原文自带的标点属于正文：派单明确写「连【】一起写」「标记符号照原著保留」「每个【】一行」或明确要求保留某种括号时，必须保留正文中的这些符号，不能删掉；此时不要写 without any quotation marks or brackets 等相反要求。资产名称、参考图名称、文件名和角色名用来说明参考关系，不是要显示的文字；哪怕被「」或【】包住，也不能据此新增标题、标签或字幕。派单要求不写任何可读字、只留视频画面/进度条/图标时，必须按无字 UI 执行，在英文中写 no readable text，不添加任何例外标题。只有明确要求显示的实际正文才不能改成图标或删成无文字；屏幕以外不写字。' : '不写任何画面里的文字。'),
    kind === 'character' ? '人物的外观年龄严格照派单写（写成「looks exactly N years old」），照片级写实、皮肤干净自然，不要皱纹、斑点、颗粒、描边，除非派单写了。' : '',
    // 派单自己写了构图（正面半身、胸像、头像…）就照派单，不再塞默认的设定板版式（站位 12-04：要求正面半身，连出 3 轮全身设定板）
    kind === 'character' ? (FRAMING_RE.test(String(text || '')) ? '构图严格照派单写的（例如正面半身就只画到腰、正面朝镜头），不要画成设定板、不要全身三视图、不要多个视角拼在一起。' : '人物 / 服装是横版设定板：左边约 1/3 是面部特写（表情放松、平静，只带一点笑意，不眯眼、不露齿大笑），右边约 2/3 是同一个人的全身正面、侧面、背面三视图，比例一致，白或浅灰底。') : '',
    kind === 'character' && images && refOnly ? '<Picture 1> 是空白画布，从头画一张新图；<Picture 2> 是这个人现在的照片，只取脸型和五官（写成 same face shape and facial features as the person in <Picture 2>），年龄、皮肤、发型照派单文字写的画，不照搬 <Picture 2> 的皱纹、眼袋、皮肤纹理和发型（写成 do not copy the wrinkles, eye bags or skin texture from <Picture 2>）。' : kind === 'character' && images ? '人物照 <Picture 1> 编辑时：脸、发型、发色、眼镜、体型一律保持 <Picture 1> 原样（写成 keep his/her face, hairstyle, hair colour, glasses and build exactly as in <Picture 1>）；派单文字里描述的长相和 <Picture 1> 冲突时以 <Picture 1> 为准，文字只用来换衣服、配饰和姿势。不要写「where the description differs, follow the description」这类让文字压过底图长相的话。' : '',
    // 露出躯干的状态图（12-14 赤膊浴巾两张返修 7 轮、3 轮都是腹肌）：底图穿着上衣，「身材照底图」等于没给躯干，模型补成健身身材；点名腹肌的否定句又把肌肉引出来。躯干照资产写的分寸（总导 12-14：原著服丹后要有自然线条，不能一律写成软肚子）
    kind === 'character' && BARE_RE.test(String(text || '')) ? '这张要画露出的躯干：附图里衣服盖住了身材，不写「build exactly as in <Picture 1>」去管躯干，躯干照派单写到的程度、三种情况只取一种写：①派单写了偏瘦、腹部平坦的：只写 a slim build with a flat, smooth stomach and a smooth chest，整段不出现 lean、muscle、tone 这些词；②派单写了「自然、不夸张的肌肉轮廓、线条」的：写 natural light muscle tone on a slim build, the body of an ordinary young man；③派单没写躯干的：写 an ordinary everyday build。不写 defined、ripped、six-pack、toned abs、bodybuilder、athletic，否定句里也不点名腹肌、胸肌、分块；泥膜、污渍、水汽、涂层只写成皮肤的颜色和光泽，不写贴着躯干起伏的质感；热水、运动后的气色只写在身上，脸上不写红晕、潮红（视频会放大成色块）。' : '',
    kind === 'character' && !/眼镜|glasses/i.test(String(text || '').replace(/底图上戴着的眼镜、饰物照画、底图没有的不加/g, '').replace(/[，、]?眼镜[、，]?(?=[^「]{0,6}(照底图|以底图为准))/g, '')) ? '派单没写这个人戴眼镜：提示词里不提 glasses（不写 keep his glasses，也不写 if he wears any），脸上不画眼镜。' : '',
    images ? '会附 ' + images + ' 张图：第一张是 <Picture 1>（照它改或照它保持一致），其余依次是 <Picture 2> 起；提示词里按派单的意思写明每张图怎么用（例如「Edit <Picture 1>: ...」「keep the room exactly as in <Picture 2>」）。' : '没有附图，是从零出一张。',
    '派单原文：\n' + String(text || ''),
  ].filter(Boolean).join('\n');
}

// 放 globalThis：server.js 和 Next 路由各加载一份本模块，模块级状态各记各的会互相看不见（总导 12-13 排查，同类坑踩过两次）
const H3_CHAIN = globalThis.__icH3Chain || (globalThis.__icH3Chain = { p: Promise.resolve() });   // 本机 H3 出图一张一张排，两边共用一条队

/**
 * 派一张给本机 H3 线程（对应 amSend）：立刻返回已送达，后台排队出图。
 * job：{ text, outFile（工作区里的相对路径）, images:[本机图片路径]（第一张当 <Picture 1>）, kind }
 */
export function h3Dispatch(job, deps = {}) {
  const run = () => h3Render(job, deps).catch((e) => {
    logger.warn('H3 线程出图失败：' + e.message, { out: job.outFile });
    try { const f = abs(job.outFile) + '.error.txt'; fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(e.stack || e.message)); } catch { /* 写不了错误文件就只记日志 */ }
  });
  H3_CHAIN.p = H3_CHAIN.p.then(run, run);
  return { ok: true, confirmed: true, queued: H3_CHAIN.p };
}

// 否定句点名具体物件（总导 12-14：眼镜、腹肌、红晕、帽子、logo 写了 no X 就画出来；796 轮出图里，写了 no 眼镜的下一轮退回提到眼镜 40%、没提的 0%）。
// 人和文字不查（no other people 写了反而少；no readable text 另有规则）。
const NEG_OBJ = String.raw`(?:eye)?glasses|spectacles|abs|abdominals?|six[- ]?packs?|pecs|pectorals?|muscles?|muscular(?:ity)?|bodybuilder\w*|blush\w*|flush\w*|rosy|red (?:patch|patches|cheeks)|hats?|caps?|beanies?|logos?|brand(?:ing|s)?|(?:neck)?ties?|jewell?e?ry|necklaces?|earrings?|bracelets?|(?:wrist)?watch(?:es)?|steering wheel|tattoos?|beards?|stubble|moustaches?|mustaches?`;
const NEG_NAMED_RE = new RegExp(String.raw`\b(?:no|without|never (?:a|an|any)|not (?:a|an|any|wearing(?: a| an| any)?)|nor(?: a| an| any)?|free of)\s+(?:(?!beyond\b|except\b|besides\b|apart\b|other\b|than\b|alcohol\b|wine\b|drinking\b|water\b|beer\b)[a-z\-']+\s+){0,3}?(?:` + NEG_OBJ + String.raw`)\b(?!\s+(?:store|shop|counter|stall|box|case|frames? on))`, 'gi');
export function negNamedObjects(prompt) {
  return [...new Set([...String(prompt || '').matchAll(NEG_NAMED_RE)].map((m) => m[0]))];
}
/** 兜底：删掉含否定点名的那半句（逗号、分号、句号分开的一段），不卡单。 */
export function stripNegNamed(prompt) {
  // 段和段之间的空白（含换行）原样留着：[段, 空白, 段, 空白, …]
  const parts = String(prompt || '').split(/(?<=[,;.])(\s+)/);
  let out = '';
  for (let i = 0; i < parts.length; i += 2) {
    if (negNamedObjects(parts[i]).length) {
      if (/\.\s*$/.test(parts[i])) out = out.replace(/[,;](\s*)$/, '.$1'); // 删掉的是句尾那段：前一段的逗号改句号
      if (/\n/.test(parts[i + 1] || '')) out = out.replace(/\s+$/, '') + parts[i + 1];
      continue;
    }
    out += parts[i] + (parts[i + 1] || '');
  }
  return out.replace(/[,;](\s*(?:\r?\n|$))/g, '.$1').trim();
}
/** 改写出来的提示词点名了不要的物件：让改写员重写一次；还在就删那半句。 */
export async function fixNegNamed(prompt, chat, job = {}) {
  const hits = negNamedObjects(prompt);
  if (!hits.length) return prompt;
  let again = '';
  try {
    const r2 = await chat([
      { role: 'system', content: '你是图像生成提示词改写员，只输出英文提示词。' },
      { role: 'user', content: '下面这段图像提示词用否定句点名了不要的东西：' + hits.join('；') + '。点名的东西模型会画出来。整段重新输出：这几处改成正面写这里是什么样（比如皮肤、脸、头顶、衣服表面本来的样子），不想要的东西一个字不提；其余内容一字不改。\n\n' + prompt },
    ]);
    again = String((r2 && r2.content) || '').replace(/^```\w*\s*|```\s*$/g, '').trim();
  } catch (e) { logger.warn('否定点名重写失败：' + e.message); }
  const next = again || prompt;
  const left = negNamedObjects(next);
  if (!left.length) { logger.info('提示词否定点名已重写：' + hits.join('；')); return next; }
  logger.info('提示词否定点名重写后仍有，删半句送图：' + left.join('；'));
  return stripNegNamed(next) || next;
}

/** 出图种子：没给就按出图文件名（资产、格、轮次）算一个（12-14 浴巾图 r7–r9 三轮几乎一模一样：种子一直是 7，底图、提示词差不多，模型就出同一张）。 */
export function jobSeed(job = {}) {
  if (Number(job.seed)) return Number(job.seed);
  if (!job.outFile) return 7;
  return (parseInt(crypto.createHash('md5').update(path.basename(String(job.outFile))).digest('hex').slice(0, 8), 16) % 2147483646) + 1;
}

export async function h3Render(job, deps = {}) {
  const cfg = deps.cfg || loadConfig();
  const chat = deps.chat || (async (messages) => { const { brainChat } = await import('../agent/brain.js'); return brainChat(cfg, messages, { temperature: 0.3, maxTokens: 1500 }); });
  const imgs = (job.images || []).filter((f) => f && fs.existsSync(f)).slice(0, 4);
  // 第一张决定 H3 改图的输出宽高比：不是 16:9 的先补白垫成 16:9（基础设定横版）
  if (imgs.length) { try { imgs[0] = (deps.padTo169 || padTo169)(imgs[0], path.join(DATA_DIR, 'tmp', 'h3_pad')); } catch (e) { logger.warn('底图垫 16:9 失败，按原图送：' + e.message); } }
  // 只当长相参考（变年轻的年龄变体，站位 12-05：拿现在的主图当改图底图，H3 保留皮肤纹理和皱纹，四轮都年轻不了）：
  // 第一张换成空白横版画布从头画，原底图挪到 <Picture 2>，只取脸型五官
  if (job.refOnly && imgs.length && imgs.length < 4) { try { imgs.unshift((deps.blankCanvas || blankCanvas)(path.join(DATA_DIR, 'tmp', 'h3_pad'))); } catch (e) { logger.warn('空白画布没做成，按原底图送：' + e.message); } }
  const r = await chat([{ role: 'system', content: '你是图像生成提示词改写员，只输出英文提示词。' }, { role: 'user', content: promptRequest(job.text, { kind: job.kind, images: imgs.length, refOnly: !!job.refOnly }) }]);
  let prompt = String((r && r.content) || '').replace(/^```\w*\s*|```\s*$/g, '').trim();
  if (!prompt) throw new Error('提示词改写没有输出');
  prompt = await fixNegNamed(prompt, chat, job);
  const gen = deps.generateTask || generateTask; const up = deps.uploadTaskInput || uploadTaskInput; const dl = deps.downloadTaskOutput || downloadTaskOutput;
  const tag = 'ic_h3a_' + crypto.randomBytes(4).toString('hex');
  let wf;
  if (imgs.length) {
    const spec = getDefaultSpecById('minimax_h3_image_edit');
    const names = []; for (const [i, f] of imgs.entries()) names.push(await up(cfg, f, tag + '_' + (i + 1) + path.extname(f).toLowerCase()));
    wf = buildWorkflow(spec, { positive_prompt: prompt, image: names[0], seed: jobSeed(job), filename_prefix: 'ic_h3_asset/' + tag });
    if (wf['56'] && wf['56'].inputs) {
      // 底图已垫成 16:9，固定缩放后再过 32 倍数节点不会改变宽高比，也不裁掉空间锚点。
      wf['56'].inputs = {
        input: wf['56'].inputs.input,
        resize_type: 'scale dimensions',
        'resize_type.width': ASSET_WIDTH,
        'resize_type.height': ASSET_HEIGHT,
        'resize_type.crop': 'disabled',
        scale_method: 'area',
      };
    }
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
    wf = buildWorkflow(spec, { positive_prompt: prompt, width: ASSET_WIDTH, height: ASSET_HEIGHT, seed: jobSeed(job), filename_prefix: 'ic_h3_asset/' + tag });
  }
  const res = await gen(cfg, wf, {});
  const img = (res.outputs || []).find((o) => IMG.test(o.filename || ''));
  if (!img) throw new Error('H3-Image 没有产出图片');
  const to = abs(job.outFile); fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to + '.prompt.txt', prompt);
  try { fs.writeFileSync(to + '.dispatch.txt', String(job.text || '')); } catch { /* 存不下派单原文不影响出图 */ }   // 查根因时要看改写前的派单（12-04）
  fs.writeFileSync(to, await dl(cfg, img));
  return { file: to, prompt };
}
