// 只写剧本任务（总导 11-26：Andy「V3 把我提到的问题都搞好，重新生成 1-5 章的剧本 资产」；IC 原来没有「只写剧本」的入口）。
// POST /api/projects/:id/chapters/:cid/script/rewrite { requirement? } 起一个 IC Agent 只重写本章剧本：
// 工具集 script-write = 读规则 + get_chapter（重写模式：先读完规则才给原著，旧剧本不给）+ set_chapter_script（只能写本章、照样存盘自检）。
// 一章一个任务（一章一个回合）；不拆分镜、不出片、不占 GPU；走写稿文本队列。
import { agentLimit } from '../core/agent-limits.js';
import { Jobs, Chapters, logger, loadConfig } from '../core/index.js';
import { activeJobOfChapter, isAborted, markProjectRunning, settleProject, runJobTask } from './job-runner.js';
import { runExternalAgent } from './external/index.js';
import { promptWriteAgentId, promptWriteLane } from './prompt-write.js';

export const SCRIPT_WRITE_JOB_TYPE = 'script-write';
export const SCRIPT_WRITE_TOOLSET = 'script-write';
export const SCRIPT_WRITE_TOOLS = new Set(['skill', 'skill_lines', 'skill_reference', 'get_project', 'get_chapter', 'set_chapter_script', 'patch_chapter_script', 'list_assets', 'report', 'report_rule_gap']);

export function scriptWriteToolDefinitions(allDefs) {
  return [...(allDefs || []).filter((t) => SCRIPT_WRITE_TOOLS.has(t.function.name)), ...SCRIPT_WRITE_EXTRA_DEFS];
}

/** MCP 子进程里的写前检查：只能写本任务这一章，强制 overwrite。 */
export function guardScriptWrite(ctx, name, args) {
  if (name !== 'set_chapter_script' && name !== 'patch_chapter_script') return args;
  const want = String(ctx.chapter || '');
  const got = String((args && args.chapter) || '').trim();
  if (got && got !== want) {
    const ch = Chapters.list(ctx.projectId).find((c) => c.title === want);
    if (!ch || got !== ch.id) throw new Error('本任务只能重写「' + want + '」的剧本，不能写「' + got + '」');
  }
  return name === 'patch_chapter_script' ? { ...(args || {}), chapter: want } : { ...(args || {}), chapter: want, overwrite: true };
}

