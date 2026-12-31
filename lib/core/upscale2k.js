// 成片「升级 2K」（ic31，2026-11-22 Andy 需求）。
//
// 做法照搬本项目 2026-11-19 EP 批量 2K 的火山 AI MediaKit 调用（草稿\火山2K_修仙_20261119、火山EP15对比_20261119 的任务记录）：
//   1. POST /api/v1/tools-sync/request-media-upload-url  → file_id(mediakit://…) + upload_url
//   2. PUT 原片二进制到 upload_url（Content-Type: video/mp4，不能用 multipart）
//   3. POST /api/v1/tools/enhance-video  { video_url: file_id, tool_version:'standard', scene:'common',
//        resolution:'2k', enhance_style:'balanced', client_token }   （fps 不传 = 保持原帧率）
//   4. 轮询 GET /api/v1/tasks/{task_id}，直到 status = completed / failed
//   5. 下载 result.video_url（24h 临时链接），用原片音轨无损合流（-map 0:v -map 1:a -c copy），
//      因为火山结果的音轨不能假定与原声一致（docs/480p预览与成片规则.md §5）。
//
// 密钥：只存在 DATA_DIR/upscale2k.json（不进 config.json、不进代码、不进日志、不进任何接口返回）。
// 新旧片关系：exports/.ic-versions.json（files[新片].upscaled_from = 原片；selected[原片] = 当前选用的那一条）。
// 2K 判定：ffprobe 读首条视频流的宽高，短边 ≥ 1440 记 2K（≥ 2160 记 4K），不看文件名。
//
// 任务状态挂在 globalThis（Next 会给 server.js 与各 route 各打包一份模块，模块级变量不共享，同 lib/ws.js）。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DATA_DIR, ROOT, projectDir, loadConfig } from './config.js';
import { logger } from './logger.js';
import { probeVideoInfo, runFfmpeg } from './ffmpeg.js';
import { runExclusiveVideo, isHoldingVideoSlot } from './render-gate.js';
import { enabledComfyEndpoints } from '../shared/index.js';

export const UPSCALE_SETTINGS_PATH = process.env.IC_UPSCALE_SETTINGS
  ? path.resolve(process.env.IC_UPSCALE_SETTINGS)
  : path.join(DATA_DIR, 'upscale2k.json');
export const UPSCALE_TASKS_PATH = path.join(DATA_DIR, 'upscale2k-tasks.json');
export const VERSIONS_FILE = '.ic-versions.json';
// 只给开发/测试用的接口地址覆盖（指到本机 mock），界面上不可改；线上不设这个环境变量 = 火山官方地址。
const MEDIAKIT_BASE = (process.env.IC_VOLC_MEDIAKIT_BASE || 'https://mediakit.cn-beijing.volces.com').replace(/\/+$/, '');
const POLL_MS = Math.max(200, Number(process.env.IC_UPSCALE_POLL_MS) || 15_000);
const TASK_TIMEOUT_MS = 6 * 3600 * 1000;
const VIDEO_RE = /\.(mp4|webm|mov|mkv|m4v|avi)$/i;

export const UPSCALE_PROVIDERS = [
  { id: 'volc', label: '火山', available: true, desc: '火山引擎 AI MediaKit 画质增强（标准版），按分钟计费' },
  { id: 'local', label: '本地', available: true, desc: '用本机显卡 AI 超分（Real-ESRGAN，免费）' },
];
export const ENHANCE_STYLES = [
  { id: 'balanced', label: '均衡（EP1–30 2K 所用）' },
  { id: 'clear', label: '清晰' },
];
export const UPSCALE_RESOLUTIONS = [
  { id: '1080p', label: '1080p (1920×1080)' },
  { id: '2k', label: '2K (2560×1440)' },
];
export const LOCAL_UPSCALE_MODELS = [
  { id: 'realesr-general-x4v3', file: 'realesr-general-x4v3.pth', wdnFile: 'realesr-general-wdn-x4v3.pth', label: 'Real-ESRGAN General x4v3（视频推荐，极速锐利）' },
  { id: 'RealESRGAN_x2plus', file: 'RealESRGAN_x2plus.pth', wdnFile: '', label: 'Real-ESRGAN x2plus（高保真 2×）' },
];
const DENOISE_BY_STYLE = { balanced: 0.35, clear: 0.15 };

function parseUpscaleResolution(res) {
  const norm = String(res == null ? '' : res).trim().toLowerCase();
  if (!UPSCALE_RESOLUTIONS.some((r) => r.id === norm)) {
    throw httpError(400, '不支持的目标分辨率：' + res + '（可选：' + UPSCALE_RESOLUTIONS.map((r) => r.id).join(' / ') + '）');
  }
  return norm;
}

export function targetDimensionsFor(srcWidth, srcHeight, resolution = '1080p') {
  const res = String(resolution || '2k').trim().toLowerCase();
  const portrait = Number(srcHeight) > Number(srcWidth) && Number(srcWidth) > 0;
  if (res === '1080p') return portrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
  return portrait ? { width: 1440, height: 2560 } : { width: 2560, height: 1440 };
}

export function localUpscalePaths(cfg = loadConfig(), modelId = 'realesr-general-x4v3') {
  const lc = (cfg && cfg.localUpscale) || {};
  const mDef = LOCAL_UPSCALE_MODELS.find((x) => x.id === modelId) || LOCAL_UPSCALE_MODELS[0];
  const modelsDir = lc.modelsDir || 'C:/tmp_infinite_creation/tools/upscale/models';
  const python = process.env.IC_LOCAL_UPSCALE_PYTHON || lc.python || 'C:/tmp_infinite_creation/ComfyUI/.venv/Scripts/python.exe';
  const script = process.env.IC_LOCAL_UPSCALE_SCRIPT || lc.script || path.join(ROOT, 'tools', 'local_upscale.py');
  const model = process.env.IC_LOCAL_UPSCALE_MODEL || lc.model || path.join(modelsDir, mDef.file);
  const wdn = mDef.wdnFile
    ? (process.env.IC_LOCAL_UPSCALE_WDN || lc.wdn || path.join(modelsDir, mDef.wdnFile))
    : '';
  return { python, script, model, wdn, modelsDir, modelId: mDef.id };
}

export function localUpscaleStatus(cfg = loadConfig(), modelId = 'realesr-general-x4v3') {
  const p = localUpscalePaths(cfg, modelId);
  const missing = [];
  if (!p.python || !fs.existsSync(p.python)) missing.push('Python(' + p.python + ')');
  if (!p.script || !fs.existsSync(p.script)) missing.push('脚本(' + p.script + ')');
  if (!p.model || !fs.existsSync(p.model)) missing.push('模型(' + p.model + ')');
  return { available: missing.length === 0, missing, paths: p };
}

