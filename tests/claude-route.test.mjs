// IC 统一 Claude 入口（Andy 12-06）：开关、密钥只进子进程环境、回落切本机
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-secret-'));
process.env.CMD_SECRET_DIR = DIR;
const CR = await import('../lib/core/claude-route.js');
const put = (f, o) => fs.writeFileSync(path.join(DIR, f), JSON.stringify(o));

test('统一开关：没设过跟旧角色设置；选 API 有密钥 → 子进程环境带密钥；本机 → 去掉；非 claude 不管', () => {
  put('claude_api_routing.json', { roles: { main: 'api', aux: 'cc' } });
  put('claude_api.json', { key: 'sk-ant-test-fake' });
  assert.equal(CR.globalSwitch(), 'api');
  const env = { ANTHROPIC_API_KEY: 'from-parent' };
  assert.equal(CR.applyClaudeRoute(env, 'claude').mode, 'api');
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-ant-test-fake');
  assert.equal(process.env.ANTHROPIC_API_KEY, undefined, '不碰本进程环境');
  put('claude_api_routing.json', { global: 'cc', roles: { main: 'api' } });
  const env2 = { ANTHROPIC_API_KEY: 'x' };
  assert.equal(CR.applyClaudeRoute(env2, 'claude').mode, 'cc');
  assert.equal(env2.ANTHROPIC_API_KEY, undefined);
  assert.equal(CR.applyClaudeRoute({}, 'codex').mode, 'n/a');
});

test('选了 API 没密钥走本机；额度 / 401 / 429 记回落后走本机（自动切本机开着）', () => {
  put('claude_api_routing.json', { global: 'api', auto_fallback: true });
  put('claude_api.json', { key: null });
  assert.equal(CR.claudeRouteView().mode, 'cc');
  put('claude_api.json', { key: 'sk-ant-test-fake' });
  assert.equal(CR.claudeRouteView().mode, 'api');
  assert.equal(CR.quotaErrorKind('Credit balance is too low'), '额度不足');
  assert.equal(CR.quotaErrorKind('HTTP 401 authentication_error'), '密钥无效');
  assert.equal(CR.quotaErrorKind('429 rate_limit'), '限流');
  CR.recordClaudeFallback('额度不足', '测试');
  const v = CR.claudeRouteView();
  assert.equal(v.mode, 'cc'); assert.match(v.reason, /额度不足/);
  const r = JSON.parse(fs.readFileSync(path.join(DIR, 'claude_api_routing.json'), 'utf8'));
  assert.ok(r.fallback.restore.some((x) => x.global));
  assert.ok(!JSON.stringify(r).includes('sk-ant'), '回落记录里没有密钥');
});

test('指挥系统：第一次设统一开关后主会话、辅助会话改成跟随；跟随时按统一开关走', async () => {
  const K = await import('../scripts/command-apikey.mjs');
  put('claude_api_routing.json', { roles: { main: 'api', aux: 'api' } });
  put('claude_api.json', { key: 'sk-ant-test-fake' });
  const call = (body) => new Promise((resolve) => {
    const req = { method: 'POST', on(ev, cb) { if (ev === 'data') setTimeout(() => cb(JSON.stringify(body)), 0); if (ev === 'end') setTimeout(cb, 1); }, destroy() {} };
    K.handleApiKey(req, null, 'settings/claude-api/routing', (_r, code, b) => resolve({ code, b }));
  });
  const r = await call({ global: 'cc' });
  assert.equal(r.code, 200); assert.equal(r.b.global, 'cc'); assert.equal(r.b.roles.main, 'follow');
  assert.equal(await K.modeFor('s1', 'main'), 'cc');
  await call({ global: 'api' });
  assert.equal(await K.modeFor('s1', 'aux'), 'api');
});

test('外部 Agent 退出码报错：去掉 CLI 固定提示，认出本机额度用完', async () => {
  const { exitCodeMessage, stripCliNoise } = await import('../lib/agent/external/runner.js');
  const err = 'Denying Bash also turns off the PowerShell tool, so Claude has neither. To use PowerShell, set CLAUDE_CODE_USE_POWERSHELL_TOOL=1.\nWarning: this sign-in can end at any time from now until 2026-12-11. Renewing it does not move that date.';
  assert.equal(stripCliNoise(err), '');
  const m = exitCodeMessage(1, "You've hit your weekly limit · resets 4am (America/Los_Angeles)", err, { mode: 'cc' });
  assert.match(m, /本机登录额度用完/); assert.doesNotMatch(m, /Denying Bash/);
  assert.match(exitCodeMessage(1, 'a\nb\nboom', err, { mode: 'cc' }), /boom/);
});

test('回落满 1 小时先试 API，不满还走本机', () => {
  put('claude_api_routing.json', { global: 'api', auto_fallback: true, fallback: { active: true, kind: '额度不足', at: new Date(Date.now() - 10 * 60 * 1000).toISOString() } });
  put('claude_api.json', { key: 'sk-ant-test-fake' });
  assert.equal(CR.claudeRouteView().mode, 'cc');
  put('claude_api_routing.json', { global: 'api', auto_fallback: true, fallback: { active: true, kind: '额度不足', at: new Date(Date.now() - 61 * 60 * 1000).toISOString() } });
  const v = CR.claudeRouteView(); assert.equal(v.mode, 'api'); assert.match(v.reason, /先试 API/);
});

test('自动切本机关着（缺省）：额度不足 → 暂停；10 分钟后试 API；API 成功解除', () => {
  put('claude_api.json', { key: 'sk-ant-test-fake' });
  put('claude_api_routing.json', { global: 'api' });
  assert.equal(CR.autoFallbackOn(), false);
  CR.recordClaudeFallback('额度不足', '测试');
  const v = CR.claudeRouteView(); assert.equal(v.mode, 'paused'); assert.match(v.reason, /暂停/);
  const env = {}; CR.applyClaudeRoute(env, 'claude'); assert.equal(env.ANTHROPIC_API_KEY, 'sk-ant-test-fake', '暂停时也不清密钥、不切本机');
  put('claude_api_routing.json', { global: 'api', fallback: { active: true, kind: '额度不足', at: new Date(Date.now() - 11 * 60 * 1000).toISOString() } });
  assert.equal(CR.claudeRouteView().mode, 'api');
  assert.equal(CR.clearClaudeFallback(), true);
  assert.equal(CR.claudeRouteView().mode, 'api');
  CR.setAutoFallback(true); CR.recordClaudeFallback('额度不足', '测试');
  assert.equal(CR.claudeRouteView().mode, 'cc');
});

test('runExternalAgent：暂停模式下 API 额度报错不切本机，等恢复后重跑', async () => {
  const { runExternalAgent } = await import('../lib/agent/external/runner.js');
  put('claude_api.json', { key: 'sk-ant-test-fake' });
  put('claude_api_routing.json', { global: 'api' });
  let n = 0; let waits = 0; const phases = [];
  const once = async () => { n++; if (n === 1) { const e = new Error('Credit balance is too low'); e.claudeRoute = 'api'; throw e; } return 'done'; };
  const wait = async () => { waits++; };
  const r = await runExternalAgent({ onProgress: (p) => phases.push(p.phase) }, { once, wait });
  assert.equal(r, 'done'); assert.equal(n, 2); assert.equal(waits, 2);
  assert.ok(phases.includes('Claude API 暂停'));
  const { waitClaudeApi } = CR;
  let slept = 0;
  await assert.rejects(waitClaudeApi({ isAborted: () => slept > 0, sleep: async () => { slept++; } }), /任务已停止/);
});
