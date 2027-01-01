import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { osClosedLipRisks } from '../lib/core/prompt-lints.js';
import * as QA from '../lib/agent/clip-qa.js';

const H3_RULES = fs.readFileSync(new URL('../skills/h3-prompt-writing/规则全文.md', import.meta.url), 'utf8');

describe('Rule 24A — OS 防同框他人替嘴规则书与 prompt-lints 校验', () => {
  test('h3 规则书 C-001 #7 包含单人隔离与全员闭唇锁', () => {
    assert.match(H3_RULES, /lip-hijack/);
    assert.match(H3_RULES, /every person visible in frame keeps their lips tightly closed with zero mouth or jaw movement/);
  });

  test('多人 OS 镜仅锁单人闭嘴 → 拦截；加全员闭唇锁或单人出画隔离 → 放行', () => {
    const dlg = '江澈（OS）：不怕你还手，就怕只有我动手。';
    const bad = [
      'Inner-monologue shot for Jiang Che: nobody on screen speaks aloud. Jiang Che\'s lips stay pressed tightly shut.',
      'Exactly 2 named people are in the foreground: Han Zixiao and Jiang Che.',
      'An off-screen male inner-monologue voice (S1), cold, steady, in his usual voice, narrates <d>[Chinese] 不怕你还手，就怕只有我动手。</d>.',
    ].join('\n');
    const errs = osClosedLipRisks(bad, { dialogue: dlg, boundCharCount: 2 });
    assert.ok(errs.some((e) => /全员闭唇锁/.test(e)), JSON.stringify(errs));

    // 加全员闭唇锁 -> 放行
    const goodAll = bad + '\nEvery person visible in frame keeps their lips tightly closed with zero mouth or jaw movement.';
    assert.deepEqual(osClosedLipRisks(goodAll, { dialogue: dlg, boundCharCount: 2 }), []);

    // 单人出画隔离 -> 放行
    const goodSolo = [
      'Only Jiang Che is in the frame; everyone else stays out of frame.',
      'An off-screen male inner-monologue voice (S1), cold, steady, in his usual voice, narrates <d>[Chinese] 不怕你还手，就怕只有我动手。</d>. Jiang Che\'s lips stay closed.',
    ].join('\n');
    assert.deepEqual(osClosedLipRisks(goodSolo, { dialogue: dlg, boundCharCount: 2 }), []);

    // 单人 OS（boundCharCount=1 且无多人）不误报
    assert.deepEqual(osClosedLipRisks(
      'An off-screen male inner-monologue voice (S1), calm, in his usual voice, narrates <d>[Chinese] 不对劲。</d>. Jiang Che\'s lips stay closed.',
      { dialogue: '江澈（OS）：不对劲。', boundCharCount: 1 },
    ), []);
  });
});

describe('Rule 24B — clip-qa lipsync 全半角触发、全员嘴动检查与 AUTO_NOTE_KEYS', () => {
  test('（OS）/(OS)/（心声）/（内心）/（内心独白）/（电话）/（画外）/（旁白）均触发 lipsync 与 lipBurstTimes', () => {
    for (const line of [
      '江澈（OS）：不怕你还手。',
      '江澈(OS)：不怕你还手。',
      '江澈（心声）：不怕你还手。',
      '江澈（内心）：不怕你还手。',
      '江澈（内心独白）：不怕你还手。',
      '王总（电话）：喂。',
      '林默（画外）：开门。',
      '旁白（旁白）：三天后。',
    ]) {
      const ks = QA.qaKeysFor({ lines: [line] });
      assert.ok(ks.includes('lipsync'), '应触发 lipsync：' + line);
      const p = QA.qaPrompt({ lines: [line] });
      assert.match(p, /所有看得见嘴的人物/);
      assert.match(p, /心声本人、同框对手、旁观者及背景露脸角色/);
    }
    const rawLines = QA.dialogueLinesOfShot({ dialogue: '江澈（OS）：不怕。\n旁白：三天后。' });
    assert.ok(rawLines.some((l) => /（心声）/.test(l)));
    assert.ok(rawLines.some((l) => /（旁白）/.test(l)));

    const bt = QA.lipBurstTimes('0-4s：江澈（OS）看向韩子骁\n4-6s：旁白：三天后', 6, ['江澈（OS）：不怕。']);
    assert.ok(bt.length > 0);
  });

  test('AUTO_NOTE_KEYS 包含 lipsync 且失败时自动记红牌审片意见', () => {
    assert.ok(QA.AUTO_NOTE_KEYS.includes('lipsync'));
    const added = [];
    QA.noteQaFailures('p1', { id: 's22', idx: 22 }, 'c1', {
      verdict: 'fail',
      items: [{ key: 'lipsync', ok: false, note: '韩子骁替江澈心声张嘴说话' }],
    }, {
      selectedForShot: () => ({ id: 'c1' }),
      add: (_pid, items) => { added.push(...items); return { added: items }; },
    });
    assert.equal(added.length, 1);
    assert.match(added[0].text, /韩子骁替江澈心声张嘴说话/);
  });
});