export function localUpscaleAvailable(cfg = loadConfig(), modelId = 'realesr-general-x4v3') {
  return localUpscaleStatus(cfg, modelId).available;
}

export function upscaleProviders(cfg = loadConfig(), modelId = 'realesr-general-x4v3') {
  const st = localUpscaleStatus(cfg, modelId);
  return [
    { id: 'volc', label: '火山', available: true, desc: '火山引擎 AI MediaKit 画质增强（标准版），按分钟计费' },
    {
      id: 'local',
      label: '本地',
      available: st.available,
      desc: st.available
        ? '用本机显卡 AI 超分（Real-ESRGAN，免费）'
        : '用本机显卡超分（不可用，缺少：' + st.missing.join('、') + '）',
    },
  ];
}

const DEFAULT_SETTINGS = {
  provider: 'volc',
  volc: { apiKey: '', keyUpdatedAt: '', toolVersion: 'standard', scene: 'common', resolution: '2k', enhanceStyle: 'balanced', concurrency: 2 },
  local: { resolution: '1080p', enhanceStyle: 'balanced', model: 'realesr-general-x4v3', tile: 640, batch: 2 },
};

// ———————————————————— 设置 ————————————————————
export function readUpscaleSettings() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(UPSCALE_SETTINGS_PATH, 'utf8')) || {}; } catch { /* 没有就用默认 */ }
  return {
    provider: raw.provider === 'local' ? 'local' : 'volc',
    volc: { ...DEFAULT_SETTINGS.volc, ...(raw.volc && typeof raw.volc === 'object' ? raw.volc : {}) },
    local: { ...DEFAULT_SETTINGS.local, ...(raw.local && typeof raw.local === 'object' ? raw.local : {}) },
  };
}

// 前端可见的设置：永远不带 apiKey，只给「是否已配置」。
export function publicUpscaleSettings(s = readUpscaleSettings()) {
  const { apiKey, ...rest } = s.volc;
  const lst = localUpscaleStatus(undefined, s.local.model);
  return {
    provider: s.provider,
    providers: upscaleProviders(undefined, s.local.model),
    enhanceStyles: ENHANCE_STYLES,
    resolutions: UPSCALE_RESOLUTIONS,
    localModels: LOCAL_UPSCALE_MODELS,
    volc: { ...rest, configured: !!apiKey },
    local: { ...s.local, available: lst.available, ...(lst.missing.length ? { missing: lst.missing } : {}) },
    endpoint: s.provider === 'local'
      ? '本机显卡 Real-ESRGAN（' + s.local.model + '）'
      : (MEDIAKIT_BASE.startsWith('https://mediakit.') ? '火山 AI MediaKit（cn-beijing）' : '开发 mock：' + MEDIAKIT_BASE),
  };
}

// body: { provider?, volc?: { apiKey?, clearKey?, enhanceStyle?, resolution?, concurrency? }, local?: { resolution?, enhanceStyle?, model?, tile?, batch? } }
export function saveUpscaleSettings(body) {
  const cur = readUpscaleSettings();
  const next = { provider: cur.provider, volc: { ...cur.volc }, local: { ...cur.local } };
  const l = (body && body.local) || {};
  if (l.resolution !== undefined) {
    next.local.resolution = parseUpscaleResolution(l.resolution);
  }
  if (l.enhanceStyle !== undefined) {
    if (!ENHANCE_STYLES.some((e) => e.id === l.enhanceStyle)) throw httpError(400, '未知的增强风格：' + l.enhanceStyle);
    next.local.enhanceStyle = l.enhanceStyle;
  }
  if (l.model !== undefined) {
    if (!LOCAL_UPSCALE_MODELS.some((m) => m.id === l.model)) throw httpError(400, '未知的本地超分模型：' + l.model);
    next.local.model = l.model;
  }
  if (l.tile !== undefined) {
    const n = Number(l.tile);
    if (!Number.isInteger(n) || (n !== 0 && (n < 64 || n > 2048))) throw httpError(400, 'tile 只能是 0（整帧）或 64–2048');
    next.local.tile = n;
  }
  if (l.batch !== undefined) {
    const n = Number(l.batch);
    if (!Number.isInteger(n) || n < 1 || n > 16) throw httpError(400, 'batch 只能是 1–16');
    next.local.batch = n;
  }
  if (body && body.provider !== undefined) {
    if (body.provider === 'local') {
      const lst = localUpscaleStatus(undefined, next.local.model);
      if (!lst.available) throw httpError(400, '本地超分暂未就绪（缺少：' + lst.missing.join('、') + '）');
      next.provider = 'local';
    } else if (body.provider === 'volc') {
      next.provider = 'volc';
    } else {
      throw httpError(400, '未知的升级方式：' + body.provider);
    }
  }
  const v = (body && body.volc) || {};
  if (v.clearKey === true) { next.volc.apiKey = ''; next.volc.keyUpdatedAt = new Date().toISOString(); }
  if (v.apiKey !== undefined && v.apiKey !== null && String(v.apiKey).trim() !== '') {
    const k = String(v.apiKey).trim();
    if (k.length < 8 || k.length > 512 || /\s/.test(k)) throw httpError(400, 'API Key 格式不对（不能含空格，长度 8–512）');
    next.volc.apiKey = k;
    next.volc.keyUpdatedAt = new Date().toISOString();
  }
  if (v.enhanceStyle !== undefined) {
    if (!ENHANCE_STYLES.some((e) => e.id === v.enhanceStyle)) throw httpError(400, '未知的增强风格：' + v.enhanceStyle);
    next.volc.enhanceStyle = v.enhanceStyle;
  }
  if (v.resolution !== undefined) {
    next.volc.resolution = parseUpscaleResolution(v.resolution);
  }
  if (v.concurrency !== undefined) {
    const n = Number(v.concurrency);
    if (!Number.isInteger(n) || n < 1 || n > 8) throw httpError(400, '并发数只能是 1–8');
    next.volc.concurrency = n;
  }
  fs.mkdirSync(path.dirname(UPSCALE_SETTINGS_PATH), { recursive: true });
  const tmp = UPSCALE_SETTINGS_PATH + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, UPSCALE_SETTINGS_PATH);
  logger.info('升级2K 设置已保存', { provider: next.provider, keyConfigured: !!next.volc.apiKey, enhanceStyle: next.volc.enhanceStyle, resolution: next.volc.resolution, local: next.local });
  return publicUpscaleSettings(next);
}

