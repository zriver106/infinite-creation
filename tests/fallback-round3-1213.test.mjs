import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const R = await import('../lib/agent/review-fix.js');

test('第三轮及以后：本镜之前已有验收没过的候选，就算没过一轮，可以兜底（总导 12-13 22-10）', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-'));
  const qaFile = (_p, c) => path.join(d, c + '.json');
  fs.writeFileSync(qaFile('p', 'old'), JSON.stringify({ verdict: 'fail' }));
  fs.writeFileSync(qaFile('p', 'ok'), JSON.stringify({ verdict: 'pass' }));
  const t = 1000;
  assert.equal(R.hadFailedCandidate('p', 's', t, { qaFile, listCands: () => [{ id: 'old', created_at: 500 }] }), true);
  assert.equal(R.hadFailedCandidate('p', 's', t, { qaFile, listCands: () => [{ id: 'ok', created_at: 500 }] }), false);
  assert.equal(R.hadFailedCandidate('p', 's', t, { qaFile, listCands: () => [{ id: 'old', created_at: 1500 }] }), false);
});

test('只算当前这版提示词出的候选：新规则重写后先给满两次机会，很早以前没过的旧候选不算（总导 12-13）', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fb2-'));
  const qaFile = (_p, c) => path.join(d, c + '.json');
  for (const c of ['old1', 'old2', 'new1', 'new2']) fs.writeFileSync(qaFile('p', c), JSON.stringify({ verdict: 'fail' }));
  const promptVersions = () => [{ ts: 1000 }];
  const oldOnly = [{ id: 'old1', created_at: 100 }, { id: 'old2', created_at: 200 }];
  // 刚按新规则重写：旧候选再多也是 0 条，第一轮没过不兜底
  assert.equal(R.failedOnCurrentPrompt('p', 's', { qaFile, promptVersions, listCands: () => oldOnly }), 0);
  assert.equal(R.failedOnCurrentPrompt('p', 's', { qaFile, promptVersions, listCands: () => [...oldOnly, { id: 'new1', created_at: 1100 }] }), 1);
  // 新版本出了两条都没过：够两次机会了，可以兜底
  assert.equal(R.failedOnCurrentPrompt('p', 's', { qaFile, promptVersions, listCands: () => [...oldOnly, { id: 'new1', created_at: 1100 }, { id: 'new2', created_at: 1200 }] }), 2);
});
