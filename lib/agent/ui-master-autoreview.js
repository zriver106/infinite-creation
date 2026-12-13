// UI 母版自动审（12-12 总导：人工审母版是无人值守的卡点，当天卡住第30章导出）。
// 三项一起判，都过才按人工「批准」同一条路写回定稿（manualApprove，原因写明是自动审）：
// 1. 屏幕字逐字对：走 IC 成片验收同一条看图通道（brainChat 看图读字），不另装 OCR；
// 2. 折行：合成时写下的 <png>.rows.json 过 tools/textbreak_zh.py（和字幕同一套断行规则：不拆词、标点不落行首）——本机规则，不靠模型；
// 3. 版式和承载物对得上本镜画面和审片意见（12-12 30-2：意见要洗手台上亮起的手机，合成成了黑底字卡，人工只核了字就批了）。
// 不过的留在待审，原因写进 params.ui_master.auto_review 和资产 error，出图工作台标红；看图通道调不到也留人工。同一张图只审一次。
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Assets, withWriteContext, projectDir, ROOT, imageToDataUrl } from '../core/index.js';
import { linesOf, UI_KIND_LABEL } from '../core/ui-master-fit.js';
import { buildVisionUserMessage, extractJson } from '../core/llm.js';
import { openReviewTextsOfShot } from '../core/review-notes.js';

const paramsOf = (a) => { const p = a && a.params; if (!p) return {}; if (typeof p === 'string') { try { return JSON.parse(p) || {}; } catch { return {}; } } return p; };

/** 折行检查（本机规则）：返回 { ok, rows, problems }。脚本出错算不过。 */
export function runBreakCheck(abs, { python = process.env.IC_RIG_PYTHON || 'python', script = path.join(ROOT, 'tools', 'ui_master', 'auto_review.py'), run = execFileSync } = {}) {
  try {
    const out = run(python, ['-X', 'utf8', script, abs], { encoding: 'utf8', timeout: 60000, windowsHide: true });
    const r = JSON.parse(String(out || '').trim().split(/\r?\n/).pop());
    return { ok: !!r.ok, rows: r.rows || [], problems: r.problems || [] };
  } catch (e) {
    return { ok: false, rows: [], problems: ['折行检查没跑成：' + String((e && e.message) || e).slice(0, 160)] };
  }
}

/** 看图那一步的提示词（纯函数，可测）。 */
export function visionPrompt({ lines, kind, visual, notes }) {
  return [
    '这是一张屏幕插入镜的 UI 母版图（只画屏幕或纸面本体，背景透明或深色；出片时会垫本镜场景虚化图，背景不用管）。按下面四项逐项判，只输出 JSON。',
    '母版只管屏幕或纸面本身：手机居中、四周透明（看起来可能是白底），出片时整张会推近铺进画面，「占满画面」「正对镜头」这类构图不在这里判；画面里提到的其他条目、时间、App 名，母版画成无字占位，不算缺字。',
    '1. 屏幕字逐字对：图上的字要和下面「要上屏的字」逐字一样（标点可以全角半角不同），不多字、不少字、不错字，数字一位都不能差；图上出现的图标、信号格不算字。',
    '要上屏的字（每条一行）：', ...(lines || []).map((l) => '「' + l + '」'),
    '2. 折行：一个词不能拆在两行（如「药｜名」「两｜盆」「一｜分不少」），标点不能落在行首。',
    '3. 版式和承载物：本镜画面写的是什么载体（手机锁屏、手机 App、电脑、纸面、字卡、光幕），这张图要是那种；审片意见里点名不要的样子（例如「不是黑底字卡」）不能出现。',
    '本张版式：' + (UI_KIND_LABEL[kind] || kind || '未知'),
    '本镜画面：' + String(visual || '').slice(0, 600),
    (notes || []).length ? '本镜还没关的审片意见：\n' + notes.map((t) => '- ' + String(t).slice(0, 300)).join('\n') : '本镜没有未关的审片意见。',
    '4. 成片能读：把图缩到 480p（宽 854）看，屏幕字仍要一眼读得出；一整句挤成小字、读不出来算不过。',
    '输出：{"text_ok":true/false,"text_seen":"图上读到的字","wrap_ok":true/false,"carrier_ok":true/false,"readable_ok":true/false,"problems":["不过的写明哪一项、哪里不对"]}',
  ].join('\n');
}

