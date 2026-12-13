import { test } from 'node:test';
import assert from 'node:assert/strict';

test('等图的镜：点名的资产审过写回才算能续；出图端卡住超过 30 分钟报出来', async () => {
  const W = await import('../lib/agent/wait-resume.js');
  const assets = [
    { id: 'a', name: '江澈·戴鸭舌帽和口罩匿名变现·口罩已摘下', image_path: '', status: '' },
    { id: 'b', name: '手机·屏幕·宝宝 来电·正视UI母版', image_path: 'x.png', status: 'done' },
  ];
  const shots = [
    { id: 's1', chapter: '第12章', idx: 28, status: 'done', error: '缺图：服装状态「江澈·戴鸭舌帽和口罩匿名变现·口罩已摘下」还没出图' },
    { id: 's2', chapter: '第1章', idx: 26, status: 'pending', error: '待审图：UI 母版「手机·屏幕·宝宝 来电·正视UI母版」是系统合成的，还没审过' },
    { id: 's3', chapter: '第1章', idx: 27, status: 'done', error: '' },
  ];
  const ws = W.waitingShots(shots, assets);
  assert.deepEqual(ws.map((x) => [x.shot.idx, x.ready]), [[28, false], [26, true]]);
  const now = Date.now();
  assert.equal(W.waitingShots([{ id: 'u', chapter: '第1章', idx: 16, mode: 'ui_insert', status: 'done', error: '待审图：UI 母版「X」还没审过' }], []).every((x) => x.ready), true, '插入镜出片时才重合成、自动审，按时重试');
  assert.equal(W.stuckAssets(ws, { running: true, items: { a: { status: 'sent', sent_at: now - 31 * 60e3 } } }, now).length, 1);
  assert.equal(W.stuckAssets(ws, { running: true, items: { a: { status: 'sent', sent_at: now - 5 * 60e3 } } }, now).length, 0);
  assert.match(W.stuckAssets(ws, { running: false, items: {} }, now)[0].why, /没开/);
  // 工作台开着、但被「只出选中的」名单挡住没派：要报（12-12 口罩已摘下）
  const wsOld = ws.map((x) => ({ ...x, assets: x.assets.map((y) => ({ ...y, created_at: now - 60 * 60e3 })) }));
  assert.match(W.stuckAssets(wsOld, { running: true, allow: ['zzz'], allow_at: now - 10 * 60e3, items: {} }, now)[0].why, /选中/);
  // 名单之后新建的槽不算挡住；开着、建槽超过 30 分钟还没派也要报
  const wsNew = ws.map((x) => ({ ...x, assets: x.assets.map((y) => ({ ...y, created_at: now - 5 * 60e3 })) }));
  assert.equal(W.stuckAssets(wsNew, { running: true, allow: ['zzz'], allow_at: now - 10 * 60e3, items: {} }, now).length, 0);
  assert.match(W.stuckAssets(wsOld, { running: true, items: {} }, now)[0].why, /还没派/);
});

test('「只出选中的」名单只挡点选前就有的行：之后新建的槽照样派', async () => {
  const { allowedRow, allowAtOf } = await import('../lib/core/asset-image-work.js');
  const w = { allow: ['a'], allow_at: 1000, items: {} };
  assert.equal(allowedRow(w, 'a', 0), true);
  assert.equal(allowedRow(w, 'b', 500), false);
  assert.equal(allowedRow(w, 'b', 2000), true);
  assert.equal(allowedRow({ allow: [], items: {} }, 'b', 0), true);
  // 老状态没记 allow_at：按名单里最早派单时刻；都没派过按全挡
  assert.equal(allowAtOf({ allow: ['a'], items: { a: { sent_at: 3000 } } }), 3000);
  assert.equal(allowAtOf({ allow: ['a'], items: {} }), Infinity);
});

test('能续的镜：有意见走按意见重出，没意见直接重出；同一停因 30 分钟内不重复起', async () => {
  const W = await import('../lib/agent/wait-resume.js');
  const shots = [
    { id: 's1', chapter: '第1章', idx: 26, status: 'pending', error: '待审图：UI 母版「M」还没审过' },
    { id: 's2', chapter: '第1章', idx: 30, status: 'pending', error: '缺图：服装状态「C」还没出图' },
  ];
  const assets = [{ id: 'm', name: 'M', image_path: 'm.png', status: 'done' }, { id: 'c', name: 'C', image_path: 'c.png', status: 'done' }];
  const calls = []; const tried = new Map();
  const deps = { listShots: () => shots, listAssets: () => assets, notes: () => [{ id: 'n1', shot_id: 's1', status: 'waiting_master' }],
    startReviewFix: async (a) => calls.push(['fix', a.chapter, a.noteIds]), startRegenerate: async (a) => calls.push(['regen', a.shotId]), tried };
  await W.resumeTick('p', deps);
  assert.deepEqual(calls, [['fix', '第1章', ['n1']], ['regen', 's2']]);
  await W.resumeTick('p', deps);
  assert.equal(calls.length, 2, '30 分钟内不重复起');
});