export function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// 错误信息里可能带签名 URL、Bearer 头或 key 本身：一律打码后再进日志 / 任务状态 / 接口。
export function redactSecrets(text) {
  let s = String(text == null ? '' : text);
  const key = readUpscaleSettings().volc.apiKey;
  if (key && key.length >= 4) s = s.split(key).join('***');
  s = s.replace(/(Bearer\s+)[^\s"']+/gi, '$1***');
  s = s.replace(/(https?:\/\/[^\s"'?]+)\?[^\s"']*/gi, '$1?***');
  return s.slice(0, 600);
}

// ———————————————————— 分辨率 ————————————————————
const probeCache = () => (globalThis.__icUpscaleProbe ||= new Map());

export function resolutionTier(width, height) {
  const short = Math.min(Number(width) || 0, Number(height) || 0);
  if (short >= 2160) return '4K';
  if (short >= 1440) return '2K';
  return '';
}

/** 按目标超分档位判定宽高是否已达标：targetRes='1080p' 要求短边 ≥ 1080，'2k' 要求短边 ≥ 1440（不改变 resolutionTier 对 2K 的既有口径）。 */
export function meetsUpscaleTarget(width, height, targetRes = '2k') {
  const short = Math.min(Number(width) || 0, Number(height) || 0);
  const target = String(targetRes || '2k').trim().toLowerCase();
  if (target === '1080p') return short >= 1080;
  return short >= 1440;
}

// 读实际宽高（ffprobe），按 路径+大小+mtime 缓存；失败返回 0×0。
export async function probeResolution(abs) {
  let st;
  try { st = fs.statSync(abs); } catch { return { width: 0, height: 0, duration: 0 }; }
  const k = abs + '|' + st.size + '|' + st.mtimeMs;
  const c = probeCache();
  if (c.has(k)) return c.get(k);
  let r = { width: 0, height: 0, duration: 0 };
  try {
    // 复用上游 ffmpeg.js 的 probeVideoInfo（成片轻量剪辑同一个探测函数）
    const info = await probeVideoInfo(abs, 30_000);
    r = { width: info.width || 0, height: info.height || 0, duration: info.duration || 0 };
  } catch (e) {
    logger.warn('升级2K：ffprobe 读分辨率失败', { file: path.basename(abs), error: String(e.message).slice(0, 200) });
  }
  c.set(k, r);
  return r;
}

// ———————————————————— 新旧片关系（exports/.ic-versions.json） ————————————————————
function exportsDir(projectId) { return path.join(projectDir(projectId), 'exports'); }

export function readVersions(projectId) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(exportsDir(projectId), VERSIONS_FILE), 'utf8'));
    return { version: 1, files: j.files || {}, selected: j.selected || {} };
  } catch { return { version: 1, files: {}, selected: {} }; }
}

function writeVersions(projectId, v) {
  const dir = exportsDir(projectId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, VERSIONS_FILE);
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
  fs.renameSync(tmp, file);
}

export function rootOf(versions, name) {
  let cur = name;
  for (let i = 0; i < 10; i++) {
    const up = versions.files[cur] && versions.files[cur].upscaled_from;
    if (!up) return cur;
    cur = up;
  }
  return cur;
}

// 当前选用的那一条：显式选过且文件还在就用它，否则回退原片（原片也没了就取组里任意一条还在的）。
export function selectedOf(versions, root, existing) {
  const s = versions.selected[root];
  if (s && existing.has(s)) return s;
  if (existing.has(root)) return root;
  for (const [n, meta] of Object.entries(versions.files)) if (existing.has(n) && rootOf(versions, n) === root && meta) return n;
  return root;
}

export function setSelected(projectId, name) {
  const dir = exportsDir(projectId);
  const safe = path.basename(String(name || ''));
  if (!safe || safe !== name || !VIDEO_RE.test(safe)) throw httpError(400, '非法文件名');
  if (!fs.existsSync(path.join(dir, safe))) throw httpError(404, '成片不存在：' + safe);
  const v = readVersions(projectId);
  const root = rootOf(v, safe);
  v.selected[root] = safe;
  writeVersions(projectId, v);
  return { root, selected: safe };
}

// ———————————————————— 任务 ————————————————————
const ACTIVE = new Set(['queued', 'uploading', 'submitting', 'running', 'local_running', 'downloading', 'remuxing']);
export const STATUS_LABEL = {
  queued: '排队中', uploading: '上传原片', submitting: '提交火山', running: '火山处理中',
  local_running: '本地超分中',
  downloading: '下载结果', remuxing: '合回原音轨', done: '已完成', failed: '失败',
};

function state() {
  if (!globalThis.__icUpscale2k) {
    globalThis.__icUpscale2k = { tasks: [], running: 0, booted: false, timer: null };
  }
  return globalThis.__icUpscale2k;
}

function persist() {
  const st = state();
  try {
    fs.mkdirSync(path.dirname(UPSCALE_TASKS_PATH), { recursive: true });
    const tmp = UPSCALE_TASKS_PATH + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(st.tasks.slice(-500).map(({ _inflight, _step, ...rest }) => rest), null, 2));
    fs.renameSync(tmp, UPSCALE_TASKS_PATH);
  } catch (e) { logger.error('升级2K 任务表写入失败', { error: e.message }); }
}

// 进程重启后接着跑：已拿到火山 task_id 的继续轮询（不重复提交、不重复计费）；没拿到的重新排队（client_token 不变，火山侧幂等）。
function boot() {
  const st = state();
  if (st.booted) return;
  st.booted = true;
  try { st.tasks = JSON.parse(fs.readFileSync(UPSCALE_TASKS_PATH, 'utf8')) || []; } catch { st.tasks = []; }
  let n = 0;
  for (const t of st.tasks) {
    if (!ACTIVE.has(t.status)) continue;
    t.status = t.provider === 'local' ? 'queued' : (t.remote_task_id ? 'running' : 'queued');
    t.resumed = true;
    n++;
  }
  if (n) { logger.info('升级2K：接管上次未完成的任务', { count: n }); persist(); }
  pump();
}

function publicTask(t) {
  return {
    id: t.id, projectId: t.projectId, source: t.source, target: t.target, status: t.status,
    status_label: (t.provider === 'local' && t.status === 'running') ? '本地超分中' : (STATUS_LABEL[t.status] || t.status),
    provider: t.provider,
    resolution: (t.params && t.params.resolution) || (t.provider === 'local' ? '1080p' : '2k'),
    remote_task_id: t.remote_task_id || '',
    error: t.error || '', created_at: t.created_at, updated_at: t.updated_at, finished_at: t.finished_at || '',
    result: t.result || null, resumed: !!t.resumed,
    remote_status: t.remote_status || '', remote_progress: t.remote_progress == null ? null : t.remote_progress,
    remote_checked_at: t.remote_checked_at || '', remote_status_since: t.remote_status_since || '', remote_raw: t.remote_raw || '',
  };
}

