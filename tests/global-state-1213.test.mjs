import { test } from 'node:test';
import assert from 'node:assert/strict';

// server.js 和 Next 路由各加载一份模块：锁、队列、去重标记要放 globalThis，两份实例看到同一份（总导 12-13）
test('模块级锁、队列、去重标记都挂在 globalThis', async () => {
  await import('../lib/core/h3-thread.js');
  await import('../lib/agent/script-write.js');
  await import('../lib/agent/tools.js');
  await import('../lib/core/render-lock.js');
  await import('../lib/agent/asset-table-check.js');
  await import('../lib/core/refs.js');
  await import('../lib/agent/scene-ref-gaps.js');
  await import('../lib/agent/job-runner.js');
  for (const k of ['__icH3Chain', '__icScriptChains', '__icInflightChapterRuns', '__icRenderLockHeld', '__icAssetTableRunning', '__icPosterInflight', '__icSceneRefGapsPending', '__icChapterWaitSince']) assert.ok(globalThis[k], k);
  const a = await import('../lib/core/h3-thread.js?copy=a');
  assert.ok(a.h3Dispatch);
});
