// 两处误报（12-05）：预检把【表现】「触发：系统首次出现」当成系统在画里；描述核对把 UI 母版当人物服装核
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-fp-'));
writeTempIcConfig(tmp);
const BP = await import('../lib/agent/blocking-precheck.js');
const AC = await import('../lib/agent/asset-table-check.js');

const assets = [{ id: 'c1', category: 'character', name: '系统' }, { id: 'c2', category: 'character', name: '江澈' }];
const deps = { listAssets: () => assets, provenance: () => ({ chapters: [] }), stalePrompt: () => [], scriptProvenance: () => [] };
const run = (visual) => BP.genericChecks('p', { id: 's1', chapter: '第1章', idx: 1, visual, character_ids: ['c2'] }, 'prompt', deps).open.filter((m) => /分镜画面写到/.test(m));

test('【表现】触发：系统首次出现 不算系统在画里；正文写系统在画里照报', () => {
  assert.equal(run('江澈盯着显示器。【表现】P1｜特效｜5.0–6.5s｜触发：系统首次出现｜原景别').length, 0);
  assert.equal(run('江澈身前，系统浮在半空看着他').length, 1);
});

test('描述核对跳过 UI 母版', () => {
  const list = [{ id: 'a', category: 'costume', image_path: 'x.png', description: '系统角色 UI 母版，外观照 A 版' },
    { id: 'b', category: 'costume', image_path: 'y.png', description: '深蓝保安制服' }];
  assert.deepEqual(AC.pickForCheck(list, new Set(), { all: true }).map((a) => a.id), ['b']);
});

test('描述核对纳入场景和有实景的 UI 母版，场景按门窗、陈设、材质、光线核', async () => {
  const T = await import('../lib/core/asset-table.js');
  const list = [{ id: 's', category: 'scene', image_path: 's.png', description: '金店店内' },
    { id: 'u1', category: 'prop', name: '江澈的手机·屏幕·到账·正视UI母版', image_path: 'u.png', description: 'UI 母版，手握手机，背景是工位环境' },
    { id: 'u2', category: 'prop', name: '屏幕·UI母版', image_path: 'u2.png', description: 'UI 母版，纯屏幕' }];
  assert.deepEqual(AC.pickForCheck(list, new Set(), { all: true }).map((a) => a.id), ['s', 'u1']);
  let asked = '';
  await T.checkDescImage({}, list[0], { chat: async (c, m) => { asked = JSON.stringify(m); return { content: '{"items":[]}' }; }, imageDataUrl: () => 'data:x', buildVisionUserMessage: (t) => ({ t }), extractJson: JSON.parse });
  assert.match(asked, /门窗位置、主要陈设、材质颜色、光线时段/);
});

test('音轨核对：同音字听错（蟑螂→张了）、剧本和 <d> 说法不同（我cy→我去）不算漏句，也不借成重复', async () => {
  const Q = await import('../lib/core/audio-qa.js');
  const shots = [{ idx: 7, dialogue: '男同事：我cy，江澈你干嘛，吓我一跳！', video_prompt: 'blurts out <d>[Chinese] 我去，江澈你干嘛，吓我一跳！</d>' },
    { idx: 8, dialogue: '女同事：啊，有蟑螂！在哪呢？\n江澈：呵呵，溜走了，没事了，没事了！', video_prompt: '<d>[Chinese] 啊，有蟑螂！在哪呢？</d> <d>[Chinese] 呵呵，溜走了，没事了，没事了！</d>' }];
  const segs = [['我去', 64.9, 69], ['江车你干嘛', 69, 70.4], ['吓我一跳', 70.4, 71.6], ['有张了', 76, 78.7], ['在哪呢', 78.7, 80.2], ['溜走了', 80.2, 81.5], ['没事了', 81.5, 82.2], ['没事了', 82.2, 83.8]].map(([text, start, end]) => ({ text, start, end }));
  const c = Q.compareAsr(segs, Q.expectedLines(shots));
  assert.deepEqual(c.missing, []); assert.deepEqual(c.dup, []); assert.equal(c.block, false);
  assert.equal(Q.compareAsr([{ text: '今天天气不错', start: 0, end: 2 }], Q.expectedLines(shots)).missing.length, 3, '真没说的照样报');
});
