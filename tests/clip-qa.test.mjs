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
  // 屏幕插入镜不当切回对照（12-14 拿 12-13 的手机卡当对照帧）
  assert.equal(prevSameLocationShot(cur, [...shots, { id: 'u', chapter: '第17章', idx: 21, scene_ids: ['s2'], status: 'done', mode: 'ui_insert' }], get).id, 'c');
});

test('验收项：有服装才验服装，有对照帧才验切回；缺项算不过', async () => {
  const { qaKeysFor, qaPrompt, normalizeQa } = await import('../lib/agent/clip-qa.js');
  assert.deepEqual(qaKeysFor({ space: 'x' }), ['blocking', 'landmarks', 'crowd', 'duplicates', 'skin', 'hazard', 'panel']);
  assert.ok(!qaKeysFor({ space: 'x', uiInsert: true }).includes('panel'), '插入镜不验空面板');
  const spec = { visual: '主桌，方芸起身', costumes: ['何启航·深灰Polo：深灰短袖Polo衫'], costumeImages: 1, cutback: '第20镜' };
  const keys = qaKeysFor(spec);
  assert.deepEqual(keys, ['blocking', 'landmarks', 'crowd', 'duplicates', 'costume', 'cutback', 'skin', 'hazard', 'panel']);
  const p = qaPrompt(spec);
  assert.match(p, /没有站位表/); assert.match(p, /深灰Polo/); assert.match(p, /第20镜中帧/); assert.match(p, /胸牌/); assert.match(p, /菜和道具/);
  const r = normalizeQa({ items: [{ key: 'costume', ok: false, note: '中帧何启航 Polo 变灰绿' }, ...['blocking', 'landmarks', 'crowd', 'duplicates', 'cutback', 'skin', 'hazard', 'panel'].map((key) => ({ key, ok: true }))] }, keys);
  assert.equal(r.verdict, 'fail'); assert.deepEqual(r.failed, ['服装：中帧何启航 Polo 变灰绿']);
  assert.equal(normalizeQa({ items: [] }, keys).items.length, 9);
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
assert.equal(unlockedCrowdSentences(t).length, 2, '只有泛称、只有否定句都要提醒');
  assert.deepEqual(unlockedCrowdSentences('In the far background five adult guests sit at other tables: a man in a pale yellow shirt, a woman in a wine-red top, a man in a brown checked shirt; none of them wears a white T-shirt.'), []);
  assert.equal(unlockedCrowdSentences('In the far background sit several other guests, adults in casual clothes; none of them wears an orange T-shirt or a black polo.').length, 1, '否定句里的颜色不算写清');
});

test('抽帧：0.3 秒起每 2 秒一帧加结尾；提示里帧数和服装图序号跟着变', async () => {
  const { qaFrameTimes, qaPrompt } = await import('../lib/agent/clip-qa.js');
  assert.deepEqual(qaFrameTimes(13), [0.3, 2.3, 4.3, 6.3, 8.3, 10.3, 12.3]);
  assert.deepEqual(qaFrameTimes(14), [0.3, 2.3, 4.3, 6.3, 8.3, 10.3, 12.3, 13.7]);
  assert.deepEqual(qaFrameTimes(0.4), [0.2]);
  const p = qaPrompt({ visual: 'v', cast: ['江澈'], costumes: ['白T'], costumeImages: 1, frameTimes: qaFrameTimes(13) });
  assert.match(p, /前 7 张是同一条成片/); assert.match(p, /第 8 张起 1 张是服装参考图/);
});

