// 必须最先执行：后台启动时注入 git-bash 路径，避免 openclaude SDK 直接退出进程
import './lib/core/ensure-git-bash.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import next from 'next';
import { WebSocketServer } from 'ws';
import { PROJECTS_DIR, ensureDirs, loadConfig, Workflows, DEFAULT_SPECS, logger, startupCleanup, maskComfyBaseUrl, recordLaunch } from './lib/core/index.js';
import { scanSkills } from './lib/agent/index.js';
import { setBroadcaster, broadcast } from './lib/ws.js';
import { startRestartRecovery, settleOrphanQueuedJobs, planAdoptionAtBoot, commitAdoption } from './lib/agent/restart-recovery.js';
import { takeWindowJobs, takeQueuedJobs, resubmitWindowJobs } from './lib/agent/window-resubmit.js';
import { rebootResumeOn, snapshotInterrupted, resumeAfterReboot } from './lib/agent/reboot-resume.js';
import { snapshotReviewFix, isChildOf, resumeReviewFixes } from './lib/agent/review-fix-resume.js';
import { deployWindow } from './lib/core/deploy-window.js';
import { snapshotBatches, resumeBatches } from './lib/agent/review-batch.js';
import { runBrokenLinkStaleBackfill } from './lib/agent/stale-backfill.js';
import { startChapterGuardian } from './lib/agent/chapter-guardian.js';
import { startScheduler } from './lib/core/scheduler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dev = process.env.NODE_ENV !== 'production';
const app = next({ dev, dir: __dirname });
const handle = app.getRequestHandler();

// 开源版没有账号体系：项目归属、展示库与角色权限相关逻辑已移除。