test('续出起任务带上本章所有开着、没阻断的意见，和人点按钮一样（总导 12-12）', async () => {
  const W = await import('../lib/agent/wait-resume.js');
  const shots = [{ id: 's1', chapter: '第14章', idx: 29, status: 'pending', error: '待审图：UI 母版「M」还没审过' }];
  const assets = [{ id: 'm', name: 'M', image_path: 'm.png', status: 'done' }];
  const notes = [
    { id: 'n1', chapter: '第14章', shot_id: 's1', status: 'waiting_master' },
    { id: 'n2', chapter: '第14章', shot_id: 's9', status: 'qa_fail' },
    { id: 'n3', chapter: '第14章', shot_id: 's8', status: 'open' },
    { id: 'n4', chapter: '第14章', shot_id: 's7', status: 'blocked' },
    { id: 'n5', chapter: '第14章', shot_id: 's6', status: 'selected' },
    { id: 'n6', chapter: '第12章', shot_id: 's5', status: 'open' },
  ];
  const calls = [];
  await W.resumeTick('p', { listShots: () => shots, listAssets: () => assets, notes: () => notes, tried: new Map(),
    startReviewFix: async (a) => calls.push(a.noteIds), startRegenerate: async () => {} });
  assert.deepEqual(calls, [['n1', 'n2', 'n3']]);
});

test('屏幕母版自动审连续两次不过：不再续出、标需人工；人工退回后重新计数；同一镜 30 分钟只起一次（停因文字变了也不起）', async () => {
  const W = await import('../lib/agent/wait-resume.js');
  const fail = (id, t) => ({ id, name: 'M', image_path: id + '.png', status: 'review', created_at: t, params: JSON.stringify({ ui_master: { auto: true, v: 99, auto_review: { ok: false, problems: ['版式不对：要聊天界面'] } } }) });
  const shot = { id: 's1', chapter: '第12章', idx: 44, mode: 'ui_insert', status: 'done', error: '待审图：UI 母版「M」还没审过' };
  const one = W.waitingShots([shot], [fail('a', 1)]);
  assert.equal(one[0].ready, true, '一次不过还续');
  const two = W.waitingShots([shot], [fail('a', 1), fail('b', 2)]);
  assert.equal(two[0].ready, false);
  assert.equal(two[0].manual.fails, 2);
  assert.match(two[0].manual.why, /聊天界面/);
  const human = { id: 'c', name: 'M', image_path: 'c.png', status: 'rejected', created_at: 3, params: JSON.stringify({ ui_master: { auto: true, rejected: true } }) };
  assert.equal(W.waitingShots([shot], [fail('a', 1), fail('b', 2), human])[0].ready, true, '人工退回后重新计数');
  const marked = []; const calls = []; const tried = new Map();
  const deps = { listShots: () => [shot], listAssets: () => [fail('a', 1), fail('b', 2)], notes: () => [], tried, markManual: (m) => marked.push(m.name),
    startReviewFix: async () => calls.push('fix'), startRegenerate: async () => calls.push('regen') };
  await W.resumeTick('p', deps);
  assert.deepEqual(calls, []); assert.deepEqual(marked, ['M']);
  const deps2 = { ...deps, listAssets: () => [fail('a', 1)], markManual: () => {} };
  await W.resumeTick('p', deps2);
  assert.deepEqual(calls, ['regen']);
  shot.error = '待审图：UI 母版「M」还没审过；自动审没过：别的原因';
  await W.resumeTick('p', deps2);
  assert.deepEqual(calls, ['regen'], '停因文字变了，30 分钟内也不再起');
});

test('合成升级或版式换了：旧母版自动审不过不算数，重新计数、照常续出（总导 12-12）', async () => {
  const W = await import('../lib/agent/wait-resume.js');
  const { COMPOSE_VER } = await import('../lib/core/ui-master-compose.js');
  const mk = (id, t, um) => ({ id, name: 'M', image_path: id + '.png', status: 'review', created_at: t, params: JSON.stringify({ ui_master: { auto: true, text: '梅园国际酒店', auto_review: { ok: false, problems: ['x'] }, ...um } }) });
  const shot = { id: 's1', chapter: '第12章', idx: 44, mode: 'ui_insert', status: 'done', error: '待审图：UI 母版「M」还没审过',
    visual: '插入：「梅园国际酒店」。载体：江澈的手机屏幕，聊天App对话界面里对方发来的一张位置卡片（上半是地图缩略图和定位针，下半一行地点名）' };
  assert.equal(W.autoFails([mk('a', 1, { v: COMPOSE_VER - 1 }), mk('b', 2, { v: COMPOSE_VER - 1 })], 'M', { shot }).n, 0, '旧版合成的不算');
  assert.equal(W.autoFails([mk('a', 1, { v: COMPOSE_VER, kind: 'app' }), mk('b', 2, { v: COMPOSE_VER, kind: 'app' })], 'M', { shot }).n, 0, '本镜现在判 location，旧的 app 不算');
  assert.equal(W.autoFails([mk('a', 1, { v: COMPOSE_VER, kind: 'location' }), mk('b', 2, { v: COMPOSE_VER, kind: 'location' })], 'M', { shot }).n, 2);
  assert.equal(W.waitingShots([shot], [mk('a', 1, { v: COMPOSE_VER - 1, kind: 'app' }), mk('b', 2, { v: COMPOSE_VER - 1, kind: 'app' })])[0].ready, true);
});

