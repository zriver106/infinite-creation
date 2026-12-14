import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeAudioItem, audioPending } from '../lib/agent/clip-qa.js';

test('补听写结果并进验收文件：替换旧 audio 项、重算 verdict / failed', () => {
  const prev = { verdict: 'pass', items: [{ key: 'crowd', ok: true, note: '' }, { key: 'audio', ok: true, note: '旧' }] };
  const out = mergeAudioItem(prev, { key: 'audio', ok: false, note: '重复 1 句' });
  assert.equal(out.verdict, 'fail');
  assert.equal(out.items.filter((x) => x.key === 'audio').length, 1);
  assert.deepEqual(out.failed.length, 1); assert.match(out.failed[0], /重复 1 句/);
  assert.equal(mergeAudioItem(null, { key: 'audio', ok: true, note: '' }).verdict, 'pass');
});

test('补听写清单：按给的章顺序、只取有台词的选用片、已有 audio 项的跳过', () => {
  const shots = [
    { id: 'a', chapter: '第2章', idx: 1, dialogue: '甲：你好' }, { id: 'b', chapter: '第1章', idx: 1, dialogue: '乙：好' },
    { id: 'c', chapter: '第1章', idx: 2, dialogue: '' }, { id: 'd', chapter: '第1章', idx: 3, dialogue: '丙：在' },
  ];
  const sel = { a: { id: 'va', video_path: 'x' }, b: { id: 'vb', video_path: 'x' }, c: { id: 'vc', video_path: 'x' }, d: { id: 'vd', video_path: 'x' } };
  const r = audioPending('p-none', { chapters: ['第2章', '第1章'] }, { shots, selectedForShot: (id) => sel[id], lines: (s) => (s.dialogue ? [1] : []) });
  assert.deepEqual(r.map((x) => x.shot.id), ['a', 'b', 'd']);
});

test('补听写清单：multiFirst 两句以上台词的镜先跑，单句镜最后', () => {
  const shots = [{ id: 'a', chapter: '第1章', idx: 1, dialogue: '甲：一' }, { id: 'b', chapter: '第1章', idx: 2, dialogue: '甲：一\n乙：二' }, { id: 'c', chapter: '第2章', idx: 1, dialogue: '甲：一\n乙：二' }];
  const sel = { a: { id: 'va', video_path: 'x' }, b: { id: 'vb', video_path: 'x' }, c: { id: 'vc', video_path: 'x' } };
  const r = audioPending('p-none', { chapters: ['第1章', '第2章'], multiFirst: true }, { shots, selectedForShot: (id) => sel[id], lines: (s) => s.dialogue.split('\n') });
  assert.deepEqual(r.map((x) => x.shot.id), ['b', 'c', 'a']);
});
