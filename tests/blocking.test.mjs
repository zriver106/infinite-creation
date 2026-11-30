// 站位表（总导 11-28：站位表进 IC，人物位置唯一数据来源）：导入校验、按镜号取站位（区间切换、走位）、换成 camera_rig.people（视野里的有名人物全列）、
// 空间段带空座和背景人数。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-blocking-'));
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');

let core; let B; let SMs; let SM;
before(async () => {
  core = await import('../lib/core/index.js');
  B = await import('../lib/core/blocking.js');
  SMs = await import('../lib/core/scene-master.js');
  SM = await import('../lib/core/scene-mv.js');
});

test('静态人物的首尾安全入画、画边和出画独立建模，覆盖九种组合', () => {
  const p = { role: '测试人物', x: 0, y: 5, yaw: 180, pose: 'sit' };
  const cams = [0, 25, 90].map((yaw) => ({ pos: [0, 0], yaw, lens_mm: 35 }));
  const states = [0, 1, -1];
  cams.forEach((c, i) => assert.equal(B.inView(c, p.x, p.y), states[i]));
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
    const people = B.rigPeopleFromBlocking({ people: [p] }, { first: cams[a], last: cams[b] });
    for (const [frame, state] of [['first', states[a]], ['last', states[b]]]) {
      const here = people.filter((x) => !x.only || x.only === frame);
      assert.equal(here.length, state < 0 ? 0 : 1, `${a}/${b}/${frame}`);
      if (here.length) {
        assert.equal(!!here[0].edge, state === 1);
        assert.equal(!!here[0].offscreen, state === 1);
        assert.deepEqual([here[0].x, here[0].y, here[0].yaw], [p.x, p.y, p.yaw]);
      }
    }
  }
  for (let a = 0; a < 3; a++) {
    const people = B.rigPeopleFromBlocking({ people: [p] }, { first: cams[a] });
    assert.equal(people.length, states[a] < 0 ? 0 : 1);
    if (people.length) { assert.equal(people[0].only, undefined); assert.equal(!!people[0].edge, states[a] === 1); }
  }
});

// 宴会厅：两张桌 T1（北）、T7（西南），各 4 座
const M = {
  scene_id: 'X-厅', name: '测试厅', room: { x0: 0, y0: 0, x1: 20, y1: 16, h: 4 },
  openings: [{ id: 'M1', name: '宾客门', side: 'south', kind: 'door', from: 6, to: 8 }],
  items: [{ id: 'F01', name: 'T1 主桌', center: [10, 12.6] }, { id: 'F07', name: 'T7 门边桌', center: [3.5, 3] }],
  seats: [
    { id: 'T1-S1', table: 'T1', at: [10, 14], yaw: 180 }, { id: 'T1-S2', table: 'T1', at: [11.4, 12.6], yaw: 270 }, { id: 'T1-S3', table: 'T1', at: [10, 11.2], yaw: 0 }, { id: 'T1-S4', table: 'T1', at: [8.6, 12.6], yaw: 90 },
    { id: 'T7-S1', table: 'T7', at: [3.5, 4.4], yaw: 180 }, { id: 'T7-S2', table: 'T7', at: [4.9, 3], yaw: 270 }, { id: 'T7-S3', table: 'T7', at: [3.5, 1.6], yaw: 0 }, { id: 'T7-S4', table: 'T7', at: [2.1, 3], yaw: 90 },
  ],
};
const doc = {
  chapter: '第17章',
  scenes: [
    { no: 1, scene_id: 'X-厅', shots: [1, 4], people: [
      { role: '江澈', seat: 'T7-S4' },
      { role: '韩子骁', at: [7, 2.6], yaw: 270, pose: 'stand', shots: [1, 2] },
      { role: '韩子骁', seat: 'T1-S4', shots: [3, 4] },
      { role: '许曼宁', at: [7, 2], yaw: 270, shots: [1, 1], to: { seat: 'T1-S3' } },
    ], empty: ['T1-S1', 'T1-S2'], crowd: { per_table: 6, tables: { T1: 0 } } },
  ],
};

let pid;
test('导入校验：座位号要在母本里、要有镜号区间；没错才存', () => {
  pid = core.Projects.create({ name: 'blocking' }).id;
  const dir = SMs.sceneMasterDir(pid); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'X-厅.json'), JSON.stringify(M));
  const bad = B.normalizeBlocking(pid, { chapter: '第17章', scenes: [{ scene_id: 'X-厅', shots: [1, 2], people: [{ role: 'A', seat: 'T9-S1' }], empty: ['T1-S9'] }] });
  assert.ok(bad.errors.some((e) => /T9-S1/.test(e))); assert.ok(bad.errors.some((e) => /T1-S9/.test(e)));
  assert.ok(B.normalizeBlocking(pid, { chapter: '第17章', scenes: [{ scene_id: 'X-厅', people: [] }] }).errors.some((e) => /shots/.test(e)));
  const ok = B.normalizeBlocking(pid, doc);
  assert.deepEqual(ok.errors, []);
  B.saveBlocking(pid, ok.doc);
  assert.equal(B.loadBlocking(pid, '第17章').scenes[0].people.length, 4);
});