// 2026-11-26（主会话 seq2025）：火山每次轮询回的状态原文落盘，只记录、不改判定。
// 任务表里存最近一次（状态、进度、时间、这个状态从几点开始、去掉结果链接的原文前 300 字）；状态变了另写一条日志。
export function remoteSnapshot(info) {
  const i = info && typeof info === 'object' ? info : {};
  const prog = i.progress != null ? i.progress : (i.result && i.result.progress != null ? i.result.progress : null);
  const slim = { ...i };
  delete slim.result; // 结果里有带签名的下载链接，不落盘
  return { status: String(i.status || ''), progress: prog, raw: redactSecrets(JSON.stringify(slim)).slice(0, 300) };
}

export function listUpscaleTasks(projectId) {
  boot();
  return state().tasks.filter((t) => !projectId || t.projectId === projectId).map(publicTask);
}

function update(t, patch) {
  Object.assign(t, patch, { updated_at: new Date().toISOString() });
  persist();
}

export function targetNameFor(dir, source, resolution = '2k') {
  const base = source.replace(/\.[^.]+$/, '');
  const suffix = String(resolution || '2k').trim().toLowerCase() === '1080p' ? '_1080p' : '_2k';
  let name = base + suffix + '.mp4';
  for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = base + suffix + '_' + i + '.mp4';
  return name;
}

// files: 成片文件名数组。返回 { tasks, skipped:[{name, reason}] }
export async function enqueueUpscale(projectId, files, { force = false, resolution, provider } = {}) {
  boot();
  const s = readUpscaleSettings();
  const prov = provider !== undefined && provider !== null && String(provider).trim() !== ''
    ? String(provider).trim().toLowerCase()
    : s.provider;
  if (prov !== 'volc' && prov !== 'local') throw httpError(400, '未知的升级方式：' + prov);
  let targetRes;
  if (prov === 'local') {
    const lst = localUpscaleStatus(undefined, s.local.model);
    if (!lst.available) throw httpError(400, '本地超分暂未就绪（缺少：' + lst.missing.join('、') + '）');
    targetRes = resolution !== undefined && resolution !== null && String(resolution).trim() !== ''
      ? parseUpscaleResolution(resolution)
      : parseUpscaleResolution(s.local.resolution || '1080p');
  } else {
    if (!s.volc.apiKey) throw httpError(400, '还没有配置火山 MediaKit API Key：请到「系统设置 → 升级2K」填写后再试');
    targetRes = resolution !== undefined && resolution !== null && String(resolution).trim() !== ''
      ? parseUpscaleResolution(resolution)
      : parseUpscaleResolution(s.volc.resolution || '2k');
  }
  const dir = exportsDir(projectId);
  const versions = readVersions(projectId);
  const st = state();
  const created = [];
  const skipped = [];
  for (const raw of Array.isArray(files) ? files : []) {
    const name = String(raw || '');
    if (!name || path.basename(name) !== name || !VIDEO_RE.test(name)) { skipped.push({ name, reason: '非法文件名' }); continue; }
    const abs = path.join(dir, name);
    if (!fs.existsSync(abs)) { skipped.push({ name, reason: '文件不存在' }); continue; }
    if (st.tasks.some((t) => t.projectId === projectId && t.source === name && ACTIVE.has(t.status))) { skipped.push({ name, reason: '已在升级中' }); continue; }
    // 火山任务上次因网络瞬断失败、火山侧已有 task_id 的：接着查原火山任务，不重新提交（不重复计费）。force 照旧新开。
    const prevFail = prov === 'volc' && !force && [...st.tasks].reverse().find((t) =>
      t.projectId === projectId && t.source === name && t.provider !== 'local' && t.status === 'failed' && t.remote_task_id
      && (!t.params || !t.params.resolution || String(t.params.resolution).toLowerCase() === targetRes)
      && (t.transient || isTransientError({ message: t.error }) || /超过 6 小时未完成/.test(t.error || '')));  // 2026-11-26：IC 等满 6 小时的超时（含本次上线前已标失败的）也接回原火山任务
    if (prevFail) {
      update(prevFail, { status: 'running', resumed: true, error: '', finished_at: '' });
      created.push(prevFail);
      continue;
    }
    const r = await probeResolution(abs);
    if (meetsUpscaleTarget(r.width, r.height, targetRes)) { skipped.push({ name, reason: '已经是 ' + r.width + '×' + r.height }); continue; }
    if (!force) {
      const has = Object.entries(versions.files).find(([n, m]) =>
        m && m.upscaled_from === name && fs.existsSync(path.join(dir, n))
        && (!m.width || !m.height || meetsUpscaleTarget(m.width, m.height, targetRes)));
      if (has) { skipped.push({ name, reason: '已有升级版 ' + has[0] }); continue; }
    }
    const now = new Date().toISOString();
    const params = prov === 'local'
      ? { resolution: targetRes, enhance_style: s.local.enhanceStyle, model: s.local.model, tile: s.local.tile, batch: s.local.batch }
      : { tool_version: s.volc.toolVersion, scene: s.volc.scene, resolution: targetRes, enhance_style: s.volc.enhanceStyle };
    const t = {
      id: 'up_' + crypto.randomBytes(6).toString('hex'),
      projectId, source: name, target: '', provider: prov, status: 'queued', error: '',
      client_token: 'ic2k-' + crypto.createHash('sha1').update(projectId + '|' + name + '|' + now).digest('hex').slice(0, 40),
      params,
      source_info: r, created_at: now, updated_at: now,
    };
    st.tasks.push(t);
    created.push(t);
  }
  persist();
  if (created.length) logger.info(prov === 'local' ? '本地超分：已排队' : '升级2K：已排队', { projectId, provider: prov, count: created.length, resolution: targetRes, files: created.map((t) => t.source) });
  pump();
  return { tasks: created.map(publicTask), skipped };
}