// 启动时注册默认工作流 + 扫描技能
ensureDirs();
// 重启恢复（2026-11-17 第三轮）：记下清理前的时间，只接手「本次启动」被标 interrupted 的任务
const bootAt = Date.now();
// ic25 重启恢复接管：清理前先查进程表，外部 Agent（claude）进程还活着的出片任务标 adopted（接管中）而不是 interrupted，
// 守护算项目忙，重启恢复接着监视（跨重启，见 lib/agent/recovery-adopt.js）。
// IC_DISABLE_RECOVERY_ADOPT=1 关闭（回到全部标 interrupted）；关了重启恢复（IC_DISABLE_RESTART_RECOVERY=1）时也不接管，免得没人收尾。
let adoption = null;
if (process.env.IC_DISABLE_RESTART_RECOVERY !== '1') {
  try {
    adoption = planAdoptionAtBoot({ bootAt });
  } catch (e) {
    logger.error('重启恢复接管：查进程表失败，按原行为全部标 interrupted', { error: e && e.message });
    adoption = null;
  }
}
// 意外重启自动接着出：清理会把「正在跑 / 出到一半」抹掉，先记下来
const rebootResume = rebootResumeOn();
let interrupted = [];
if (rebootResume) { try { interrupted = snapshotInterrupted(); } catch (e) { logger.error('重启续接：记录中断任务失败', { error: e && e.message }); } }
// 在跑的按意见重出（review-fix）也续（总导 12-14）：它派生的子出片不按原参数重排，由续起的 review-fix 自己出
let rfSnaps = [];
let batchSnaps = [];
if (rebootResume) { try { batchSnaps = snapshotBatches(); } catch (e) { logger.error('重启续接：记录批量重出失败', { error: e && e.message }); } }
// 开机时上线窗口还开着＝上线脚本重启的（窗口在重启完才删）：续接 review-fix 不计次
let plannedRestart = false;
try { plannedRestart = !!deployWindow(); } catch { plannedRestart = false; }
if (rebootResume) { try { rfSnaps = snapshotReviewFix(); } catch (e) { logger.error('重启续接：记录 review-fix 失败', { error: e && e.message }); } }
const rfIds = new Set(rfSnaps.map((j) => String(j.id)));
const notRfChild = (j) => !isChildOf(j, rfIds);
interrupted = interrupted.filter((x) => notRfChild(x.job));
startupCleanup({ adopt: adoption ? adoption.adopt : [] });
try { runBrokenLinkStaleBackfill({ logger }); } catch (e) { logger.error('一次性补标（承接断开）失败', { error: e && e.message }); }
if (adoption && adoption.entries && adoption.entries.length) {
  try {
    const adopted = commitAdoption(adoption, { bootAt });
    if (adopted.length) logger.info('启动：外部 Agent 仍在运行，接管 ' + adopted.length + ' 个任务（重启恢复正在等外部 Agent 退出）', { jobs: adopted.map((r) => r.jobId + ' pid=' + r.pids) });
  } catch (e) {
    logger.error('重启恢复接管：记录失败', { error: e && e.message });
  }
}
// 上线窗口里的重启：还没开始的排队任务先取出来，启动收尾做完后按原参数重新排队
let windowJobs = []; let queuedJobs = [];
try { windowJobs = takeWindowJobs({ since: bootAt }); } catch (e) { logger.error('上线窗口：取排队任务失败', { error: e && e.message }); }
// 没开窗口的重启（断电、系统更新、进程崩了）：线上后端同样取出来，等中断的任务续上以后按原顺序排在后面
if (rebootResume && !windowJobs.length) {
  try { queuedJobs = takeQueuedJobs({ since: bootAt, reason: '后端重启：本任务还没开始，按原参数重新排队', source: 'reboot-resume' }); } catch (e) { logger.error('重启续接：取排队任务失败', { error: e && e.message }); }
}
// 孤儿排队任务（2026-11-17 第四轮）：启动前就排着队的任务，执行者随旧进程没了 → 落 cancelled（不重提、不删），
// 免得出片守护一直判「项目忙」。只碰 queued，running 已由 startupCleanup 标 interrupted。IC_DISABLE_ORPHAN_SETTLE=1 可关闭（只用于排障）。
if (process.env.IC_DISABLE_ORPHAN_SETTLE !== '1') {
  try {
    const settled = settleOrphanQueuedJobs({ since: bootAt });
    if (settled.length) logger.info('启动：孤儿排队任务已作废 ' + settled.filter((r) => r.action === 'cancelled').length + ' 个', { jobs: settled.map((r) => r.jobId + ' ' + r.action) });
  } catch (e) {
    logger.error('孤儿排队任务收尾失败', { error: e && e.message });
  }
}
// 记录启动时间节点：首次启动写 firstLaunchAt，之后累加 launchCount（前端据此在每次启动后弹一次问卷）
const launchState = recordLaunch();
logger.info('启动记录：首次启动 ' + launchState.firstLaunchAt + '，累计第 ' + launchState.launchCount + ' 次启动');
// RunningHub 渲染公平队列：进程内调度器（本地 ComfyUI 模式不启用，见 scheduler.queueEnabled）
startScheduler();
// 出图循环、等图续出：启动时自己接上，不等有人打开工作台或章节列表（总导 12-13：夜里重启后出图停了半小时）
import('./lib/agent/asset-image.js').then((m) => { const n = m.ensureAllLoops(); logger.info('启动：接上出图循环 ' + n + ' 个项目'); }).catch((e) => logger.error('启动接出图循环失败', { error: e && e.message }));
import('./lib/agent/wait-resume.js').then((m) => m.ensureWaitResume()).catch((e) => logger.error('启动接等图续出失败', { error: e && e.message }));
// 清理已被改名/删除的「内置」工作流记录：upsert 按 name 匹配，内置工作流改名后会留下孤儿行
//（下拉出现重复选项）。仅清理 builtin 记录（spec.builtin !== false），自定义工作流（builtin=false）跨重启保留。
const validWorkflowNames = new Set(DEFAULT_SPECS.map((s) => s.name));
for (const w of Workflows.list()) {
  if (w.spec?.builtin !== false && !validWorkflowNames.has(w.name)) Workflows.remove(w.id);
}
for (const spec of DEFAULT_SPECS) {
  Workflows.upsert({ name: spec.name, kind: spec.kind, sourceFile: spec.sourceFile, spec: { ...spec, builtin: true }, status: 'active' });
}
const skills = scanSkills();
logger.info('启动：注册工作流 ' + DEFAULT_SPECS.length + ' 个，技能 ' + skills.length + ' 个');
// 本次启动被打断的出片任务：Agent 进程还在就等它结束；已出片 → 记完成 + 交付 + 自动续章；没出完 → 等同本章「继续」。
// IC_DISABLE_RESTART_RECOVERY=1 可关闭（只用于排障）。
let recovery = [];
if (process.env.IC_DISABLE_RESTART_RECOVERY !== '1') {
  try {
    recovery = startRestartRecovery({ since: bootAt - 1000, onProgress: (patch) => broadcast(patch) });
  } catch (e) {
    logger.error('重启恢复启动失败', { error: e && e.message });
  }
}
windowJobs = windowJobs.filter(notRfChild); queuedJobs = queuedJobs.filter(notRfChild);
// 重出收尾「等某任务再核导出」的等待单（12-14 B）：开机接着看
import('./lib/agent/export-ready.js').then((m) => { if (m.readWaits().length) m.ensureWaitWatcher(); }).catch((e) => logger.error('导出等待单启动出错', { error: e && e.message }));
// 批量重出队列（12-14）：上次在跑的接回来，正在跑的那章由上面的 review-fix 续接接手、队列跟着续接链走
if (batchSnaps.length) { try { resumeBatches(batchSnaps); } catch (e) { logger.error('开机续跑批量重出出错', { error: e && e.message }); } }
// 听写回填跨重启续跑（12-14）：上次没跑完的接着跑（CPU，不占 GPU）
import('./lib/agent/clip-qa.js').then(async (m) => { const { Projects } = await import('./lib/core/index.js'); return m.resumeAudioBackfills(Projects.list().map((p) => p.id)); }).catch((e) => logger.error('开机续跑听写回填出错', { error: e && e.message }));
if (rfSnaps.length) {
  import('./lib/agent/review-fix.js').then((m) => resumeReviewFixes(rfSnaps, { start: m.startReviewFix, planned: plannedRestart })).catch((e) => logger.error('重启续接 review-fix 出错', { error: e && e.message }));
}
if (rebootResume && (interrupted.length || queuedJobs.length)) {
  resumeAfterReboot({ interrupted, queued: queuedJobs, recovery, onProgress: (patch) => broadcast(patch) })
    .catch((e) => logger.error('重启续接出错', { error: e && e.message }));
}
if (windowJobs.length) {
  const r = resubmitWindowJobs(windowJobs, { onProgress: (patch) => broadcast(patch) });
  logger.info('上线重启：重新排队 ' + r.filter((x) => !x.error).length + ' / ' + r.length + ' 个任务', { jobs: r });
}
// 续章守护（2026-11-17）：出片守护 + 分镜守护，每 60 秒检查勾了「自动生成下一章 / 下一章分镜」的项目，首轮在 60 秒后
// （先让重启恢复接手被打断的任务）。IC_DISABLE_CHAPTER_GUARDIAN=1 只用于排障；常规开关是 config.generation.chapterGuardian。
if (process.env.IC_DISABLE_CHAPTER_GUARDIAN !== '1') {
  try {
    startChapterGuardian({ onProgress: (patch) => broadcast(patch) });
  } catch (e) {
    logger.error('续章守护启动失败', { error: e && e.message });
  }
}