// 资产分析写的地点表、戏份说明（人物服装、道具、地点）是剧本场头锁定的依据：只读
export const SCRIPT_WRITE_EXTRA = new Set(['get_locations', 'list_scene_notes', 'get_scene_note', 'list_scene_masters', 'get_scene_master']);
export const SCRIPT_WRITE_EXTRA_DEFS = [
  { type: 'function', function: { name: 'get_locations', description: '读本项目地点表（场头锁定的「地点」只用表里的地点名）。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'list_scene_notes', description: '列出本项目的戏份说明（key、字数）：人物服装、道具、地点的锁定写在这里。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'get_scene_note', description: '读一份戏份说明（key 如「某人·服装」或地点 ID）。服装颜色款式、人数照这里写。', parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } } },
  { type: 'function', function: { name: 'list_scene_masters', description: '列出本项目的场景母本（场景结构资产：每个地点一份坐标母本 + 平面图、正左右三视图）。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'get_scene_master', description: '读一个地点的场景母本：房间尺寸、门窗、每件固定物的编号坐标朝向、可活动区域、光源，附标注版平面图。剧本站位照它写（R-006 第 4 条）：坐标翻成「柜台西侧、第三排小过道东侧那张」这类空间锚点，动作要在母本里够得着、走得通。', parameters: { type: 'object', properties: { scene_id: { type: 'string' } }, required: ['scene_id'] } } },
];

export function buildScriptWriteAgentPrompt({ project, chapter, requirement }) {
  const title = String(chapter || '');
  return [
    '【IC「只写剧本」任务】给项目「' + ((project && project.name) || '') + '」写「' + title + '」的剧本。只写剧本，不拆分镜、不写提示词、不出图出片。',
    '【外部 Agent 运行时】领域工具由本地 MCP 服务 ic 提供，工具名可能带 mcp__ic__ / ic__ / mcp_ic_ 等前缀，按同名工具调用即可。禁止使用你自身的 shell / 文件读写 / 联网 / 子代理工具，不读项目外的任何文件。',
    ...(requirement ? ['【这次的要求】' + String(requirement).trim()] : []),
    '1. skill(name="script-rules")。',
    '2. get_chapter(chapter="' + title + '") 读原著；get_locations 取地点名；list_assets 取人物名和服装名；读上一章剧本的末场接上。',
    '3. 写本章，set_chapter_script(chapter="' + title + '", script) 存盘；有检查提示就改好再存。',
    '返工只改几处时用 patch_chapter_script(chapter, requirement=原样抄返工要求, edits=[{old:逐字原文, new:新文}] 或 [{scene:N, new:整场新文}])，不整章重写。',
    '要求：只写「' + title + '」这一章；按 script-rules 编剧，不能变的照原著，删减只删过渡、重复、旁枝、议论；不要中途提问。',
  ].join('\n');
}

// 每个项目一条只写剧本链：后提交的等前面的结束再开跑（排队中显示「等前一章剧本写完」）
const projectChains = new Map();
export function scriptWriteChainLength(projectId) { return (projectChains.get(projectId) || { n: 0 }).n; }

/** @returns {{ job, lane:string }} */
export function submitScriptWriteJob({ projectId, chapter, requirement, onProgress, runAgentFn = runExternalAgent }) {
  const title = String((chapter && chapter.title) || '');
  if (!title) throw Object.assign(new Error('缺少章节'), { code: 'CHAPTER_REQUIRED' });
  if (!String(chapter.novel || '').trim()) throw Object.assign(new Error('「' + title + '」没有原著正文，写不了剧本'), { code: 'NO_NOVEL' });
  const req = requirement == null ? '' : String(requirement);
  if (req.length > 4000) throw Object.assign(new Error('requirement 不能超过 4000 字'), { code: 'BAD_REQUIREMENT' });
  const busy = activeJobOfChapter(projectId, title);
  if (busy) throw Object.assign(new Error('「' + title + '」已有任务在跑或排队，请等它结束再重写剧本'), { code: 'CHAPTER_BUSY', job: busy });
  const cfg = loadConfig();
  const agentId = promptWriteAgentId(cfg);
  if (!agentId) throw Object.assign(new Error('只写剧本只支持外部 Agent 运行时（设置 → Agent 运行时）'), { code: 'NO_AGENT' });
  const lane = promptWriteLane(cfg);
  const job = Jobs.create({ projectId, type: SCRIPT_WRITE_JOB_TYPE, checkpoint: { subject: title, chapter: title, scriptWrite: true, queue: lane.lane, writer: 'agent:' + agentId, ...(req.trim() ? { requirement: req.trim() } : {}) } });
  markProjectRunning(projectId);
  const emit = (patch) => { if (onProgress) onProgress({ jobId: job.id, projectId, type: job.type, chapter: title, ...patch }); };
  const aborted = isAborted(job.id);
  const before = String(chapter.script || '');
  const task = async () => {
    let agentErr = null;
    try {
      await runAgentFn({ projectId, chapter: title, jobId: job.id, agentId, scriptWrite: true, scriptRequirement: req.trim(), renderDisabled: true, isAborted: aborted,
        onProgress: (patch) => { Jobs.update(job.id, { phase: patch.phase || undefined, detail: patch.detail || undefined }); emit(patch); } });
    } catch (e) { agentErr = e; }
    if (aborted()) return '已取消';
    const now = (Chapters.list(projectId).find((c) => c.title === title) || {}).script || '';
    const summary = '「' + title + '」剧本' + (now !== before ? '已重写（' + now.length + ' 字，原 ' + before.length + ' 字）' : '没有变化') + (agentErr ? '；Agent 报错：' + (agentErr.message || String(agentErr)) : '');
    if (now === before) throw new Error(summary + '；没有写入新剧本');
    return summary;
  };
  const onQueue = (st) => { const phase = st === 'queued' ? '排队中' : '准备'; Jobs.update(job.id, { status: st, phase, detail: '' }); emit({ phase, status: st }); };
  const chain = projectChains.get(projectId) || { tail: Promise.resolve(), n: 0 };
  if (chain.n > 0) { Jobs.update(job.id, { status: 'queued', phase: '排队中', detail: '等前一章剧本写完（同项目剧本逐章写）' }); emit({ phase: '排队中', status: 'queued' }); }
  chain.n++;
  // 排队等前一章时被取消：马上标「已取消」，不用等轮到它（否则这章一直算「有任务在跑」，重交会被拦）
  let waitTimer = null;
  if (chain.n > 1) {
    waitTimer = setInterval(() => {
      if (!aborted()) return;
      clearInterval(waitTimer); waitTimer = null;
      Jobs.update(job.id, { status: 'cancelled', phase: '已取消', error: '已取消', finishedAt: Date.now() }); emit({ phase: '已取消', status: 'cancelled' });
    }, 1000);
    if (waitTimer.unref) waitTimer.unref();
  }
  const run = chain.tail.then(() => { if (waitTimer) { clearInterval(waitTimer); waitTimer = null; } }).then(() => (aborted() ? '已取消' : runJobTask(task, aborted, { jobId: job.id, onQueue, lane: lane.lane === 'text' ? 'write' : lane.lane, gateKey: 'script', limit: agentLimit(projectId, 'script') })));
  chain.tail = run.catch(() => {}).then(() => { chain.n--; if (chain.n <= 0) projectChains.delete(projectId); });
  projectChains.set(projectId, chain);
  run
    .then((summary) => {
      const cancelled = aborted(); settleProject(projectId, job.id, true);
      Jobs.update(job.id, { status: cancelled ? 'cancelled' : 'done', phase: cancelled ? '已取消' : '完成', detail: String(summary || '').slice(0, 2000), error: cancelled ? '已取消' : '', finishedAt: Date.now() });
      emit({ phase: cancelled ? '已取消' : '完成', detail: summary, status: cancelled ? 'cancelled' : 'done' });
    })
    .catch((e) => {
      const cancelled = aborted(); settleProject(projectId, job.id, false);
      const detail = cancelled ? '已取消' : (e && e.message ? e.message : String(e));
      Jobs.update(job.id, { status: cancelled ? 'cancelled' : 'failed', phase: cancelled ? '已取消' : '失败', error: detail, finishedAt: Date.now() });
      emit({ phase: cancelled ? '已取消' : '失败', detail, status: cancelled ? 'cancelled' : 'failed' });
      if (!cancelled) logger.error('job: 只写剧本失败', { projectId, chapter: title, error: e && e.message });
    });
  return { job, lane: lane.lane };
}