test('重复人清单：只看选用片，分清同一人和同款衣服，旧验收没分也列出', async () => {
  const { duplicateFlags, normalizeQa } = await import('../lib/agent/clip-qa.js');
  const qa = (items) => normalizeQa({ items });
  const files = { v1: qa([{ key: 'duplicates', ok: false, kind: 'person', note: '两个江澈' }]), v2: qa([{ key: 'duplicates', ok: true }]), v3: qa([{ key: 'duplicates', ok: false, note: '旧验收' }]), v4: qa([]) };
  const shots = [['s3', 3, 'v3'], ['s1', 1, 'v1'], ['s2', 2, 'v2'], ['s4', 4, 'v4'], ['s5', 5, null]].map(([id, idx, v]) => ({ id, idx, chapter: '第1章', status: 'done', v }));
  const r = duplicateFlags('p', { shots, selectedForShot: (id) => { const s = shots.find((x) => x.id === id); return s.v ? { id: s.v } : null; }, read: (v) => files[v] });
  assert.deepEqual(r.map((x) => [x.idx, x.kind, x.note]), [[1, 'person', '两个江澈'], [3, '', '旧验收']]);
});

test('重复：逐帧数到两个以上却判「过」，以人数为准改成没过', async () => {
  const { normalizeQa } = await import('../lib/agent/clip-qa.js');
  const d = (x) => normalizeQa({ items: [{ key: 'duplicates', ...x }] }, ['duplicates']).items[0];
  assert.equal(d({ ok: true, counts: [{ frame: 2, name: '江澈', n: 2 }] }).ok, false);
  assert.match(d({ ok: true, counts: [{ frame: 2, name: '江澈', n: 2 }] }).note, /第 2 帧有 2 个人穿着和江澈同款/);
  assert.equal(d({ ok: true, counts: [] }).ok, true);
});

test('同场背景人衣着：取同一地点、离得最近的镜，带上一章；具名人物和别的地点不取', async () => {
  const { sceneBackgroundPeople } = await import('../lib/agent/prompt-write-mcp.js');
  const mk = (id, chapter, idx, scene, video_prompt) => ({ id, chapter, idx, scene_ids: [scene], scene_name: '', status: 'done', video_prompt });
  const list = [
    mk('a', '第1章', 9, 'hall', 'On the sofa sit a woman in a beige top and a middle-aged man in a grey shirt.'),
    mk('b', '第2章', 1, 'street', 'A man in a red shirt passes.'),
    mk('c', '第2章', 2, 'hall', '__MINIMAX_H3_REF_1__ is a man in a white T-shirt. A relative in a brown checked shirt supports a patient in a dark grey polo.'),
    mk('d', '第2章', 3, 'hall', ''),
  ];
  const r = sceneBackgroundPeople(list[3], list);
  assert.deepEqual(r.map((x) => x.shot), ['第2章第2镜', '第1章第9镜']);
  assert.match(r[0].text, /brown checked shirt/);
});

test('12-12 新验收项：认人、画面字、肤色、说话人；静止本机算；随机问题记审片意见', async () => {
  const m = await import('../lib/agent/clip-qa.js');
  const shot = { id: 's1', idx: 3, chapter: '第13章', visual: '手机特写。【必见：「余额 4,736,218.50元」】', dialogue: '江澈：多少？\n许曼宁（心声）：别问了' };
  const spec = { faceImages: 2, faceNames: ['江澈', '许曼宁'], mustSee: m.mustSeeOfShot(shot), lines: m.dialogueLinesOfShot(shot), frameTimes: [0.3, 2.3] };
  assert.deepEqual(spec.mustSee, ['余额 4,736,218.50元']);
  assert.deepEqual(m.qaKeysFor(spec), ['blocking', 'landmarks', 'crowd', 'duplicates', 'identity', 'text', 'skin', 'hazard', 'speaker', 'lipsync', 'eyeline_camera_stare', 'panel']);
  const p = m.qaPrompt(spec); assert.match(p, /江澈、许曼宁/); assert.match(p, /4,736,218\.50/); assert.match(p, /涂了一层色块/); assert.match(p, /许曼宁（心声）/);
  const spans = await m.freezeSpans('x.mp4', { run: async () => '[freezedetect] lavfi.freezedetect.freeze_start: 1.2\n[freezedetect] lavfi.freezedetect.freeze_duration: 7.5\n[freezedetect] lavfi.freezedetect.freeze_start: 9' });
  assert.deepEqual(spans, [{ start: 1.2, dur: 7.5 }, { start: 9, dur: null }]);
  const r = { verdict: 'fail', items: [{ key: 'skin', ok: false, note: '2.3 秒江澈脸上一块红' }, { key: 'blocking', ok: false, note: '站错' }, { key: 'duplicates', ok: false, kind: 'clothes', note: '撞衫' }] };
  const added = []; const deps = { selectedForShot: () => ({ id: 'c1' }), add: (pid, items) => { added.push(...items); return { added: items }; } };
  m.noteQaFailures('p', shot, 'c1', r, deps);
  assert.equal(added.length, 1); assert.match(added[0].text, /^成片验收（候选 c1）：肤色：2\.3 秒/); assert.doesNotMatch(added[0].text, /站错|撞衫/); assert.equal(added[0].source, 'clip-qa');
  assert.equal(m.noteQaFailures('p', shot, 'c2', r, deps), null);
});

