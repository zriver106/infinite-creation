// 总导 12-12 21-8、21-23：分镜子段写了【必见：…】，拆插入没认出来；剧本必见分镜里没原文的要报、能认准的自动补。
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { mergedScreenInserts } = await import('../lib/core/shot-split.js');
const { mustSeeGaps } = await import('../lib/core/must-see.js');
const sh = (o) => ({ status: 'done', mode: '', visual: '', dialogue: '', ...o });
test('子段第三栏带必见的纸面特写认作插入', () => {
  const s = sh({ id: 'a', idx: 23, sub_shots: '0-3s：视线切。特写打开的账单夹，金额那一行在正中。｜特写，俯拍，固定｜【必见：8桌 × 9888元　合计 79104元】特写\n3-5s：直接切。韩子骁盯着账单。｜近景，固定' });
  const r = mergedScreenInserts([s]);
  assert.equal(r.length, 1); assert.equal(r[0].parsed, true);
});
test('人物镜里带必见但不是纸面 / 屏幕特写的不拆', () => {
  const s = sh({ id: 'a', idx: 1, sub_shots: '0-3s：直接切。江澈把钱塞进口袋。｜近景，固定｜【必见：一沓现金】\n3-5s：直接切。韩子骁看着。｜近景，固定' });
  assert.equal(mergedScreenInserts([s]).length, 0);
});
test('剧本必见分镜没原文：认准的补到那一刻，认不准的只报', () => {
  const script = '[画面：服务员打开账单夹，金额那一行摆在正中。]【必见：合计 79104元】 [画面：江澈笑。]【必见：取书备忘】';
  const s = sh({ id: 'a', idx: 5, sub_shots: '0-2s：直接切。特写服务员打开的账单夹，金额那一行摆在正中。｜特写，固定\n2-5s：直接切。江澈笑。｜近景，固定' });
  const g = mustSeeGaps(script, [s]);
  assert.equal(g.length, 2);
  assert.ok(g[0].shot && /【必见：合计 79104元】/.test(g[0].newSubShots.split('\n')[0]));
  assert.ok(!g[1].shot);
});
test('必见写的是手、动作或时间字幕的不算要读的字', () => {
  const s = sh({ id: 'a', idx: 19, sub_shots: '0-2s：直接切。特写顾闻山攥着手机的手。｜特写，固定｜【必见：顾闻山攥着手机、指节发白的手】\n2-5s：直接切。江澈看着。｜近景，固定' });
  assert.equal(mergedScreenInserts([s]).length, 0);
});
test('车钥匙上的车标这类标志特写也认作插入；手捏钥匙的动作不算（12-13 22-4）', () => {
  const s = sh({ id: 'k', idx: 4, sub_shots: '0-6s：江澈摸出手机。｜中景，固定\n10-14s：江澈把车钥匙往顾闻山手里一放。钥匙在灯下一晃。｜【必见：车钥匙上的四个圈】特写' });
  assert.equal(mergedScreenInserts([s]).length, 1);
  const t = sh({ id: 'm', idx: 6, sub_shots: '5-7s：直接切。江澈拇指在车钥匙上连摁两下。｜特写，固定｜【必见：江澈拇指连摁两下车钥匙】特写\n7-9s：直接切。远处车灯闪。｜远景，固定' });
  assert.equal(mergedScreenInserts([t]).length, 0);
});