function pump() {
  const st = state();
  const volcLimit = readUpscaleSettings().volc.concurrency || 1;
  const localLimit = 1;
  let runningVolc = st.tasks.filter((x) => x._inflight && x.provider !== 'local').length;
  let runningLocal = st.tasks.filter((x) => x._inflight && x.provider === 'local').length;
  for (const t of st.tasks) {
    if (t._inflight) continue;
    const isLocal = t.provider === 'local';
    if (isLocal) {
      if (runningLocal >= localLimit) continue;
      if (t.status !== 'queued') continue;
      runningLocal++;
    } else {
      if (runningVolc >= volcLimit) continue;
      if (t.status !== 'queued' && !(t.status === 'running' && t.resumed && t.remote_task_id)) continue;
      runningVolc++;
    }
    t._inflight = true;
    st.running++;
    (isLocal ? runLocalTask(t) : runTask(t))
      .catch((e) => {
        const msg = redactSecrets(e && e.message ? e.message : e);
        update(t, { status: 'failed', error: msg, transient: !isLocal && (isTransientError(e) || !!(e && e.upscaleTimeout)), finished_at: new Date().toISOString() });
        logger.error(isLocal ? '本地超分失败' : '升级2K 失败', { task: t.id, source: t.source, step: t._step || '', error: msg });
      })
      .finally(() => { t._inflight = false; st.running = Math.max(0, st.running - 1); setImmediate(pump); });
  }
}

// —— HTTP 小工具（不带第三方依赖；所有日志只记路径，不记头） ——
function request(method, url, { headers = {}, body, bodyStream, bodyLength, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method, headers: { ...headers, ...(bodyLength != null ? { 'Content-Length': bodyLength } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(method + ' ' + u.host + u.pathname + ' 超时')));
    req.on('error', reject);
    if (bodyStream) bodyStream.pipe(req);
    else req.end(body);
  });
}

async function mediakit(method, apiPath, key, payload) {
  const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload));
  const r = await request(method, MEDIAKIT_BASE + apiPath, {
    headers: { Authorization: 'Bearer ' + key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body,
    bodyLength: body ? body.length : undefined,
  });
  let j = {};
  try { j = JSON.parse(r.text || '{}'); } catch { /* 非 JSON */ }
  if (r.status === 401 || r.status === 403) throw new Error('火山鉴权失败（HTTP ' + r.status + '）：请检查「升级2K」里的 API Key');
  if (r.status >= 400 || j.success === false) {
    const em = (j.error && (j.error.message || j.error.code)) || r.text.slice(0, 300) || ('HTTP ' + r.status);
    throw new Error('火山接口 ' + apiPath + ' 返回错误：' + (r.status >= 500 ? 'HTTP ' + r.status + ' ' : '') + em);
  }
  return j;
}

function download(url, dest, { maxRedirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
        res.resume();
        return resolve(download(new URL(res.headers.location, u).toString(), dest, { maxRedirects: maxRedirects - 1 }));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('下载结果失败：HTTP ' + res.statusCode)); }
      const out = fs.createWriteStream(dest);
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve()));
      out.on('error', reject);
      res.on('error', reject);
    });
    req.setTimeout(30 * 60 * 1000, () => req.destroy(new Error('下载结果超时')));
    req.on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 2026-11-25：网络瞬断（ECONNRESET 等）或火山 5xx 不算任务失败。EP1 那次就是轮询时一次 ECONNRESET，
// 火山侧任务还在跑，IC 却把整条标了失败；重排会新开火山任务、重复扣费。
const TRANSIENT_RE = /ECONNRESET|ETIMEDOUT|ECONNREFUSED|ECONNABORTED|EAI_AGAIN|EPIPE|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|socket hang up|超时|HTTP 5\d\d|返回错误：HTTP 5\d\d/i;
export function isTransientError(e) {
  const m = String((e && (e.code || '')) + ' ' + (e && e.message ? e.message : e || ''));
  return TRANSIENT_RE.test(m);
}
async function withRetry(fn, { tries = 8, baseMs = POLL_MS, label = '' } = {}) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= tries || !isTransientError(e)) throw e;
      logger.warn('升级2K 网络瞬断，稍后重试', { step: label, attempt: i, error: redactSecrets(e && e.message ? e.message : e) });
      await sleep(Math.min(baseMs * i, 5 * 60 * 1000));
    }
  }
}

