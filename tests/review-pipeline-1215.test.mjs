// 重出流水线（总导 12-15）：上一镜出完片进验收，GPU 就出下一镜；本镜要读上一镜选中片的（接力镜）等上一镜验收落定。
// 验收漏答的项不算硬项没过。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-pipe-'));
let RN; let RF; let core;
before(async () => {
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
  process.env.IC_DATA_DIR = path.join(tmp, 'data');
  process.env.IC_CONFIG = cfgPath;
  RN = await import('../lib/core/review-notes.js');
  RF = await import('../lib/agent/review-fix.js');
  core = await import('../lib/core/index.js');
});

function setup(name, { dependsOn = {}, failFirst = new Set() } = {}) {
  const p = core.Projects.create({ name, auto_script: false });
  core.Chapters.create(p.id, { title: '第9章', script: 'x' });
  const shots = [1, 2, 3, 4].map((i) => core.Shots.create(p.id, { chapter: '第9章', idx: i, visual: '近景。', video_prompt: 'x', video_path: 'shots/old' + i + '.mp4' }));
  RN.addReviewNotes(p.id, shots.map((s) => ({ chapter: '第9章', idx: s.idx, text: '人数跳变', level: 'B' })), core.Shots.list(p.id));
  const qaDir = path.join(tmp, 'qa-' + name); fs.mkdirSync(qaDir, { recursive: true });
  const ev = []; const tries = new Map(); let n = 0;
  const byId = new Map(shots.map((s) => [s.id, s]));
  const deps = {
    rewrittenIds: async () => shots.map((s) => s.id),
    submitPromptWrite: async () => ({ job: { id: 'w' } }),
    startRegenerate: async ({ shotId }) => {
      const s = byId.get(shotId); n += 1; const t = (tries.get(s.idx) || 0) + 1; tries.set(s.idx, t);
      ev.push('render' + s.idx);
      const v = core.ShotVideos.create(p.id, shotId, { idx: n, video_path: 'shots/n' + n + '.mp4' });
      const ok = !(failFirst.has(s.idx) && t === 1);
      // 验收 40ms 后才出结果（模拟出完片后的验收时间）
      setTimeout(() => { ev.push('qa' + s.idx); fs.writeFileSync(path.join(qaDir, v.id + '.json'), JSON.stringify(ok ? { verdict: 'pass', items: [] } : { verdict: 'fail', items: [{ key: 'crowd', ok: false, note: '多一人' }], failed: ['人数：多一人'] })); }, 40);
      return { id: 'r' + n };
    },
    getJob: () => ({ status: 'done' }), wait: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    qaFile: (_p, cand) => path.join(qaDir, cand + '.json'),
    unavailable: async () => '', qa: async () => null, exportChapter: async () => ({}), staleLeadIns: () => [],
    readyToExport: async () => ({ action: 'export' }),
    prevDependency: (_pid, shot) => (dependsOn[shot.idx] ? { wait: true, prev_id: shots[dependsOn[shot.idx] - 1].id, why: '接力' } : { wait: false, prev_id: '', why: '独立' }),
  };
  const run = async () => {
    const { job } = RF.startReviewFix({ projectId: p.id, chapter: '第9章', exportAfter: false, ruleOnly: false, deps });
    for (let i = 0; i < 600; i++) { const j = core.Jobs.get(job.id); if (['done', 'failed', 'cancelled'].includes(j.status)) return j; await new Promise((r) => setTimeout(r, 10)); }
    return core.Jobs.get(job.id);
  };
  return { p, shots, ev, run };
}

test('独立镜：上一镜验收时就出下一镜；结果按镜号落账、都选用', async () => {
  const x = setup('独立');
  const j = await x.run();
  assert.equal(j.status, 'done', j.error);
  assert.ok(x.ev.indexOf('render2') < x.ev.indexOf('qa1'), '第2镜在第1镜验收出结果前就开出：' + x.ev.join(','));
  assert.match(j.detail, /1 选用；2 选用；3 选用；4 选用/);
  for (const s of x.shots) assert.ok(core.ShotVideos.listByShot(s.id).some((v) => v.selected), '第' + s.idx + '镜选用了新片');
  // 同时在途不超过 2：出第 n 镜时，第 n-2 镜一定已验收完
  for (let k = 3; k <= 4; k++) assert.ok(x.ev.indexOf('qa' + (k - 2)) < x.ev.indexOf('render' + k), '在途最多 2 镜：' + x.ev.join(','));
});

test('接力镜：第3镜接第2镜的片，等第2镜验收落定（含重出）再出', async () => {
  const x = setup('接力', { dependsOn: { 3: 2 }, failFirst: new Set([2]) });
  const j = await x.run();
  assert.equal(j.status, 'done', j.error);
  const lastQa2 = x.ev.lastIndexOf('qa2');
  assert.ok(x.ev.indexOf('render3') > lastQa2, '第3镜等第2镜第二条验收完才出：' + x.ev.join(','));
  assert.equal(x.ev.filter((e) => e === 'render2').length, 2, '第2镜第一条没过，重出一条');
  assert.match(j.detail, /2 选用/);
});

test('验收漏答的项补问一次：答了按答的判，还没答记看不清放行并标出来', async () => {
  const CQ = await import('../lib/agent/clip-qa.js');
  const base = { verdict: 'fail', items: [{ key: 'blocking', ok: true, note: '' }, { key: 'crowd', ok: false, note: CQ.MISSING_NOTE }, { key: 'duplicates', ok: false, note: CQ.MISSING_NOTE }], failed: [] };
  const asked = [];
  // 补问只答了 crowd（多一人），duplicates 还是没答
  const chat = async (_cfg, msgs) => { asked.push(JSON.stringify(msgs).includes('补问')); return { content: JSON.stringify({ items: [{ key: 'crowd', ok: false, note: '多一人' }] }) }; };
  const r = await CQ.reaskMissing({ cfg: {} }, base, '验收', [], { chat });
  assert.deepEqual(asked, [true], '只补问一次');
  assert.equal(r.items.find((x) => x.key === 'crowd').note, '多一人');
  assert.equal(r.items.find((x) => x.key === 'crowd').ok, false, '补问答出的真问题照样不过');
  const d = r.items.find((x) => x.key === 'duplicates');
  assert.equal(d.ok, true); assert.equal(d.unanswered, true); assert.match(d.note, /看不清/);
  assert.deepEqual(r.unanswered, ['duplicates']);
  assert.equal(r.verdict, 'fail'); assert.equal(RF.acceptQa(r).ok, false);
  // 补问也调不通：漏答项全记看不清、不拦
  const r2 = await CQ.reaskMissing({ cfg: {} }, base, '验收', [], { chat: async () => { throw new Error('down'); } });
  assert.deepEqual(r2.unanswered, ['crowd', 'duplicates']); assert.equal(r2.verdict, 'pass');
  // 没漏答的不补问
  let n = 0; const r3 = await CQ.reaskMissing({ cfg: {} }, { verdict: 'pass', items: [{ key: 'crowd', ok: true, note: '' }] }, '验收', [], { chat: async () => { n += 1; return { content: '{}' }; } });
  assert.equal(n, 0); assert.equal(r3.verdict, 'pass');
});
