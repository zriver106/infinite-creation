// Rule 20：多人场景私密心理强制走闭口心声（OS）+ 禁多人出声自语/念系统秘密 + OS 闭口 narrates 强校验
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkScriptDraft,
  checkScriptW,
  storyboardContinuityNotes,
  OS_CHAPTER_MAX,
  OS_PER_SCENE_MAX,
  OS_RATIO_MAX,
} from '../lib/agent/stage-guards.js';
import {
  multiPersonSelfTalkRisks,
  osClosedLipRisks,
} from '../lib/core/prompt-lints.js';

test('Rule 20A：剧本阶段 MULTI_PERSON_SELF_TALK 拦截多人自语/对光幕/系统秘密，放行独处与 OS/电话', () => {
  assert.equal(OS_CHAPTER_MAX, 6);
  assert.equal(OS_PER_SCENE_MAX, 2);
  assert.equal(OS_RATIO_MAX, 0.10);

  // 多人在场 + 出声自语 / 念叨 / 对光幕 / 系统秘密 → 均报 MULTI_PERSON_SELF_TALK
  const multiBad = [
    '## 本章节拍表',
    '【第1场｜白天｜办公室】',
    '在场：江澈、男同事、女同事',
    '服装：江澈·T恤；男同事·衬衫',
    '道具：手机',
    '情绪：惊疑',
    '[画面：三人都坐在工位。]',
    '江澈（低声念叨）：不会真是幻觉吧。',
    '江澈（对着光幕）：系统，你是不是真的？',
    '江澈：累计交易十次就能解锁祛病丸了。',
    '【衔接→下一集】换地',
  ].join('\n');
  const hits = checkScriptDraft(multiBad, '').filter((x) => x.code === 'MULTI_PERSON_SELF_TALK');
  assert.equal(hits.length, 3, JSON.stringify(hits));
  assert.ok(hits.every((h) => h.detail.includes('（OS）')));
  assert.ok(checkScriptW(multiBad).some((x) => x.code === 'MULTI_PERSON_SELF_TALK'));

  // 多人在场改写为 OS，或电话沟通 → 不报 MULTI_PERSON_SELF_TALK
  const multiOk = [
    '## 本章节拍表',
    '【第1场｜白天｜办公室】',
    '在场：江澈、男同事',
    '服装：江澈·T恤；男同事·衬衫',
    '道具：手机',
    '情绪：窃喜',
    '[画面：男同事在旁边打字。]',
    '江澈（OS）：不会真是幻觉吧。',
    '江澈（OS）：先把这单糊弄过去。',
    '【衔接→下一集】换地',
  ].join('\n');
  const okRes = checkScriptDraft(multiOk, '');
  assert.ok(!okRes.some((x) => x.code === 'MULTI_PERSON_SELF_TALK'), JSON.stringify(okRes));
  assert.ok(!okRes.some((x) => x.code === 'OS_PER_SCENE'), '单场 2 句 OS 允许');

  // 彻底独处（只有江澈 + 系统）→ 允许短自语与对系统说话
  const soloOk = [
    '## 本章节拍表',
    '【第1场｜夜｜出租屋】',
    '在场：江澈',
    '服装：江澈·T恤',
    '道具：手机',
    '情绪：惊奇',
    '[画面：出租屋里只有江澈一人，他盯着光幕。]',
    '江澈（低声自语）：这交易系统还挺正经。',
    '【衔接→下一集】换地',
  ].join('\n');
  assert.ok(!checkScriptDraft(soloOk, '').some((x) => x.code === 'MULTI_PERSON_SELF_TALK'));
});

