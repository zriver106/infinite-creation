// IC 统一 Claude 入口（Andy 12-06「后台是可以设置走 api 还是本机的……现在设置 api 并没有走」「ic 统一入口」）：
// 设置页「Claude API 密钥」里的一个开关决定 IC 所有 Claude 调用走 API 还是本机登录（外部 Agent 任务、brain.js 纯文本、指挥系统会话）。
// 密钥和开关都在本机 local_secrets（和 scripts/command-apikey.mjs 同一份文件）：
//   - 这里只读，不打印、不写日志、不进 config.json、不进任务记录；密钥只在起 claude 子进程时放进它的环境变量；
//   - 额度用完 / 401 / 429：记一次回落（开关临时切本机），调用方提示后用本机登录重跑。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SECRET_DIR = process.env.CMD_SECRET_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'moviePro', 'local_secrets');
const KEY_FILE = () => path.join(SECRET_DIR, 'claude_api.json');
const ROUTE_FILE = () => path.join(SECRET_DIR, 'claude_api_routing.json');

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(o, null, 2), { mode: 0o600 }); fs.renameSync(tmp, f); };

export const FALLBACK_RETRY_MS = 60 * 60 * 1000;

/** 统一开关：'api' | 'cc'。没设过时跟旧的指挥系统角色设置走（主会话、辅助会话有一个选了 API 就算 API）。 */
export function globalSwitch(r = readJson(ROUTE_FILE(), {})) {
  if (r.global === 'api' || r.global === 'cc') return r.global;
  const roles = r.roles || {};
  return roles.main === 'api' || roles.aux === 'api' ? 'api' : 'cc';
}

/** 这一次 IC 调用实际走哪种：{ mode:'api'|'cc', want, reason }（不含密钥）。 */
export function claudeRouteView() {
  const r = readJson(ROUTE_FILE(), {});
  const want = globalSwitch(r);
  const hasKey = !!(readJson(KEY_FILE(), {}) || {}).key;
  if (want !== 'api') return { mode: 'cc', want, reason: '统一开关选的是本机' };
  if (!hasKey) return { mode: 'cc', want, reason: '选了 API 但没存密钥，走本机' };
  // 回落满 1 小时就先试一次 API（12-10 总导「API 能用就走 API」：充值后不用等人点「恢复走 API」）；
  // 还不行调用方会再记一次回落（时间刷新）并用本机重跑，所以最多一小时试一次
  if (r.fallback && r.fallback.active) {
    const age = Date.now() - Date.parse(r.fallback.at || '');
    if (!(age >= FALLBACK_RETRY_MS)) return { mode: 'cc', want, reason: 'API ' + (r.fallback.kind || '额度不足') + '，已临时切本机（' + (r.fallback.at || '') + '）' };
    return { mode: 'api', want, reason: 'API 回落已满 1 小时，先试 API（不行再切本机）' };
  }
  return { mode: 'api', want, reason: '统一开关选的是 API' };
}

/** 起 claude 子进程前调用：按统一开关改子进程环境（只改传入的 env 对象，不碰 process.env）。非 claude 的 CLI 不管。 */
export function applyClaudeRoute(env, agentId) {
  if (String(agentId || '') !== 'claude') return { mode: 'n/a', reason: '不是 Claude CLI' };
  const v = claudeRouteView();
  if (v.mode === 'api') {
    const key = (readJson(KEY_FILE(), {}) || {}).key;
    if (key) env.ANTHROPIC_API_KEY = key; else return { mode: 'cc', reason: '读不到密钥，走本机' };
  } else {
    delete env.ANTHROPIC_API_KEY; // 本机：用 CLI 自己的登录
  }
  return { mode: v.mode, reason: v.reason };
}

const QUOTA_RES = [
  ['额度不足', /credit balance is too low|insufficient[_ ]?(credit|quota|funds|balance)|余额不足|额度不足|quota exceeded/i],
  ['计费失败', /billing|payment required|\b402\b|account.*(suspended|disabled)/i],
  ['密钥无效', /\b401\b|invalid[_ ]?(x-)?api[_ ]?key|authentication_error/i],
  ['限流', /\b429\b|rate[_ ]?limit|overloaded/i],
];
export function quotaErrorKind(text) { const t = String(text || ''); for (const [k, re] of QUOTA_RES) if (re.test(t)) return k; return null; }

/** 走 API 的调用报额度 / 401 / 429：统一开关临时切本机（记回落，设置页显示，「恢复走 API」切回）。只记类别和时间，不存错误原文。 */
export function recordClaudeFallback(kind, where = 'IC 任务') {
  const f = ROUTE_FILE();
  const cur = readJson(f, {});
  const fb = { ...(cur.fallback || {}) };
  const log = [...(fb.log || []), { at: new Date().toISOString(), session: where, kind }].slice(-200);
  const restore = [...(fb.restore || [])];
  if (!restore.some((x) => x && x.global)) restore.push({ global: true });
  writeJson(f, { ...cur, fallback: { active: true, at: new Date().toISOString(), kind, restore, log, count: (fb.count || 0) + 1, probe: null } });
}