test('按镜号取站位：区间切换换座、座位坐标朝向取母本、本镜走位带 to', () => {
  const b1 = B.blockingForShot(pid, { chapter: '第17章', idx: 1 });
  assert.equal(b1.scene, 1);
  const jc = b1.people.find((p) => p.role === '江澈');
  assert.deepEqual([jc.x, jc.y, jc.yaw, jc.pose, jc.table], [2.1, 3, 90, 'sit', 'T7']);
  assert.equal(b1.people.find((p) => p.role === '韩子骁').pose, 'stand');
  assert.equal(b1.people.find((p) => p.role === '许曼宁').to.seat, 'T1-S3');
  const b3 = B.blockingForShot(pid, { chapter: '第17章', idx: 3 });
  assert.equal(b3.people.find((p) => p.role === '韩子骁').seat, 'T1-S4');
  assert.equal(b3.people.some((p) => p.role === '许曼宁'), false, '许曼宁那条只在镜 1');
  assert.equal(B.blockingForShot(pid, { chapter: '第17章', idx: 9 }), null);
});

test('换成 camera_rig.people：视野里的有名人物全列（不只有戏的），走位拆首尾两条，画边的标 edge', () => {
  const b1 = B.blockingForShot(pid, { chapter: '第17章', idx: 1 });
  const rig = { first: { pos: [9, 1], yaw: 300, lens_mm: 28 }, last: null };   // 从门口往西北看门边桌
  const pp = B.rigPeopleFromBlocking(b1, rig);
  assert.ok(pp.some((p) => p.role === '江澈'));
  assert.ok(pp.some((p) => p.role === '韩子骁'));
  const xm = pp.filter((p) => p.role === '许曼宁');
  assert.ok(xm.some((p) => p.only === 'first'));
  const rig2 = { first: { pos: [10, 6], yaw: 0, lens_mm: 28 }, last: null };  // 朝北看主桌：门边桌那几个人不在视野里
  const pp2 = B.rigPeopleFromBlocking(b1, rig2);
  assert.equal(pp2.some((p) => p.role === '江澈'), false);
  assert.ok(pp2.some((p) => p.role === '许曼宁' && p.only === 'last' && p.seat === 'T1-S3'));
  assert.match(B.blockingBrief(b1), /江澈：T7-S4/);
});

test('空间段：站位表给的空座、看得到几张桌、背景人数由程序算；坐着的人说坐在哪张桌', () => {
  const b3 = B.blockingForShot(pid, { chapter: '第17章', idx: 3 });
  const cam = { pos: [10, 6], eye: 1.6, yaw: 0, pitch: -8, lens_mm: 28 };
  const people = B.rigPeopleFromBlocking(b3, { first: cam });
  const r = SM.spaceParagraph(M, cam, { refs: { overview: 'R1' }, people, blocking: b3, names: { '主桌': 'the head table', '韩子骁': 'Han Zixiao' } });
  assert.match(r.zh, /韩子骁坐在主桌/);
  assert.match(r.zh, /主桌有 2 个空座，椅子空着/);
  assert.match(r.zh, /看得到约 1 张桌，背景约 0 人/);
  assert.match(r.en, /Han Zixiao is seated at the head table/);
  assert.match(r.en, /The head table has 2 empty seats/);
  assert.doesNotMatch(r.en.replace(/__MINIMAX_H3_REF_\d+__/g, ''), /主桌|韩子骁/);
});

test('出片前预检：机位人物和站位表的差别（缺、多、位置偏）；提示词左右写反能比出来', async () => {
  const P = await import('../lib/agent/blocking-precheck.js');
  const want = [{ role: '江澈', x: 2.1, y: 3 }, { role: '许曼宁', x: 10, y: 11.2, only: 'last' }];
  const d = P.peopleDiff([{ role: '江澈', x: 4, y: 3 }, { role: '路人', x: 1, y: 1 }], want);
  assert.ok(d.some((x) => /江澈 位置不对/.test(x)));
  assert.ok(d.some((x) => /少了 许曼宁（尾帧）/.test(x)));
  assert.ok(d.some((x) => /多了 路人/.test(x)));
  assert.deepEqual(P.peopleDiff([{ role: '江澈', x: 2.2, y: 3 }, { role: '许曼宁', x: 10, y: 11.2, only: 'last' }], want), []);
  const f = [{ role: '江澈', whereEn: 'on the left of the frame' }];
  assert.equal(P.sideMismatches('Jiang Che sits on screen-right, typing.', f, { 江澈: ['Jiang Che'] }).length, 1);
  assert.equal(P.sideMismatches('Jiang Che sits on screen-left.', f, { 江澈: ['Jiang Che'] }).length, 0);
});

