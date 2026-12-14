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