/** 看图审：返回 { ok, problems, seen }。调不到或读不出 JSON 算不过。 */
export async function visionCheck(cfg, abs, spec, { chat } = {}) {
  try {
    const im = imageToDataUrl(abs);
    if (!im) return { ok: false, problems: ['看图审：图读不出来'] };
    const brain = chat || (await import('./brain.js')).brainChat;
    const r = await brain(cfg, [{ role: 'system', content: '你是 UI 母版审图员，只输出 JSON。' }, buildVisionUserMessage(visionPrompt(spec), ['data:' + im.mimeType + ';base64,' + im.data])], { json: true, temperature: 0.1, maxTokens: 800 });
    let j = null; try { j = extractJson((r && r.content) || ''); } catch { j = null; }
    if (!j) return { ok: false, problems: ['看图审：输出读不出 JSON'] };
    const probs = Array.isArray(j.problems) ? j.problems.map(String).filter(Boolean) : [];
    const bad = [];
    if (j.text_ok !== true) bad.push('屏幕字和原文对不上' + (j.text_seen ? '（图上读到「' + String(j.text_seen).slice(0, 80) + '」）' : ''));
    if (j.wrap_ok !== true) bad.push('看图判折行拆词或标点落行首');
    if (j.carrier_ok !== true) bad.push('版式或承载物和本镜画面、审片意见对不上');
    if (j.readable_ok === false) bad.push('缩到 480p 后字读不出');
    return { ok: !bad.length, problems: bad.length ? [...bad, ...probs] : [], seen: j.text_seen || '' };
  } catch (e) {
    return { ok: false, problems: ['看图审没跑成：' + String((e && e.message) || e).slice(0, 160)] };
  }
}

/**
 * 待审的系统合成母版自动审一次。opts：{ cfg, shot }（shot 用来取本镜画面和审片意见）。返回 { approved, problems, skipped }。
 * 已审过、退回过、不是系统合成的、这张图已经自动审过的都跳过。
 */
export async function autoReviewUiMaster(projectId, assetId, { cfg, shot } = {}, deps = {}) {
  const a = Assets.get(assetId);
  if (!a || a.project_id !== projectId || !a.image_path) return { skipped: true };
  const p = paramsOf(a); const um = p.ui_master;
  if (!um || !um.auto || a.status === 'done' || um.rejected) return { skipped: true };
  if (um.auto_review && um.auto_review.image === a.image_path) return { skipped: true, approved: false, problems: um.auto_review.problems || [] };
  const abs = path.join(projectDir(projectId), a.image_path);
  const brk = (deps.breaks || runBreakCheck)(abs, deps);
  const notes = shot ? (deps.notes || ((sid) => openReviewTextsOfShot(projectId, sid)))(shot.id) : [];
  const vis = await (deps.vision || visionCheck)(cfg, abs, { lines: linesOf(um.text || ''), kind: um.kind, visual: (shot && shot.visual) || '', notes }, deps);
  const problems = [...(brk.problems || []).map((x) => '折行：' + x), ...(vis.problems || [])];
  const ok = !!brk.ok && !!vis.ok;
  const rec = { ok, at: Date.now(), image: a.image_path, seen: vis.seen || '', problems };
  withWriteContext('ui-master-autoreview', () => {
    Assets.update(a.id, { params: { ...p, ui_master: { ...um, auto_review: rec } }, ...(ok ? {} : { error: '自动审没过：' + problems.join('；').slice(0, 300) }) });
  });
  if (!ok) return { approved: false, problems };
  // asset-image.js 在 tools.js 的依赖环里，用到时再加载（静态导入会让 TOOL_DEFINITIONS 初始化前被访问）
  const approve = deps.approve || (await import('./asset-image.js')).manualApprove;
  try {
    await approve(projectId, a.id, { reason: 'IC 自动审：屏幕字逐字对、折行合规、版式承载物对得上本镜画面和审片意见' });
  } catch (e) {
    // 出片时现合成的母版不在出图工作台里（总导 12-12 15-17：自动审过了，判过时报「这一行还没进 IC 出图」，整个出片任务失败）：
    // 本机合成的图就在资产上，直接写定稿
    if (!e || e.code !== 'NO_ITEM') throw e;
    withWriteContext('ui-master-autoreview', () => Assets.update(a.id, { status: 'done', error: '' }));
  }
  return { approved: true, problems: [] };
}