test('Rule 20B：分镜 storyboardContinuityNotes 检出 MULTI_PERSON_ALOUD_MONOLOGUE，豁免独处/系统、非秘密（念）与银行电话', () => {
  const assets = [
    { id: 'c1', category: 'character', name: '江澈' },
    { id: 'c2', category: 'character', name: '小孟' },
    { id: 'sys', category: 'character', name: '系统' },
    { id: 'mgr', category: 'character', name: '客户经理' },
  ];
  const shots = [
    // 多人在画 + 系统秘密 → 报
    { idx: 1, character_ids: ['c1', 'c2'], visual: '两人站大厅', dialogue: '江澈：系统，你真是真的吗？' },
    // 多人在画 + 画面写小声自嘲/嘀咕 → 报
    { idx: 2, character_ids: ['c1', 'c2'], visual: '江澈低头小声自嘲', dialogue: '江澈：算盘打得挺响。' },
    // 独处 + 系统（排除系统后仅 1 个真人）→ 不报
    { idx: 3, character_ids: ['c1', 'sys'], visual: '江澈对光幕嘀咕', dialogue: '江澈：交易冷却时间还有多久？' },
    // （念）非系统秘密纸面字 → 不报
    { idx: 4, character_ids: ['c1', 'c2'], visual: '江澈低声念收据', dialogue: '江澈（念）：全款已结清。' },
    // 银行客户经理电话「权限升了好」→ 不报
    { idx: 5, character_ids: ['c1', 'mgr'], visual: '江澈打电话', dialogue: '江澈：权限升了好。理财就算了。\n客户经理：好的好的！' },
    // 多人但标了（OS）→ 不报
    { idx: 6, character_ids: ['c1', 'c2'], visual: '江澈点头，眼神微动', dialogue: '江澈（OS）：累计交易十次了。' },
  ];
  const hits = storyboardContinuityNotes('', shots, assets).filter((n) => n.includes('MULTI_PERSON_ALOUD_MONOLOGUE'));
  assert.equal(hits.length, 2, JSON.stringify(hits));
  assert.ok(hits.some((x) => x.startsWith('第1镜')));
  assert.ok(hits.some((x) => x.startsWith('第2镜')));
});

test('Rule 20C：E-017 多人自语拦截（含防 lowercase himself 绕过）与 C-006 OS 闭口 narrates 校验', () => {
  // 多人镜：mutters / under his breath / half to himself / mutters to himself 均拦截
  assert.ok(multiPersonSelfTalkRisks('Jiang Che (S1), mutters to himself <d>[Chinese] 起这么早</d>', { boundCharCount: 3 }).length > 0);
  assert.ok(multiPersonSelfTalkRisks('Jiang Che (S1), low, under his breath, says <d>[Chinese] 算了</d>', { boundCharCount: 2 }).length > 0);
  assert.ok(multiPersonSelfTalkRisks('Jiang Che (S1), half to himself, says <d>[Chinese] 奇怪</d>', { boundCharCount: 2 }).length > 0);

  // 独处镜（1 人）→ 放行
  assert.deepEqual(multiPersonSelfTalkRisks('Jiang Che (S1), mutters to himself <d>[Chinese] 起这么早</d>', { boundCharCount: 1 }), []);

  // 明确贴耳/对另一位在场具名角色低语 → 放行
  assert.deepEqual(multiPersonSelfTalkRisks('Han Zixiao (S1) leans in to whisper to Xu Manning <d>[Chinese] 看好了</d>', { boundCharCount: 2 }), []);
  assert.deepEqual(multiPersonSelfTalkRisks('Jiang Che (S1), speaking quietly to Xiao Meng, says <d>[Chinese] 等一下</d>', { boundCharCount: 2 }), []);
  assert.deepEqual(multiPersonSelfTalkRisks('Jiang Che (S1), mutters to Xiao Meng <d>[Chinese] 别说话</d>', { boundCharCount: 2 }), []);
  assert.deepEqual(multiPersonSelfTalkRisks('An off-screen male inner-monologue voice (S1), muted, narrates <d>[Chinese] 真假</d>', { boundCharCount: 3 }), []);

  // C-006：OS 缺 inner-monologue voice / narrates 或缺闭唇约束均拦截；短信（kind=os）豁免
  const badOs1 = 'Jiang Che (S1), calm, in his usual voice, says <d>[Chinese] 先别声张。</d> His lips stay closed.';
  assert.ok(osClosedLipRisks(badOs1, { dialogue: '江澈（OS）：先别声张。' }).some((x) => /inner-monologue voice/.test(x)));
  const badOs2 = 'An off-screen male inner-monologue voice (S1), calm, in his usual voice, narrates <d>[Chinese] 先别声张。</d>';
  assert.ok(osClosedLipRisks(badOs2, { dialogue: '江澈（OS）：先别声张。' }).some((x) => /闭唇约束/.test(x)));
  const goodOs = 'An off-screen male inner-monologue voice (S1), calm, in his usual voice, narrates <d>[Chinese] 先别声张。</d> Nobody on screen is speaking; Jiang Che listens with his lips closed.';
  assert.deepEqual(osClosedLipRisks(goodOs, { dialogue: '江澈（OS）：先别声张。' }), []);
  assert.deepEqual(osClosedLipRisks('An off-screen female voice (S1) says <d>[Chinese] 到账了。</d>', { dialogue: '唐知夏（短信）：到账了。' }), []);
});
