import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-kf-control-'));
writeTempIcConfig(tmp);
globalThis.fetch = async () => { throw new Error('Unexpected network in control tests'); };
const { generateKeyframe, keyframeSettings } = await import('../lib/core/keyframe-gen.js');
const { resolveProjectPath } = await import('../lib/core/refs.js');
const views = {};
for (const k of ['edge', 'depth', 'gray']) { views[k] = path.join(tmp, k + '.png'); fs.writeFileSync(views[k], k); }
const cfg = { keyframeRig: { params: { edge_strength: 0.85, depth_strength: 0.4 } } };
async function run(spatialReferences, bytes = 'candidate') {
  let workflow;
  const result = await generateKeyframe(cfg, 'control-test', 'shot', 'first', views, {
    spatialReferences, prompt: 'Turn proxies into real people.', seed: 7, tag: 'same',
    deps: {
      uploadTaskInput: async (_cfg, _abs, name) => name,
      generateTask: async (_cfg, wf) => { workflow = wf; return { prompt_id: 'test', outputs: [{ filename: 'output.png' }] }; },
      downloadTaskOutput: async () => Buffer.from(bytes),
    },
  });
  return { result, workflow };
}

test('spatial disables only this call hard controls; subsequent legacy keeps configured values', async () => {
  const before = JSON.stringify(cfg);
  const spatial = await run(true);
  assert.equal(spatial.workflow[8].inputs.strength, 0);
  assert.equal(spatial.workflow[23].inputs.strength, 0);
  assert.deepEqual(spatial.result.controls, { mode: 'semantic-layout', edge_strength: 0, depth_strength: 0,
    configured: { edge_strength: 0.85, depth_strength: 0.4 } });
  assert.ok(spatial.workflow[9].inputs.image1, 'layout still enters semantic encoder');
  const legacy = await run(false);
  assert.equal(legacy.workflow[8].inputs.strength, 0.85);
  assert.equal(legacy.workflow[23].inputs.strength, 0.4);
  assert.equal(legacy.result.controls.mode, 'legacy');
  assert.equal(JSON.stringify(cfg), before);
  assert.equal(keyframeSettings().edge_strength, 1);
});

test('same seed/tag candidates never overwrite prior bytes and return output fingerprints', async () => {
  const first = (await run(true, 'first bytes')).result;
  const second = (await run(true, 'second bytes')).result;
  assert.notEqual(first.rel, second.rel);
  for (const [r, bytes] of [[first, 'first bytes'], [second, 'second bytes']]) {
    assert.equal(fs.readFileSync(resolveProjectPath('control-test', r.rel), 'utf8'), bytes);
    assert.equal(r.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
    assert.equal(r.size, Buffer.byteLength(bytes));
  }
});
