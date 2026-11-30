import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-keyframe-h3-'));
writeTempIcConfig(tmp);
globalThis.fetch = async () => { throw new Error('No network or GPU in H3 keyframe tests'); };
const { generateH3Keyframe } = await import('../lib/core/keyframe-h3.js');
const { h3Render } = await import('../lib/core/h3-thread.js');
const { resolveProjectPath } = await import('../lib/core/refs.js');
const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVuoAAAAASUVORK5CYII=', 'base64');
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
function files() {
  const dir = fs.mkdtempSync(path.join(tmp, 'refs-')), out = {};
  for (const key of ['gray', 'identity', 'current']) { out[key] = path.join(dir, key + '.png'); fs.writeFileSync(out[key], bytes); }
  return out;
}
function mocks(overrides = {}) {
  const uploads = [], workflows = [], requests = [], options = [];
  return { uploads, workflows, requests, options, deps: {
    chat: async (messages) => { requests.push(messages); return { content: 'Edit <Picture 1> into a natural single cinematic still. Preserve layout and the authorized subject. 添加好友' }; },
    uploadTaskInput: async (_cfg, file, name) => { uploads.push({ file, name }); return name; },
    generateTask: async (_cfg, wf, opts) => { workflows.push(wf); options.push(opts); return { prompt_id: 'native-h3-prompt', outputs: [{ filename: 'out.png' }] }; },
    downloadTaskOutput: async () => bytes, ...overrides,
  } };
}
const run = (f, options, deps) => generateH3Keyframe({}, 'h3-project', 'shot', 'first', { gray: f.gray }, { prompt: '单张电影关键帧，保留手和原位。', ...options, deps });

test('native H3 workflow uses exact scene/person slots, actual dimensions and full-frame receipts', async () => {
  const f = files();
  for (const options of [{}, { init: f.current }, { init: f.current, refAbs: [f.identity] }]) {
    const m = mocks(); const isAborted = () => false;
    const r = await run(f, { ...options, seed: 0, jobId: 'job-test', isAborted, visibleLiterals: ['添加好友'], size: [1920,1080] }, m.deps);
    const expected = options.refAbs ? ['current', 'identity', 'layout'] : options.init ? ['layout', 'current'] : ['layout'];
    assert.deepEqual(r.reference_roles.map((x) => x.role), expected);
    assert.deepEqual(r.reference_roles.map((x) => x.source), expected.map((x) => f[x === 'layout' ? 'gray' : x]));
    assert.deepEqual(m.uploads.map((x) => x.file), r.reference_roles.map((x) => x.snapshot));
    assert.ok(m.uploads.every((x) => x.file.includes('references')));
    const wf = m.workflows[0];
    assert.equal(wf['38'].inputs.seed, 0, 'explicit zero seed must not silently become seven');
    assert.equal(wf['45'].inputs.image, m.uploads[0].name, 'Picture 1 is the actual edit base');
    assert.equal(wf['32'].inputs.prompt, r.prompt);
    const inputs = Object.values(wf).filter((n) => n.class_type === 'LoadImage').map((n) => n.inputs.image);
    for (const uploaded of m.uploads) assert.ok(inputs.includes(uploaded.name));
    for (let i = 2; i <= expected.length; i++) {
      assert.deepEqual(wf['32'].inputs['images.image_' + i], [String(102 + (i - 2) * 3), 0]);
      assert.equal(wf[String(100 + (i - 2) * 3)].inputs.image, m.uploads[i - 1].name);
    }
    assert.equal(m.options[0].jobId, 'job-test'); assert.equal(m.options[0].isAborted, isAborted);
    assert.equal(r.engine, 'h3'); assert.equal(r.edit_scope, 'full-frame');
    assert.equal(r.workflow_id, 'minimax_h3_image_edit'); assert.equal(r.prompt_id, 'native-h3-prompt');
    assert.equal(r.W, 1); assert.equal(r.H, 1, 'use decoded output size, never requested canvas');
    assert.equal(r.sha256, sha(bytes)); assert.equal(r.size, bytes.length);
    assert.equal(fs.readFileSync(resolveProjectPath('h3-project', r.rel)).equals(bytes), true);
    assert.match(r.prompt, /^Edit <Picture 1>/);
    assert.doesNotMatch(m.requests[0][1].content, /人物 \/ 服装是横版设定板/);
    assert.match(m.requests[0][1].content, /不存在矩形硬遮罩/);
    assert.ok(r.reference_roles.every((x) => x.sha256 === sha(bytes)));
    assert.equal(r.reference_integrity.ok, true);
  }
});

