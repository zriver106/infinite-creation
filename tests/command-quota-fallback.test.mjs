// 指挥聊天 API 额度不足自动回落本地 Claude Code（Andy 12-05）：错误分类、回落记录、恢复走 API；不碰密钥
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-quota-'));
process.env.CMD_SECRET_DIR = dir;
let K;
before(async () => { K = await import('../scripts/command-apikey.mjs'); });

test('错误分类：额度不足、计费失败、限流认得出；普通网络错误不算', () => {
  assert.equal(K.quotaErrorKind('Your credit balance is too low to access the Anthropic API'), '额度不足');
  assert.equal(K.quotaErrorKind('402 Payment Required'), '计费失败');
  assert.equal(K.quotaErrorKind('API Error: 429 rate_limit_error'), '限流');
  assert.equal(K.quotaErrorKind('ECONNRESET'), null);
});

test('回落：选了 API 的会话改回 cc、记次数和时间；恢复走 API 后改回 api、提示消失', async () => {
  fs.writeFileSync(path.join(dir, 'claude_api_routing.json'), JSON.stringify({ roles: { main: 'api' }, sessions: { aux1: 'api' } }));
  await K.recordFallback('aux1', 'aux', '额度不足');
  await K.recordFallback('main', 'main', '额度不足');
  let r = await K.routing(); assert.equal(r.sessions.aux1, 'cc'); assert.equal(r.roles.main, 'cc');
  let f = await K.fallbackView(); assert.equal(f.active, true); assert.equal(f.count, 2); assert.match(f.note, /已自动切到本地 Claude Code/);
  const sent = {}; await K.handleApiKey({ method: 'POST', on(ev, cb) { if (ev === 'end') setTimeout(cb, 0); } }, null, 'settings/claude-api/restore', (_res, code, body) => { sent.code = code; sent.body = body; });
  assert.equal(sent.code, 200);
  r = await K.routing(); assert.equal(r.sessions.aux1, 'api'); assert.equal(r.roles.main, 'api');
  f = await K.fallbackView(); assert.equal(f.active, false); assert.equal(f.count, 2, '次数保留在用量卡上');
  assert.ok(!fs.readFileSync(path.join(dir, 'claude_api_routing.json'), 'utf8').includes('sk-ant'));
});
