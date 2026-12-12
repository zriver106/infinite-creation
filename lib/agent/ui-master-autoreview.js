// UI 母版自动审（12-12 总导：人工审母版是无人值守的卡点，当天卡住第30章导出）。
// 系统合成的母版合成后，用 Windows 自带 OCR 逐字比屏幕字，再查合成时记下的折行（tools/textbreak_zh.py，和字幕同一套断行规则）。
// 两项都过就按人工「批准」同一条路写回定稿（manualApprove，原因写明是自动审）；不过的留在待审，
// 原因写进 params.ui_master.auto_review 和资产 error，出图工作台标红等人看。同一张图只审一次。
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Assets, withWriteContext, projectDir, ROOT } from '../core/index.js';
import { linesOf } from '../core/ui-master-fit.js';

const paramsOf = (a) => { const p = a && a.params; if (!p) return {}; if (typeof p === 'string') { try { return JSON.parse(p) || {}; } catch { return {}; } } return p; };

/** 跑审图脚本，返回 { ok, ocr, rows, problems }。脚本出错算不过。 */
export function runAutoReview(abs, text, { python = process.env.IC_RIG_PYTHON || 'python', script = path.join(ROOT, 'tools', 'ui_master', 'auto_review.py'), run = execFileSync } = {}) {
  try {
    const out = run(python, ['-X', 'utf8', script, abs, ...linesOf(text)], { encoding: 'utf8', timeout: 90000, windowsHide: true });
    const line = String(out || '').trim().split(/\r?\n/).pop();
    const r = JSON.parse(line);
    return { ok: !!r.ok, ocr: r.ocr || [], rows: r.rows || [], problems: r.problems || [] };
  } catch (e) {
    return { ok: false, ocr: [], rows: [], problems: ['自动审没跑成：' + String((e && e.message) || e).slice(0, 160)] };
  }
}

/**
 * 待审的系统合成母版自动审一次。返回 { approved, problems, skipped }。
 * 已审过、退回过、不是系统合成的、这张图已经自动审过的都跳过。
 */
export async function autoReviewUiMaster(projectId, assetId, deps = {}) {
  const a = Assets.get(assetId);
  if (!a || a.project_id !== projectId || !a.image_path) return { skipped: true };
  const p = paramsOf(a); const um = p.ui_master;
  if (!um || !um.auto || a.status === 'done' || um.rejected) return { skipped: true };
  if (um.auto_review && um.auto_review.image === a.image_path) return { skipped: true, approved: false, problems: um.auto_review.problems || [] };
  const abs = path.join(projectDir(projectId), a.image_path);
  const r = (deps.review || runAutoReview)(abs, um.text || '', deps);
  const rec = { ok: r.ok, at: Date.now(), image: a.image_path, ocr: r.ocr, problems: r.problems };
  withWriteContext('ui-master-autoreview', () => {
    Assets.update(a.id, { params: { ...p, ui_master: { ...um, auto_review: rec } }, ...(r.ok ? {} : { error: '自动审没过：' + r.problems.join('；').slice(0, 300) }) });
  });
  if (!r.ok) return { approved: false, problems: r.problems };
  // asset-image.js 在 tools.js 的依赖环里，用到时再加载（静态导入会让 TOOL_DEFINITIONS 初始化前被访问）
  const approve = deps.approve || (await import('./asset-image.js')).manualApprove;
  await approve(projectId, a.id, { reason: 'IC 自动审：OCR 逐字和原文一致，折行合规（不拆词、标点不落行首）' });
  return { approved: true, problems: [] };
}