// —— /files 静态托管：把 data/ 目录下的资产/分镜/成片映射为 /files/<相对路径> ——
const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.m4v': 'video/mp4', '.avi': 'video/x-msvideo',
  '.wav': 'audio/wav', '.flac': 'audio/flac', '.mp3': 'audio/mpeg', '.aac': 'audio/aac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg',
  '.json': 'application/json', '.txt': 'text/plain', '.md': 'text/plain', '.zip': 'application/zip',
  '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json',
};

function serveFile(res, req, abs) {
  try {
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return false;
    const ext = path.extname(abs).toLowerCase();
    const total = fs.statSync(abs).size;
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      // index.html 不缓存：否则重新构建前端后仍引用已删除的旧 hash 资源
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    };
    const range = req.headers.range;
    if (range) {
      // Range 支持：浏览器 <video>/<audio> 拖进度条靠它（206 分段返回），缺失则无法 seek
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      const reject = () => { res.writeHead(416, { 'Content-Range': 'bytes */' + total }); res.end(); };
      if (!m || (!m[1] && !m[2])) { reject(); return true; }
      let start;
      let end;
      if (!m[1]) {
        // 后缀范围 `bytes=-N` = **最后** N 字节。原实现无论有没有起始值都按 start=0 算，
        // 于是 `bytes=-1000` 返回的是**开头** 1000 字节（还回 206 + Content-Range，看不出异常）：
        // 拖到片尾反而拿到片头。`bytes=-0` 非法，按 RFC 回 416。
        const n = Number(m[2]);
        if (!Number.isFinite(n) || n <= 0) { reject(); return true; }
        start = Math.max(total - n, 0);
        end = total - 1;
      } else {
        start = Number(m[1]);
        end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= total || start > end) { reject(); return true; }
      }
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': end - start + 1,
      });
      fs.createReadStream(abs, { start, end }).pipe(res);
    } else {
      // 无 Range：整文件返回（流式，避免大文件全量进内存）
      res.writeHead(200, { ...headers, 'Content-Length': total });
      fs.createReadStream(abs).pipe(res);
    }
    return true;
  } catch {
    return false;
  }
}

