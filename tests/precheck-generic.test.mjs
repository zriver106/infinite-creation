// 出片前通用检查（12-04 V2 EP16/17 一致性复盘）：不依赖机位和站位表，所有镜都跑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-pcg-'));
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = path.join(tmp, 'config.json');

const assets = [
  { id: 'a', category: 'character', name: '甲' + '某' }, { id: 'b', category: 'character', name: '乙' + '某' },
  { id: 'ca', category: 'costume', name: '甲某·initial_injury', description: '深绿衬衫，右脸颧骨擦伤' },
];
const deps = (behind) => ({ listAssets: () => assets, provenance: () => ({ chapters: [{ shots: [{ shot_id: 's', video_prompt: behind ? { behind: true, rules_version: 'rules-old', versions_behind: 7 } : { kind: 'ic_write' } }] }] }) });
const run = async (shot, prompt, behind = false) => (await import('../lib/agent/blocking-precheck.js')).genericChecks('p', { id: 's', chapter: '第1章', idx: 1, character_ids: ['a'], costume_ids: [], visual: '', ...shot }, prompt, deps(behind));

test('画面写到没绑定的人（只露肩）、提示词把没绑定的人写在画外紧挨着 → 报', async () => {
  const r = await run({ visual: '甲某近景；乙某在画面右边缘只露虚焦肩膀。' }, '__MINIMAX_H3_REF_1__ is Jia Mou, a man: white T-shirt. Yi Mou stands just off screen-right, outside the frame.');
  assert.equal(r.open.filter((x) => /乙某/.test(x)).length, 1, r.open.join('\n'));
  assert.ok(r.open.some((x) => /没绑定的「Yi Mou」/.test(x)), r.open.join('\n'));
});

test('不误报：已绑定的人写在画外、【站位锁定】整场座次、画外声音', async () => {
  const r = await run({ character_ids: ['a', 'b'], visual: '甲某说话。【站位锁定】甲某和乙某坐门口桌。' }, '__MINIMAX_H3_REF_1__ is Jia Mou, a man. __MINIMAX_H3_REF_2__ is Yi Mou, a man. Yi Mou stands off screen-right for the first second.');
  assert.deepEqual(r.open, []);
  const r2 = await run({ visual: '甲某低头；乙某的声音从画外传来。' }, '__MINIMAX_H3_REF_1__ is Jia Mou, a man.');
  assert.deepEqual(r2.open, []);
});

test('人物自身左右报出来，身体部位的左右不算', async () => {
  const r = await run({}, 'Jia Mou sits with Yi Mou on his right. A scrape on his right cheekbone.');
  assert.ok(r.open.some((x) => /「on his right」/.test(x)), r.open.join('\n'));
  const r2 = await run({}, 'A scrape on his right cheekbone; he lifts his left hand. Yi Mou is on screen-right.');
  assert.deepEqual(r2.open, []);
});

test('胸牌否定列举本次出片自动换成正面写法；提示词规则版本落后报出来；带伤服装没写伤报出来', async () => {
  const r = await run({ costume_ids: ['ca'] }, 'Jia Mou wears exactly this outfit for the whole shot: no added jacket, tie, name badge or work badge.', true);
  assert.equal(r.text, 'Jia Mou wears exactly this outfit for the whole shot, exactly as in the reference, with nothing added.');
  assert.equal(r.fixed.length, 1);
  assert.ok(r.open.some((x) => /旧规则书.*落后 7 版/.test(x)), r.open.join('\n'));
  assert.ok(r.open.some((x) => /带伤/.test(x)), r.open.join('\n'));
  const r2 = await run({ costume_ids: ['ca'] }, 'Jia Mou, with a light scrape on the right cheekbone.');
  assert.ok(!r2.open.some((x) => /带伤/.test(x)));
});

test('没落机位的镜：通用检查照跑，不再静默跳过', async () => {
  const { precheckShot } = await import('../lib/agent/blocking-precheck.js');
  const r = precheckShot('p', { id: 's', chapter: '第1章', idx: 1, character_ids: ['a'], costume_ids: [], visual: '甲某；乙某坐在他旁边。', camera_rig: '' }, '__MINIMAX_H3_REF_1__ is Jia Mou.', [], deps(false));
  assert.match(r.skipped, /通用检查照跑/);
  assert.ok(r.open.some((x) => /乙某/.test(x)));
});

test('同名人物资产有两个（新旧版），绑了其中一个就不报没绑', async () => {
  const { genericChecks } = await import('../lib/agent/blocking-precheck.js');
  const two = [{ id: 'old', category: 'character', name: '江澈' }, { id: 'new', category: 'character', name: '江澈' }];
  const r = genericChecks('p', { id: 's', chapter: '第1章', idx: 1, character_ids: ['new'], costume_ids: [], visual: '江澈坐在桌边' }, '', { listAssets: () => two, provenance: () => ({ chapters: [] }) });
  assert.ok(!r.open.some((x) => /本镜没绑他/.test(x)), r.open.join('|'));
});

test('已归档 / 名字带〔作废〕的资产不参与按名字查找', async () => {
  const { isArchivedAsset } = await import('../lib/core/asset-archive.js');
  const set = new Set(['x']);
  assert.equal(isArchivedAsset({ id: 'x', name: '江澈' }, set), true);
  assert.equal(isArchivedAsset({ id: 'y', name: '江澈〔作废·同名重复，主资产d20cc0d9〕' }, set), true);
  assert.equal(isArchivedAsset({ id: 'z', name: '江澈', status: 'archived' }, set), true);
  assert.equal(isArchivedAsset({ id: 'w', name: '江澈' }, set), false);
});
