import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setDebug } from './logger.js';
import { HW_MODES, HW_PRESETS, HW_DEFAULT_FREE, hardwareMode, isPresetWorkflows, presetModeOf, defaultSkillPipeline, normalizeComfyEndpoints, LEGACY_PIPELINE_DEFAULTS } from '../shared/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// lib/core/config.js -> lib/core -> lib -> 仓库根
export const ROOT = path.resolve(__dirname, '..', '..');
// 数据目录允许用 IC_DATA_DIR 覆盖：单测在临时目录里建库，避免污染真实 data/ic.db
export const DATA_DIR = process.env.IC_DATA_DIR ? path.resolve(process.env.IC_DATA_DIR) : path.join(ROOT, 'data');
// 媒体根目录可独立挂载：Docker 里把 IC_MEDIA_DIR 指到 volume（默认仍在 DATA_DIR/projects）。
export const MEDIA_DIR = process.env.IC_MEDIA_DIR ? path.resolve(process.env.IC_MEDIA_DIR) : path.join(DATA_DIR, 'projects');
export const PROJECTS_DIR = MEDIA_DIR;
export const DB_PATH = process.env.IC_DB_SQLITE_PATH
  ? path.resolve(process.env.IC_DB_SQLITE_PATH)
  : path.join(DATA_DIR, 'ic.db');
// 配置文件也允许挂载：Docker 里 IC_CONFIG=/data/config.json，避免写进镜像层。
export const CONFIG_PATH = process.env.IC_CONFIG ? path.resolve(process.env.IC_CONFIG) : path.join(ROOT, 'config.json');
export const WORKFLOWS_DIR = path.join(ROOT, 'workflows');
export const SKILLS_DIR = path.join(ROOT, 'skills');

// —— 硬件模式：一键切换「英伟达原版工作流」与「AMD + GGUF 适配工作流」 ——
// 常量与判定函数定义在 lib/shared（纯数据，设置页也直接引用同一份），这里只做转出与配置解析。
export { HW_MODES, HW_PRESETS, HW_DEFAULT_FREE, hardwareMode, presetModeOf, comfyBaseUrl, maskComfyBaseUrl } from '../shared/index.js';