// ---- IC 接口调用日志（Andy 22:13；主会话 seq1210/1214）：只记不拦 ----
const IC_API_LOG = path.join(__dirname, 'data', 'logs', 'ic_api_calls.jsonl');
// 覆盖 app/api/projects/[id] 下写稿、改稿、建镜、出片、选用类路由（按现有 route.js 列出）
const IC_API_LOG_RE = /^\/api\/projects\/[^/]+\/(?:chapters(?:\/[^/]+(?:\/(?:write-prompts|regenerate|storyboard|script|clear))?)?|shots(?:\/[^/]+(?:\/(?:regenerate|retire|videos\/[^/]+(?:\/select)?))?)?|run|video|assets\/[^/]+\/generate)\/?$/;
function icApiLogTap(req, res, url) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
  if (!IC_API_LOG_RE.test(url.pathname)) return;
  const started = Date.now();
  const reqChunks = []; let reqLen = 0; const REQ_MAX = 256 * 1024;
  const origPush = req.push;
  req.push = function (chunk, ...rest) {
    try { if (chunk && reqLen < REQ_MAX) { const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); reqChunks.push(b); reqLen += b.length; } } catch { /* ignore */ }
    return origPush.call(this, chunk, ...rest);
  };
  const resChunks = []; let resLen = 0; const RES_MAX = 64 * 1024;
  const keep = (chunk, enc) => {
    try { if (chunk && typeof chunk !== 'function' && resLen < RES_MAX) { const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof enc === 'string' ? enc : 'utf8'); resChunks.push(b); resLen += b.length; } } catch { /* ignore */ }
  };
  const origWrite = res.write; const origEnd = res.end;
  res.write = function (chunk, enc, cb) { keep(chunk, enc); return origWrite.call(this, chunk, enc, cb); };
  res.end = function (chunk, enc, cb) { keep(chunk, enc); return origEnd.call(this, chunk, enc, cb); };
  res.on('finish', () => {
    try {
      let body = Buffer.concat(reqChunks).toString('utf8'); let bodyJson = null;
      try { bodyJson = JSON.parse(body); } catch { /* not json */ }
      let out = Buffer.concat(resChunks).toString('utf8'); let outJson = null;
      try { outJson = JSON.parse(out); } catch { /* not json */ }
      const jobId = (outJson && ((outJson.job && outJson.job.id) || outJson.jobId || (outJson.id && outJson.status ? outJson.id : null))) || null;
      const h = req.headers || {};
      const rec = {
        time_pst: new Date(started).toLocaleString('sv-SE', { timeZone: 'America/Los_Angeles' }),
        ts: started,
        caller: h['x-ic-caller'] || '未标注',
        ip: h['x-ic-remote-ip'] || '',
        user_agent: h['user-agent'] || '',
        method,
        path: url.pathname,
        query: url.search || '',
        requirements: bodyJson && bodyJson.requirements !== undefined ? bodyJson.requirements : undefined,
        shot_ids: bodyJson && bodyJson.shot_ids !== undefined ? bodyJson.shot_ids : undefined,
        target: bodyJson && bodyJson.target !== undefined ? bodyJson.target : undefined,
        body: bodyJson !== null ? bodyJson : (body.length > 4000 ? body.slice(0, 4000) + '…' : body),
        status: res.statusCode,
        job_id: jobId,
        ms: Date.now() - started,
      };
      fs.mkdirSync(path.dirname(IC_API_LOG), { recursive: true });
      fs.appendFile(IC_API_LOG, JSON.stringify(rec) + '\n', () => {});
    } catch { /* 日志出错不影响请求 */ }
  });
}

