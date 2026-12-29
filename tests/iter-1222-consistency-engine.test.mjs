import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-b4-'));
process.env.IC_DATA_DIR = path.join(TMP, 'data');

const { camKey, isCutBetween } = await import('../lib/core/shot-split.js');
const {
  plateBlocker, savePlate, coreScenePlace, sceneApprovedPlatesForShot, plateCoverageOfChapter,
} = await import('../lib/core/camera-plate.js');
const { extractPropScaleLock, propScaleMissing, extractInjuryStateLock, extractMotionPathLock, ANTI_CLIPPING_EN } = await import('../lib/core/prop-scale.js');
const { qaPrompt } = await import('../lib/agent/clip-qa.js');
const { propScaleMissing: lintPropScaleMissing } = await import('../lib/core/prompt-lints.js');
const { recentSameScenePresent, vanishedFromRecentScene } = await import('../lib/agent/prompt-write-mcp.js');
const { Projects, Shots, projectDir } = await import('../lib/core/index.js');

test('Batch 4 #1a: camKey 与 isCutBetween 放行单机位连续缓推/缓拉（EP1 idx 34 / idx 47），仍拦截真正切机位', () => {
  assert.equal(camKey('中景，江澈工位前方，朝南，小幅缓推，第3秒停稳'), camKey('中景，江澈工位前方，朝南，固定'));
  assert.equal(camKey('近景，江澈工位前方，朝南，机位不动'), camKey('近景，江澈工位前方，朝南，缓拉'));

  // EP1 idx 34：0-4s 近景不动 → 4-6s 同一机位缓拉
  const s34 = {
    id: 's34', status: 'done', mode: 'auto',
    sub_shots: '0-4s：江澈把方案推到桌角。｜近景，江澈工位前方，朝南对着江澈，机位不动\n4-6s：同一机位缓拉，带出左右邻座。｜从近景缓拉到中近景',
  };
  assert.equal(plateBlocker(s34), '', '连续缓拉单机位不应被 plateBlocker 误拦');

  // EP1 idx 47：0-3s 固定 → 3-8s 同一镜头 + 小幅缓推
  const s47 = {
    id: 's47', status: 'done', mode: 'auto',
    sub_shots: '0-3s：江澈坐回工位。｜中景，江澈工位前方，朝南对着江澈，固定\n3-8s：同一镜头。江澈叹口气。｜中景，江澈工位前方，朝南对着江澈，小幅缓推，第3秒停稳',
  };
  assert.equal(plateBlocker(s47), '', '同一镜头小幅缓推不应被 plateBlocker 误拦');

  // 真正的硬切 / 换机位依然拦截
  assert.equal(isCutBetween({ camera: '中景，朝南', visual: 'a' }, { camera: '近景，朝北', visual: '直接切。b' }), true);
  const sCut = {
    id: 'scut', status: 'done', mode: 'auto',
    sub_shots: '0-3s：江澈抬头。｜中近景，朝南，固定\n3-6s：直接切。韩志成拍桌。｜中近景，朝北，固定',
  };
  assert.match(plateBlocker(sCut), /先拆镜/);
});

