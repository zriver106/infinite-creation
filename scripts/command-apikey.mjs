// Claude API 密钥入口（只存在 agent1 本机；任何接口只回 {set, last4}，不回密钥、不写日志）
import { globalSwitch, claudeRouteView, autoFallbackOn, setAutoFallback } from '../lib/core/claude-route.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';

export const SECRET_DIR = process.env.CMD_SECRET_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'moviePro', 'local_secrets');
const KEY_FILE = path.join(SECRET_DIR, 'claude_api.json');
const ROUTE_FILE = path.join(SECRET_DIR, 'claude_api_routing.json');   // 不含密钥
const USAGE_FILE = path.join(SECRET_DIR, 'claude_api_usage.json');     // 不含密钥：我们自己调用记下的 token 数
const API_BASE = process.env.CMD_ANTHROPIC_BASE || 'https://api.anthropic.com';
const KEY_RE = /^sk-ant-[A-Za-z0-9_\-]{4,200}$/;

async function ensureDir() {
  await fsp.mkdir(SECRET_DIR, { recursive: true });
  // 只给当前用户：去掉继承，只授当前用户完全控制（Windows；失败不致命，状态里会显示）
  if (process.platform === 'win32' && !ensureDir.done) {
    ensureDir.acl = await new Promise((r) => execFile('icacls', [SECRET_DIR, '/inheritance:r', '/grant:r', `${process.env.USERNAME || os.userInfo().username}:(OI)(CI)F`], { windowsHide: true }, (e) => r(e ? '设置失败：' + String(e.message).slice(0, 80) : '只限当前用户')));
    ensureDir.done = true;
  }
}
async function readJson(f, d) { try { return JSON.parse(await fsp.readFile(f, 'utf8')); } catch { return d; } }
async function writeJson(f, o) { await ensureDir(); const tmp = f + '.tmp'; await fsp.writeFile(tmp, JSON.stringify(o, null, 2), { mode: 0o600 }); await fsp.rename(tmp, f); }
async function getKey() { const j = await readJson(KEY_FILE, {}); return typeof j.key === 'string' && j.key ? j.key : null; }

export async function apiKeyForChild() { return getKey(); } // 只给本进程起子进程用，不出接口

