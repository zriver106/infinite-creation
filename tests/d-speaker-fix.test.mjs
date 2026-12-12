import test from 'node:test';
import assert from 'node:assert/strict';
import { stripSpeakerInD } from '../lib/core/dialogue-d-gate.js';
import { planDSpeakerFix } from '../lib/core/d-speaker-fix.js';

test('只去掉 <d> 开头的说话人名和冒号，别的不动', () => {
  const p = 'Close shot. He says <d>[Chinese] 江澈：这帮人……一个没变。</d> Then <d>[Chinese] 小孟（低声）：江澈，你来了。</d> end.';
  const r = stripSpeakerInD('江澈：这帮人……一个没变。\n小孟（低声）：江澈，你来了。', p);
  assert.deepEqual(r.removed, ['江澈：', '小孟（低声）：']);
  assert.equal(r.text, 'Close shot. He says <d>[Chinese] 这帮人……一个没变。</d> Then <d>[Chinese] 江澈，你来了。</d> end.');
});
test('台词正文以别人名字开头（叫人）不动；不是本镜说话人不动', () => {
  const r = stripSpeakerInD('小孟：江澈，你来了。', 'x <d>[Chinese] 江澈，你来了。</d>');
  assert.equal(r.removed.length, 0);
  const r2 = stripSpeakerInD('小孟：好。', 'x <d>[Chinese] 路人：好。</d>');
  assert.equal(r2.removed.length, 0);
});
test('修复计划：核对只差前缀、改后台词门不再报', () => {
  const p = planDSpeakerFix({ id: 's1', chapter: '第2章', idx: 3, dialogue: '江澈：走吧。', video_prompt: 'He says <d>[Chinese] 江澈：走吧。</d>' });
  assert.equal(p.ok, true); assert.equal(p.after, 'He says <d>[Chinese] 走吧。</d>');
  assert.equal(planDSpeakerFix({ id: 's2', dialogue: '江澈：走吧。', video_prompt: 'He says <d>[Chinese] 走吧。</d>' }), null);
});

test('指定镜把 <d> 里的「我cy」换成「我去」，<d> 外和别的字不动', async () => {
  const { slangInD } = await import('../lib/core/d-speaker-fix.js');
  const r = slangInD('Label 我cy stays. <d>[Chinese] 我cy，这么多人！</d>');
  assert.equal(r.text, 'Label 我cy stays. <d>[Chinese] 我去，这么多人！</d>');
  const p = planDSpeakerFix({ id: 's', dialogue: '何启航：我cy，这么多人！', video_prompt: 'He says <d>[Chinese] 我cy，这么多人！</d>' }, { slang: true });
  assert.equal(p.ok, true); assert.deepEqual(p.swapped, ['我cy→我去']);
  assert.equal(planDSpeakerFix({ id: 's', dialogue: '何启航：我cy，这么多人！', video_prompt: 'He says <d>[Chinese] 我cy，这么多人！</d>' }), null);
});

test('台词栏还是「我cy」、<d> 已换成「我去」：台词门放行', async () => {
  const { checkDialogueInD } = await import('../lib/core/dialogue-d-gate.js');
  const g = checkDialogueInD('何启航：我cy，还真是车钥匙。', 'He says <d>[Chinese] 我去，还真是车钥匙。</d>');
  assert.deepEqual(g.errors.map((e) => e.code), []);
});