test('验收服装项带上提示词里此刻穿戴的变化（12-28 口罩已摘下）', async () => {
  const { wearNowOf } = await import('../lib/agent/clip-qa.js');
  const p = '__MINIMAX_H3_REF_1__ is Jiang Che: plain black baseball cap, white T-shirt; his face mask is off and in his pocket. He drives off.';
  assert.equal(wearNowOf(p).length, 1);
  assert.match(wearNowOf(p)[0], /mask is off/);
  assert.equal(wearNowOf('He turns off the engine.').length, 0);
});

test('承接上一镜的候选：验收从导出剪点之后抽帧，时间按剪后算（12-13 第22章）', async () => {
  const { qaClip } = await import('../lib/agent/clip-qa.js');
  const { projectDir } = await import('../lib/core/index.js');
  const pid = 'p-qa-lead';
  const dir = projectDir(pid); fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'shots', 'c.mp4'), 'x');
  const shot = { id: 'L', chapter: '第22章', idx: 2, scene_ids: [], costume_ids: [], visual: '江澈近景', duration: 8 };
  const seenAt = []; let sent = null;
  await qaClip({ projectId: pid, cfg: {} }, shot, 'shots/c.mp4', 'candL', [], {
    probe: async () => ({ duration: 9, fps: 24 }), getVideo: () => ({ lead_in_frames: 24 }),
    extract: async (src, f, o) => { seenAt.push(o.atSec); fs.writeFileSync(f, Buffer.from([0xff, 0xd8, 0xff, 0xd9])); },
    getAsset: () => null, listShots: () => [shot], selectedForShot: () => null,
    chat: async (cfg, msgs) => { sent = msgs; return { content: JSON.stringify({ items: [{ key: 'blocking', ok: true }], verdict: 'pass' }) }; },
  });
  assert.equal(seenAt[0], 1.3, seenAt.join(','));
  assert.match(JSON.stringify(sent), /0\.3 秒/);
});

