import test from 'node:test';
import assert from 'node:assert/strict';
import { asrVocab, expectedLines, compareAsr, trimInterj, normLine } from '../lib/core/audio-qa.js';
import { crowdInAloneShot, outerwearOffVsAsset } from '../lib/core/prompt-lints.js';
import { absentCharacters } from '../lib/agent/clip-qa.js';

test('听写提示词：只放台词里念到的人名、地名、道具名，不放台词、数字、时段词、长句道具', () => {
  const assets = [
    { category: 'character', name: '唐知夏' }, { category: 'character', name: '周明远' }, { category: 'character', name: '拿手机支架的青年' },
    { category: 'scene', name: 'L02_MV·五缘金店·店内·多视角定义图' }, { category: 'scene', name: '江澈公司办公室·下午' },
    { category: 'prop', name: '洗筋伐髓丹' }, { category: 'prop', name: '八百万' }, { category: 'prop', name: '回去先找这一页' },
    { category: 'costume', name: '唐知夏·校服' },
  ];
  const v = asrVocab(assets, ['对，唐知夏。', '去五缘金店吧，下午见。', '洗筋伐髓丹一枚，八百万，回去先找这一页']);
  assert.equal(v, '洗筋伐髓丹、五缘金店、唐知夏。');
  assert.equal(asrVocab(assets, ['今天天气不错']), '');
});

test('句首拟声词：去掉后的说法另作一种比法，原句照常认领', () => {
  assert.equal(trimInterj(normLine('叮——检测到宿主累计完成十次交易，')), '检测到宿主累计完成十次交易');
  const lines = expectedLines([{ idx: 1, dialogue: '系统：叮——检测到宿主累计完成十次交易，' }, { idx: 2, dialogue: '甲：哈哈哈哈' }]);
  assert.ok(lines[0].alts.includes('检测到宿主累计完成十次交易'));
  const c = compareAsr([{ start: 0, end: 1, text: '丁' }, { start: 1, end: 4, text: '检测到宿主累计完成十次交易' }, { start: 5, end: 6, text: '哈哈哈哈' }], lines);
  assert.equal(c.missing.length, 0); assert.equal(c.extra.length, 0);
});

test('A：分镜写画面里没有别人，提示词写了路人就拦；否定写法放过；分镜没这么写不管', () => {
  assert.deepEqual(crowdInAloneShot('他低声自语，画面里没有别人。', 'Behind him two passers-by walk past slowly.'), ['passers-by']);
  assert.deepEqual(crowdInAloneShot('画面里没有别人。', 'The pavement is empty, with no passers-by and no other people.'), []);
  assert.deepEqual(crowdInAloneShot('街边人来人往。', 'two passers-by walk past'), []);
});

test('C：资产穿着外套、提示词写成搭着拿着就拦；分镜有脱穿动作、资产自己写搭着、资产写明不穿外套的放过', () => {
  const worn = [{ name: '顾闻山·西装', description: '炭灰色西装外套（穿着、敞开不扣）；浅蓝衬衫' }];
  assert.equal(outerwearOffVsAsset('his charcoal jacket laid over the armrest', worn, '顾闻山坐下').length, 1);
  assert.equal(outerwearOffVsAsset('his charcoal jacket is carried over his left forearm', worn, '').length, 1);
  assert.equal(outerwearOffVsAsset('he wears his charcoal jacket open', worn, '').length, 0);
  assert.equal(outerwearOffVsAsset('his jacket laid over the armrest', worn, '他热得脱下西装外套搭在扶手上').length, 0);
  assert.equal(outerwearOffVsAsset('jacket laid over the armrest', [{ name: 'x', description: '西装外套搭在左胳膊上' }], '').length, 0);
  assert.equal(outerwearOffVsAsset('jacket laid over the armrest', [{ name: 'x', description: '浅蓝衬衫，无西装外套' }], '').length, 0);
});

test('服装验收：只在机位那侧（画里一人）、写明不入画的人不算在画里；没写到的不算缺席', () => {
  const A = { c1: { name: '江澈' }, c2: { name: '赵景程' }, c3: { name: '程晓棠' } };
  const get = (id) => A[id];
  assert.deepEqual([...absentCharacters({ character_ids: ['c1', 'c2'], visual: '江澈语气平平。', sub_shots: '0-2s：｜近景，赵景程这侧，朝江澈，平视，画里一人，固定｜' }, get)], ['c2']);
  assert.deepEqual([...absentCharacters({ character_ids: ['c1', 'c3'], visual: '江澈接起电话。程晓棠在电话那头，不入画。' }, get)], ['c3']);
  assert.deepEqual([...absentCharacters({ character_ids: ['c1', 'c2'], visual: '江澈和赵景程并肩走。' }, get)], []);
  assert.deepEqual([...absentCharacters({ character_ids: ['c1', 'c2'], visual: '他看向窗外。' }, get)], []);
});

test('C 往前一步：画面写外衣搭着、没有脱穿动作、资产穿着 → 画面预检不过', async () => {
  const { outerwearOffInStoryboard } = await import('../lib/core/prompt-lints.js');
  const worn = [{ description: '炭灰色西装外套（穿着、敞开不扣）' }];
  assert.deepEqual(outerwearOffInStoryboard('顾闻山侧身挤出来，西装外套搭在左胳膊上，右手拿手机', worn), ['西装外套搭在']);
  assert.deepEqual(outerwearOffInStoryboard('他热得脱下西装外套搭在左胳膊上', worn), []);
  assert.deepEqual(outerwearOffInStoryboard('西装外套搭在左胳膊上', [{ description: '浅蓝衬衫，无西装外套' }]), []);
  assert.deepEqual(outerwearOffInStoryboard('顾闻山敞着西装外套坐下', worn), []);
});