async function runTask(t) {
  const key = readUpscaleSettings().volc.apiKey;
  if (!key) throw new Error('火山 API Key 未配置');
  const dir = exportsDir(t.projectId);
  const srcAbs = path.join(dir, t.source);
  if (!fs.existsSync(srcAbs)) throw new Error('原片不存在：' + t.source);

  if (!t.remote_task_id) {
    t._step = 'upload';
    update(t, { status: 'uploading', error: '' });
    const up = await mediakit('POST', '/api/v1/tools-sync/request-media-upload-url', key, {});
    const res = up.result || {};
    if (!res.file_id || !res.upload_url) throw new Error('火山没有返回上传地址');
    const size = fs.statSync(srcAbs).size;
    const extra = {};
    const uh = res.upload_headers;
    if (Array.isArray(uh)) for (const h of uh) { const k = h && (h.key || h.name); if (k) extra[k] = h.value; }
    else if (uh && typeof uh === 'object') Object.assign(extra, uh);
    const put = await request(res.method || 'PUT', res.upload_url, {
      headers: { 'Content-Type': 'video/mp4', ...extra }, bodyStream: fs.createReadStream(srcAbs), bodyLength: size, timeoutMs: 60 * 60 * 1000,
    });
    if (put.status < 200 || put.status >= 300) throw new Error('上传原片失败：HTTP ' + put.status);

    t._step = 'submit';
    update(t, { status: 'submitting' });
    const sub = await mediakit('POST', '/api/v1/tools/enhance-video', key, { video_url: res.file_id, ...t.params, client_token: t.client_token });
    if (!sub.task_id) throw new Error('火山没有返回 task_id');
    update(t, { status: 'running', remote_task_id: sub.task_id, submitted_at: new Date().toISOString() });
    logger.info('升级2K 已提交火山', { task: t.id, source: t.source, remote: sub.task_id });
  }

  t._step = 'poll';
  const started = Date.parse(t.submitted_at || t.created_at) || Date.now();
  let info;
  for (;;) {
    info = await withRetry(() => mediakit('GET', '/api/v1/tasks/' + encodeURIComponent(t.remote_task_id), key), { label: 'poll' });
    const snap = remoteSnapshot(info);
    const now = new Date().toISOString();
    if (snap.status !== (t.remote_status || '')) {
      logger.info('升级2K 火山状态', { task: t.id, source: t.source, remote: t.remote_task_id, from: t.remote_status || '', to: snap.status, progress: snap.progress, raw: snap.raw });
      t.remote_status_since = now;
    }
    update(t, { remote_status: snap.status, remote_progress: snap.progress, remote_checked_at: now, remote_raw: snap.raw });
    if (info.status === 'completed') break;
    if (info.status === 'failed') throw new Error('火山任务失败：' + ((info.error && (info.error.message || info.error.code)) || '未知原因'));
    if (Date.now() - started > TASK_TIMEOUT_MS) {
      // 2026-11-26（升2K 会话报、主会话 seq2029）：IC 这边等满 6 小时只是不再等，火山侧任务可能还在跑或已完成；
      // 标成可接回（transient），重排时接着查原火山任务，不新开、不重复扣费。
      const te = new Error('火山任务超过 6 小时未完成（IC 停止等待，火山任务可能仍在处理；重排会接回原任务）');
      te.upscaleTimeout = true;
      throw te;
    }
    await sleep(POLL_MS);
  }
  const videoUrl = info.result && info.result.video_url;
  if (!videoUrl || !/^https?:\/\//i.test(videoUrl)) throw new Error('火山结果里没有可下载的视频地址');

  t._step = 'download';
  update(t, { status: 'downloading' });
  const targetRes = (t.params && t.params.resolution) || '2k';
  const target = targetNameFor(dir, t.source, targetRes);
  const raw = path.join(dir, '.' + target + '.volc-raw');
  const tmpOut = path.join(dir, '.' + target + '.remux.mp4');
  try {
    await withRetry(() => download(videoUrl, raw), { tries: 4, label: 'download' });
    t._step = 'remux';
    update(t, { status: 'remuxing' });
    // 画面用火山结果，声音用原片（原片没有音轨时 1:a? 自动跳过）
    await runFfmpeg(['-v', 'error', '-y', '-i', raw, '-i', srcAbs, '-map', '0:v:0', '-map', '1:a?', '-c', 'copy', '-movflags', '+faststart', tmpOut], { timeoutMs: 30 * 60 * 1000 });
    const outInfo = await probeResolution(tmpOut);
    const srcInfo = await probeResolution(srcAbs);
    if (!meetsUpscaleTarget(outInfo.width, outInfo.height, targetRes)) {
      const label = String(targetRes).toLowerCase() === '1080p' ? '1080p' : '2K';
      throw new Error('火山结果不是 ' + label + '：' + outInfo.width + '×' + outInfo.height);
    }
    if (srcInfo.duration && outInfo.duration && Math.abs(srcInfo.duration - outInfo.duration) > 0.5) {
      throw new Error('结果时长 ' + outInfo.duration.toFixed(2) + 's 与原片 ' + srcInfo.duration.toFixed(2) + 's 不一致');
    }
    if (fs.existsSync(path.join(dir, target))) throw new Error('目标文件已存在，不覆盖：' + target);
    fs.renameSync(tmpOut, path.join(dir, target));
    const v = readVersions(t.projectId);
    v.files[target] = {
      upscaled_from: t.source, provider: 'volc', remote_task_id: t.remote_task_id, task_id: t.id,
      params: t.params, width: outInfo.width, height: outInfo.height, created_at: new Date().toISOString(),
    };
    // 升级完成后默认选用 2K 版；想交付原片在成片卡片上点「设为选用」即可切回
    v.selected[rootOf(v, t.source)] = target;
    writeVersions(t.projectId, v);
    update(t, { status: 'done', target, finished_at: new Date().toISOString(), result: { width: outInfo.width, height: outInfo.height, duration: outInfo.duration } });
    logger.info('升级2K 完成', { task: t.id, source: t.source, target, size: outInfo.width + 'x' + outInfo.height });
  } finally {
    for (const f of [raw, tmpOut]) { try { fs.rmSync(f, { force: true }); } catch { /* 留着不影响 */ } }
  }
}

// ———————————————————— 本地 GPU AI 超分（Real-ESRGAN / spandrel） ————————————————————
async function freeComfyVram(cfg = loadConfig()) {
  let urls = [];
  try {
    urls = enabledComfyEndpoints(cfg && cfg.comfyui).map((e) => String(e.baseUrl || '').replace(/\/+$/, '')).filter(Boolean);
  } catch { /* fallback below */ }
  if (!urls.length) urls = ['http://127.0.0.1:8189'];
  const body = Buffer.from(JSON.stringify({ unload_models: true, free_memory: true }));
  await Promise.all(urls.map(async (base) => {
    try {
      await request('POST', base + '/free', {
        headers: { 'Content-Type': 'application/json' },
        body,
        bodyLength: body.length,
        timeoutMs: 5000,
      });
    } catch { /* ComfyUI 离线或超时时静默忽略，不阻断本地超分 */ }
  }));
}

function runLocalScript({ python, script, input, output, width, height, model, wdn, denoise, batch, tile, device = 'cuda', fp16 = true, onProgress }) {
  return new Promise((resolve, reject) => {
    const args = [
      '-X', 'utf8', script,
      '--input', input,
      '--output', output,
      '--width', String(width),
      '--height', String(height),
      '--model', model,
      '--denoise', String(denoise),
      '--batch', String(batch),
      '--tile', String(tile),
      '--device', device,
    ];
    if (wdn && fs.existsSync(wdn)) args.push('--wdn', wdn);
    if (fp16 && device === 'cuda') args.push('--fp16');
    const child = spawn(python, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let errBuf = '';
    const tail = [];
    child.stderr.on('data', (chunk) => {
      errBuf += chunk.toString('utf8');
      const lines = errBuf.split(/\r?\n/);
      errBuf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const j = JSON.parse(trimmed);
          if (j && typeof j.progress === 'number' && onProgress) onProgress(j);
          continue;
        } catch { /* 非 JSON 日志行 */ }
        tail.push(trimmed);
        if (tail.length > 20) tail.shift();
      }
    });
    child.on('error', (e) => reject(new Error('启动本地超分进程失败：' + e.message)));
    child.on('close', (code) => {
      if (errBuf.trim()) tail.push(errBuf.trim());
      if (code === 0) return resolve();
      reject(new Error('本地超分失败（退出码 ' + code + '）：' + tail.join(' | ').slice(-500)));
    });
  });
}

/** 仅给测试注入本地超分依赖钩子（runGpu / freeVram / runLocal / probe）。传 null 清空。 */
export function setLocalUpscaleHooksForTest(hooks) {
  if (!hooks) delete globalThis.__icLocalUpscaleHooks;
  else globalThis.__icLocalUpscaleHooks = hooks;
}

// 共享本地超分互斥锁：确保交付直通本地 1080p 超分与 /exports/upscale 绝不同时启动两个 Real-ESRGAN 进程撞显存。
function withLocalUpscaleLock(fn) {
  const prev = globalThis.__icLocalUpscaleLock || Promise.resolve();
  let release;
  const cur = new Promise((r) => { release = r; });
  globalThis.__icLocalUpscaleLock = prev.then(() => cur, () => cur);
  return prev.then(fn, fn).finally(() => release());
}