test('心声嘴动：心声那几秒连拍 6 帧（0.3 秒），判据是张合交替两次以上（总导 12-13 空跑 14-9、7-18 漏判）', async () => {
  const m = await import('../lib/agent/clip-qa.js');
  assert.deepEqual(m.lipBurstTimes('0-4s：走进来｜4-10s：江澈坐下，四百七十多万在心里过了一遍', 10, ['江澈（心声）：四百七十多万。']), [6.3, 6.5, 6.7, 6.9, 7.1, 7.3, 7.5, 7.7]);
  assert.equal(m.lipBurstTimes('', 3, ['江澈（心声）：好。']).length, 13);
  assert.deepEqual(m.lipBurstTimes('', 0, []), []);
  const p = m.qaPrompt({ lines: ['江澈（心声）：四百七十多万。'], lipBurst: [6.25, 6.55], frameTimes: [0.3, 6.25, 6.55] });
  assert.match(p, /连拍/); assert.match(p, /交替两次以上/); assert.match(p, /mouth/);
  const n = m.normalizeQa({ items: [{ key: 'lipsync', ok: false, mouth: '闭闭闭闭闭', note: '没动' }] }, ['lipsync']);
  assert.equal(n.items[0].ok, true);
  assert.equal(m.normalizeQa({ items: [{ key: 'lipsync', ok: true, mouth: '开开闭闭开开', note: '' }] }, ['lipsync']).items[0].ok, false);
  assert.equal(m.normalizeQa({ items: [{ key: 'lipsync', ok: true, mouth: '闭开开开', note: '' }] }, ['lipsync']).items[0].ok, true);
});

test('短片至少三帧：3 秒片抽头、中、尾（总导 12-13 4-23 只抽两帧）', async () => {
  const m = await import('../lib/agent/clip-qa.js');
  assert.deepEqual(m.qaFrameTimes(3.04), [0.3, 1.52, 2.74]);
  assert.deepEqual(m.qaFrameTimes(10).slice(0, 2), [0.3, 2.3]);
  assert.ok(m.qaFrameTimes(10).length >= 5);
});

test('人数项三取二：只改人数项，别的项不动（总导 12-13）', async () => {
  const m = await import('../lib/agent/clip-qa.js');
  const res = { verdict: 'fail', items: [{ key: 'crowd', ok: false, note: '空座有人坐' }, { key: 'blocking', ok: true, note: '' }], failed: [] };
  const a = m.voteCrowd(res, [{ key: 'crowd', ok: true, note: '没问题' }, { key: 'crowd', ok: true, note: '没问题2' }]);
  assert.equal(a.items[0].ok, true); assert.match(a.items[0].note, /3 次里 2 次过/); assert.equal(a.verdict, 'pass');
  const b = m.voteCrowd(res, [{ key: 'crowd', ok: false, note: '空座有人坐2' }, { key: 'crowd', ok: true, note: '' }]);
  assert.equal(b.items[0].ok, false); assert.equal(b.items[1].ok, true); assert.equal(b.verdict, 'fail');
  assert.equal(m.voteCrowd(res, []), res);
});

test('重复项三取二；撞衫（12-14 起）和同一人两次都硬拦；兜底同硬项时没撞衫的先（总导 12-13 A+B）', async () => {
  const m = await import('../lib/agent/clip-qa.js');
  const rf = await import('../lib/agent/review-fix.js');
  const base = { verdict: 'fail', items: [{ key: 'duplicates', ok: false, kind: 'clothes', note: '路人同款' }, { key: 'blocking', ok: true, note: '' }], failed: [] };
  const v = m.voteItem(base, [{ key: 'duplicates', ok: true, note: '' }, { key: 'duplicates', ok: true, note: '' }], 'duplicates');
  assert.equal(v.items[0].ok, true);
  const v2 = m.voteItem(base, [{ key: 'duplicates', ok: false, kind: 'person', note: '江澈两次' }, { key: 'duplicates', ok: true, note: '' }], 'duplicates');
  assert.equal(v2.items[0].ok, false); assert.equal(v2.items[0].kind, 'person');
  const clash = { verdict: 'fail', items: [{ key: 'duplicates', ok: false, kind: 'clothes', note: '路人同款' }], failed: ['重复：路人同款'] };
  assert.equal(rf.acceptQa(clash).ok, false, '12-14 总导：群演穿主角同款同色恢复成硬项');
  assert.equal(rf.acceptQa({ verdict: 'fail', items: [{ key: 'duplicates', ok: false, kind: 'person', note: '两次' }], failed: ['x'] }).ok, false);
  const c1 = { id: 'a', idx: 2, qa: clash };
  const c2 = { id: 'b', idx: 1, qa: { verdict: 'fail', items: [{ key: 'blocking', ok: false, note: '' }, { key: 'cutback', ok: false, note: '' }], failed: [] } };
  assert.equal(rf.rankCandidates([c1, c2])[0].c.id, 'b');
});

