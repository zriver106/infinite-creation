import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { osVisualContradictionRisks } from '../lib/core/prompt-lints.js';

test('Rule 20B: osVisualContradictionRisks catches EP01/EP06/EP08 speaking visuals on pure OS shots', () => {
  const cases = [
    ['EP01 #22', '江澈（OS）：系统，系统……你是真的还是假的？', '江澈先看了看左右，嘴几乎贴着桌面，压着嗓子问。'],
    ['EP01 #35', '江澈（OS）：还好，不出声也行……\n江澈（OS）：不然天天对空气说话，得被送神经科', '江澈松了口气，压着声音自言自语。'],
    ['EP01 #38', '江澈（OS）：能换黄金……就是周围没东西能换？', '江澈压着嗓子，一边琢磨一边小声念叨。'],
    ['EP06 #03', '江澈（OS）：打八折？看不起谁呢？我是缺那七十多块的人吗？', '江澈低头夹着小青龙，嘴里小声嘀咕，眉毛一挑。'],
    ['EP06 #04', '江澈（OS）：……上午还是。\n江澈（OS）：吃个饭都能碰上电视剧桥段，也是没谁了。', '他边嚼边小声嘀咕，摇了摇头。'],
    ['EP06 #08', '江澈（OS）：好骗？替人付六百块饭钱的，才叫好骗。', '他低头拨了拨碗里的虾，小声自嘲。随后他望着过道东头，小声吐槽。'],
    ['EP08 #36', '江澈（OS）：金子全卖了……早知道留一块挂脖子上。', '他撇撇嘴，自嘲地小声嘀咕。'],
    ['EP08 #41', '江澈（OS）：昨天上午，还在为两百块罚款和绩效犯愁……', '他低头看着方向盘，小声嘀咕。'],
    ['低声念出/冲人开口', '江澈（OS）：不对劲。', '他盯着屏幕低声念出，随后冲着店员开口说。'],
  ];
  for (const [label, dialogue, visual] of cases) {
    const hits = osVisualContradictionRisks(dialogue, visual);
    assert.ok(hits.length > 0, `expected hit for ${label}, got []`);
  }
});

test('Rule 20B: osVisualContradictionRisks allows closed-lip OS, negation, spoken dialogue, and message OS', () => {
  assert.deepEqual(
    osVisualContradictionRisks('江澈（OS）：太贵了。', '他双唇自然合拢，嘴角放平，下颌放松，只用眼睛、眉头和肩膀表现情绪。双唇一直自然合拢，保持到镜头结束。'),
    [],
  );
  assert.deepEqual(
    osVisualContradictionRisks('江澈（OS）：不能让人听见。', '他没有小声嘀咕，也不自言自语，只是盯着手机。'),
    [],
  );
  // Spoken dialogue is exempt (whispering to another person is valid)
  assert.deepEqual(
    osVisualContradictionRisks('江澈：等会儿走。', '江澈压着嗓子问。'),
    [],
  );
  // Mixed OS + spoken dialogue is exempt (shot has real spoken line)
  assert.deepEqual(
    osVisualContradictionRisks('江澈（OS）：先稳住。\n江澈：行，我知道了。', '他压着嗓子说。'),
    [],
  );
  // Text message marker is exempt
  assert.deepEqual(
    osVisualContradictionRisks('林总（微信）：到门口了吗？', '江澈低声念出消息。'),
    [],
  );
});

test('Rule 20B & Rule 26A/26B are codified across script-rules, adapt-rules, and h3-prompt-writing', () => {
  const root = process.cwd();
  const wRule = fs.readFileSync(path.join(root, 'skills', 'script-rules', '规则全文.md'), 'utf8');
  assert.match(wRule, /Rule 20B/);
  assert.match(wRule, /试衣间薄帘内/);
  assert.match(wRule, /严禁用 `（小声）`\/`（自语）`/);

  const adaptRule = fs.readFileSync(path.join(root, 'skills', 'adapt-rules', '规则全文.md'), 'utf8');
  assert.match(adaptRule, /〔S-031〕/);
  assert.match(adaptRule, /Rule 26A/);
  assert.match(adaptRule, /Rule 26B/);
  assert.match(adaptRule, /掌心淡色指甲印/);
  assert.match(adaptRule, /小声嘀咕/);

  const h3Rule = fs.readFileSync(path.join(root, 'skills', 'h3-prompt-writing', '规则全文.md'), 'utf8');
  assert.match(h3Rule, /后续严禁从台面复现或再拿/);
  assert.match(h3Rule, /毫米级微细节/);
  assert.match(h3Rule, /禁无脸手特写拼画外他人拿取/);
});
