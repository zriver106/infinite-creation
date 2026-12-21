import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { projectDir } from '../lib/core/config.js';
import { isCharacterOffscreenForImage, assembleShotReferences } from '../lib/core/refs.js';
import { awkwardSmileInPrompt, plateInventedCrowd } from '../lib/core/prompt-lints.js';
import { shotConditions, loadRuleIndex, requiredRanges } from '../lib/core/rule-book.js';
import { storyboardContinuityNotes } from '../lib/agent/stage-guards.js';

function makeTempProject() {
  const pid = 'proj-b3-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
  const pdir = projectDir(pid);
  fs.mkdirSync(path.join(pdir, 'assets'), { recursive: true });
  const touch = (rel) => {
    const abs = path.join(pdir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    return rel;
  };
  return { pid, pdir, touch, cleanup: () => fs.rmSync(pdir, { recursive: true, force: true }) };
}

test('Batch 3 #1: isCharacterOffscreenForImage 精准识别画外/裁出画角色且绝不误杀画内人物', () => {
  const names4 = ['韩志成', '江澈', '男同事', '女同事'];
  // 乙机位单拍韩志成（江澈仅在方位/台词中被点名）
  const hanSolo = {
    camera: '中近景，江澈工位前南侧朝北微仰拍韩志成，固定',
    visual: '直接切。韩志成站在江澈桌前隔板外，指着江澈训斥。',
    sub_shots: '0-6s：直接切。韩志成站在江澈桌前隔板外，指着江澈训斥。｜中近景，江澈工位前南侧朝北微仰拍韩志成，固定｜韩志成：江澈！扣两百！',
  };
  assert.equal(isCharacterOffscreenForImage(hanSolo, '韩志成', names4), false);
  assert.equal(isCharacterOffscreenForImage(hanSolo, '江澈', names4), true);
  assert.equal(isCharacterOffscreenForImage(hanSolo, '男同事', names4), true);
  assert.equal(isCharacterOffscreenForImage(hanSolo, '女同事', names4), true);

  // 丙机位单人近景（左右邻座裁在画外，江澈侧脸朝画右男同事说话）
  const jiangSolo = {
    camera: '近景，江澈工位前方北侧朝南对着江澈单人，平视，固定',
    visual: '直接切。江澈坐在工位上，侧脸朝画面右侧的男同事压低声音；女同事裁在画外。',
    sub_shots: '',
  };
  assert.equal(isCharacterOffscreenForImage(jiangSolo, '江澈', ['江澈', '男同事', '女同事']), false);
  assert.equal(isCharacterOffscreenForImage(jiangSolo, '男同事', ['江澈', '男同事', '女同事']), true);
  assert.equal(isCharacterOffscreenForImage(jiangSolo, '女同事', ['江澈', '男同事', '女同事']), true);

  // 甲机位三人同框（韩志成走开）→ 4 人均在画内，全部保留
  const fourInFrame = {
    camera: '中近景，江澈工位前方（北侧隔板外），朝南对着江澈，平视，画面左女同事、中间江澈、画面右男同事，固定',
    visual: '江澈坐着目送韩志成沿过道走回主管办公室，男同事和女同事在两侧打字。',
    sub_shots: '',
  };
  for (const n of names4) {
    assert.equal(isCharacterOffscreenForImage(fourInFrame, n, names4), false, n + ' 应在画内');
  }

  // 多机位正反打（含双方简称如「朝经理」）→ 绝不误杀
  const shotReverse = {
    camera: '近景，罗倩这侧，朝经理，平视，画里一人，固定；近景，经理这侧，朝夏宁，平视，画里一人，固定',
    visual: '销售经理摇头，夏宁回话。',
    sub_shots: '',
  };
  assert.equal(isCharacterOffscreenForImage(shotReverse, '销售经理', ['罗倩', '销售经理', '夏宁']), false);
  assert.equal(isCharacterOffscreenForImage(shotReverse, '夏宁', ['罗倩', '销售经理', '夏宁']), false);
  assert.equal(isCharacterOffscreenForImage(shotReverse, '罗倩', ['罗倩', '销售经理', '夏宁']), true);
});

test('Batch 3 #1: assembleShotReferences 跳过画外人物图、保留画外音色、对齐渲染编号并兼容旧提示词', async () => {
  const tmp = makeTempProject();
  try {
    const imgHan = tmp.touch('assets/han.png');
    const imgJiang = tmp.touch('assets/jiang.png');
    const imgScene = tmp.touch('assets/office.png');
    const audHan = tmp.touch('assets/han.flac');
    const audJiang = tmp.touch('assets/jiang.flac');
    const assets = [
      { id: 'c-han', category: 'character', name: '韩志成', image_path: imgHan, voice_ref: audHan, description: '韩志成，38岁' },
      { id: 'c-jiang', category: 'character', name: '江澈', image_path: imgJiang, voice_ref: audJiang, description: '江澈，25岁' },
      { id: 's-off', category: 'scene', name: '办公室·空场', image_path: imgScene, description: '现代办公室' },
    ];
    const baseShot = {
      id: 'shot-b3-1',
      idx: 5,
      mode: 'auto',
      camera: '中近景，江澈工位前南侧朝北微仰拍韩志成，固定',
      visual: '直接切。韩志成一摆手打断，冷着脸。',
      sub_shots: '',
      dialogue: '韩志成：行了别废话！\n江澈（画外）：主管我这就改。',
      character_ids: ['c-han', 'c-jiang'],
      scene_ids: ['s-off'],
      prop_ids: [],
      costume_ids: [],
      audio_ids: [],
      video_prompt: '',
    };
    const cfg = { generation: { sceneMvRefs: false, sceneMasterRefs: false, emptyPlateForNamed: false, refFacing: 'off' } };
    const project = { id: tmp.pid, name: 'test' };

    // 1) hBrief / 写稿期（skipOffscreenImages: true）：跳过江澈图片，但保留韩志成和江澈（画外）两段音色
    const rBrief = await assembleShotReferences({ cfg, project, shot: baseShot, assets, upload: false, preview: true, skipOffscreenImages: true });
    assert.deepEqual(rBrief.skippedOffscreenChars, ['江澈']);
    const imgLabels = rBrief.references.filter((r) => r.type === 'image').map((r) => r.label);
    const audLabels = rBrief.references.filter((r) => r.type === 'audio').map((r) => r.label);
    assert.equal(imgLabels.length, 2, '只留韩志成图 + 场景图，不送画外江澈图');
    assert.ok(imgLabels[0].startsWith('韩志成'));
    assert.ok(!imgLabels.some((l) => l.startsWith('江澈')));
    assert.equal(audLabels.length, 2, '韩志成与画外江澈音色都应保留');
    assert.ok(audLabels.some((l) => l.includes('江澈的声音')));
    assert.ok(!rBrief.characterDesc.includes('江澈，25岁'));

    // 2) 渲染期（新提示词按跳过后的 4 条 REF 编写）：应保持与 hBrief 完全一致（继续跳过江澈图片）
    const newShot = { ...baseShot, video_prompt: '__MINIMAX_H3_REF_1__ is Han, __MINIMAX_H3_REF_2__ is office, __MINIMAX_H3_REF_3__ Han voice, __MINIMAX_H3_REF_4__ Jiang voice.' };
    const rRenderNew = await assembleShotReferences({ cfg, project, shot: newShot, assets, upload: false, preview: true });
    assert.deepEqual(rRenderNew.skippedOffscreenChars, ['江澈']);
    assert.equal(rRenderNew.references.length, 4);

    // 3) 渲染期（存量旧提示词引用到 REF_5）：应自动兼容回退补回江澈图片，避免旧章编号错位
    const legacyShot = { ...baseShot, video_prompt: '__MINIMAX_H3_REF_1__ __MINIMAX_H3_REF_2__ __MINIMAX_H3_REF_3__ __MINIMAX_H3_REF_4__ __MINIMAX_H3_REF_5__' };
    const rRenderLegacy = await assembleShotReferences({ cfg, project, shot: legacyShot, assets, upload: false, preview: true });
    assert.deepEqual(rRenderLegacy.skippedOffscreenChars, []);
    assert.equal(rRenderLegacy.references.length, 5);
    assert.ok(rRenderLegacy.references[1].label.startsWith('江澈'));
  } finally {
    tmp.cleanup();
  }
});

test('Batch 3 #1: plateInventedCrowd 拦截底图镜私造 FX-009 整群色系与陌生人衣着', () => {
  const plate = { id: 'p1', name: '办公室·乙机位', background: '北侧白墙与灰色工位隔板，远景固定同事低幅办公' };
  const badPalette = 'All the other colleagues wear warm earth tones: pale yellow, wine red, brown, camel, cream.';
  assert.ok(plateInventedCrowd(badPalette, plate).length > 0);

  const badOutfits = 'In the background sits a man in a brown knit sweater, a woman in a cream blouse, and a man in a camel polo shirt.';
  assert.ok(plateInventedCrowd(badOutfits, plate).length > 0);

  const clean = 'The background colleagues from the first frame remain at their desks with subtle typing and occasional glances at their monitors.';
  assert.deepEqual(plateInventedCrowd(clean, plate), []);
  assert.deepEqual(plateInventedCrowd(badPalette, null), []);
});

test('Batch 3 #2: expr_pose 在单人近景/底图镜触发加载 FX（FX-027），awkwardSmileInPrompt 拦未否定 smile', () => {
  const idx = loadRuleIndex('h3-prompt-writing');
  assert.ok(idx, 'h3-prompt-writing index 存在');
  const soloPlateShot = {
    camera: '近景，江澈工位前方北侧朝南对着江澈单人，平视，固定',
    visual: '江澈右手放下，肩膀一垮，笑容也跟着泄掉。',
    sub_shots: '',
    dialogue: '',
    character_ids: ['c-jiang'],
    scene_ids: [],
    prop_ids: [],
    first_frame_path: 'plates/office_c.png',
  };
  const conds = shotConditions(soloPlateShot, {});
  assert.ok(conds.has('expr_pose'));
  const rr = requiredRanges(idx, soloPlateShot, {});
  assert.ok(rr.required_ranges.some((r) => r.id === 'FX'), '单人底图镜必须加载 FX（含 FX-027）');

  // awkwardSmileInPrompt
  assert.deepEqual(awkwardSmileInPrompt('江澈肩膀一垮，笑容也跟着泄掉。', 'A stiff, closed-lip smile is pressed on his face.'), ['smile']);
  assert.deepEqual(awkwardSmileInPrompt('江澈苦笑一声。', 'He gives a wry grin and looks down.'), ['grin']);
  // 否定写法和消退写法放行
  assert.deepEqual(awkwardSmileInPrompt('江澈笑容也跟着泄掉。', 'His mouth stays closed without smiling, any forced smile fades away as his eyes drop.'), []);
  // 普通开心场景不拦
  assert.deepEqual(awkwardSmileInPrompt('江澈开心地笑了。', 'Jiang Che breaks into a warm smile.'), []);
});

test('Batch 3 #3: BLACK_MERGED_WITH_LIVE 检出黑场与实景合拼镜并放行独立黑场镜', () => {
  const merged = [{
    id: 's1', idx: 1, mode: 'auto',
    sub_shots: '0-5s：黑场。「叮——」一声清响。画里什么都没有。｜黑场，无画面，固定\n5-8s：黑场切入。江澈坐在办公室工位前。｜中近景，江澈工位前方，固定',
    visual: '黑场。黑场切入。',
  }];
  const notes1 = storyboardContinuityNotes('', merged, []);
  assert.ok(notes1.some((n) => String(n).startsWith('BLACK_MERGED_WITH_LIVE')), '应报 BLACK_MERGED_WITH_LIVE');

  const standalone = [{
    id: 's1', idx: 1, mode: 'auto',
    sub_shots: '0-5s：黑场。「叮——」一声清响，系统声在画外响起，画里什么都没有。｜黑场，无画面，固定｜系统：交易系统已激活！',
    visual: '纯黑场，无画面。',
  }];
  const notes2 = storyboardContinuityNotes('', standalone, []);
  assert.ok(!notes2.some((n) => String(n).startsWith('BLACK_MERGED_WITH_LIVE')), '独立纯黑场镜不应误报');
});