test('GPU queue endpoint reupload reads immutable snapshot after original replacement; candidate is stale evidence only', async () => {
  const f = files(), registered = [];
  const m = mocks({
    uploadTaskInput: async (_cfg, file, name) => { registered.push(file); return name; },
    generateTask: async () => {
      // Represents waiting inside backend.generateTask, then ensureInputsOn
      // reopening the path registered by uploadTaskInput on another endpoint.
      await Promise.resolve(); fs.writeFileSync(f.gray, 'replaced while queued');
      assert.notEqual(registered[0], f.gray);
      assert.equal(fs.readFileSync(registered[0]).equals(bytes), true);
      return { prompt_id: 'queued-snapshot', outputs: [{ filename: 'out.png' }] };
    },
  });
  const result = await run(f, {}, m.deps);
  assert.equal(result.reference_integrity.ok, false);
  assert.equal(result.reference_integrity.changed[0].kind, 'source');
  assert.equal(fs.readFileSync(resolveProjectPath('h3-project', result.rel)).equals(bytes), true);
  const receipt = JSON.parse(fs.readFileSync(resolveProjectPath('h3-project', result.receipt), 'utf8'));
  assert.deepEqual(receipt.reference_integrity, result.reference_integrity);
  assert.equal(receipt.reference_roles[0].snapshot, registered[0]);
});

test('missing refs, upload drift and failed/truncated rewrite reject without generating', async () => {
  const f = files(); const never = async () => assert.fail('must not submit GPU');
  await assert.rejects(run(f, { refAbs: [f.identity] }, mocks({ generateTask: never }).deps), /必须提供当前合成图/);
  await assert.rejects(run(f, { init: f.current, refAbs: [path.join(tmp, 'missing.png')] }, mocks({ generateTask: never }).deps), /参考图不存在/);
  for (const reply of [{ content: 'usable text', isError: true }, { content: 'partial English', finishReason: 'length' }, { content: '{"error":"cannot rewrite"}' }, { content: '' }]) {
    await assert.rejects(run(f, {}, mocks({ chat: async () => reply, generateTask: never }).deps), /改写|输出/);
  }
  await assert.rejects(run(f, { visibleLiterals: ['必须保留'] }, mocks({ generateTask: never }).deps), /丢失明确画面文字/);
  await assert.rejects(run(f, {}, mocks({ generateTask: never, uploadTaskInput: async (_cfg, file) => { fs.appendFileSync(file, 'changed'); return 'uploaded.png'; } }).deps), /参考图在提交期间变化/);
});

test('cancellation reaches backend and stops before download/adoption, without engine fallback', async () => {
  const f = files(); let aborted = true, calls = 0;
  await assert.rejects(run(f, { isAborted: () => aborted }, mocks({ chat: async () => assert.fail('cancel before brain') }).deps), /取消/);
  aborted = false;
  const m = mocks({ generateTask: async (_cfg, _wf, opts) => {
    calls++; assert.equal(opts.isAborted(), false); aborted = true;
    return { outputs: [{ filename: 'out.png' }] };
  }, downloadTaskOutput: async () => assert.fail('cancel before download') });
  await assert.rejects(run(f, { isAborted: () => aborted }, m.deps), /取消/);
  assert.equal(calls, 1);
});

test('same seed never overwrites candidates; native strict overwrite guard preserves earlier output', async () => {
  const f = files(); const a = await run(f, { seed: 7 }, mocks().deps), b = await run(f, { seed: 7 }, mocks().deps);
  assert.notEqual(a.rel, b.rel);
  assert.equal(fs.readFileSync(resolveProjectPath('h3-project', a.rel)).equals(bytes), true);
  const job = { text: 'single still', kind: 'scene', images: [f.gray], outFile: 'keyframe-test/fixed.png', strictInputs: true, overwrite: false };
  const first = await h3Render(job, mocks().deps);
  await assert.rejects(h3Render(job, mocks({ downloadTaskOutput: async () => Buffer.from('must not replace') }).deps), /EEXIST/);
  assert.equal(fs.readFileSync(first.file).equals(bytes), true);
});