// 额度不足自动回落（Andy 12-05「api没量了 1.提示 2.切换本地claude code」）：
// 走 API 的一轮报额度不足或计费失败 → 这个会话（或角色）改回 cc，记「因额度回落」，同一轮改走本地 Claude Code 重跑。
// 只记类别和时间，不存错误原文（原文可能带账户信息），不碰密钥。
const QUOTA_RES = [
  ['额度不足', /credit balance is too low|insufficient[_ ]?(credit|quota|funds|balance)|余额不足|额度不足|quota exceeded/i],
  ['计费失败', /billing|payment required|\b402\b|account.*(suspended|disabled)/i],
  ['限流', /\b429\b|rate[_ ]?limit|overloaded/i],
];
export function quotaErrorKind(text) { const t = String(text || ''); for (const [k, re] of QUOTA_RES) if (re.test(t)) return k; return null; }
export async function recordFallback(sessionId, role, kind) {
  const cur = await readJson(ROUTE_FILE, {});
  const sessions = { ...(cur.sessions || {}) }; const roles = { ...(cur.roles || {}) };
  const fb = { ...(cur.fallback || {}) };
  const rk = role === 'main' ? 'main' : 'aux';
  const prev = sessions[sessionId] === 'api' ? { session: sessionId } : roles[rk] === 'api' ? { role: rk } : globalSwitch(cur) === 'api' ? { global: true } : null;
  if (prev && prev.session) sessions[sessionId] = 'cc';
  if (prev && prev.role) roles[prev.role] = 'cc';
  const log = [...(fb.log || []), { at: new Date().toISOString(), session: sessionId, kind }].slice(-200);
  const restore = [...(fb.restore || [])]; if (prev && !restore.some((x) => JSON.stringify(x) === JSON.stringify(prev))) restore.push(prev);
  await writeJson(ROUTE_FILE, { ...cur, roles, sessions, fallback: { active: true, at: new Date().toISOString(), kind, restore, log, count: (fb.count || 0) + 1, probe: null } });
}
export async function fallbackView() {
  const r = await readJson(ROUTE_FILE, {}); const fb = r.fallback || {};
  return { active: !!fb.active, at: fb.at || null, kind: fb.kind || null, count: fb.count || 0, recent: (fb.log || []).slice(-10).reverse(), probe: fb.probe || null,
    note: fb.active ? 'API ' + (fb.kind || '额度不足') + '，已自动切到本地 Claude Code（' + fb.at + '）' : null };
}
async function restoreApi() {
  const cur = await readJson(ROUTE_FILE, {}); const fb = cur.fallback || {};
  const sessions = { ...(cur.sessions || {}) }; const roles = { ...(cur.roles || {}) };
  for (const x of fb.restore || []) { if (x.session) sessions[x.session] = 'api'; if (x.role) roles[x.role] = 'api'; }
  // 统一开关回落不改开关本身（回落期间由 fallback.active 让 IC 走本机），恢复时只清回落标记
  await writeJson(ROUTE_FILE, { ...cur, roles, sessions, fallback: { ...fb, active: false, restore: [], restoredAt: new Date().toISOString() } });
}
// 回落期间每 15 分钟用测试连接探一次：通了只提示，不自动切回
let probeTimer = null;
export function startFallbackProbe(everyMs = 15 * 60 * 1000) {
  if (probeTimer) return;
  probeTimer = setInterval(async () => {
    try {
      const cur = await readJson(ROUTE_FILE, {}); if (!cur.fallback || !cur.fallback.active) return;
      const t = await testConn();
      await writeJson(ROUTE_FILE, { ...cur, fallback: { ...cur.fallback, probe: { at: new Date().toISOString(), ok: !!t.ok, status: t.status } } });
    } catch { /* 探测失败不影响聊天 */ }
  }, everyMs);
  if (probeTimer.unref) probeTimer.unref();
}
export async function status() {
  const k = await getKey(); const meta = await readJson(KEY_FILE, {});
  return { set: !!k, last4: k ? k.slice(-4) : null, savedAt: k ? meta.savedAt || null : null, file: KEY_FILE, acl: ensureDir.acl || null };
}
export async function routing() {
  const r = await readJson(ROUTE_FILE, {});
  const one = (v) => (v === 'api' || v === 'cc' ? v : 'follow');
  const globalFallback = !!(r.fallback && r.fallback.active && (r.fallback.restore || []).some((x) => x && x.global));
  // Andy 12-06「ic 统一入口」：global 是 IC 所有 Claude 调用的开关；指挥系统主会话、辅助会话默认跟随它（旧的单独设置照留，可改回「跟随」）
  return { global: globalSwitch(r), globalFallback, globalSet: r.global === 'api' || r.global === 'cc', default: 'follow', roles: { main: one(r.roles?.main), aux: one(r.roles?.aux) }, sessions: Object.fromEntries(Object.entries(r.sessions || {}).filter(([, v]) => v === 'api' || v === 'cc')), changedAt: r.changedAt || null, changedBy: r.changedBy || null };
}
export async function modeFor(sessionId, role) {
  const r = await routing();
  const rm = r.roles[role === 'main' ? 'main' : 'aux'];
  const m = r.sessions[sessionId] || (rm === 'api' || rm === 'cc' ? rm : r.global) || 'cc';
  if (m !== 'api') return 'cc';
  if (r.globalFallback) return 'cc';
  return (await getKey()) ? 'api' : 'cc'; // 选了 API 但没存密钥：照旧走 Claude Code
}
export async function recordUsage(sessionId, usage) {
  if (!usage) return;
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Los_Angeles' });
  const u = await readJson(USAGE_FILE, {});
  u[day] = u[day] || {}; const s = (u[day][sessionId] = u[day][sessionId] || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 });
  s.input += Number(usage.input_tokens || 0); s.output += Number(usage.output_tokens || 0); s.cacheRead += Number(usage.cache_read_input_tokens || 0); s.cacheWrite += Number(usage.cache_creation_input_tokens || 0); s.calls += 1;
  await writeJson(USAGE_FILE, u);
}
export async function usageView() {
  const u = await readJson(USAGE_FILE, {});
  const days = Object.keys(u).sort().reverse().slice(0, 14).map((d) => { const ss = u[d]; const tot = Object.values(ss).reduce((a, s) => ({ input: a.input + s.input, output: a.output + s.output, calls: a.calls + s.calls }), { input: 0, output: 0, calls: 0 }); return { day: d, ...tot, sessions: ss }; });
  return { days, note: '这里是我们自己走 API 调用时记下的 token 数（按会话、按天，太平洋时间）；Anthropic 官方的用量/花费接口要单独的管理员密钥，没有接，不是官方账单' };
}