/**
 * 同步/直通调用本地 Real-ESRGAN 1080p AI 超分（Rule 17A 交付直通用）。
 * - 若已有同源有效 _1080p.mp4（分辨率达标且时长差 ≤0.5s），直接复用不重复跑卡；
 * - 若当前已在 runExclusiveVideo 内（如 export-interp），跳过重入避免死锁，但仍走共享本地超分互斥锁；
 * - 若在外部（如 /exports/deliver），先拿 runExclusiveVideo 避免与 ComfyUI/RIFE 撞显存。
 */
export async function upscaleFileLocal1080p(projectId, srcAbs, { resolution = '1080p', model = '', onProgress } = {}) {
  const hooks = globalThis.__icLocalUpscaleHooks || {};
  const probe = hooks.probe || probeResolution;
  const freeVram = hooks.freeVram || freeComfyVram;
  const execLocal = hooks.runLocal || runLocalScript;
  const runGpu = hooks.runGpu || ((fn, opts) => (isHoldingVideoSlot() ? Promise.resolve().then(fn) : runExclusiveVideo(fn, undefined, opts)));

  if (!srcAbs || !fs.existsSync(srcAbs)) throw new Error('原片不存在：' + srcAbs);
  const srcInfo = await probe(srcAbs);
  const dims = targetDimensionsFor(srcInfo.width, srcInfo.height, resolution);
  const dir = path.dirname(srcAbs);
  const srcName = path.basename(srcAbs);
  const versions = projectId ? readVersions(projectId) : { version: 1, files: {}, selected: {} };

  const candidates = [];
  const siblingName = srcName.replace(/\.[^.]+$/, '') + (String(resolution).toLowerCase() === '1080p' ? '_1080p.mp4' : '_2k.mp4');
  if (fs.existsSync(path.join(dir, siblingName))) candidates.push(path.join(dir, siblingName));
  for (const [n, m] of Object.entries(versions.files || {})) {
    if (m && m.upscaled_from === srcName && fs.existsSync(path.join(dir, n))) {
      const pAbs = path.join(dir, n);
      if (!candidates.includes(pAbs)) candidates.push(pAbs);
    }
  }
  for (const cAbs of candidates) {
    const ci = await probe(cAbs);
    const durOk = !srcInfo.duration || !ci.duration || Math.abs(srcInfo.duration - ci.duration) <= 0.5;
    if (meetsUpscaleTarget(ci.width, ci.height, resolution) && durOk) {
      logger.info('交付直通：复用已有本地超分成片', { projectId, source: srcName, target: path.basename(cAbs), size: ci.width + 'x' + ci.height });
      return { outputAbs: cAbs, reused: true, width: ci.width, height: ci.height, duration: ci.duration };
    }
  }

  const s = readUpscaleSettings();
  const modelId = model || s.local.model || 'realesr-general-x4v3';
  const lst = localUpscaleStatus(undefined, modelId);
  if (!lst.available) throw new Error('本地超分暂未就绪（缺少：' + lst.missing.join('、') + '）');
  const style = s.local.enhanceStyle || 'balanced';
  const denoise = DENOISE_BY_STYLE[style] != null ? DENOISE_BY_STYLE[style] : 0.35;
  const batch = Number.isInteger(Number(s.local.batch)) && Number(s.local.batch) >= 1 ? Number(s.local.batch) : 2;
  const tile = Number.isInteger(Number(s.local.tile)) && Number(s.local.tile) >= 0 ? Number(s.local.tile) : 640;
  const device = process.env.IC_LOCAL_UPSCALE_DEVICE === 'cpu' ? 'cpu' : 'cuda';
  const target = targetNameFor(dir, srcName, resolution);
  const dstAbs = path.join(dir, target);
  const tmpOut = path.join(dir, '.' + target + '.delivery.mp4');

  try {
    await runGpu(() => withLocalUpscaleLock(async () => {
      await freeVram();
      logger.info('交付直通：开始本地 AI 超分', { projectId, source: srcName, target, model: modelId, size: dims.width + 'x' + dims.height });
      await execLocal({
        python: lst.paths.python,
        script: lst.paths.script,
        input: srcAbs,
        output: tmpOut,
        width: dims.width,
        height: dims.height,
        model: lst.paths.model,
        wdn: lst.paths.wdn,
        denoise,
        batch,
        tile,
        device,
        fp16: device === 'cuda',
        onProgress,
      });
    }), { jobId: 'delivery-upscale-' + srcName });
    const outInfo = await probe(tmpOut);
    if (!meetsUpscaleTarget(outInfo.width, outInfo.height, resolution)) {
      throw new Error('本地超分结果未达 ' + resolution + '：' + outInfo.width + '×' + outInfo.height);
    }
    if (srcInfo.duration && outInfo.duration && Math.abs(srcInfo.duration - outInfo.duration) > 0.5) {
      throw new Error('结果时长 ' + outInfo.duration.toFixed(2) + 's 与原片 ' + srcInfo.duration.toFixed(2) + 's 不一致');
    }
    fs.renameSync(tmpOut, dstAbs);
    if (projectId) {
      try {
        const v = readVersions(projectId);
        v.files[target] = {
          upscaled_from: srcName, provider: 'local', source: 'delivery',
          params: { resolution, model: modelId, enhance_style: style, tile, batch },
          width: outInfo.width, height: outInfo.height, created_at: new Date().toISOString(),
        };
        v.selected[rootOf(v, srcName)] = target;
        writeVersions(projectId, v);
      } catch { /* 版本索引写失败不影响交付成片 */ }
    }
    logger.info('交付直通：本地 AI 超分完成', { projectId, source: srcName, target, size: outInfo.width + 'x' + outInfo.height });
    return { outputAbs: dstAbs, reused: false, width: outInfo.width, height: outInfo.height, duration: outInfo.duration };
  } finally {
    try { fs.rmSync(tmpOut, { force: true }); } catch { /* noop */ }
  }
}