const DEFAULTS = {
  debug: false,
  server: { port: 4600, host: '127.0.0.1' },
  // 数据库：sqlite = 免安装快速启动；postgres = 正式部署。
  // 可用 IC_DB / DATABASE_URL / IC_DB_SQLITE_PATH 覆盖，见 dbSettings()。
  db: {
    provider: 'sqlite',
    sqlite: { path: '' },
    postgres: { url: '', host: '127.0.0.1', port: 5432, user: 'postgres', password: '', database: 'infinite_creation', ssl: false },
  },
  comfyui: { provider: 'native', baseUrl: 'http://127.0.0.1:8188', apiKey: '', tier: 'standard' },
  llm: { baseUrl: 'https://api.deepseek.com', apiKey: '', model: 'DeepSeek-V4.1-Flash', tools: true, vision: false, rewriteLanguage: 'same', rewriteMaxTokens: 4000 },
  hardware: { mode: 'nvidia' },
  // 并发数按 ComfyUI 单队列串行执行的实际吞吐定：视频单条 15-30 分钟，超时须覆盖排队时间。
  // freeAfterEvery = 「生成维护」每 N 个 ComfyUI 生成任务释放一次显存（0 = 关闭）。
  // 默认值由 hardware.mode 推导（HW_DEFAULT_FREE），loadConfig 里统一解析；旧键 videoFreeAfterEvery 在 loadConfig 时迁移。
  generation: {
    // 资产出图方式（系统设置「ComfyUI 服务」页）：'muse' = 资产由 Muse 在 IC 外出图、我们的 Agent 绑定，IC 不生图（项目没单独设 asset_mode 时按缺件单模式走）；
    // 'ic' = IC 自带文生图 / 图生图流程（上游原行为）。缺省 muse。
    assetImageSource: 'muse',
    // 资产绑定方式：'ag' = 我方 Agent 用 PATCH /shots/:sid 绑定，IC 写分镜时不按名字自动写绑定（缺省）；'ic' = IC 按名字自动绑定（上游原行为）。
    assetBindingSource: 'ag',
    // 出片口缺绑检查：缺项总是上报；bindingCheckBlock=true 时对 A（缺场景）、B（真漏绑）两级拦截该镜。缺省 false（只报不拦）。
    bindingCheckBlock: false,
    // 人物参考图送 H3 的方式：'sheet' = 整张三视图 / 设定板原图送进去（缺省，2026-11-25 Andy「人物三视图要上」）；'crop' = 先裁成单人正面特写（旧行为）。
    // 只管人物与服装图；道具图照旧按 videoRefCrop 裁。videoRefCrop=false 时一律不裁。
    characterRefSheet: 'sheet',
    imageConcurrency: 2,
    videoConcurrency: 1,
    runninghubConcurrency: 1,
    // 同一进程同时运行的章节 Agent 数；超出的任务显示「等待 Agent 槽位」。
    // 每个章节 Agent 会长期占用一个槽位（包含渲染等待），按 LLM 限流和机器资源调。
    agentConcurrency: 4,
    agentQueueTimeoutMinutes: 120,
    retryTimes: 3,
    videoTimeoutMinutes: 90,
    imageTimeoutMinutes: 30,
    freeAfterEvery: 0,
    videosPerShot: 1,
    // —— 渲染队列（仅 RunningHub 云端模式生效；本地 ComfyUI 仍走整批串行，避免显存互相踩） ——
    // 所有值都可随时改，调度器每 tick 重新读配置，不需要重启。
    queue: {
      // 默认关闭：单机 / 单人自用时按提交顺序渲染，不做用户间轮转，也不设排队超时（任务不会因为
      // 等不到槽位被放弃）。多人共用同一个 RunningHub 账号时再打开，启用下面的公平调度策略。
      enabled: false,
      capacity: 0,                 // 全局槽位；0 = 跟随 runninghubConcurrency
      perUserConcurrency: 0,       // 单用户硬上限；0 = 不额外限制，按「容量 / 在线人数」动态分配
      perUserMaxWaiting: 50,       // 单用户最多排队数，超出直接拒绝，防止队列无限膨胀
      queueTimeoutMinutes: 120,    // 单条任务等待槽位上限
      agingMinutes: 15,            // 等待超过该时长自动提权，防止被插队饿死
      tickMs: 500,                 // 调度间隔
      leaseMinutes: 30,            // 执行租约：超时视为执行器失联，重新排队
      retryTimes: 2,               // 渲染失败自动重试次数（仅可重试错误）
      pauseOnQuotaErrorMinutes: 10, // 命中余额/并发超限类错误时暂停派发多久
      pools: {
        // min = 保底槽位（有积压时优先满足），max = 0 表示不单独限制（可借用全部空槽）
        image: { min: 1, max: 0 },
        video: { min: 1, max: 0 },
        tts: { min: 0, max: 0 },
        music: { min: 0, max: 0 },
      },
    },
  },
  // Agent 运行时：openclaude=内置（默认）；其余 id 表示本机外部 CLI；custom=自定义命令。
  // extraPath 用于 GUI 启动时 PATH 不完整、找不到 CLI 的兜底。
  // ic28：「LLM 模型」并入这里，统称「Agent 大脑」—— 剧本/分镜提示词/改写等全部文本调用都按 runtime 走
  // （lib/agent/brain.js）。llm 段保留为「OpenAI 兼容接口」子配置：内置 openclaude 的模型，及外部 Agent 的后备。
  //   textModel   = 外部 CLI 做文本调用时的模型（空 = 跟随 CLI 自己的默认模型）；
  //   llmFallback = 外部 CLI 不可用时是否回落 OpenAI 兼容接口。旧配置没有这个键时按 llm 是否「看起来能用」推导，见 resolveHardware。
  agent: {
    runtime: 'openclaude',
    extraPath: '',
    custom: { name: '自定义 CLI', bin: '', args: '', promptViaStdin: true },
    textModel: '',
    llmFallback: false,
  },
  // 联网搜索：Agent 遇到不确定的事实/品牌/型号，或需要找参考图片时可调用 web_search 查证/搜图。
  // 默认开启；关闭后 web_search / download_reference_image 均返回 disabled。
  search: { enabled: true },
  // 新建项目默认配置：创建项目表单的初值，在「设置 → 通用配置」里修改。
  projectDefaults: {
    resolution: '480P',    // 与 projects.video_resolution 同一套枚举（含 custom）
    aspectRatio: '16:9',   // projects.video_aspect_ratio
    width: 0,              // resolution=custom 时的画布宽（0 = 未设置）
    height: 0,             // resolution=custom 时的画布高
    enableBgm: true,       // 自动生成背景音乐
    enableSubtitles: true, // 自动添加字幕
    autoScript: true,      // 自动生成剧本
  },
  // 自动字幕：三种模式在设置页切换。
  //   script  = 经典模式，直接用分镜台词/旁白，零依赖（默认，适合没装 Python 的用户）
  //   whisper = 本地语音识别，按成片实际音轨识别，需要 Python 3.9+（没装会自动下便携运行时）
  //   api     = 调用外部部署的 audio2srt 服务（https://github.com/SwotAtmk/audio2srt_service）
  subtitle: {
    mode: 'script',
    model: 'large-v3-turbo',  // large-v3-turbo（极速版）| large-v3（专业版）
    language: 'auto',         // auto | zh | en | ja | ko
    autoSetup: true,          // 首次使用时自动安装环境 + 下载模型
    pythonPath: '',           // 可选：指定解释器；空 = 自动探测（需 Python >= 3.9）
    apiBaseUrl: 'http://127.0.0.1:8000', // api 模式：audio2srt_service 地址
  },
  // 流水线技能编排：11 个固定节点，各节点一组有序技能列表 + fallback（是否允许自动匹配其它技能）。
  // 默认值由 SKILL_PIPELINE_NODES 推导，即当前系统提示词里的硬编码映射。
  skillPipeline: defaultSkillPipeline(),
  // workflows 默认 = HW_PRESETS.nvidia；loadConfig 按 hardware.mode 推导，勿直接改这里
  workflows: HW_PRESETS.nvidia,
  // —— 界面功能开关（只控制是否显示，不改变权限/接口）——
  // 管理后台可逐项隐藏 Studio 的 Tab 与入口；隐藏后接口仍受角色/权限校验。
  features: {
    tabs: {
      workflow: true,
      chapters: true,
      assets: true,
      shots: true,
      music: true,
      exports: true,
      logs: true,
    },
    taskDrawer: true,      // 项目页「任务」按钮
    createProject: true,   // 「新建项目」入口
    settings: true,        // 「设置」入口（本来就只有管理员可见）
    // 素材分类可见性（同时作用于素材库筛选、新建资产、分镜素材选择）
    assetCategories: {
      character: true,
      scene: true,
      prop: true,
      costume: true,
      age: true,
      voice: true,
      music: true,
      sfx: true,
      other: true,
    },
    // 主要操作按钮显隐（只控制界面；权限校验不变）
    buttons: {
      generate: true,
      export: true,
      upload: true,
      delete: true,
      projectSettings: true,
      github: true,
    },
  },
};

