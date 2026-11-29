// 只写剧本任务（总导 11-26：Andy「V3 把我提到的问题都搞好，重新生成 1-5 章的剧本 资产」；IC 原来没有「只写剧本」的入口）。
// POST /api/projects/:id/chapters/:cid/script/rewrite { requirement? } 起一个 IC Agent 只重写本章剧本：
// 工具集 script-write = 读规则 + get_chapter（重写模式：先读完规则才给原著，旧剧本不给）+ set_chapter_script（只能写本章、照样存盘自检）。
// 一章一个任务（一章一个回合）；不拆分镜、不出片、不占 GPU；走写稿文本队列。
import { agentLimit } from '../core/agent-limits.js';
import { Jobs, Chapters, logger, loadConfig } from '../core/index.js';
import { activeJobOfChapter, isAborted, markProjectRunning, settleProject, runJobTask } from './job-runner.js';
import { runExternalAgent } from './external/index.js';
import { promptWriteAgentId, promptWriteLane } from './prompt-write.js';
import { hasSceneMasters } from '../core/scene-master.js';
import { createRevisionSnapshot, storeRevisionSnapshot, SCRIPT_REVISE_DEFS } from './script-revise.js';

export const SCRIPT_WRITE_JOB_TYPE = 'script-write';
export const SCRIPT_WRITE_TOOLSET = 'script-write';
export const SCRIPT_WRITE_TOOLS = new Set(['skill', 'skill_lines', 'skill_reference', 'get_project', 'get_chapter', 'set_chapter_script', 'list_assets', 'report', 'report_rule_gap']);

export function scriptWriteMode(jobId) { return jobId && Jobs.get(jobId)?.checkpoint?.scriptMode === 'revise' ? 'revise' : 'rewrite'; }
export function scriptWriteToolDefinitions(allDefs, { mode = 'rewrite' } = {}) {
  return [...(allDefs || []).filter((t) => SCRIPT_WRITE_TOOLS.has(t.function.name) && !(mode === 'revise' && t.function.name === 'set_chapter_script')), ...SCRIPT_WRITE_EXTRA_DEFS, ...(mode === 'revise' ? SCRIPT_REVISE_DEFS : [])];
}

