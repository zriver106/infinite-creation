import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-keyframe-engine-route-'));
writeTempIcConfig(tmp);
const mock = path.join(tmp, 'keyframe-route-deps.mjs');
fs.writeFileSync(mock, 'export async function runKeyframeRig(ctx,id,options){globalThis.__keyframeRouteCalls.push({id,options});} export function planRig(){throw Error("unexpected plan");} export function leadInOf(){return {on:false};}');
globalThis.__keyframeRouteCalls = [];
registerHooks({ resolve(s, context, next) {
  if (s === '@/lib/agent/keyframe-rig.js') return next(pathToFileURL(mock).href, context);
  return next(s.startsWith('@/') ? pathToFileURL(path.join(process.cwd(), s.slice(2))).href : s === 'next/server' ? 'next/server.js' : s, context);
} });
globalThis.fetch = async () => { throw new Error('No network or GPU in engine route test'); };
const core = await import('../lib/core/index.js');
const route = await import('../app/api/projects/[id]/shots/[sid]/rig/route.js');
const project = core.Projects.create({ name: 'engine routing' });
const shot = core.Shots.create(project.id, { idx: 1 });
const post = (body) => route.POST({ json: async () => ({ action: 'run', ...body }) }, { params: Promise.resolve({ id: project.id, sid: shot.id }) });

test('native run API validates explicit engine and preserves qwen default plus apply:false', async () => {
  for (const engine of ['auto', 'other', '', null, 1]) {
    const before = globalThis.__keyframeRouteCalls.length;
    const response = await post({ engine });
    assert.equal(response.status, 400);
    assert.equal(globalThis.__keyframeRouteCalls.length, before);
  }
  for (const engine of [undefined, 'qwen', 'h3', 'h3-scene']) {
    const response = await post({ engine, apply: false, seeds: [17] });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).engine, engine || 'qwen');
    const call = globalThis.__keyframeRouteCalls.at(-1);
    assert.deepEqual(call.options, { engine: engine || 'qwen', apply: false, seeds: [17] });
    await new Promise((resolve) => setImmediate(resolve));
  }
});
