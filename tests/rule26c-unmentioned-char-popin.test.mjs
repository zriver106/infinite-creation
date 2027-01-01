import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unmentionedBoundCharacters } from '../lib/core/prompt-lints.js';
import { compactPromptBrief, PROMPT_BRIEF_MAX_BYTES } from '../lib/agent/prompt-write-mcp.js';
import { qaPrompt } from '../lib/agent/clip-qa.js';

test('Rule 26C-1: unmentionedBoundCharacters catches EP05 #27 extra bound character and respects aliases', () => {
  const bound = [
    { id: 'c1', category: 'character', name: '江澈·第一天9块9T恤装' },
    { id: 'c2', category: 'character', name: '拎纸袋的青年' },
    { id: 'c3', category: 'character', name: '唐知夏·海鲜自助那天' },
    { id: 'c4', category: 'character', name: '系统' },
  ];
  // Real EP05 #27 (0510c26a) snapshot
  const ep05_27 = {
    visual: '江澈把锅放回炉上，低头一看，汤面没了热气。他对唐知夏咂嘴。站位：江澈P1。',
    dialogue: '江澈：妈的，本来想吃回三百九十九，倒好，还免费陪人吵了一架。',
    narration: '',
    sub_shots: '',
    scene_blocking: '',
  };
  assert.deepEqual(unmentionedBoundCharacters(ep05_27, bound), ['拎纸袋的青年']);

  // Short descriptive alias ("纸袋青年") and no-"的" ("拎纸袋青年") must not false-positive
  assert.deepEqual(
    unmentionedBoundCharacters({ visual: '江澈看了一眼唐知夏和纸袋青年。', dialogue: '' }, bound),
    [],
  );
  assert.deepEqual(
    unmentionedBoundCharacters({ visual: '江澈和唐知夏坐在桌前。', scene_blocking: '拎纸袋青年站在门外。' }, bound),
    [],
  );
  // Explicit asset.aliases supported
  assert.deepEqual(
    unmentionedBoundCharacters(
      { visual: '小宋端起茶杯。', dialogue: '' },
      [{ id: 'c5', category: 'character', name: '宋老', aliases: ['小宋'] }],
    ),
    [],
  );
  // Rule 26C denoise 1: single-character pronoun shot (EP12 #32)
  assert.deepEqual(
    unmentionedBoundCharacters(
      { visual: '直接切。他挂了电话把手机卡回支架。', dialogue: '' },
      [{ id: 'c1', category: 'character', name: '江澈' }],
    ),
    [],
  );
  // Rule 26C denoise 2: phone-call remote party bound for voice ref (EP12 #36/#38)
  assert.deepEqual(
    unmentionedBoundCharacters(
      { visual: '江澈坐在驾驶座，右手把手机贴在右耳边接听。', dialogue: '江澈：我啊，街上闲逛呢。' },
      [{ id: 'c1', category: 'character', name: '江澈' }, { id: 'c6', category: 'character', name: '程晓棠' }],
    ),
    [],
  );
  assert.deepEqual(
    unmentionedBoundCharacters(
      { visual: '电话接通，江澈沉默听着。', dialogue: '', audio_ids: ['c6'] },
      [{ id: 'c1', category: 'character', name: '江澈' }, { id: 'c6', category: 'character', name: '程晓棠' }],
    ),
    [],
  );
  // Rule 26C denoise 3: modifier tail alias (支架青年 / 拿支架青年) and plural role noun (两个青年)
  const tripod = [{ id: 'c7', category: 'character', name: '拿手机支架的青年' }, { id: 'c2', category: 'character', name: '拎纸袋的青年' }];
  assert.deepEqual(unmentionedBoundCharacters({ visual: '两个青年跟在他身后。', dialogue: '' }, tripod), []);
  assert.deepEqual(unmentionedBoundCharacters({ visual: '他盯着支架青年删视频。', dialogue: '' }, [tripod[0]]), []);
  assert.deepEqual(unmentionedBoundCharacters({ visual: '拿支架青年把手机举起。', dialogue: '' }, [tripod[0]]), []);
});

test('Rule 26C-1: compactPromptBrief preserves unmentioned_bound_characters under >60KB input', () => {
  const big = {
    chapter: '第5章',
    shot_id: '0510c26a',
    idx: 27,
    unmentioned_bound_characters: ['拎纸袋的青年'],
    unmentioned_bound_characters_note: '切勿为凑数硬塞进画面或参考图（Rule 26C）',
    chapter_novel: '原著'.repeat(12000),
    chapter_script: '剧本'.repeat(10000),
    previous_prompt: 'P'.repeat(9000),
  };
  const out = compactPromptBrief(big, { maxBytes: PROMPT_BRIEF_MAX_BYTES });
  const bytes = Buffer.byteLength(JSON.stringify(out), 'utf8');
  assert.ok(bytes <= PROMPT_BRIEF_MAX_BYTES, `expected <= ${PROMPT_BRIEF_MAX_BYTES}, got ${bytes}`);
  assert.deepEqual(out.unmentioned_bound_characters, ['拎纸袋的青年']);
  assert.match(out.unmentioned_bound_characters_note, /Rule 26C/);
});

test('Rule 26C-2 & Rule 20B addendum: clip-qa hazard covers in-shot teleport pop-in and rules cover one-way complaints', () => {
  const p = qaPrompt({ keys: ['hazard'], characterCount: 2 });
  assert.match(p, /同镜凭空瞬移刷人\/消失/);
  assert.match(p, /凭空瞬移出现或凭空消失同样判不过/);

  const root = process.cwd();
  const wRule = fs.readFileSync(path.join(root, 'skills', 'script-rules', '规则全文.md'), 'utf8');
  const rRule = fs.readFileSync(path.join(root, 'skills', 'adapt-rules', '规则全文.md'), 'utf8');
  assert.match(wRule, /无人接话（无双向对答）的单向抱怨/);
  assert.match(rRule, /无人接话（无双向对答）的单向抱怨/);
});
