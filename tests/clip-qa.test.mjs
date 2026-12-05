// 出片后抽帧验收（12-04 V2 EP16/17 一致性复盘）：没有站位表的镜也验；加服装、切回同地点两项。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-qa-'));
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');

const A = { s1: { id: 's1', parent_id: '' }, s2: { id: 's2', parent_id: 's1' }, s9: { id: 's9', parent_id: '' },
  c1: { id: 'c1', name: '何启航·深灰Polo', description: '深灰短袖Polo衫，深藏青长裤' } };
const get = (id) => A[id] || null;

test('切回同一地点：场景资产同根（宴中满座是包厢的子资产）算同一地点，取本章前面最近的一镜', async () => {
  const { prevSameLocationShot } = await import('../lib/agent/clip-qa.js');
  const shots = [
    { id: 'a', chapter: '第17章', idx: 9, scene_ids: ['s1'], status: 'done' },
    { id: 'b', chapter: '第17章', idx: 12, scene_ids: ['s9'], status: 'done' },
    { id: 'c', chapter: '第17章', idx: 20, scene_ids: ['s2'], status: 'done' },
    { id: 'd', chapter: '第17章', idx: 22, scene_ids: ['s2'], status: 'obsolete' },
    { id: 'x', chapter: '第16章', idx: 30, scene_ids: ['s2'], status: 'done' },
  ];
  const cur = { id: 'e', chapter: '第17章', idx: 23, scene_ids: ['s2'] };
  assert.equal(prevSameLocationShot(cur, shots, get).id, 'c');
  assert.equal(prevSameLocationShot({ ...cur, idx: 10 }, shots, get).id, 'a');
  assert.equal(prevSameLocationShot({ ...cur, idx: 9 }, shots, get), null);
  assert.equal(prevSameLocationShot({ ...cur, scene_ids: [] }, shots, get), null);
});

test('验收项：有服装才验服装，有对照帧才验切回；缺项算不过', async () => {
  const { qaKeysFor, qaPrompt, normalizeQa } = await import('../lib/agent/clip-qa.js');
  assert.deepEqual(qaKeysFor({ space: 'x' }), ['blocking', 'landmarks', 'crowd', 'duplicates']);
  const spec = { visual: '主桌，方芸起身', costumes: ['何启航·深灰Polo：深灰短袖Polo衫'], costumeImages: 1, cutback: '第20镜' };
  const keys = qaKeysFor(spec);
  assert.deepEqual(keys, ['blocking', 'landmarks', 'crowd', 'duplicates', 'costume', 'cutback']);
  const p = qaPrompt(spec);
  assert.match(p, /没有站位表/); assert.match(p, /深灰Polo/); assert.match(p, /第20镜中帧/); assert.match(p, /胸牌/); assert.match(p, /菜和道具/);
  const r = normalizeQa({ items: [{ key: 'costume', ok: false, note: '中帧何启航 Polo 变灰绿' }, ...['blocking', 'landmarks', 'crowd', 'duplicates', 'cutback'].map((key) => ({ key, ok: true }))] }, keys);
  assert.equal(r.verdict, 'fail'); assert.deepEqual(r.failed, ['服装：中帧何启航 Polo 变灰绿']);
  assert.equal(normalizeQa({ items: [] }, keys).items.length, 6);
});

test('没有空间段（没走多视角、没站位表）也验，并带上服装和切回对照帧', async () => {
  const { qaClip } = await import('../lib/agent/clip-qa.js');
  const { projectDir } = await import('../lib/core/index.js');
  const pid = 'p-qa';
  const dir = projectDir(pid); fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'shots', 'cur.mp4'), 'x'); fs.writeFileSync(path.join(dir, 'shots', 'prev.mp4'), 'x');
  const shot = { id: 'e', chapter: '第16章', idx: 16, scene_ids: ['s2'], costume_ids: ['c1'], visual: '门口桌近景，江澈和何启航', duration: 8 };
  const shots = [{ id: 'c', chapter: '第16章', idx: 13, scene_ids: ['s1'], status: 'done', duration: 6 }, shot];
  let sent = null; const seenAt = [];
  const out = await qaClip({ projectId: pid, cfg: {} }, shot, 'shots/cur.mp4', 'cand1', [], {
    probe: async () => ({ duration: 8 }),
    extract: async (src, f, o) => { seenAt.push(path.basename(src) + '@' + o.atSec); fs.writeFileSync(f, Buffer.from([0xff, 0xd8, 0xff, 0xd9])); },
    getAsset: get, listShots: () => shots, selectedForShot: (id) => (id === 'c' ? { video_path: 'shots/prev.mp4' } : null),
    chat: async (cfg, msgs) => { sent = msgs; return { content: JSON.stringify({ items: ['blocking', 'landmarks', 'crowd', 'duplicates', 'costume', 'cutback'].map((key) => ({ key, ok: key !== 'costume', note: key === 'costume' ? 'Polo 偏绿' : '' })) }) }; },
  });
  assert.ok(out, '没有空间段也要验');
  assert.equal(out.basis, 'visual'); assert.equal(out.cutback_idx, 13); assert.equal(out.verdict, 'fail');
  assert.ok(seenAt.includes('prev.mp4@4'), seenAt.join(','));
  const txt = JSON.stringify(sent);
  assert.match(txt, /门口桌近景/); assert.match(txt, /深灰短袖Polo衫/); assert.match(txt, /第13镜中帧/);
});

test('重复项按具名名单数；群演句没带着装排除会被找出来', async () => {
  const { qaPrompt } = await import('../lib/agent/clip-qa.js');
  const p = qaPrompt({ visual: 'v', cast: ['江澈（白T短裤装）', '何启航（同学聚会装）'] });
  assert.match(p, /本镜具名人物共 2 人：江澈（白T短裤装）；何启航（同学聚会装）/);
  assert.match(p, /没有名字的群演彼此长得像/);
  const { unlockedCrowdSentences } = await import('../lib/agent/prompt-write-mcp.js');
  const t = 'Exactly one person in the frame wears an orange T-shirt. Several other adult guests sit on the far side of the table. About fifty other guests sit at the other tables, none of them wears an orange T-shirt. Exactly four people are in this shot. Nobody passes through other people.';
  assert.deepEqual(unlockedCrowdSentences(t), ['Several other adult guests sit on the far side of the table.']);
});
