// 总导 12-12：23-2 同一辆车连续两镜漏了代驾；21-5 画面写到顾闻山却没绑；承接首帧里的错人改硬切。
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { presencePlan } = await import('../lib/agent/presence-autobind.js');
const A = [
  { id: 'dj', name: '代驾', category: 'character' }, { id: 'jc', name: '江澈', category: 'character' },
  { id: 'gw', name: '顾闻山', category: 'character' }, { id: 'gwc', name: '顾闻山·西装', category: 'costume', parent_id: 'gw' },
  { id: 'hz', name: '韩子骁', category: 'character' },
];
const sh = (o) => ({ status: 'done', mode: '', segment_no: 0, cut_in: '', sub_shots: '', dialogue: '', narration: '', costume_ids: [], ...o });
test('行驶车内：前一镜绑的代驾本镜补上', () => {
  const s1 = sh({ id: 'a', idx: 1, scene_name: '【第1场｜夜｜A6·车内】', visual: '车在夜路上行驶，代驾开车。', character_ids: ['dj', 'jc'] });
  const s2 = sh({ id: 'b', idx: 2, scene_name: '【第1场｜夜｜A6·车内】', visual: '直接切。江澈递水。', character_ids: ['jc'] });
  const p = presencePlan([s1, s2], A, ['b']);
  assert.deepEqual(p[0].add.map((x) => x.charId), ['dj']);
});
test('画面写到的人补绑并带上他本场的服装；没写到、不在站位表的不补', () => {
  const s1 = sh({ id: 'a', idx: 1, scene_name: '【第2场】', visual: '顾闻山和韩子骁说话。', character_ids: ['gw', 'hz'], costume_ids: ['gwc'] });
  const s2 = sh({ id: 'b', idx: 2, scene_name: '【第2场】', visual: '直接切。江澈盯着顾闻山。', character_ids: ['jc'] });
  const p = presencePlan([s1, s2], A, ['b']);
  assert.deepEqual(p[0].add.map((x) => x.charId), ['gw']); assert.deepEqual(p[0].add[0].costumeIds, ['gwc']);
});
test('承接首帧：上一镜最后一拍的主语本镜没写到 → 改硬切', () => {
  const s1 = sh({ id: 'a', idx: 1, scene_name: '【第2场】', visual: '江澈低头。 直接切。韩子骁下巴僵住。', character_ids: ['hz', 'jc'] });
  const s2 = sh({ id: 'b', idx: 2, scene_name: '【第2场】', visual: '江澈抬眼看向众人。', character_ids: ['jc'], cut_in: JSON.stringify({ state: 'head', reason: 'x' }) });
  const p = presencePlan([s1, s2], A, ['b']);
  assert.ok(p[0].hardCut && /韩子骁/.test(p[0].hardCut.why));
});
test('简称也算写到：拿手机支架的青年 ↔ 支架青年；两字的「青年」不算', async () => {
  const { mentions } = await import('../lib/agent/presence-autobind.js');
  assert.equal(mentions('唐知夏盯着支架青年删视频', '拿手机支架的青年'), true);
  assert.equal(mentions('门口站着个青年', '拿手机支架的青年'), false);
});