app.prepare().then(() => {
  // 卡主线程排查（总导 12-13：wait-status 巡检超时对不上是哪个请求）：每秒量一次事件循环延迟，超过 3 秒记一条，带上当时在处理的请求
  const inflight = new Map(); let reqSeq = 0;
  { let last = Date.now(); const t = setInterval(() => { const now = Date.now(); const lag = now - last - 1000; last = now;
    if (lag > 3000) logger.warn('主线程卡了 ' + Math.round(lag / 1000) + ' 秒', { inflight: [...inflight.values()].map((x) => x.m + ' ' + x.u + ' ' + Math.round((now - x.t) / 1000) + 's').slice(0, 12) });
  }, 1000); if (t.unref) t.unref(); }
  const server = http.createServer((req, res) => {
    { const k = ++reqSeq; inflight.set(k, { m: req.method, u: String(req.url || '').slice(0, 120), t: Date.now() }); res.on('close', () => inflight.delete(k)); }
    // 客户端自带的 x-ic-* 身份头一律丢弃：这些头只能由下面的认证结果写入。
    // 否则匿名请求只要带上 X-IC-User-Role: admin 就能冒充管理员
    //（实测能通过 /api/queue 拿到管理员才可见的 items，也能影响项目列表的归属过滤）。
    delete req.headers['x-ic-user-id'];
    delete req.headers['x-ic-user-role'];
    delete req.headers['x-ic-guest'];
    // 请求日志用来源 IP：丢掉客户端自带的同名头，改写成本次连接的 remoteAddress。
    delete req.headers['x-ic-remote-ip'];
    try {
      const ra = (req.socket && req.socket.remoteAddress) || (req.connection && req.connection.remoteAddress) || '';
      if (ra) req.headers['x-ic-remote-ip'] = ra;
    } catch {
      /* 取不到 IP 就留空，不影响后续处理 */
    }
    // req.url 是客户端给的原文，这一层又跑在 Next 之外（抛出的异常没有任何兜底）：
    // `GET //` 会让 new URL 抛 TypeError、`/files/%E0%A4%A` 会让 decodeURIComponent 抛 URIError，
    // 两者都会直接杀死整个进程——正在跑的任务一起没了、jobs 留在 running。
    // 一律按 400 处理：畸形请求不该拖垮服务（不能靠全局 uncaughtException 兜，那种「继续跑」的状态不可信）。
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400).end();
      return;
    }
    // Andy 22:13「Ic工作流相关调用接口加个日志. 调用时间 内容」（主会话 seq1210/1214）：只记不拦。
    // 写稿/改稿/建镜/出片类接口每次调用追加一行到 data/logs/ic_api_calls.jsonl。只旁听请求体（拦 req.push，不改流）
    // 和响应（拦 res.write/res.end，原样转交），任何异常都吞掉，不影响接口本身。
    try { icApiLogTap(req, res, url); } catch { /* 日志出错不影响请求 */ }
    const proceed = () => {
      if (url.pathname.startsWith('/files/')) {
      // 相对路径 -> data/ 下的绝对路径，并做路径穿越防护。
      // 只放开 data/projects/：data/ 根下还放着数据库（ic.db）等本不该对外暴露的文件，
      // 前台所有 /files 链接都是 /files/projects/<项目id>/... ，收窄到项目目录不影响功能。
      // 相对路径 -> 媒体目录下的绝对路径，并做路径穿越防护。
      // 前台所有 /files 链接都是 /files/projects/<项目id>/...；媒体根目录可由 IC_MEDIA_DIR
      // 独立挂载（Docker volume），所以不能再按 DATA_DIR/projects 拼。
      let rel;
      try {
        rel = decodeURIComponent(url.pathname.slice('/files/'.length));
      } catch {
        res.writeHead(400).end();
        return;
      }
      const cleanRel = rel.replace(/^\/+/, '');
      if (!cleanRel.startsWith('projects/')) {
        res.writeHead(404).end();
        return;
      }
      const abs = path.resolve(PROJECTS_DIR, cleanRel.slice('projects/'.length));
      const safe = path.relative(PROJECTS_DIR, abs);
      if (safe && !safe.startsWith('..') && !path.isAbsolute(safe) && serveFile(res, req, abs)) return;
      res.writeHead(404).end();
      return;
    }
    handle(req, res);
    };

    proceed();
  });

  const wss = new WebSocketServer({ noServer: true });
  setBroadcaster((obj) => {
    const msg = JSON.stringify(obj);
    for (const c of wss.clients) {
      if (c.readyState !== 1) continue;
      c.send(msg);
    }
  });

  // WebSocket 升级路由：/ws 交给业务广播，/_next/* 交给 Next.js 的 HMR 热更新。
  // 之前 wss 用 path:'/ws' 会把 /_next/webpack-hmr 的升级请求以 400 拒绝并销毁连接，
  // 导致浏览器报 “WebSocket connection to .../_next/webpack-hmr failed”。
  const upgradeHandler = app.getUpgradeHandler();
  server.on('upgrade', (req, socket, head) => {
    // 客户端在升级握手中途断开（ECONNRESET）会让 raw socket 触发 'error'：没有监听器时
    // EventEmitter 直接抛出，同样杀进程。这里先兜住，业务错误由下面的 ws 监听器负责。
    socket.on('error', () => {});
    // 同上：畸形 URL（如 `//`）会在 new URL 抛异常，而这里是 upgrade 事件回调，
    // 抛出去同样无人接管、直接杀进程。升级请求容错更简单：直接断开。
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    if (url.pathname === '/ws') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        // ws 的 'error' 必须有监听器：客户端发一个畸形帧（未掩码 / 非法 opcode / 非法 UTF-8 /
        // 超 maxPayload）就会触发它，而这里是「无订阅者的 emit」——全仓没有 wss.on('connection')，
        // ws 对象上没有任何业务监听器，'error' 抛出即 uncaughtException。
        // 实测（生产模式 `npm start`，无 Next 的全局兜底）：一个未掩码帧就能让整个进程退出，
        // 正在跑的任务全丢、jobs 永远停在 running。dev 下只是被 Next 的兜底接住、日志里留一行。
        ws.on('error', (e) => logger.warn('WebSocket 客户端异常，已断开该连接：' + ((e && e.message) || e)));
        wss.emit('connection', ws, req);
      });
    } else if (url.pathname.startsWith('/_next/')) {
      upgradeHandler(req, socket, head);
    } else {
      socket.destroy();
    }
  });

  const cfg = loadConfig();
  const port = process.env.PORT || cfg.server?.port || 4600;
  // 默认只绑环回地址：本服务没有任何鉴权（改配置 / 删项目 / 读日志全开放）。
  // 优先级：环境变量 HOST > config.json 的 server.host > 默认 127.0.0.1
  // Docker / 反向代理部署用 HOST=0.0.0.0；局域网自用也可以写进 config.json。
  let host = process.env.HOST || '';
  if (!host && typeof cfg?.server?.host === 'string' && cfg.server.host.trim()) {
    host = cfg.server.host.trim();
  }
  if (!host) host = '127.0.0.1';
  server.listen(port, host, () => {
    const shown = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
    console.log('infinite-creation 已启动: http://' + shown + ':' + port + (dev ? '（开发模式）' : ''));
    console.log('  ComfyUI: ' + maskComfyBaseUrl(cfg));
    console.log('  LLM:     ' + cfg.llm.baseUrl + ' (' + cfg.llm.model + ')');
    if (process.env.IC_PUBLIC === '1') {
      console.log('  公开模式：/api/config 不返回密钥且禁止修改（RunningHub Key 仅服务端可见）');
    }
  });
});