/** MCP 子进程里的写前检查：只能写本任务这一章，强制 overwrite。 */
export function guardScriptWrite(ctx, name, args) {
  if (name !== 'set_chapter_script') return args;
  if (scriptWriteMode(ctx.jobId) === 'revise') throw new Error('revise只接受revise_chapter_script的唯一old/new动作替换，禁止自由全文覆盖');
  const want = String(ctx.chapter || '');
  const got = String((args && args.chapter) || '').trim();
  if (got && got !== want) {
    const ch = Chapters.list(ctx.projectId).find((c) => c.title === want);
    if (!ch || got !== ch.id) throw new Error('本任务只能重写「' + want + '」的剧本，不能写「' + got + '」');
  }
  // R-006 第 4 条（总导 11-28）：剧本站位照场景母本写——项目有场景母本时，没读过母本不让存
  if (!ctx.sceneMasterRead && hasSceneMasters(ctx.projectId)) throw new Error('先用 list_scene_masters 列出场景母本，再用 get_scene_master 读本章用到的地点（平面图、固定物坐标、门窗、站位点），站位照母本写、动作要在母本里够得着走得通，然后再存剧本');
  return { ...(args || {}), chapter: want, overwrite: true };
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

export function buildScriptWriteAgentPrompt({ project, chapter, requirement, mode = 'rewrite' }) {
  const title = String(chapter || '');
  if (mode === 'revise') return [
    '【IC剧本增量修订】仅修订「' + title + '」既有剧本的动作/场头/衔接段，不从原著重写，不交任意全文，不改分镜、站位、资产或媒体。',
    '领域工具仅通过本地MCP ic调用。禁止自身shell、文件读写、联网或子代理。',
    requirement ? '【修订要求】' + requirement : '',
    '1. 先读skill(adapt-rules)、skill(sd-storyboard-engine)、adapt-rules的叙述转换方法.md和剧本样稿.md；项目表现开关开启时按地图读H2。规则未读完不提供修订正文。',
    '2. get_script_revision_context(section="chapter")读取旧剧本、原著、preserve和snapshot_hash；分页section="shots"读完整当前分镜，section="blocking"读权威世界站位，section="master",scene_id读相关母本。超过单次预算按from/to闭区间行号读全，不猜缺失内容。',
    '3. 按剧情目的和动作阶段对照：世界站位优先于旧rig；普通画面列举不必然是切镜；当前分镜自身矛盾或未覆盖对白须报告，不替它发明修正。所有对白、旁白原文及归属、preserve段和范围外文字逐字不动。保留镜不得凭旧rig推定实际画面。',
    '4. revise_chapter_script(snapshot_hash,replacements:[{old,new,reason}])一次提交全部唯一动作替换。old逐字取自快照且唯一命中，只改明确动作/场头/衔接段；不提交script全文。服务端检查版本、保护段并归档后保存。失败按明确错误修正；源版本已变则报告冲突，不覆盖新源，不重复已成功保存的请求。',
    '5. 报告保存回执、改动数及尚未闭合问题；规则/几何/保存成功不等于媒体已验收。',
  ].filter(Boolean).join('\n');
  return [
    '【IC「只写剧本」任务】给项目「' + ((project && project.name) || '') + '」重写「' + title + '」的剧本，按 adapt-rules 的剧本规则（R-004～R-008）写，保存。只写剧本：不拆分镜、不写提示词、不出图出片。',
    '【外部 Agent 运行时】领域工具由本地 MCP 服务 ic 提供，工具名可能带 mcp__ic__ / ic__ / mcp_ic_ 等前缀，按同名工具调用即可。禁止使用你自身的 shell / 文件读写 / 联网 / 子代理工具，不读项目外的任何文件。',
    ...(requirement ? ['【这次的要求】' + String(requirement).trim()] : []),
    '步骤：',
    '1. 读规则：skill(name="adapt-rules")、skill(name="sd-storyboard-engine")；skill_reference(name="adapt-rules", ref="叙述转换方法.md")；skill_reference(name="adapt-rules", ref="剧本样稿.md")；项目开了表现开关时，按地图用 skill_lines 读 adapt-rules 的 H2 分册。没读完 get_chapter 不给原著正文。',
    '2. get_chapter(chapter="' + title + '") 读本章原著（重写模式下不给本章旧剧本，按原著从头写）；get_locations 读地点表，场头锁定的「地点」只用表里的地点名；list_scene_notes 后用 get_scene_note 读本章出场人物的服装说明和本章地点的戏份说明——服装颜色款式照服装说明原文抄，不自己另编；list_scene_masters 后用 get_scene_master 读本章地点的场景母本，场头站位和走位照母本坐标写成空间锚点，动作要在母本里够得着、走得通（R-006 第 4 条）。',
    '2b. 跨章接续（R-006 第6条）：用 get_chapter 读上一章的剧本（别的章照常给剧本），本章第一场的地点、人数、服装、站位和上一章末场逐项比对，照抄接上；上一章还没剧本时才按原著推定，并在跨章接续里写明。',
    '3. 照剧本组成顺序写：节拍表 → 各场（第 1 场，以及地点或在场人物有变化的场，写全场头锁定；其余场写『场头锁定：同第N场；变化：…』；服装只写资产名，不抄颜色款式；有母本的地点只写『照母本 <地点>』加本场站位点；在场名单只列有戏的人 / [画面：] / 台词 / 心声 / 【表演说明：…】）→ 每场结尾一行『【衔接→…】切前｜方式｜切后｜声音』，末场写【衔接→下一章】 → 章末一两行【转换说明】。不写叙述转换表，不写自检。',
    '4. set_chapter_script(chapter="' + title + '", script) 保存（会自动覆盖旧剧本）。保存后看返回的存盘检查提示，按 R 段逐条改好再存，直到没有该改的问题。',
    '5. 最后几句话总结：几场、多少字、存盘检查还剩哪些提示（为什么保留）。',
    '硬性要求：只写「' + title + '」这一章；原著每个情节点、每句引号台词都要落到画面、台词或心声里，不压缩；不要中途停下来提问。',
  ].join('\n');
}

// 每个项目一条只写剧本链：后提交的等前面的结束再开跑（排队中显示「等前一章剧本写完」）
const projectChains = new Map();
export function scriptWriteChainLength(projectId) { return (projectChains.get(projectId) || { n: 0 }).n; }

/** @returns {{ job, lane:string }} */
export function submitScriptWriteJob({ projectId, chapter, requirement, mode = 'rewrite', preserve = [], onProgress, runAgentFn = runExternalAgent }) {
  const title = String((chapter && chapter.title) || '');
  if (!title) throw Object.assign(new Error('缺少章节'), { code: 'CHAPTER_REQUIRED' });
  if (!['rewrite', 'revise'].includes(mode)) throw Object.assign(new Error('mode只能是rewrite或revise'), { code: 'BAD_REVISION' });
  if (mode !== 'revise' && preserve?.length) throw Object.assign(new Error('preserve仅用于revise'), { code: 'BAD_REVISION' });
  if (!String(chapter.novel || '').trim()) throw Object.assign(new Error('「' + title + '」没有原著正文，写不了剧本'), { code: 'NO_NOVEL' });
  const req = requirement == null ? '' : String(requirement);
  if (req.length > 4000) throw Object.assign(new Error('requirement 不能超过 4000 字'), { code: 'BAD_REQUIREMENT' });
  const busy = activeJobOfChapter(projectId, title);
  if (busy) throw Object.assign(new Error('「' + title + '」已有任务在跑或排队，请等它结束再重写剧本'), { code: 'CHAPTER_BUSY', job: busy });
  const cfg = loadConfig();
  const agentId = promptWriteAgentId(cfg);
  if (!agentId) throw Object.assign(new Error('只写剧本只支持外部 Agent 运行时（设置 → Agent 运行时）'), { code: 'NO_AGENT' });
  const lane = promptWriteLane(cfg);
  const snapshot = mode === 'revise' ? createRevisionSnapshot(projectId, chapter.id, preserve) : null;
  const job = Jobs.create({ projectId, type: SCRIPT_WRITE_JOB_TYPE, checkpoint: { subject: title, chapter: title, scriptWrite: true, scriptMode: mode, ...(snapshot ? { revision: { chapter_id: chapter.id, hash: snapshot.hash } } : {}), queue: lane.lane, writer: 'agent:' + agentId, ...(req.trim() ? { requirement: req.trim() } : {}) } });
  if (snapshot) {
    try { storeRevisionSnapshot(projectId, job.id, snapshot); }
    catch (e) { Jobs.update(job.id, { status: 'failed', error: e.message, finishedAt: Date.now() }); throw e; }
  }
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
    if (mode === 'revise') {
      const receipt = Jobs.get(job.id)?.checkpoint?.revision?.receipt;
      if (!receipt) throw new Error('增量修订没有通过版本与保护校验的保存回执' + (agentErr ? '：' + agentErr.message : ''));
      return '「' + title + '」动作增量修订已保存（' + receipt.replacements + '处，' + receipt.chars + '字）；对白/旁白/保留段未改，未制作媒体' + (agentErr ? '；保存后Agent报错：' + agentErr.message : '');
    }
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