function deepMerge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      out[k] = deepMerge(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  try { fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true }); } catch { /* 只读挂载时忽略 */ }
}

// 把 hardware.mode 解析成实际生效配置：
//   1) workflows 以对应模式预设为底，用户手写的自定义映射（不等于任何预设）覆盖其上；
//   2) freeAfterEvery 未显式配置时按模式取默认（AMD=3 定期释放显存，NVIDIA=0 关闭）。
// 一组 workflows 恰好等于某个硬件预设时返回该模式，否则 null（用于模式推断）；
// 判定实现见 lib/shared/index.js 的 presetModeOf/matchesPreset（允许缺后加的 music 键）。
function resolveHardware(merged, raw) {
  // 显式 hardware.mode 优先；未显式配置时按 raw.workflows 匹配的预设推断模式 ——
  // 否则「整套 AMD 预设工作流」会被默认 nvidia 覆盖丢弃（实测踩坑），
  // 且 hardwareMode() 恒为 nvidia，令 AMD 专属保护（preflight 的 CK 缺陷与显存余量判定）失效。
  // 注意：这里不再有任何「LLM 与 ComfyUI 能否同批/同时常驻」的判定——服务由用户手动启停，
  // 应用不根据服务状态决定行为（曾经基于 job-runner.bothLocal 的互斥拦截已删除）。
  const explicit = HW_MODES.includes(raw?.hardware?.mode) ? raw.hardware.mode : null;
  const mode = explicit || presetModeOf(raw?.workflows) || (HW_MODES.includes(merged?.hardware?.mode) ? merged.hardware.mode : 'nvidia');
  merged.hardware = { ...merged.hardware, mode };

  const userWf = isPresetWorkflows(raw?.workflows) ? null : raw?.workflows;
  merged.workflows = { ...HW_PRESETS[mode], ...(userWf || {}) };

  // 配置段被写成非对象（手改成 null / "x" / 5 / 数组）时，deepMerge 会原样保留该值，
  // 上游一取属性就抛：
  //   · generation：下面两行直接写 freeAfterEvery → TypeError，而 loadConfig 每个请求都跑
  //     → 全部路由 500、PUT /api/config 也 500；
  //   · comfyui / llm：`PUT /api/config` 回写后前端 `cfg.comfyui.provider` 抛 → 设置页整页白屏，
  //     服务端 `cfg.llm.baseUrl` 之类的读取同样会抛（只有部分调用点用了 ?.)；
  //   · server：`server.host` 被读来做启动/展示。
  // 脏配置只该退回默认值，不该让应用不可用 —— 这里对所有配置段做同一次兜底。
  for (const key of ['server', 'comfyui', 'llm', 'hardware', 'generation', 'agent', 'search', 'projectDefaults', 'subtitle', 'skillPipeline']) {
    const v = merged[key];
    if (!v || typeof v !== 'object' || Array.isArray(v)) merged[key] = { ...DEFAULTS[key] };
  }
  // agent.custom 同样兜底：手改成 null/string 时设置页与 runner 都只读属性，不能让它抛。
  if (!merged.agent.custom || typeof merged.agent.custom !== 'object' || Array.isArray(merged.agent.custom)) {
    merged.agent.custom = { ...DEFAULTS.agent.custom };
  }
  // ic28 迁移（旧 config.json 没有 llmFallback）：合并前外部 Agent 用户的文本调用其实都打在 llm 上，
  // 若那套接口「看起来能用」（配了 Base URL，且有 key 或是本机无鉴权端点）就保留它作后备，否则不回落
  // （没 key 的云端端点只会 401，回落只会把真实错误换成一条更难懂的）。只在内存里推导，下次保存时落盘。
  if (typeof raw?.agent?.llmFallback !== 'boolean') {
    merged.agent.llmFallback = llmLooksUsable(merged.llm);
  }
  merged.agent.textModel = String(merged.agent.textModel == null ? '' : merged.agent.textModel).trim();
  // skillPipeline.nodes 兜底：被删光/改坏时回退默认节点，避免 buildSystemPrompt 抛错。
  if (!merged.skillPipeline.nodes || typeof merged.skillPipeline.nodes !== 'object' || Array.isArray(merged.skillPipeline.nodes)) {
    merged.skillPipeline.nodes = defaultSkillPipeline().nodes;
  }
  // 旧默认迁移（总导 12-06）：环节技能还是改版前的默认原样 → 换成新默认（IC 实际读的规则书），读时迁移、下次保存落盘。
  {
    const defs = defaultSkillPipeline().nodes;
    for (const [id, old] of Object.entries(LEGACY_PIPELINE_DEFAULTS)) {
      const n = merged.skillPipeline.nodes[id];
      if (n && defs[id] && Array.isArray(n.skills) && old.some((o) => o.join('|') === n.skills.join('|'))) n.skills = [...defs[id].skills];
    }
    // 已撤掉的环节（总导 12-06：第 9 环节「生成分镜脚本」并进「生成剧本/分镜」）：旧配置里的这一节读时丢掉，不报错
    for (const id of Object.keys(merged.skillPipeline.nodes)) if (!defs[id]) delete merged.skillPipeline.nodes[id];
  }
  // 多显卡：旧配置只有 comfyui.baseUrl → 迁移成单端点列表（读时迁移，不写盘；下次保存时落盘）。
  // baseUrl 始终同步为第一个启用端点，老调用点/老界面看到的地址与调度器第一个端点一致。
  // endpoints 存在时它是唯一事实来源（baseUrl 由它派生）；两个设置界面都直接编辑 endpoints。
  {
    const eps = normalizeComfyEndpoints(merged.comfyui);
    merged.comfyui.endpoints = eps;
    const firstOn = eps.find((e) => e.enabled && e.baseUrl);
    if (firstOn) merged.comfyui.baseUrl = firstOn.baseUrl;
  }
  if (raw?.generation?.freeAfterEvery == null) {
    // 兼容旧键 videoFreeAfterEvery（合并早期的配置）：写过就沿用其值，否则用模式默认值
    const legacy = raw?.generation?.videoFreeAfterEvery;
    merged.generation.freeAfterEvery = legacy != null ? Number(legacy) || 0 : HW_DEFAULT_FREE[mode];
  }
  delete merged.generation.videoFreeAfterEvery;
  return merged;
}