export async function runLocalTask(t) {
  const hooks = globalThis.__icLocalUpscaleHooks || {};
  const probe = hooks.probe || probeResolution;
  const runGpu = hooks.runGpu || ((fn, opts) => (isHoldingVideoSlot() ? Promise.resolve().then(fn) : runExclusiveVideo(fn, undefined, opts)));
  const freeVram = hooks.freeVram || freeComfyVram;
  const execLocal = hooks.runLocal || runLocalScript;

  const dir = exportsDir(t.projectId);
  const srcAbs = path.join(dir, t.source);
  if (!fs.existsSync(srcAbs)) throw new Error('原片不存在：' + t.source);

  const p = t.params || {};
  const targetRes = p.resolution || '1080p';
  const modelId = p.model || 'realesr-general-x4v3';
  const lst = localUpscaleStatus(undefined, modelId);
  if (!lst.available) throw new Error('本地超分暂未就绪（缺少：' + lst.missing.join('、') + '）');

  const srcInfo = await probe(srcAbs);
  const dims = targetDimensionsFor(srcInfo.width, srcInfo.height, targetRes);
  const style = p.enhance_style || 'balanced';
  const denoise = DENOISE_BY_STYLE[style] != null ? DENOISE_BY_STYLE[style] : 0.35;
  const batch = Number.isInteger(Number(p.batch)) && Number(p.batch) >= 1 ? Number(p.batch) : 2;
  const tile = Number.isInteger(Number(p.tile)) && Number(p.tile) >= 0 ? Number(p.tile) : 640;
  const device = process.env.IC_LOCAL_UPSCALE_DEVICE === 'cpu' ? 'cpu' : 'cuda';

  const target = targetNameFor(dir, t.source, targetRes);
  const tmpOut = path.join(dir, '.' + target + '.local.mp4');
  let lastProgressPersist = 0;

  try {
    t._step = 'gpu_wait';
    await runGpu(() => withLocalUpscaleLock(async () => {
      t._step = 'free_vram';
      await freeVram();
      t._step = 'local_upscale';
      const now = new Date().toISOString();
      update(t, { status: 'local_running', error: '', remote_status: 'running', remote_progress: 0, remote_checked_at: now, remote_status_since: now });
      logger.info('本地超分开始', { task: t.id, source: t.source, resolution: targetRes, model: modelId, size: dims.width + 'x' + dims.height });
      await execLocal({
        python: lst.paths.python,
        script: lst.paths.script,
        input: srcAbs,
        output: tmpOut,
        width: dims.width,
        height: dims.height,
        model: lst.paths.model,
        wdn: lst.paths.wdn,
        denoise,
        batch,
        tile,
        device,
        fp16: device === 'cuda',
        onProgress: (prog) => {
          const pct = Math.max(0, Math.min(100, Math.round(Number(prog && prog.progress || 0) * 100)));
          const ts = Date.now();
          if (ts - lastProgressPersist < 1000 && pct < 100 && pct > 0) {
            t.remote_progress = pct;
            t.remote_checked_at = new Date().toISOString();
            return;
          }
          lastProgressPersist = ts;
          update(t, { remote_progress: pct, remote_checked_at: new Date().toISOString(), remote_raw: JSON.stringify(prog).slice(0, 300) });
        },
      });
    }), { jobId: t.id });

    t._step = 'verify';
    const outInfo = await probe(tmpOut);
    if (!meetsUpscaleTarget(outInfo.width, outInfo.height, targetRes)) {
      const label = String(targetRes).toLowerCase() === '1080p' ? '1080p' : '2K';
      throw new Error('本地超分结果不是 ' + label + '：' + outInfo.width + '×' + outInfo.height);
    }
    if (srcInfo.duration && outInfo.duration && Math.abs(srcInfo.duration - outInfo.duration) > 0.5) {
      throw new Error('结果时长 ' + outInfo.duration.toFixed(2) + 's 与原片 ' + srcInfo.duration.toFixed(2) + 's 不一致');
    }
    if (fs.existsSync(path.join(dir, target))) throw new Error('目标文件已存在，不覆盖：' + target);
    fs.renameSync(tmpOut, path.join(dir, target));
    const v = readVersions(t.projectId);
    v.files[target] = {
      upscaled_from: t.source, provider: 'local', task_id: t.id,
      params: t.params, width: outInfo.width, height: outInfo.height, created_at: new Date().toISOString(),
    };
    v.selected[rootOf(v, t.source)] = target;
    writeVersions(t.projectId, v);
    update(t, {
      status: 'done', target, remote_status: 'completed', remote_progress: 100,
      finished_at: new Date().toISOString(),
      result: { width: outInfo.width, height: outInfo.height, duration: outInfo.duration },
    });
    logger.info('本地超分完成', { task: t.id, source: t.source, target, size: outInfo.width + 'x' + outInfo.height });
  } finally {
    try { fs.rmSync(tmpOut, { force: true }); } catch { /* 留着不影响 */ }
  }
}

// 成片列表的附加信息：宽高、2K 角标、新旧片关系、选用状态、最近一次升级任务。
export async function decorateExports(projectId, files) {
  boot();
  const dir = exportsDir(projectId);
  const versions = readVersions(projectId);
  const existing = new Set(files.map((f) => f.name));
  const tasks = state().tasks.filter((t) => t.projectId === projectId);
  const infos = await Promise.all(files.map((f) => probeResolution(path.join(dir, f.name))));
  const byName = new Map(files.map((f) => [f.name, f]));
  const out = files.map((f, i) => {
    const r = infos[i];
    const meta = versions.files[f.name] || null;
    const root = rootOf(versions, f.name);
    const derived = Object.entries(versions.files).filter(([n, m]) => m && m.upscaled_from === f.name && existing.has(n)).map(([n]) => n);
    const last = [...tasks].reverse().find((t) => t.source === f.name);
    const rootFile = byName.get(root);
    return {
      ...f,
      width: r.width, height: r.height, duration: r.duration,
      res_tier: resolutionTier(r.width, r.height),
      upscaled_from: meta ? meta.upscaled_from : '',
      upscale_provider: meta ? meta.provider : '',
      upscaled_to: derived,
      group: root,
      selected: selectedOf(versions, root, existing) === f.name,
      group_size: 1 + Object.entries(versions.files).filter(([n, m]) => m && existing.has(n) && rootOf(versions, n) === root && n !== root).length,
      // 2K 版没有自己的 SRT：字幕时间轴与原片一致，沿用原片的 SRT
      srt_name: f.srt_name || (meta && rootFile ? rootFile.srt_name || '' : ''),
      upscale_task: last ? publicTask(last) : null,
    };
  });
  // 同组排在一起：原片在前，升级版紧跟其后；组之间按原片时间新→旧
  const groupTime = new Map();
  for (const f of out) groupTime.set(f.group, Math.max(groupTime.get(f.group) || 0, (byName.get(f.group) || f).mtime));
  out.sort((a, b) => (groupTime.get(b.group) - groupTime.get(a.group)) || (a.group < b.group ? -1 : a.group > b.group ? 1 : 0) || ((a.upscaled_from ? 1 : 0) - (b.upscaled_from ? 1 : 0)) || (a.mtime - b.mtime));
  return out;
}

export function chapterTitleFromExportName(name) {
  const m = /第\s*([1-9][0-9]*)\s*章/.exec(String(name || ''));
  return m ? '第' + m[1] + '章' : '';
}
