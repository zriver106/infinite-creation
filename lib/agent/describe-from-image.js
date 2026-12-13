// 按定稿图写资产描述（总导 12-12：写提示词时读资产描述，描述还是模板句、或和审过的图对不上，模型会照描述画——唐知夏的手机图是深蓝、描述没写颜色）。
// 已有审过的图、描述是模板句的：看图写描述（缺图单行和资产描述一起改）。点名的资产还会先核「描述和图对不对得上」，对不上才改。
// 只写图上看得到的外观；物主、用途、「屏幕内容另有 UI 母版」这类非外观的话照留。
import path from 'node:path';
import fs from 'node:fs';
import { Assets, Jobs, projectDir, withWriteContext, logger } from '../core/index.js';
import { getGapList, mergeGapList } from '../core/asset-gaps.js';
import { isTemplateReq } from '../core/prop-autoslot.js';

const hasImage = (a) => !!(a && a.image_path && (!a.status || a.status === 'done'));
const KIND_ZH = { prop: '道具', costume: '服装', character: '人物', age: '年龄造型', scene: '场景' };

/** 要按图重写描述的资产：有审过的图、描述（或缺图单这一行的要求）是模板句的。 */
export function templateWithImage(projectId, { assets = null, gaps = null } = {}) {
  const all = assets || Assets.list(projectId);
  const rows = new Map(((gaps || getGapList(projectId)).items || []).filter((x) => x.asset_id && x.status !== 'void').map((x) => [x.asset_id, x]));
  return all.filter((a) => a.status !== 'archived' && hasImage(a) && (isTemplateReq(a.description) || isTemplateReq((rows.get(a.id) || {}).requirement)));
}

export const DESCRIBE_JOB = 'asset-image-review';
export const describeResultPath = (projectId, assetId, jobId) => path.join(projectDir(projectId), 'asset_gaps', 'rounds', assetId, 'describe_' + jobId + '.json');

/**
 * 看图写描述：走审图同一条外部 Agent 通道（能看图；IC 的 brain 文本通道接的是不看图的模型）。
 * 起一个审图类任务（checkpoint.describe=true），Agent 用 view_candidate 看定稿图、submit_description 交 { match, description }。
 */
export async function lookAndDescribe(projectId, asset, abs, deps = {}) {
  const run = deps.runAgent || (async (o) => {
    const { runExternalAgent } = await import('./external/runner.js');
    const { promptWriteAgentId } = await import('./prompt-write.js');
    const { runParallelText } = await import('../core/render-gate.js');
    const { agentLimit } = await import('../core/agent-limits.js');
    const { loadConfig } = await import('../core/index.js');
    return runParallelText(() => runExternalAgent({ ...o, agentId: promptWriteAgentId(loadConfig()), assetImageReview: true, renderDisabled: true, isAborted: () => false, onProgress: () => {} }), () => false, { jobId: o.jobId, gateKey: 'review', limit: agentLimit(projectId, 'review') });
  });
  const job = Jobs.create({ projectId, type: DESCRIBE_JOB, checkpoint: { asset_id: asset.id, name: asset.name, step: 'main', round: 0, file: abs, describe: true, assetImageReview: true } });
  Jobs.update(job.id, { status: 'running', phase: '按图写描述', detail: '「' + asset.name + '」' });
  let err = null;
  try { await run({ projectId, jobId: job.id, assetId: asset.id }); } catch (e) { err = e; }
  const f = describeResultPath(projectId, asset.id, job.id);
  if (!fs.existsSync(f)) { Jobs.update(job.id, { status: 'failed', phase: '失败', error: '没交描述' + (err ? '：' + err.message : ''), finishedAt: Date.now() }); throw new Error('看图写描述没交结果' + (err ? '：' + err.message : '')); }
  const r = JSON.parse(fs.readFileSync(f, 'utf8'));
  Jobs.update(job.id, { status: 'done', phase: '完成', detail: '按图写描述：「' + asset.name + '」' + (r.match ? '（原描述对得上）' : ''), finishedAt: Date.now() });
  return { match: r.match === true, description: String(r.description || '').trim() };
}

/**
 * 跑一遍。opts.asset_ids 给了：只看这些（不论描述是不是模板句，先核对得上否，对不上才改）；不给：所有「有图、描述是模板句」的。
 * 返回 [{ asset_id, name, changed, match, description?, error? }]。
 */
export async function describeFromImage(projectId, cfg, { asset_ids = null, dryRun = false, jobId = 'describe-from-image' } = {}, deps = {}) {
  const targets = asset_ids && asset_ids.length
    ? asset_ids.map((id) => Assets.get(id)).filter((a) => a && a.project_id === projectId && hasImage(a))
    : templateWithImage(projectId);
  const out = [];
  for (const a of targets) {
    const abs = path.join(projectDir(projectId), a.image_path);
    if (!fs.existsSync(abs)) { out.push({ asset_id: a.id, name: a.name, changed: false, error: '图文件不在' }); continue; }
    try {
      const templ = isTemplateReq(a.description);
      const r = await lookAndDescribe(projectId, a, abs, deps);
      if (!r.description || r.description.length < 20) { out.push({ asset_id: a.id, name: a.name, changed: false, error: '看图模型没给描述' }); continue; }
      const change = templ || !r.match;
      if (change && !dryRun) {
        withWriteContext('job:' + jobId, () => {
          Assets.update(a.id, { description: r.description });
          const row = (getGapList(projectId).items || []).find((x) => x.asset_id === a.id && x.status !== 'void');
          if (row) mergeGapList(projectId, { items: [{ ...row, requirement: r.description }] }, { job_id: jobId });
        }, { asset_id: a.id, reason: templ ? '描述是模板句，按定稿图重写' : '描述和定稿图对不上，按图重写' });
      }
      out.push({ asset_id: a.id, name: a.name, changed: change && !dryRun, match: r.match, description: r.description });
    } catch (e) {
      logger.warn('按图写描述失败：' + a.name + '：' + e.message);
      out.push({ asset_id: a.id, name: a.name, changed: false, error: e.message });
    }
  }
  return out;
}
