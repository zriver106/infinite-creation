// 12-11：资产页「重新生成音色」被 design_voice 的「已有 voice_ref 就跳过」吞掉，任务显示完成、文件没换、资产卡在生成中。
// 资产页触发的音色任务是明确要重做，必须带 force。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { shouldSkipDesignVoice } from '../lib/shared/asset-policy.js';
import { TOOL_DEFINITIONS } from '../lib/agent/tools.js';

test('资产页音色任务带 force，已有音色也重新生成', () => {
  const src = fs.readFileSync(new URL('../lib/agent/job-runner.js', import.meta.url), 'utf8');
  const m = src.match(/startAssetVoiceJob[\s\S]*?runTool\(ctx, 'design_voice', \{([^}]*)\}/);
  assert.ok(m, '找到资产音色任务调用 design_voice');
  assert.match(m[1], /force:\s*true/);
  // 不带 force 时已有文件仍会跳过（Agent 批量补音色时不重复生成）
  assert.equal(shouldSkipDesignVoice({ voice_ref: 'assets/voice/a.flac' }, () => true), true);
});

test('design_voice 的参数表里声明了 force（否则封闭参数校验会把调用拦下）；被拦或被跳过按失败收尾', () => {
  const def = TOOL_DEFINITIONS.find((t) => t.function.name === 'design_voice');
  assert.ok(def.function.parameters.properties.force, 'force 已声明');
  const src = fs.readFileSync(new URL('../lib/agent/job-runner.js', import.meta.url), 'utf8');
  assert.match(src, /o\.blocked \|\| o\.skipped/);
});
