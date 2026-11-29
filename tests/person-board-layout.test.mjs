import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { personLayoutPlan, relayoutPersonBoard, imageFingerprint } from '../lib/core/person-board-layout.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-person-layout-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');
fs.writeFileSync(process.env.IC_CONFIG, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' }, agent: { runtime: 'claude' } }));
let C, W, A, G, R;
before(async () => {
  C = await import('../lib/core/index.js'); W = await import('../lib/core/asset-image-work.js');
  A = await import('../lib/agent/asset-image.js'); G = await import('../lib/core/asset-gaps.js');
  R = await import('../lib/agent/asset-image-review-mcp.js');
});
const panels = {
  portrait: { x: 0, y: 0, width: 180, height: 240 },
  front: { x: 180, y: 0, width: 100, height: 240 },
  side: { x: 280, y: 0, width: 100, height: 240 },
  back: { x: 380, y: 0, width: 100, height: 240 },
};
const make = (file) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=red:s=480x240,drawbox=x=180:y=0:w=100:h=240:color=green:t=fill,drawbox=x=280:y=0:w=100:h=240:color=blue:t=fill,drawbox=x=380:y=0:w=100:h=240:color=yellow:t=fill', '-frames:v', '1', file]);
  return file;
};
const spec = (file, round = 3) => ({ ...imageFingerprint(file), width: 480, height: 240, round });

test('layout uses four unchanged source areas, equal body scale, one-third portrait allocation', () => {
  const plan = personLayoutPlan(480, 240, panels);
  assert.equal(plan.split, 160);
  assert.ok(plan.panels[0].target.x + plan.panels[0].target.width <= 160);
  assert.equal(new Set(plan.panels.slice(1).map((p) => p.scale)).size, 1);
  assert.equal(new Set(plan.panels.slice(1).map((p) => p.target.y)).size, 1);
  assert.throws(() => personLayoutPlan(480, 240, { ...panels, front: { ...panels.front, x: 170 } }), /重叠/);
  assert.throws(() => personLayoutPlan(480, 240, { ...panels, side: { ...panels.side, height: 238 } }), /纵向/);
  assert.throws(() => personLayoutPlan(480, 240, { ...panels, back: { ...panels.back, width: 101 } }), /有效源区域/);
});