// OpenAI 兼容接口是否「看起来能用」：有 Base URL，且有 key 或指向本机（本机 llama.cpp/Ollama 常无鉴权）。
export function llmLooksUsable(llm) {
  const base = String((llm && llm.baseUrl) || '').trim();
  if (!base) return false;
  if (String((llm && llm.apiKey) || '').trim()) return true;
  return /^(?:https?:\/\/)?(?:127\.\d+\.\d+\.\d+|localhost|\[::1\]|0\.0\.0\.0)(?::|\/|$)/i.test(base);
}

// 由「原始配置」（读来的 config.json，或前端 PUT 的配置）解析出实际生效配置。
// 纯函数：不读写磁盘，便于单测。
export function resolveHardwareConfig(raw) {
  return resolveHardware(deepMerge(structuredClone(DEFAULTS), raw || {}), raw || {});
}

export function loadConfig() {
  ensureDirs();
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch {}
  const merged = resolveHardwareConfig(raw);
  setDebug(!!merged.debug);
  return merged;
}

export function saveConfig(cfg) {
  ensureDirs();
  const merged = resolveHardwareConfig(cfg);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2));
  setDebug(!!merged.debug);
  return merged;
}

// 数据库连接解析：环境变量优先于 config.json。DATABASE_URL 存在时自动选 postgres，
// 显式 IC_DB=sqlite 仍可强制回 SQLite（便于本地调试）。
export function dbSettings() {
  let raw = {};
  try { raw = loadConfig().db || {}; } catch { /* 配置读不到时用默认值 */ }
  const env = process.env;
  const requested = String(
    env.IC_DB
      ? env.IC_DB
      : (env.DATABASE_URL ? 'postgres' : (raw.provider || 'sqlite')),
  ).toLowerCase();
  const provider = requested === 'postgres' || requested === 'postgresql' || requested === 'pg' ? 'postgres' : 'sqlite';
  const sqlitePath = env.IC_DB_SQLITE_PATH
    ? path.resolve(env.IC_DB_SQLITE_PATH)
    : (raw.sqlite && raw.sqlite.path)
      ? path.resolve(ROOT, raw.sqlite.path)
      : DB_PATH;
  const p = raw.postgres || {};
  return {
    provider,
    sqlitePath,
    postgres: {
      url: env.DATABASE_URL || p.url || '',
      host: env.PGHOST || p.host || '127.0.0.1',
      port: Number(env.PGPORT || p.port || 5432),
      user: env.PGUSER || p.user || 'postgres',
      password: env.PGPASSWORD != null ? env.PGPASSWORD : (p.password || ''),
      database: env.PGDATABASE || p.database || 'infinite_creation',
      ssl: env.PGSSLMODE === 'require' ? { rejectUnauthorized: false } : (p.ssl || false),
    },
  };
}

export function projectDir(projectId) {
  return path.join(PROJECTS_DIR, projectId);
}

export function ensureProjectDirs(projectId) {
  const base = projectDir(projectId);
  const dirs = [
    path.join(base, 'novel'),
    ...['characters', 'scenes', 'props', 'costumes', 'voice', 'music', 'sfx', 'other'].map((c) => path.join(base, 'assets', c)),
    path.join(base, 'storyboard'),
    path.join(base, 'shots'),
    path.join(base, 'exports'),
    path.join(base, 'backups'),
    path.join(base, 'logs'),
    path.join(base, 'context'),
    path.join(base, 'references'),
  ];
  for (const d of dirs) fs.mkdirSync(d, { recursive: true });
  return base;
}
