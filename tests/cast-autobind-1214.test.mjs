// 写提示词前自动补绑画面写到、在画里的有名人物（总导 12-14 ③④：第1章男同事、女同事写了没绑）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { castToBind } from '../lib/core/cast-autobind.js';

const assets = [
  { id: 'jc', category: 'character', name: '江澈', image_path: 'a.png' },
  { id: 'nan0', category: 'character', name: '男同事', image_path: '' },
  { id: 'nan', category: 'character', name: '男同事', image_path: 'b.png' },
  { id: 'nv', category: 'character', name: '女同事', image_path: 'c.png' },
  { id: 'han', category: 'character', name: '韩志成', image_path: 'd.png' },
  { id: 'nan_c', category: 'costume', name: '男同事·格子衬衫', parent_id: 'nan', image_path: 'e.png' },
];
const sc = { scene_name: '公司办公区', scene_ids: ['s1'] };
const near = { id: 'x', chapter: '第1章', idx: 4, status: 'done', ...sc, character_ids: ['jc', 'nan'], costume_ids: ['nan_c'] };

test('画面写到在画里的同事没绑：补绑有图的那个，服装取同场近镜', () => {
  const shot = { id: 'y', chapter: '第1章', idx: 7, ...sc, character_ids: ['jc'], visual: '江澈坐在工位上；左边隔着小过道男同事对着电脑，右边女同事对着电脑。' };
  const r = castToBind(shot, [near, shot], assets);
  assert.deepEqual(r.map((x) => x.id).sort(), ['nan', 'nv']);
  assert.deepEqual(r.find((x) => x.id === 'nan').costume_ids, ['nan_c']);
});

test('只在画外、声音、电话里出现的不补；已绑的不重复', () => {
  const shot = { id: 'y', chapter: '第1章', idx: 15, ...sc, character_ids: ['jc', 'nan'], visual: '江澈冲着韩志成在画外的背影喊。男同事瞄了一眼。' };
  assert.deepEqual(castToBind(shot, [near, shot], assets), []);
  const s2 = { ...shot, visual: '画外传来韩志成的声音。' };
  assert.deepEqual(castToBind(s2, [near, s2], assets), []);
});

test('空跑误判样例：聊天框、那一栏、看着某人、像跟某人，都不算在画里', async () => {
  const { inFrame } = await import('../lib/core/cast-autobind.js');
  assert.equal(inFrame('他点开和程晓棠的聊天框，拇指往上翻。', '程晓棠'), false);
  assert.equal(inFrame('在桌上的考勤表江澈那一栏重重写下几个字。', '江澈'), false);
  assert.equal(inFrame('方芸身子微微前倾，看着江澈，关切地问。', '江澈'), false);
  assert.equal(inFrame('江澈垂着眼，像跟爷爷拉家常，很轻地说。', '爷爷'), false);
  assert.equal(inFrame('老板站在柜台后，江澈坐在客人椅上端着纸杯。', '江澈'), true);
});

test('写了画面位置或贴身关系的算在画里（总导 12-16 空跑）；同场近镜绑过服装的补同一套', async () => {
  const { inFrame, costumeToFill } = await import('../lib/core/cast-autobind.js');
  assert.equal(inFrame('顾闻山抬起头，目光转向画面右边的韩子骁，脸沉下来。', '韩子骁'), true);
  assert.equal(inFrame('开场状态：江澈站在花艺台前左侧，何启航在他身边。', '何启航'), true);
  assert.equal(inFrame('邵廷岳礼貌地一点头，另一只手还牵着程晓棠。', '程晓棠'), true);
  assert.equal(inFrame('交车专员蹲在门边，抬头对画面右侧的江澈说。', '江澈'), true);
  assert.equal(inFrame('江澈看了一眼顾闻山的方向，没说话。', '顾闻山'), false);
  assert.equal(inFrame('画外传来画面右边的韩子骁的声音。', '韩子骁'), false);
  const shot = { id: 'z', chapter: '第1章', idx: 6, ...sc, character_ids: ['jc', 'nan'], costume_ids: [] };
  assert.deepEqual(costumeToFill(shot, [near, shot], assets), [{ name: '男同事', costume_ids: ['nan_c'] }]);
  assert.deepEqual(costumeToFill({ ...shot, costume_ids: ['nan_c'] }, [near, shot], assets), []);
});

test('审片意见要求入画的人也补绑（12-16 第5章第12镜：意见写她在画面左边缘露出半身，分镜画面没写，人没绑）', () => {
  const shot = { id: 'y', chapter: '第1章', idx: 9, ...sc, character_ids: ['jc'], visual: '江澈坐在工位上看手机。' };
  assert.deepEqual(castToBind(shot, [near, shot], assets), []);
  const r = castToBind(shot, [near, shot], assets, '女同事一直坐在右边原座位，在画面右边缘露出半身。');
  assert.deepEqual(r.map((x) => x.id), ['nv']);
});

test('意见以括号开头、写「一直挽着」「一直坐在」也算在画里（12-16 第4章第3、34镜意见没补上）', () => {
  const shot = { id: 'y', chapter: '第1章', idx: 9, ...sc, character_ids: ['jc'], visual: '江澈坐在工位上看手机。' };
  assert.deepEqual(castToBind(shot, [near, shot], assets, '（人物消失，总导复审）女同事一直坐在江澈对面的座位上。').map((x) => x.id), ['nv']);
  assert.deepEqual(castToBind(shot, [near, shot], assets, '（人物消失）全景里女同事一直挽着江澈站在门前。').map((x) => x.id), ['nv']);
});