test('clip-qa：lead_in_frames > 0 接缝跳变记入 hazard 硬项并触发 review-fix / 整章重抽拦截；直接切豁免', async () => {
  const { qaClip, chapterHardFailures } = await import('../lib/agent/clip-qa.js');
  const rf = await import('../lib/agent/review-fix.js');
  const { projectDir } = await import('../lib/core/index.js');
  const pid = 'p-qa-seam';
  const dir = projectDir(pid);
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'shots', 'seam.mp4'), 'x');
  const baseDeps = {
    probe: async () => ({ duration: 8, fps: 24 }),
    getVideo: () => ({ lead_in_frames: 22 }),
    extract: async (src, f) => { fs.writeFileSync(f, Buffer.from([0xff, 0xd8, 0xff, 0xd9])); },
    getAsset: () => null,
    listShots: () => [],
    selectedForShot: () => null,
    noCache: true,
    chat: async () => ({ content: JSON.stringify({ items: [{ key: 'blocking', ok: true }, { key: 'landmarks', ok: true }, { key: 'crowd', ok: true }, { key: 'duplicates', ok: true }, { key: 'skin', ok: true }, { key: 'hazard', ok: true }, { key: 'panel', ok: true }], verdict: 'pass' }) }),
  };
  // 1) 同一镜头继续且接缝跳变 -> hazard 置 false，硬项拦下
  const shotCont = { id: 's22', chapter: '第6章', idx: 22, scene_ids: [], costume_ids: [], visual: '同一镜头继续，江澈转身。', duration: 8 };
  const rBad = await qaClip({ projectId: pid, cfg: {} }, shotCont, 'shots/seam.mp4', 'candBad', [], {
    ...baseDeps,
    checkSeam: async () => ({ ok: false, skipped: false, seamMse: 11347.1, motionMse: 12.6, frames: 22, threshold: 2200, ratio: 4, reason: '承接接缝跳变（第21→22帧 MSE=11347.1，正常运动 MSE=12.6，阈值 2200）' }),
  });
  assert.equal(rBad.verdict, 'fail');
  assert.equal(rBad.items.find((x) => x.key === 'hazard').ok, false);
  assert.match(rBad.items.find((x) => x.key === 'hazard').note, /承接接缝跳变/);
  assert.equal(rf.acceptQa(rBad).ok, false);
  assert.ok(chapterHardFailures(rBad).some((x) => x.key === 'hazard'));
  // 2) 首段明确「直接切」-> 豁免接缝检查
  let called = false;
  const shotCut = { ...shotCont, id: 's22c', visual: '直接切。江澈转身。' };
  const rCut = await qaClip({ projectId: pid, cfg: {} }, shotCut, 'shots/seam.mp4', 'candCut', [], {
    ...baseDeps,
    checkSeam: async () => { called = true; return { ok: false, skipped: false, seamMse: 9000, motionMse: 10 }; },
  });
  assert.equal(called, false);
  assert.equal(rCut.verdict, 'pass');
  // 3) 接缝正常 -> 通过
  const rOk = await qaClip({ projectId: pid, cfg: {} }, shotCont, 'shots/seam.mp4', 'candOk', [], {
    ...baseDeps,
    checkSeam: async () => ({ ok: true, skipped: false, seamMse: 12.1, motionMse: 9.8, frames: 22, threshold: 2200, ratio: 4 }),
  });
  assert.equal(rOk.verdict, 'pass');
  assert.equal(rOk.lead_in_seam.ok, true);
});

