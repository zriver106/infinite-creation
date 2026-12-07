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

test('选了 API 没密钥走本机；额度 / 401 / 429 记回落后走本机', () => {
  put('claude_api_routing.json', { global: 'api' });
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