test('近邻错座、同点转身和坐立变化分别核对，合法首尾走位不报重复', async () => {
  const { peopleDiff } = await import('../lib/agent/blocking-precheck.js');
  const first = { role: 'A', x: 1, y: 2, seat: 'S1', pose: 'sit', yaw: 270, only: 'first' };
  const last = { ...first, only: 'last', seat: 'S2' };
  const wrong = { ...first, x: 1.2, seat: 'S2', pose: 'stand', yaw: 90 };
  const diff = peopleDiff([wrong, last], [first, last]);
  assert.equal(diff.length, 3);
  for (const field of ['座位', '姿态', '朝向']) assert.ok(diff.some((s) => s.includes(field)));
  assert.deepEqual(peopleDiff([{ ...first, yaw: -90 }, last], [first, last]), []);
  assert.match(peopleDiff([first, first, last], [first, last]).join(' '), /重复/);
});

test('成片验收：四项缺项算不过；缺依据或视频明确记录无法执行', async () => {
  const Q = await import('../lib/agent/clip-qa.js');
  assert.equal(Q.normalizeQa({ verdict: 'pass', items: [{ key: 'blocking', ok: true }] }).verdict, 'fail');
  assert.equal(Q.normalizeQa({ items: Q.QA_KEYS.map((k) => ({ key: k, ok: true })) }).verdict, 'pass');
  assert.match(Q.qaPrompt('江澈坐在门边桌，背对镜头'), /江澈坐在门边桌/);
  const qaPid = core.Projects.create({ name: 'isolated missing QA evidence' }).id;
  const r = await Q.qaClip({ projectId: qaPid, cfg: {} }, { id: 's1', chapter: '第17章', idx: 1 }, 'x.mp4', 'c1', []);
  assert.equal(r.verdict, 'unavailable', '缺依据明确记录，不冒充验收通过');
  assert.equal(r.status, 'unavailable');
});

test('站位会话草案格式：座位 / 点位 / 方括号坐标、走位（同镜让位）、空座文本（除 / 全部 / 列举）、每桌总人数扣有名人物', () => {
  const draft = [{ chapter: '第18章', scene: '第1场', scene_master: 'X-厅', shots: [1, 4],
    entries: [{ role: '江澈', kind: 'seat', ref: 'T7-S4', shots: [1, 4] }, { role: '韩子骁', kind: 'point', ref: 'P10', pos: [7, 2.6], yaw: 270, pose: 'stand', shots: [1, 2] }, { role: '韩子骁', kind: 'seat', ref: 'T1-S4', shots: [3, 4] }],
    moves: [{ role: '韩子骁', shot: 3, from_ref: 'P10', to_ref: 'T1-S4', path: [[7, 5], [8.6, 12.6]] }, { role: '许曼宁', shot: 2, from_ref: 'M1[7.0,1.2]', to_ref: 'P99', path: [[7, 3], [9, 9]] }],
    empty_seats: [{ ref: 'T1 除 S4', shots: [1, 4] }, { ref: 'T7-S1、S2', shots: [1, 2] }, { ref: 'T7 全部 S1-S4', shots: [3, 3] }],
    crowd: { seated_per_table: { T1: 1, T7: 3 }, total: 4 } }];
  const conv = B.fromDraftFormat(pid, draft);
  const { doc, errors } = B.normalizeBlocking(pid, conv);
  assert.deepEqual(errors, []);
  B.saveBlocking(pid, doc);
  const b3 = B.blockingForShot(pid, { chapter: '第18章', idx: 3 });
  const hz = b3.people.filter((p) => p.role === '韩子骁');
  assert.equal(hz.length, 1, '走位那条为准，同镜坐 T1-S4 的那条让位'); assert.deepEqual([hz[0].x, hz[0].y], [7, 2.6]); assert.equal(hz[0].to.seat, 'T1-S4');
  assert.deepEqual(b3.empty.map((e) => e.seat).sort(), ['T1-S1', 'T1-S2', 'T1-S3', 'T7-S1', 'T7-S2', 'T7-S3', 'T7-S4']);
  const b2 = B.blockingForShot(pid, { chapter: '第18章', idx: 2 });
  const xm = b2.people.find((p) => p.role === '许曼宁');
  assert.deepEqual([xm.x, xm.y, xm.to.x, xm.to.y], [7, 1.2, 9, 9], '方括号坐标当起点、路线最后一点当终点');
  assert.deepEqual(b2.empty.map((e) => e.seat).sort(), ['T1-S1', 'T1-S2', 'T1-S3', 'T7-S1', 'T7-S2']);
  // 每桌总人数含有名人物：T7 坐了江澈，背景 3-1=2
  const cam = { pos: [9, 1], eye: 1.6, yaw: 300, pitch: -8, lens_mm: 28 };
  const r = SM.spaceParagraph(M, cam, { people: B.rigPeopleFromBlocking(b2, { first: cam }), blocking: b2 });
  assert.match(r.zh, /背景约 2 人/);
});