test('等上一镜：上一镜还要重做时不续；上一镜意见都关了就续出这一章（总导 12-12 5-24）', async () => {
  const W = await import('../lib/agent/wait-resume.js');
  const shots = [{ id: 'a', chapter: '第5章', idx: 23, status: 'done', error: '' }, { id: 'b', chapter: '第5章', idx: 24, status: 'done', error: '' }];
  const nb = { id: 'n24', chapter: '第5章', shot_id: 'b', status: 'waiting_prev', result: { prev_id: 'a' } };
  const calls = [];
  const deps = (na) => ({ listShots: () => shots, listAssets: () => [], notes: () => [na, nb], tried: new Map(),
    startReviewFix: async (x) => calls.push(x.noteIds), startRegenerate: async () => calls.push('regen') });
  await W.resumeTick('p', deps({ id: 'n23', chapter: '第5章', shot_id: 'a', status: 'qa_fail' }));
  assert.deepEqual(calls, [], '上一镜还有没过的意见：不续');
  await W.resumeTick('p', deps({ id: 'n23', chapter: '第5章', shot_id: 'a', status: 'selected' }));
  assert.deepEqual(calls, [['n24']]);
});

test('绑定改过（plan_stale）的镜：续出走按意见重出（重写→出片），不直接重出；同一次改动只起一次', async () => {
  const W = await import('../lib/agent/wait-resume.js');
  const shots = [{ id: 's28', chapter: '第12章', idx: 28, status: 'done', error: '缺图：服装状态「C」还没出图', plan_stale: JSON.stringify({ at: 111, what: ['绑定'] }) }];
  const assets = [{ id: 'c', name: 'C', image_path: 'c.png', status: 'done' }];
  const calls = []; const tried = new Map();
  let now = 1e12;
  const deps = () => ({ listShots: () => shots, listAssets: () => assets, notes: () => [],
    startReviewFix: async (a) => calls.push(['fix', a.chapter]), startRegenerate: async (a) => calls.push(['regen', a.shotId]), tried, now });
  await W.resumeTick('p', deps());
  assert.deepEqual(calls, [['fix', '第12章']]);
  now += 31 * 60e3;
  await W.resumeTick('p', deps());
  assert.equal(calls.length, 1, '同一次改动不每 30 分钟空转');
  shots[0].plan_stale = JSON.stringify({ at: 222, what: ['绑定'] });
  now += 31 * 60e3;
  await W.resumeTick('p', deps());
  assert.equal(calls.length, 2, '又改了一次绑定，再带一次');
});

test('停因点名的资产都已作废（误建槽归档、换回原服装）：按本镜现在绑的资产判，都有图就续（12-12 5-1）', async () => {
  const W = await import('../lib/agent/wait-resume.js');
  const assets = [{ id: 'g', name: '江澈·T恤·眼镜已摘下', status: 'archived', image_path: '' }, { id: 'c', name: '江澈·T恤', status: 'done', image_path: 'c.png' }];
  const s = { id: 's1', chapter: '第5章', idx: 1, status: 'done', error: '缺图：资产「江澈·T恤·眼镜已摘下」还没出图', costume_ids: JSON.stringify(['c']) };
  assert.deepEqual(W.waitingShots([s], assets).map((x) => x.ready), [true]);
  assert.deepEqual(W.waitingShots([{ ...s, costume_ids: JSON.stringify(['g']) }], assets).map((x) => x.ready), [false]);
});

test('派单顺序：有镜停在缺图等的资产排在没人等的 _MV 前面（12-12 滨海大学·综合楼）', async () => {
  const W = await import('../lib/core/asset-image-work.js');
  const names = W.blockingNames([{ status: 'done', error: '缺图：资产「滨海大学·综合楼」还没出图' }, { status: 'obsolete', error: '缺图：资产「X」' }, { status: 'done', error: '' }]);
  assert.deepEqual([...names], ['滨海大学·综合楼']);
});