test('clip-qa：片头旧底板短闪切未裁切记入 hazard 硬项；已裁足量不报；hazard 含参考图/设定板漏入正片一票否决条款且视频提示词清理设定板词', async () => {
  const { qaClip, qaPrompt, chapterHardFailures } = await import('../lib/agent/clip-qa.js');
  const { stripSheetTermsForVideoPrompt, fallbackVideoPrompt } = await import('../lib/core/prompts.js');
  const { projectDir } = await import('../lib/core/index.js');
  // 1) hazard 验收提示含参考图/设定板/灰白棚拍/身高体重一票否决项
  const hp = qaPrompt({ visual: '何启航走进大堂' });
  assert.match(hp, /⑥参考图\/设定板漏入正片/);
  assert.match(hp, /三视图\/四视图/);
  assert.match(hp, /灰白纯色棚拍背景/);
  assert.match(hp, /身高\/体重/);
  // 2) fallbackVideoPrompt 与 stripSheetTermsForVideoPrompt 绝不往视频提示词注入「三视图/设定板/九宫格/道具板」
  const dirty = '何启航：服装设定板（左 1/3 面部特写＋右 2/3 正、侧、背三视图，比例一致，白底或浅灰底）。橙色短袖T恤。';
  const cleaned = stripSheetTermsForVideoPrompt(dirty);
  assert.doesNotMatch(cleaned, /三视图|四视图|设定板|白底|浅灰底/);
  assert.match(cleaned, /橙色短袖T恤/);
  const fp = fallbackVideoPrompt({
    references: [{ label: '何启航（人物三视图设定板，只作外观参考）' }],
    characterDesc: dirty,
    sceneDesc: '酒店大堂',
    visual: '何启航走进大堂',
  });
  assert.doesNotMatch(fp, /三视图|四视图|设定板|九宫格|道具板/);
  assert.match(fp, /橙色短袖T恤/);
  // 3) 片头短闪切未裁切 → hazard fail；已裁足量 → pass
  const pid = 'p-qa-headflash';
  const dir = projectDir(pid);
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'shots', 'hf.mp4'), 'x');
  const shot = { id: 's6', chapter: '第5章', idx: 6, scene_ids: [], costume_ids: [], visual: '江澈抬头。', duration: 6 };
  const baseDeps = {
    probe: async () => ({ duration: 6, fps: 24 }),
    extract: async (src, f) => { fs.writeFileSync(f, Buffer.from([0xff, 0xd8, 0xff, 0xd9])); },
    getAsset: () => null,
    listShots: () => [],
    selectedForShot: () => null,
    noCache: true,
    detectHeadFlash: async () => ({ found: true, skipped: false, frames: 6, jumpMad: 56.2, hasSpeech: false, reason: '片头残留 6 帧死静态旧底板闪切' }),
    chat: async () => ({ content: JSON.stringify({ items: [{ key: 'blocking', ok: true }, { key: 'landmarks', ok: true }, { key: 'crowd', ok: true }, { key: 'duplicates', ok: true }, { key: 'skin', ok: true }, { key: 'hazard', ok: true }, { key: 'panel', ok: true }], verdict: 'pass' }) }),
  };
  const rFail = await qaClip({ projectId: pid, cfg: {} }, shot, 'shots/hf.mp4', 'cUntrimmed', [], {
    ...baseDeps,
    getVideo: () => ({ lead_in_frames: 0, trim_head_frames: 0 }),
  });
  assert.equal(rFail.verdict, 'fail');
  assert.ok(chapterHardFailures(rFail).some((x) => x.key === 'hazard'));
  assert.equal(rFail.head_flash.frames, 6);
  const rPass = await qaClip({ projectId: pid, cfg: {} }, shot, 'shots/hf.mp4', 'cTrimmed', [], {
    ...baseDeps,
    getVideo: () => ({ lead_in_frames: 0, trim_head_frames: 6 }),
  });
  assert.equal(rPass.verdict, 'pass');
});
