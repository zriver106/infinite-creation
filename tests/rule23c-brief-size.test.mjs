import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { compactPromptBrief, PROMPT_BRIEF_MAX_BYTES } from '../lib/agent/prompt-write-mcp.js';

describe('Rule 23C — get_shot_prompt_brief 体积瘦身与 32KB 预算守卫', () => {
  test('超大 previous_prompt (10KB+) + 整章剧本/原著 + 邻镜 + 大块 scene_master → 压缩至 <=32KB 且核心字段 100% 完整', () => {
    const prevPrompt = 'subject_definitions:\n__MINIMAX_H3_REF_1__ is Jiang Che.\n' + 'A'.repeat(10200);
    const revReq = '必须保留全部站位，只把视线改为看向画右唐知夏。' + '改'.repeat(600);
    const subShots = '0-3s：中景江澈看唐知夏｜3-6s：唐知夏笑答';
    const blocking = '开场：江澈在桌左，唐知夏在桌右。';
    const refs = [{ placeholder: '__MINIMAX_H3_REF_1__', type: 'image(图片)', label: '江澈' }, { placeholder: '__MINIMAX_H3_REF_2__', type: 'audio(音色)', label: '江澈音色' }];
    const huge = {
      shot_id: '9cfa5390-4ad1-489f-a3b1-45f9d6fc12cc',
      idx: 11,
      chapter: '第23章',
      duration: 6,
      camera: '中近景，固定',
      visual: '江澈和唐知夏坐在食堂桌边。',
      dialogue: '江澈：早啊。',
      sub_shots: subShots,
      revision_requirement: revReq,
      revision_rule: '逐条照做',
      previous_prompt: prevPrompt,
      previous_prompt_rule: '局部改',
      scene_blocking: blocking,
      references: refs,
      bound_costumes: [{ character: '江澈', costume_id: 'c1', costume_name: '白T', description: '白色短袖T恤' }],
      chapter_script: '剧'.repeat(12000),
      chapter_novel: '原'.repeat(9000),
      prev_shot: { idx: 10, chapter: '第23章', scene_name: '食堂', people: [{ name: '江澈', costume: '白T', costume_desc: '白'.repeat(200) }], visual: '画'.repeat(600), sub_shots_tail: '尾'.repeat(300), prompt_end: 'E'.repeat(1400) },
      scene_background_people: Array.from({ length: 4 }, (_, i) => ({ shot: '第23章第' + i + '镜', text: 'B'.repeat(800) })),
      scene_master: [{ scene_id: 'sm1', name: '食堂', anchors: Array.from({ length: 30 }, (_, i) => ({ id: i, desc: '桌子'.repeat(40) })) }],
      location: { id: 'loc1', name: '滨海大学', kind: 'campus', assets: Array.from({ length: 30 }, (_, i) => ({ id: 'a' + i, name: '资产' + i })) },
      character_consistency: '人设'.repeat(1500),
      scene_consistency: '场景'.repeat(1500),
    };
    const origBytes = Buffer.byteLength(JSON.stringify(huge), 'utf8');
    assert.ok(origBytes > 60000, '构造输入须 > 60KB，实测 ' + origBytes);

    const out = compactPromptBrief(huge);
    const finalBytes = Buffer.byteLength(JSON.stringify(out), 'utf8');
    assert.ok(finalBytes <= PROMPT_BRIEF_MAX_BYTES, '预期 <= 32768B，实测 ' + finalBytes);
    assert.ok(out._brief_compacted && out._brief_compacted.trimmed.length > 0);
    // 核心返修与参考字段 100% 原样保留
    assert.equal(out.revision_requirement, revReq);
    assert.equal(out.previous_prompt, prevPrompt);
    assert.equal(out.sub_shots, subShots);
    assert.equal(out.scene_blocking, blocking);
    assert.deepEqual(out.references, refs);
    assert.match(String(out.chapter_script), /get_chapter/);
    assert.match(String(out.chapter_novel), /get_chapter/);
  });

  test('小体积 brief 原样透传、不加 _brief_compacted 标记', () => {
    const small = { shot_id: 's1', chapter: '第1章', chapter_script: '江澈：早。', chapter_novel: '天刚亮。', references: [] };
    const out = compactPromptBrief(small);
    assert.deepEqual(out, small);
    assert.equal(out._brief_compacted, undefined);
  });
});