test('real ffmpeg composition preserves order and source, records exact fingerprint; stale source rejected', () => {
  const dir = path.join(tmp, 'render'); const src = make(path.join(dir, 'original.png'));
  const fp = spec(src); const output = path.join(dir, 'repair', 'board.png');
  const m = relayoutPersonBoard({ sourceFile: src, roundsDirectory: dir, expected: fp, panels, outputFile: output });
  assert.deepEqual(imageFingerprint(src), { size: fp.size, sha256: fp.sha256 });
  assert.equal(imageFingerprint(m.source.snapshot).sha256, fp.sha256);
  const rgb = execFileSync('ffmpeg', ['-v', 'error', '-i', output, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  const colors = m.plan.panels.map((p) => {
    const x = p.target.x + Math.floor(p.target.width / 2), y = p.target.y + Math.floor(p.target.height / 2), offset = (y * 480 + x) * 3;
    return [...rgb.subarray(offset, offset + 3)];
  });
  assert.ok(colors[0][0] > 200 && colors[0][1] < 20);
  assert.ok(colors[1][1] > 100 && colors[1][0] < 20);
  assert.ok(colors[2][2] > 200 && colors[2][0] < 20);
  assert.ok(colors[3][0] > 200 && colors[3][1] > 200);
  assert.throws(() => relayoutPersonBoard({ sourceFile: src, roundsDirectory: dir, expected: { ...fp, sha256: '0'.repeat(64) }, panels, outputFile: path.join(dir, 'other', 'x.png') }), /指纹/);
  assert.throws(() => relayoutPersonBoard({ sourceFile: src, roundsDirectory: dir, expected: fp, panels, outputFile: path.join(tmp, 'escape', 'x.png') }), /输出目录/);
  assert.equal(fs.existsSync(path.join(tmp, 'escape')), false);
});

function setup() {
  const p = C.Projects.create({ name: 'layout-test', auto_script: false });
  const a = C.Assets.create(p.id, { category: 'character', name: '待修人物', voice_ref: 'unchanged.flac' });
  G.mergeGapList(p.id, { items: [{ kind: 'character', name: a.name, requirement: '左1/3面部，右2/3正侧背' }] });
  const gaps = G.getGapList(p.id); gaps.items[0].asset_id = a.id;
  fs.writeFileSync(path.join(C.projectDir(p.id), 'asset_gaps/gaps.json'), JSON.stringify(gaps));
  const file = make(path.join(W.roundsDir(p.id, a.id), 'main_r3.png'));
  W.saveWork(p.id, { running: false, allow: [a.id], items: { [a.id]: { name: a.name, lane: 'person', thread: 'H3·人物', steps: ['main'], stepIdx: 0, step: 'main', status: 'needs_human', round: 3, file, approved: {}, returns: [], history: [] } }, threads: {} });
  return { p, a, file };
}
const waitFor = async (fn) => { for (let i = 0; i < 200; i++) { if (fn()) return true; await new Promise((r) => setTimeout(r, 20)); } return false; };

test('native repair cannot overwrite asset before review; pass adopts source-preserving file and rejects duplicate', async () => {
  const { p, a, file } = setup(); let finish;
  const wait = new Promise((resolve) => { finish = resolve; });
  const deps = { agentId: 'claude', send: async () => assert.fail('must not generate'), runReview: async ({ jobId }) => {
    await wait; const cp = C.Jobs.get(jobId).checkpoint;
    assert.ok(cp.layout_repair.source.snapshot); assert.ok(R.isReviewToolAllowed('view_layout_source'));
    fs.writeFileSync(R.reviewResultPath(p.id, cp), JSON.stringify({ verdict: 'pass' }));
  } };
  const req = { source: spec(file), panels, reason: '只修比例，保留所有像素内容' };
  const r = await A.relayoutPerson(p.id, a.id, req, deps);
  assert.equal(r.status, 'reviewing'); assert.equal(r.round, 4);
  assert.equal(C.Assets.get(a.id).image_path, '');
  await assert.rejects(A.relayoutPerson(p.id, a.id, req, deps), /已停止/);
  finish(); assert.ok(await waitFor(() => W.loadWork(p.id).items[a.id].status === 'passed'));
  const after = C.Assets.get(a.id); assert.ok(after.image_path); assert.equal(after.source, 'ic-layout');
  assert.equal(after.voice_ref, a.voice_ref); assert.equal(imageFingerprint(file).sha256, req.source.sha256);
});

test('review return holds deterministic candidate without blind generation; unknown or busy input leaves state intact', async () => {
  const { p, a, file } = setup(); const req = { source: spec(file), panels, reason: '版面修复' };
  const before = W.loadWork(p.id);
  await assert.rejects(A.relayoutPerson(p.id, a.id, { ...req, source: { ...req.source, round: 1 } }), /轮次/);
  assert.deepEqual(W.loadWork(p.id), before);
  const deps = { agentId: 'claude', send: async () => assert.fail('must not regenerate'), runReview: async ({ jobId }) => {
    const cp = C.Jobs.get(jobId).checkpoint;
    fs.writeFileSync(R.reviewResultPath(p.id, cp), JSON.stringify({ verdict: 'return', return_note: '源图发顶已裁切，排版不能修好' }));
  } };
  await A.relayoutPerson(p.id, a.id, req, deps);
  assert.ok(await waitFor(() => W.loadWork(p.id).items[a.id].status === 'needs_human'));
  assert.equal(C.Assets.get(a.id).image_path, '');
  assert.match(W.loadWork(p.id).items[a.id].note, /版面修复复审未过/);
});

test('repair after early review failure releases only its own lane when review returns or fails', async () => {
  for (const outcome of ['return', 'no_result', 'other_lane_owner']) {
    const { p, a, file } = setup(); const w = W.loadWork(p.id);
    Object.assign(w.items[a.id], { status: 'review_failed', round: 1 });
    w.threads['H3·人物'] = { current: outcome === 'other_lane_owner' ? 'another-asset' : a.id }; W.saveWork(p.id, w);
    const deps = { agentId: 'claude', send: async () => assert.fail('no model retry'), runReview: async ({ jobId }) => {
      if (outcome === 'no_result') throw new Error('review unavailable');
      const cp = C.Jobs.get(jobId).checkpoint;
      fs.writeFileSync(R.reviewResultPath(p.id, cp), JSON.stringify({ verdict: 'return', return_note: '仍需修' }));
    } };
    await A.relayoutPerson(p.id, a.id, { source: spec(file, 1), panels, reason: '仅版面' }, deps);
    assert.ok(await waitFor(() => ['needs_human', 'review_failed'].includes(W.loadWork(p.id).items[a.id].status)));
    assert.equal(W.loadWork(p.id).threads['H3·人物'].current, outcome === 'other_lane_owner' ? 'another-asset' : null);
    assert.equal(C.Assets.get(a.id).image_path, '');
  }
});

function historical() {
  const { p, a, file } = setup();
  const candidate = path.join(W.roundsDir(p.id, a.id), 'main_r1_' + W.outPrefix(a.id, 'main', 1) + '_candidate.png');
  fs.copyFileSync(file, candidate);
  const checkpoint = { assetImageReview: true, asset_id: a.id, work_key: a.id, step: 'main', round: 1, file: candidate };
  const job = C.Jobs.create({ projectId: p.id, type: A.REVIEW_JOB, checkpoint });
  C.Jobs.update(job.id, { status: 'done', finishedAt: Date.now() });
  const w = W.loadWork(p.id);
  Object.assign(w.items[a.id], { round: 2, file: '', status: 'needs_human', history: [
    { action: 'review', step: 'main', round: 1, verdict: 'return', job: job.id },
    { action: 'cancel', step: 'main', round: 2, prefix: W.outPrefix(a.id, 'main', 2) },
  ] });
  w.voided_prefixes = [W.outPrefix(a.id, 'main', 2), W.outPrefix(a.id, 'main', 10)];
  W.saveWork(p.id, w);
  return { p, a, candidate, job, w, req: { source: { ...spec(candidate, 2), candidate_review_job: job.id }, panels, reason: '取消r2后仅重排已实看r1' } };
}

test('native history selector restores reviewed r1 after r2 cancellation, records provenance and still requires fresh full-board review', async () => {
  const { p, a, candidate, job, req } = historical(); let finish;
  const wait = new Promise((r) => { finish = r; });
  const deps = { agentId: 'claude', send: async () => assert.fail('no generation'), runReview: async ({ jobId }) => {
    await wait;
    const cp = C.Jobs.get(jobId).checkpoint;
    assert.equal(cp.layout_repair.candidate_review_job, job.id);
    assert.equal(cp.layout_repair.source_round, 1);
    assert.equal(cp.layout_repair.source.file, candidate);
    fs.writeFileSync(R.reviewResultPath(p.id, cp), JSON.stringify({ verdict: 'return', return_note: '人工继续核版面' }));
  } };
  const result = await A.relayoutPerson(p.id, a.id, req, deps);
  assert.equal(result.round, 3, 'new round follows current r2, not selected r1');
  assert.equal(result.layout.candidate_review_job, job.id);
  assert.equal(result.layout.source_round, 1);
  assert.equal(C.Assets.get(a.id).image_path, '');
  const entry = W.loadWork(p.id).items[a.id].history.find((h) => h.action === 'layout_repair');
  assert.equal(entry.candidate_review_job, job.id); assert.equal(entry.source_round, 1);
  assert.equal(imageFingerprint(candidate).sha256, req.source.sha256);
  finish(); assert.ok(await waitFor(() => W.loadWork(p.id).items[a.id].status === 'needs_human'));
  assert.equal(C.Assets.get(a.id).image_path, '');
});

test('history selector rejects broken ownership/terminal/round chains, voided sources, outside paths and stale fingerprints without changing work', async () => {
  const { p, a, candidate, job, w, req } = historical();
  const originalJob = C.Jobs.get(job.id);
  const outside = path.join(tmp, 'not-this-asset.png'); fs.copyFileSync(candidate, outside);
  const otherDir = path.join(tmp, 'foreign-rounds'); fs.mkdirSync(otherDir, { recursive: true });
  fs.copyFileSync(candidate, path.join(otherDir, 'image.png'));
  const linkedDir = path.join(W.roundsDir(p.id, a.id), 'external-link');
  fs.symlinkSync(otherDir, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');
  const cases = [
    ['wrong project', { job: { projectId: 'other-project' } }],
    ['wrong job type', { job: { type: 'asset-image-dispatch' } }],
    ['running', { job: { status: 'running', finishedAt: null } }],
    ['failed', { job: { status: 'failed' } }],
    ['wrong asset', { cp: { asset_id: 'other-asset' } }],
    ['wrong work key', { cp: { work_key: a.id + '#A' } }],
    ['wrong step', { cp: { step: 'A' } }],
    ['wrong round', { cp: { round: 2 } }],
    ['not native review', { cp: { assetImageReview: false } }],
    ['no review receipt', { work: (x) => { x.items[a.id].history[0].action = 'review_start'; } }],
    ['receipt round disagrees', { work: (x) => { x.items[a.id].history[0].round = 2; } }],
    ['void prefix', { work: (x) => { x.voided_prefixes.push(W.outPrefix(a.id, 'main', 1)); } }],
    ['cancel history', { work: (x) => { x.items[a.id].history.push({ action: 'cancel', step: 'main', round: 1 }); } }],
    ['external file', { cp: { file: outside } }],
    ['external realpath through own directory', { cp: { file: path.join(linkedDir, 'image.png') } }],
    ['missing file', { cp: { file: path.join(W.roundsDir(p.id, a.id), 'missing.png') } }],
    ['current round mismatch', { source: { round: 1 } }],
    ['wrong SHA', { source: { sha256: '0'.repeat(64) } }],
    ['wrong size', { source: { size: req.source.size + 1 } }],
    ['wrong dimensions', { source: { width: 481 } }],
  ];
  for (const [name, change] of cases) {
    const work = structuredClone(w); change.work?.(work); W.saveWork(p.id, work);
    C.Jobs.update(job.id, { ...originalJob, ...change.job, checkpoint: { ...originalJob.checkpoint, ...change.cp } });
    const before = W.loadWork(p.id);
    await assert.rejects(A.relayoutPerson(p.id, a.id, { ...req, source: { ...req.source, ...change.source } }, {
      send: async () => assert.fail('no generation'), runReview: async () => assert.fail('no review for invalid selection'),
    }), undefined, name);
    assert.deepEqual(W.loadWork(p.id), before, name);
    assert.equal(C.Assets.get(a.id).image_path, '', name);
  }
});
