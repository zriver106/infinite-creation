// 总导 12-12：①5-24 屏幕插入写成普通镜子段 → 分镜验收报出、可拆成 ui_insert；②有名字、两镜以上的车辆进自动补槽。
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('momentsOfShot：一行用「；」连写的多刻、冒号省略、小数秒都能拆', async () => {
  const S = await import('../lib/core/shot-split.js');
  const ms = S.momentsOfShot({ sub_shots: '0-3s唐知夏盯着青年删视频；3-5s插入手机相册，缩略图消失（UI母版）；5-7s特写松手；7-9s服务员拿走纸袋。' });
  assert.deepEqual(ms.map((m) => [m.a, m.b]), [[0, 3], [3, 5], [5, 7], [7, 9]]);
  assert.deepEqual(S.momentsOfShot({ sub_shots: '0-2s：拿起｜近景｜\n2-3.5s：插入手机计算器屏幕｜特写｜\n3.5-6s：抬头｜中景｜' }).map((m) => m.seconds), [2, 1.5, 2.5]);
});

test('mergedScreenInserts：普通镜子段里的「插入手机／屏幕」报出；ui_insert 和没写插入的不报', async () => {
  const S = await import('../lib/core/shot-split.js');
  const r = S.mergedScreenInserts([
    { id: 'a', idx: 24, sub_shots: '0-3s看；3-5s插入手机相册，缩略图消失；5-7s松手' },
    { id: 'b', idx: 25, mode: 'ui_insert', visual: '插入：刚录的视频 已删除。' },
    { id: 'c', idx: 26, sub_shots: '0-3s他看手机；3-6s放下' },
    { id: 'd', idx: 27, visual: '插入手机短信：到账。', sub_shots: '' },
  ]);
  assert.deepEqual(r.map((x) => [x.idx, x.parsed]), [[24, true], [27, false]]);
});

test('vehicleGaps：剧本里「人物的颜色品牌型号」、两镜以上写到 → 立槽；车内场景、车不在画里、已绑车的镜不绑；已有同名车（去物主）认作已有', async () => {
  const V = await import('../lib/core/prop-autoslot.js');
  const assets = [
    { id: 'c1', category: 'character', name: '韩子骁' }, { id: 'c2', category: 'character', name: '江澈' },
    { id: 's1', category: 'scene', name: '酒店正门门前·夜' }, { id: 's2', category: 'scene', name: '韩子骁的白色奥迪A4·车内·后排·夜' },
    { id: 'p6', category: 'prop', name: '白色奥迪A6', status: 'done', image_path: 'x.png' }, { id: 'p4', category: 'prop', name: '奥迪A4展车', status: 'done', image_path: 'y.png' },
  ];
  const shots = [
    { id: 'x1', idx: 8, scene_ids: ['s1'], prop_ids: ['p6'], visual: '一辆白色奥迪停到台阶前，是江澈的白色奥迪A6，代驾推开车门。' },
    { id: 'x2', idx: 18, scene_ids: ['s1'], prop_ids: [], visual: '又一辆白色奥迪开进来，停在台阶前。是A4。韩子骁拉开后车门。' },
    { id: 'x3', idx: 23, scene_ids: ['s2'], prop_ids: [], visual: 'A4缓缓开出门廊。' },
    { id: 'x4', idx: 9, scene_ids: ['s1'], prop_ids: [], visual: '库存表最后一行：A6。' },
    { id: 'x5', idx: 10, scene_ids: ['s1'], prop_ids: [], visual: '江澈拉开A6后车门。' },
  ];
  const g = V.vehicleGaps(shots, assets, { script: '韩子骁的白色奥迪A4开进来。江澈的白色奥迪A6停在门前。' });
  const by = Object.fromEntries(g.map((v) => [v.name, v]));
  assert.deepEqual(by['韩子骁的白色奥迪A4'].shots.map((s) => s.idx), [18]);
  assert.equal(by['韩子骁的白色奥迪A4'].asset, null, '展车是另一辆');
  assert.equal(by['江澈的白色奥迪A6'].asset.id, 'p6');
  assert.deepEqual(by['江澈的白色奥迪A6'].shots.map((s) => s.idx), [10], '8 已绑、9 只是表上一行字');
  assert.match(V.vehicleRequirement(by['韩子骁的白色奥迪A4']), /白色奥迪A4轿车整车.*物主韩子骁/);
});