async function readBody(req) { return new Promise((resolve) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 4096) req.destroy(); }); req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } }); }); }
async function testConn() {
  const k = await getKey(); if (!k) return { ok: false, status: null, msg: '还没存密钥' };
  const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(`${API_BASE}/v1/models?limit=1`, { headers: { 'x-api-key': k, 'anthropic-version': '2023-06-01' }, signal: ac.signal });
    await r.arrayBuffer().catch(() => null); // 不回传任何响应内容
    return { ok: r.ok, status: r.status, msg: r.ok ? '通' : '不通' };
  } catch (e) { return { ok: false, status: null, msg: '不通（连不上）' }; }
  finally { clearTimeout(tm); }
}
// 路由：/api/command/settings/claude-api[/key|/clear|/test|/routing]
export async function handleApiKey(req, res, sub, send) {
  const act = sub.replace(/^settings\/claude-api\/?/, '');
  if (req.method === 'GET' && !act) return send(res, 200, { key: await status(), routing: await routing(), ic: claudeRouteView(), autoFallback: autoFallbackOn(), usage: await usageView(), fallback: await fallbackView(), apiBase: API_BASE === 'https://api.anthropic.com' ? '官方' : '测试地址' });
  if (req.method !== 'POST') return send(res, 405, { error: '不支持' });
  const b = await readBody(req);
  if (act === 'key') {
    const key = String(b.key || '').trim();
    if (!KEY_RE.test(key)) return send(res, 400, { error: '格式不对：应以 sk-ant- 开头' });
    const prev = await readJson(KEY_FILE, {});
    await writeJson(KEY_FILE, { key, savedAt: new Date().toISOString(), replaced: !!prev.key });
    return send(res, 200, await status());
  }
  if (act === 'clear') { await writeJson(KEY_FILE, { key: null, clearedAt: new Date().toISOString() }); return send(res, 200, await status()); }
  if (act === 'test') return send(res, 200, await testConn());
  // API 出问题时自动切本机（缺省关：Andy 12-10 本机登录用不了，API 出问题就暂停 Claude 任务）
  if (act === 'auto-fallback') { setAutoFallback(b.on === true); return send(res, 200, { autoFallback: autoFallbackOn(), ic: claudeRouteView() }); }
  if (act === 'restore') { await restoreApi(); return send(res, 200, { routing: await routing(), fallback: await fallbackView() }); }
  if (act === 'routing') {
    const cur = await readJson(ROUTE_FILE, {});
    const roles = { ...(cur.roles || {}) }; const sessions = { ...(cur.sessions || {}) };
    if (b.role && ['main', 'aux'].includes(b.role) && ['api', 'cc', 'follow'].includes(b.mode)) { if (b.mode === 'follow') delete roles[b.role]; else roles[b.role] = b.mode; }
    let global = cur.global === 'api' || cur.global === 'cc' ? cur.global : globalSwitch(cur);
    if (['api', 'cc'].includes(b.global)) global = b.global;
    // 第一次设统一开关：旧的角色设置改成「跟随」（Andy 12-06 统一入口）
    if (!(cur.global === 'api' || cur.global === 'cc')) { if (!b.role) { delete roles.main; delete roles.aux; } }
    if (b.session && /^[A-Za-z0-9_\-]{1,60}$/.test(b.session) && ['api', 'cc', 'default'].includes(b.mode)) { if (b.mode === 'default') delete sessions[b.session]; else sessions[b.session] = b.mode; }
    await writeJson(ROUTE_FILE, { ...cur, global, roles, sessions, changedAt: new Date().toISOString(), changedBy: String(b.operator || 'Andy').slice(0, 20) });
    return send(res, 200, await routing());
  }
  return send(res, 404, { error: '没有这个操作' });
}
