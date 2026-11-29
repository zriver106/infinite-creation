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