test('Batch 4 #1b: sceneApprovedPlatesForShot 与 plateCoverageOfChapter 精准分类 direct_plate / split_then_plate / other_angle', () => {
  assert.equal(coreScenePlace('【第3场｜白天·上午｜江澈公司办公室·工位区】'), '江澈公司办公室·工位区');
  assert.equal(coreScenePlace('第1场｜白天·近中午｜五缘金店·店门外街边'), '五缘金店·店门外街边');

  const p = Projects.create({ name: 'b4-cov' });
  const plateRel = 'frames/plates/plate-off1/source.png';
  const plateAbs = path.join(projectDir(p.id), plateRel);
  fs.mkdirSync(path.dirname(plateAbs), { recursive: true });
  fs.writeFileSync(plateAbs, 'png');

  const s1 = Shots.create(p.id, {
    chapter: '第1章', idx: 1, scene_name: '【第1场｜白天｜江澈公司办公室·工位区】',
    camera: '中近景，江澈工位前方，朝南对着江澈，固定', visual: '三人坐着', scene_ids: ['sc-off'],
  });
  Shots.setFrameAnchor(s1.id, { first_frame_path: plateRel, first_frame_source: 'upload' });
  const s2 = Shots.create(p.id, {
    chapter: '第1章', idx: 2, scene_name: '【第2场｜白天｜江澈公司办公室·工位区】',
    camera: '中近景，江澈工位前方，朝南对着江澈，小幅缓推', visual: '连续推进', scene_ids: ['sc-off'],
  });
  const s3 = Shots.create(p.id, {
    chapter: '第1章', idx: 3, scene_name: '【第2场｜白天｜江澈公司办公室·工位区】',
    camera: '中近景，朝南；中近景，朝北',
    sub_shots: '0-3s：江澈说话。｜中近景，朝南，固定\n3-6s：直接切。韩志成回话。｜中近景，朝北，固定',
    visual: '双机位切', scene_ids: ['sc-off'],
  });
  const s4 = Shots.create(p.id, {
    chapter: '第1章', idx: 4, scene_name: '【第3场｜白天｜江澈公司办公室·工位区】',
    camera: '全景，南墙玻璃门朝北，固定', visual: '新角度', scene_ids: ['sc-off'],
  });
  const s5 = Shots.create(p.id, {
    chapter: '第1章', idx: 5, scene_name: '【第4场｜夜晚｜出租屋】',
    camera: '中景，固定', visual: '无关场景', scene_ids: ['sc-home'],
  });
  const s6 = Shots.create(p.id, {
    chapter: '第1章', idx: 6, scene_name: '【第5场｜白天｜江澈公司办公室·工位区】',
    camera: '中近景，江澈工位前方，朝南对着江澈，小幅缓推', visual: '切回工位', scene_ids: ['sc-off'],
  });

  savePlate(p.id, {
    id: 'plate-off1', name: 'EP1_甲机位_工位区', camera: '中近景，江澈工位前方，朝南对着江澈，固定',
    background: '后排固定同事若干', source: { rel: plateRel }, approved: plateRel, shots: [s1.id], at: Date.now(),
  });

  // 已挂底图的 s1 默认返回空；未挂底图的 s2/s6 返回同场景底图；不同场景 s5 返回空
  assert.equal(sceneApprovedPlatesForShot(p.id, Shots.get(s1.id)).length, 0);
  assert.equal(sceneApprovedPlatesForShot(p.id, Shots.get(s2.id)).length, 1);
  assert.equal(sceneApprovedPlatesForShot(p.id, Shots.get(s5.id)).length, 0);
  assert.equal(sceneApprovedPlatesForShot(p.id, Shots.get(s6.id)).length, 1);

  const cov = plateCoverageOfChapter(p.id, '第1章');
  assert.equal(cov.total, 6);
  assert.equal(cov.anchored, 1);
  assert.equal(cov.unanchored.length, 4);
  assert.equal(cov.unanchored.find((u) => u.idx === 2).reason, 'neighbor_same_plate');
  assert.equal(cov.unanchored.find((u) => u.idx === 3).reason, 'split_then_plate');
  assert.equal(cov.unanchored.find((u) => u.idx === 4).reason, 'other_angle');
  assert.equal(cov.unanchored.find((u) => u.idx === 6).reason, 'direct_plate');

  // 确认 route.js 接入了 action: 'coverage'
  const routeSrc = fs.readFileSync(path.resolve('app/api/projects/[id]/camera-plates/route.js'), 'utf8');
  assert.match(routeSrc, /b\.action\s*===\s*['"]coverage['"]/);
  assert.match(routeSrc, /plateCoverageOfChapter/);
});

test('Batch 4 #2: prop-scale 物理尺度锁、propScaleMissing 校验与 extractInjuryStateLock 单边伤情持久化', () => {
  assert.equal(lintPropScaleMissing, propScaleMissing);

  const gold = extractPropScaleLock({
    id: 'p-gold', name: '金砖·完整',
    description: '道具图：1公斤标准金条约11.6×5.3×0.9厘米，黄澄澄光亮，无压印无铭文。',
  });
  assert.ok(gold && gold.strict_scale === true);
  assert.match(gold.scale_rule, /手掌\/手指/);

  const rose = extractPropScaleLock({ id: 'p-rose', name: '玫瑰花束·完整', description: '约19支红玫瑰，黑色包装纸包裹。' });
  assert.ok(rose && rose.strict_scale === false);

  const bag = extractPropScaleLock({ id: 'p-bag', name: '肥肠盖浇饭外卖', description: '白色外卖塑料袋装一盒盖浇饭。' });
  assert.ok(bag);
  const tea = extractPropScaleLock({ id: 'p-tea', name: '品牌纸袋与两杯奶茶', description: '白色硬纸手提袋与2杯透明塑料杯奶茶。' });
  assert.ok(tea);
  const pot = extractPropScaleLock({ id: 'p-pot', name: '餐桌电磁炉与小汤锅', description: '带把手的小汤锅。' });
  assert.ok(pot);

  // UI 母版绝不触发物理道具锁
  assert.equal(extractPropScaleLock({ id: 'p-ui', name: '手机·屏幕·11:00·正视UI母版', description: '屏幕字' }), null);

  // propScaleMissing：缺尺寸词命中，写了尺寸/比例词放行，非 strict 道具不误杀
  assert.deepEqual(propScaleMissing('He holds a shiny yellow object on the desk.', [gold]), ['金砖·完整']);
  assert.deepEqual(propScaleMissing('He holds a solid gold ingot about 11.6 cm long fitting across his palm.', [gold]), []);
  assert.deepEqual(propScaleMissing('He holds a bouquet on the street.', [rose]), []);

  // extractInjuryStateLock：同场 3 镜 + 跨集衔接 + 伤妆服装 + 明确擦拭消退
  const assetsById = new Map([
    ['cost-slap', { id: 'cost-slap', name: '韩子骁·挨耳光后', category: 'costume' }],
  ]);
  const sA = { id: 'ia', chapter: '第3章', idx: 21, scene_ids: ['sc1'], visual: '韩子骁捂着左脸，嘴角流出一道血，吐出一口血痰。', costume_ids: [] };
  const sB = { id: 'ib', chapter: '第3章', idx: 22, scene_ids: ['sc1'], visual: '韩子骁瞪着眼怒吼。', costume_ids: [] };
  const sC = { id: 'ic', chapter: '第4章', idx: 1, scene_ids: ['sc1'], visual: '次镜接着拍韩子骁。', costume_ids: ['cost-slap'] };
  const sD = { id: 'id', chapter: '第4章', idx: 2, scene_ids: ['sc1'], visual: '第二天，韩子骁洗净脸部消肿后出门。', costume_ids: [] };
  const sE = { id: 'ie', chapter: '第4章', idx: 3, scene_ids: ['sc1'], visual: '韩子骁平静地喝茶。', costume_ids: [] };
  const nav = [sA, sB, sC, sD, sE];

  const lkB = extractInjuryStateLock(sB, nav, assetsById);
  assert.ok(lkB && lkB.active && lkB.side === 'left' && lkB.has_blood === true);
  const lkC = extractInjuryStateLock(sC, nav, assetsById);
  assert.ok(lkC && lkC.active && lkC.costumes.includes('韩子骁·挨耳光后'));
  const lkE = extractInjuryStateLock(sE, nav, assetsById);
  assert.equal(lkE, null, '明确写明第二天洗净消肿且换下伤妆服装后应解除锁');
});

test('Batch 4 #3 & #4: recentSameScenePresent / vanishedFromRecentScene 防主角蒸发防误杀 + FX-033/034/035 已编译落盘', () => {
  const assets = new Map([
    ['c-jc', { id: 'c-jc', name: '江澈', category: 'character' }],
    ['c-tzx', { id: 'c-tzx', name: '唐知夏', category: 'character' }],
    ['c-zjc', { id: 'c-zjc', name: '赵景程', category: 'character' }],
    ['c-hzc', { id: 'c-hzc', name: '韩志成', category: 'character' }],
  ]);
  const lookup = (id) => assets.get(id);

  const s1 = {
    id: 'v1', chapter: '第5章', idx: 26, scene_ids: ['sc-hall'], character_ids: ['c-jc', 'c-tzx'],
    visual: '江澈和唐知夏坐在餐桌旁。',
    video_prompt: '__MINIMAX_H3_REF_1__ is Jiang Che, a man: T-shirt.\n__MINIMAX_H3_REF_2__ is Tang Zhixia, a woman: T-shirt.',
  };
  const s2 = {
    id: 'v2', chapter: '第5章', idx: 27, scene_ids: ['sc-hall'], character_ids: ['c-zjc'],
    camera: '近景，赵景程，固定',
    visual: '赵景程冷哼一声。',
    video_prompt: '__MINIMAX_H3_REF_1__ is Zhao Jingcheng, a man: black tee.',
  };
  // 第 3 镜拉回中景却彻底抹掉江澈和唐知夏 → 必须检出
  const s3Bad = {
    id: 'v3', chapter: '第5章', idx: 28, scene_ids: ['sc-hall'], character_ids: ['c-zjc'],
    camera: 'FIXED，中景，餐桌前',
    visual: '赵景程从桌上拿走两杯奶茶。',
  };
  const list = [s1, s2, s3Bad];
  const present = recentSameScenePresent(list, s3Bad, 3, { assetLookup: lookup });
  assert.equal(present.length, 3);
  const vanished = vanishedFromRecentScene(list, s3Bad, '__MINIMAX_H3_REF_1__ is Zhao Jingcheng, a man: black tee. Strangers sit at the table.', { windowSize: 3, assetLookup: lookup });
  assert.ok(vanished.some((x) => x.en === 'Jiang Che'));
  assert.ok(vanished.some((x) => x.en === 'Tang Zhixia'));

  // 紧景/单人近景不误报
  const s3Solo = { ...s3Bad, camera: '近景，赵景程单人，画里一人，固定' };
  assert.deepEqual(vanishedFromRecentScene([s1, s2, s3Solo], s3Solo, '__MINIMAX_H3_REF_1__ is Zhao Jingcheng.', { windowSize: 3, assetLookup: lookup }), []);

  // 前镜明确写明离场的角色不误报
  const s1Exit = {
    id: 'e1', chapter: '第1章', idx: 6, scene_ids: ['sc-off'], character_ids: ['c-jc', 'c-hzc'],
    visual: '韩志成转身走开，沿过道走回主管办公室。',
    video_prompt: '__MINIMAX_H3_REF_1__ is Jiang Che, a man: shirt.\n__MINIMAX_H3_REF_2__ is Han Zhicheng, a man: shirt.',
  };
  const s2After = { id: 'e2', chapter: '第1章', idx: 7, scene_ids: ['sc-off'], character_ids: ['c-jc'], camera: '中景，工位区，固定', visual: '江澈坐着叹气。' };
  assert.deepEqual(vanishedFromRecentScene([s1Exit, s2After], s2After, '__MINIMAX_H3_REF_1__ is Jiang Che.', { windowSize: 3, assetLookup: lookup }), []);

  // 规则书编译产物核验 FX-033 / FX-034 / FX-035
  const fullRules = fs.readFileSync(path.resolve('skills/h3-prompt-writing/规则全文.md'), 'utf8');
  assert.match(fullRules, /FX-033/);
  assert.match(fullRules, /FX-034/);
  assert.match(fullRules, /FX-035/);
});

test('iter-1222-injury-side-lock: 左嘴角/本人左右侧识别 + 伤情服装 description 权威提取 + 镜面方向提醒', () => {
  // 1) 左嘴角 / 右唇角 / 本人右侧等文本线索识别 + 镜面方向提示
  const sLeftLip = { id: 'il1', chapter: '第4章', idx: 7, scene_ids: ['sc1'], visual: '韩子骁抬头，左嘴角挂着一小道血丝。', costume_ids: [] };
  const lkLeftLip = extractInjuryStateLock(sLeftLip, [sLeftLip], new Map());
  assert.ok(lkLeftLip && lkLeftLip.active);
  assert.equal(lkLeftLip.side, 'left');
  assert.equal(lkLeftLip.has_blood, true);
  assert.match(lkLeftLip.lock_rule, /本人左侧（正面面对镜头时严格位于画面右侧 screen-right/);

  const sRightLip = { id: 'ir1', chapter: '第4章', idx: 8, scene_ids: ['sc1'], visual: '对方右唇角渗血，伤在本人右侧（画面左侧）。', costume_ids: [] };
  const lkRightLip = extractInjuryStateLock(sRightLip, [sRightLip], new Map());
  assert.ok(lkRightLip && lkRightLip.active);
  assert.equal(lkRightLip.side, 'right');
  assert.equal(lkRightLip.has_blood, true);
  assert.match(lkRightLip.lock_rule, /本人右侧（正面面对镜头时严格位于画面左侧 screen-left/);

  // 2) 伤情服装资产 description 权威覆盖（即使分镜文本未重复写方向或出现反向干扰词，仍以服装 description 为准）
  const assetsById = new Map([
    ['cost-slap-l', {
      id: 'cost-slap-l',
      name: '韩子骁·挨耳光后',
      category: 'costume',
      description: '我方资产ID：C01；挂在角色：韩子骁；伤在本人左侧（画面右侧）——左嘴角一小道血丝、左脸颊比右脸略鼓。',
    }],
    ['cost-slap-r', {
      id: 'cost-slap-r',
      name: '反派·脸肿带伤',
      category: 'costume',
      description: '右脸颊比左脸略鼓，右嘴角有干涸血迹。',
    }],
  ]);
  const sNoCue = { id: 'ic1', chapter: '第4章', idx: 1, scene_ids: ['sc1'], visual: '韩子骁冷着脸站在人群前。', costume_ids: ['cost-slap-l'] };
  const lkCostAuth = extractInjuryStateLock(sNoCue, [sNoCue], assetsById);
  assert.ok(lkCostAuth && lkCostAuth.active);
  assert.equal(lkCostAuth.side, 'left');
  assert.equal(lkCostAuth.has_blood, true);
  assert.match(lkCostAuth.lock_rule, /本人左侧（正面面对镜头时严格位于画面右侧 screen-right/);

  // 即使前镜文本出现误写干扰（右脸），已绑定服装资产 description 的权威单边方向仍优先
  const sNoisyPrev = { id: 'in1', chapter: '第4章', idx: 2, scene_ids: ['sc1'], visual: '画面写错成右脸红肿。', costume_ids: [] };
  const sCur = { id: 'in2', chapter: '第4章', idx: 3, scene_ids: ['sc1'], visual: '韩子骁继续争辩。', costume_ids: ['cost-slap-l'] };
  const lkOverride = extractInjuryStateLock(sCur, [sNoisyPrev, sCur], assetsById);
  assert.equal(lkOverride.side, 'left', '已绑定伤情服装 description 应优先于分镜文本干扰');

  // 对比句「右脸颊比左脸略鼓」不能被「比左脸」误判成 left
  const sRightComp = { id: 'ic2', chapter: '第4章', idx: 4, scene_ids: ['sc1'], visual: '他站着不动。', costume_ids: ['cost-slap-r'] };
  const lkRightComp = extractInjuryStateLock(sRightComp, [sRightComp], assetsById);
  assert.equal(lkRightComp.side, 'right');
  assert.equal(lkRightComp.has_blood, true);
});

test('iter-1223-mirror-and-lcd-rules: 伤情中英文双锚（screen-right / screen-left）与规则书 FX-036 落点校验', () => {
  const sL = { id: 'm1', chapter: '第3章', idx: 10, scene_ids: ['sc-m'], visual: '他左脸红肿，左嘴角带血丝。', costume_ids: [] };
  const lkL = extractInjuryStateLock(sL, [sL], new Map());
  assert.equal(lkL.side, 'left');
  assert.match(lkL.lock_rule, /screen-right：his own anatomical left cheek and left mouth corner on the screen-right side when facing the camera, opposite side screen-left completely clean/);
  assert.match(lkL.lock_rule, /严禁因写 left 而画到画面左侧/);

  const sR = { id: 'm2', chapter: '第3章', idx: 11, scene_ids: ['sc-m'], visual: '他右脸肿胀，右嘴角渗血。', costume_ids: [] };
  const lkR = extractInjuryStateLock(sR, [sR], new Map());
  assert.equal(lkR.side, 'right');
  assert.match(lkR.lock_rule, /screen-left：his own anatomical right cheek and right mouth corner on the screen-left side when facing the camera, opposite side screen-right completely clean/);
  assert.match(lkR.lock_rule, /严禁因写 right 而画到画面右侧/);

  const fullRules = fs.readFileSync(path.resolve('skills/h3-prompt-writing/规则全文.md'), 'utf8');
  assert.match(fullRules, /〔FX-036〕/);
  assert.match(fullRules, /精确读数载体避数字冲突/);
  assert.match(fullRules, /机位底图状态匹配硬规/);
});

test('iter-1223-anti-clipping-rule: extractMotionPathLock 命中家具走动镜并零误杀静态/室外镜', () => {
  // 1) 办公工位走动 + 挂底图 → 触发 motion_path_rule 且带底图防穿隔板提示与英文禁令
  const sWalkPlate = {
    id: 'ac1',
    scene_name: '办公室工位区',
    camera: '中景，固定',
    visual: '韩志成转身离开，走向后景主管室。',
    sub_shots: '0-3s：韩志成转身离开｜中景',
    first_frame_path: 'plates/plate-be090b16.png',
  };
  const lk1 = extractMotionPathLock(sWalkPlate);
  assert.ok(lk1 && lk1.active);
  assert.ok(lk1.scene_cues.includes('办公'));
  assert.ok(lk1.motion_cues.some((c) => /离开|走向|走/.test(c)));
  assert.equal(lk1.en_anchor, ANTI_CLIPPING_EN);
  assert.match(lk1.rule, /FX-037/);
  assert.match(lk1.rule, /已挂首帧\/机位底图/);
  assert.match(lk1.rule, /never walk, pass, clip, or phase through desks, monitors, chairs, or cubicle partitions/);

  // 2) 餐厅/金店柜台走动无底图 → 触发但不带底图附加句
  const sShop = {
    id: 'ac2',
    scene_name: '金店柜台区',
    camera: '中景',
    visual: '店员绕过柜台出门迎客。',
    sub_shots: '',
  };
  const lk2 = extractMotionPathLock(sShop);
  assert.ok(lk2 && lk2.active);
  assert.doesNotMatch(lk2.rule, /已挂首帧\/机位底图/);

  // 3) 静态办公坐着敲键盘（无位移词）→ 返回 null（0 噪音）
  const sStaticOffice = {
    id: 'ac3',
    scene_name: '办公室工位区',
    camera: '近景',
    visual: '江澈坐在工位前敲键盘，盯着显示器皱眉。',
    sub_shots: '0-4s：坐着敲键盘｜近景',
  };
  assert.equal(extractMotionPathLock(sStaticOffice), null);

  // 4) 室外街道走路（非实体家具区）→ 返回 null（0 噪音）
  const sStreet = {
    id: 'ac4',
    scene_name: '街头人行道',
    camera: '中景',
    visual: '江澈大步走向街口离开。',
    sub_shots: '0-4s：沿人行道向前走｜中景',
  };
  assert.equal(extractMotionPathLock(sStreet), null);
});

test('iter-1223-anti-clipping-rule: 规则书 FX-037 落点与成片质检 clip-qa 物理穿模硬伤驳回校验', () => {
  const fullRules = fs.readFileSync(path.resolve('skills/h3-prompt-writing/规则全文.md'), 'utf8');
  assert.match(fullRules, /〔FX-037〕/);
  assert.match(fullRules, /物理防穿模与动线避障硬规/);
  assert.match(fullRules, /never walk, pass, clip, or phase through desks, monitors, chairs, or cubicle partitions/);

  const qa = qaPrompt({ visual: '办公室里韩志成转身离开', frameTimes: [0.3, 2.3, 4.3] });
  assert.match(qa, /物理穿模：人物躯干、腰腿或四肢直接穿透或穿过办公桌、电脑显示器、工位隔板、柜台、餐桌椅等实心家具/);
});
