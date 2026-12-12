// 剧本已变、分镜过期（12-12 第22章两套剧本拼一起）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-sbstale-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
const S = await import('../lib/core/storyboard-stale.js');

test('拆镜时间取在用镜里最早的；作废镜不算', () => {
  assert.equal(S.storyboardAt([{ status: 'done', created_at: 5 }, { status: 'done', created_at: 3 }, { status: 'obsolete', created_at: 1 }]), 3);
  assert.equal(S.storyboardAt([]), 0);
});

test('比内容：拆镜时剧本和现在不同才算过期；改了又改回去的不算；确认后不再标', () => {
  const ch = { id: 'c1', script: '新剧本' };
  const shots = [{ status: 'done', created_at: 100 }];
  assert.equal(S.storyboardStale('p1', ch, shots, { scriptAt: () => '旧剧本' }).stale, true);
  assert.equal(S.storyboardStale('p1', ch, shots, { scriptAt: () => '新剧本' }).stale, false);
  assert.equal(S.storyboardStale('p1', ch, shots, { scriptAt: () => null }).stale, false);
  S.ackScriptChange('p1', ch);
  assert.equal(S.storyboardStale('p1', ch, shots, { scriptAt: () => '旧剧本' }).stale, false);
  assert.equal(S.storyboardStale('p1', { ...ch, script: '再改一版' }, shots, { scriptAt: () => '旧剧本' }).stale, true);
});

test('开关：auto 看交付标签（480p 提醒、720p 及以上或正式交付拦）；warn/block 强制', () => {
  const P = (ctx) => ({ id: 'p', context: ctx });
  assert.equal(S.staleGateMode(P({ delivery_preview: '480p' })), 'warn');
  assert.equal(S.staleGateMode(P({ delivery_preview: '720p' })), 'block');
  assert.equal(S.staleGateMode(P({ delivery_preview: '' })), 'block');
  assert.equal(S.staleGateMode(P({})), 'block');
  assert.equal(S.staleGateMode(P({ delivery_preview: '1080p', stale_gate: 'warn' })), 'warn');
  assert.equal(S.staleGateMode(P({ delivery_preview: '480p', stale_gate: 'block' })), 'block');
});
