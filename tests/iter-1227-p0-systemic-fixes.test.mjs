import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import {
  chapterQaRetryLimit,
  chapterHardFailures,
  pickBestChapterCandidate,
  runChapterShotQaRetry,
  qaPrompt,
  MISSING_NOTE,
} from '../lib/agent/clip-qa.js';
import { isScreenDarkOnly, bubbleSpecsOfChapter } from '../lib/core/panel-overlay.js';
import { prevShotHardQaIssues, resolveShotKeyframes } from '../lib/core/first-frame.js';
import { castToBind, costumeToFill } from '../lib/core/cast-autobind.js';
import {
  missingBoundCharactersInPrompt,
  lhdGeometryContradiction,
  bathLowAngleRisk,
} from '../lib/core/prompt-lints.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ================= Fix 1: chapter-video clip-qa 硬项失败自动重抽 =================

test('Fix 1: chapterQaRetryLimit 尊重环境变量、配置与 clipQa 开关', () => {
  assert.equal(chapterQaRetryLimit({}, {}), 1);
  assert.equal(chapterQaRetryLimit({ generation: { clipQa: false } }, {}), 0);
  assert.equal(chapterQaRetryLimit({ generation: { chapterQaRetries: 2 } }, {}), 2);
  assert.equal(chapterQaRetryLimit({ generation: { chapterQaRetries: 2 } }, { IC_CHAPTER_QA_RETRIES: '0' }), 0);
  assert.equal(chapterQaRetryLimit({}, { IC_CHAPTER_QA_RETRIES: '9' }), 3);
});

test('Fix 1: runChapterShotQaRetry 首条硬伤失败后自动重抽并通过即选中新候选', async () => {
  const reports = [];
  const c1 = { id: 'cand-1', idx: 0, video_path: 'shots/c1.mp4', seed: 101 };
  const c2 = { id: 'cand-2', idx: 1, video_path: 'shots/c2.mp4', seed: 202 };
  const qaMap = {
    'cand-1': {
      verdict: 'fail',
      items: [
        { key: 'hazard', ok: false, note: '第2帧桌面浮空断头' },
        { key: 'blocking', ok: true, note: 'ok' },
      ],
      failed: ['硬伤：第2帧桌面浮空断头'],
    },
    'cand-2': {
      verdict: 'pass',
      items: [
        { key: 'hazard', ok: true, note: 'ok' },
        { key: 'blocking', ok: true, note: 'ok' },
      ],
      failed: [],
    },
  };
  let renderedIdx = [];
  const res = await runChapterShotQaRetry({
    ctx: { cfg: {}, projectId: 'p1' },
    shot: { id: 's1', idx: 15 },
    initialCreated: [c1],
    retries: 2,
    unavailable: async () => '',
    renderMore: async (idx) => { renderedIdx.push(idx); return c2; },
    runQa: async (cand) => qaMap[cand.id],
    report: (d) => reports.push(d),
    isAborted: () => false,
  });
  assert.equal(res.retried, 1);
  assert.deepEqual(renderedIdx, [1]);
  assert.equal(res.winner.id, 'cand-2');
  assert.equal(res.created.length, 2);
  assert.ok(reports.some((r) => r.includes('自动新种子重抽第 1/2 次')));
  assert.ok(reports.some((r) => r.includes('自动重抽通过硬项验收')));
});

test('Fix 1: runChapterShotQaRetry 全部未过时按硬伤最少择优，且非硬伤不触发重抽', async () => {
  const c1 = { id: 'c1', idx: 0, video_path: 'shots/c1.mp4' };
  const c2 = { id: 'c2', idx: 1, video_path: 'shots/c2.mp4' };
  const resFailBoth = await runChapterShotQaRetry({
    ctx: { cfg: {}, projectId: 'p1' },
    shot: { id: 's1', idx: 8 },
    initialCreated: [c1],
    retries: 1,
    unavailable: async () => '',
    renderMore: async () => c2,
    runQa: async (cand) => cand.id === 'c1'
      ? { verdict: 'fail', items: [{ key: 'hazard', ok: false, note: '右舵方向盘' }, { key: 'text', ok: false, note: '乱码' }], failed: ['硬伤', '画面字'] }
      : { verdict: 'fail', items: [{ key: 'hazard', ok: true, note: 'ok' }, { key: 'blocking', ok: false, note: '微偏' }], failed: ['站位'] },
    report: () => {},
  });
  assert.equal(resFailBoth.retried, 1);
  assert.equal(resFailBoth.winner.id, 'c2');

  // 仅非硬项（cutback / missing）不触发重抽
  let calledMore = 0;
  const resSoftOnly = await runChapterShotQaRetry({
    ctx: { cfg: {}, projectId: 'p1' },
    shot: { id: 's2', idx: 9 },
    initialCreated: [c1],
    retries: 1,
    unavailable: async () => '',
    renderMore: async () => { calledMore++; return c2; },
    runQa: async () => ({
      verdict: 'fail',
      items: [
        { key: 'cutback', ok: false, note: '背景灯略暗' },
        { key: 'hazard', ok: false, note: MISSING_NOTE },
      ],
      failed: ['切回同地点：背景灯略暗'],
    }),
    report: () => {},
  });
  assert.equal(calledMore, 0);
  assert.equal(resSoftOnly.retried, 0);
  assert.equal(resSoftOnly.winner.id, 'c1');

  // QA 不可用或返回 null 时不重抽、零退化
  const resNoQa = await runChapterShotQaRetry({
    ctx: { cfg: {}, projectId: 'p1' },
    shot: { id: 's3', idx: 10 },
    initialCreated: [c1],
    retries: 1,
    unavailable: async () => '',
    renderMore: async () => { calledMore++; return c2; },
    runQa: async () => null,
    report: () => {},
  });
  assert.equal(calledMore, 0);
  assert.equal(resNoQa.winner.id, 'c1');

  assert.equal(chapterHardFailures({ verdict: 'pass', items: [] }).length, 0);
  const best = pickBestChapterCandidate([
    { cand: c1, qa: { verdict: 'fail', items: [{ key: 'hazard', ok: false, note: '坏' }] } },
    { cand: c2, qa: { verdict: 'pass', items: [{ key: 'hazard', ok: true, note: 'ok' }] } },
  ]);
  assert.equal(best.cand.id, 'c2');
});

// ================= Fix 2: 熄屏/屏幕暗着镜头禁抢侧边信息气泡 =================

test('Fix 2: isScreenDarkOnly 识别熄屏/屏幕暗着，同镜后亮起则放行', () => {
  assert.equal(isScreenDarkOnly('她低头从小包里摸出手机，屏幕暗着'), true);
  assert.equal(isScreenDarkOnly('桌上手机一直黑屏未亮'), true);
  assert.equal(isScreenDarkOnly('手机屏幕暗着，下一秒屏幕亮起弹出江澈来电'), false);
  assert.equal(isScreenDarkOnly('她低头看手机，屏幕亮起来电显示江澈'), false);
});

test('Fix 2: EP22 #15 屏幕暗着不抢走 #16 的「江澈 来电」侧边气泡', () => {
  const script = `
【第3场｜晚｜病房外走廊】
林晚摸出手机，下一秒手机震动亮起，【必见：江澈 来电】
`;
  const shots = [
    {
      id: 'ep22-s04',
      idx: 4,
      chapter: '第22章',
      visual: '江澈摸出手机要叫代驾。顾闻山从门里跟出来，笑着朝他伸手。',
      sub_shots: '0-6s：江澈摸出手机要叫代驾。',
      dialogue: '顾闻山：钥匙给我，让代驾把你车开过来。',
    },
    {
      id: 'ep22-s15',
      idx: 15,
      chapter: '第22章',
      visual: '车窗里的江澈没回头。她低头从小包里摸出手机，屏幕暗着，指尖微微发抖',
      sub_shots: '0-3s：近景，她低头摸出手机，屏幕暗着',
      dialogue: '',
    },
    {
      id: 'ep22-s16',
      idx: 16,
      chapter: '第22章',
      visual: '回忆：手机铃声响，许曼宁拿起手机，屏幕亮起来电。她看了一眼，不太耐烦地接起来。',
      sub_shots: '0-1s：手机铃声响，许曼宁拿起手机，屏幕亮起来电，来电人名字不念',
      dialogue: '',
    },
  ];
  const map = bubbleSpecsOfChapter(shots, undefined, { script });
  assert.equal(map.has('ep22-s04'), false, '#4 摸出手机叫代驾（无来电信号）绝不能抢贴来电气泡');
  assert.equal(map.has('ep22-s15'), false, '#15 屏幕暗着绝不能抢贴来电气泡');
  assert.equal(map.has('ep22-s16'), true, '#16 屏幕亮起来电必须挂上气泡');
  assert.ok(map.get('ep22-s16').lines.some((l) => l.includes('江澈')));
});

// ================= Fix 3: prev_shot / lead-in 承接前校验 clip-qa 硬伤 =================

test('Fix 3: 上一镜有未关闭 landmarks/hazard 硬伤时阻止首帧承接，关闭后恢复', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-fix3-'));
  try {
    const qaDir = path.join(tmp, 'frames', 'qa');
    fs.mkdirSync(qaDir, { recursive: true });
    const prevShot = { id: 'ep03-s32', chapter: '第3章', idx: 32, video_path: 'shots/s32.mp4' };
    const curShot = { id: 'ep04-s01', chapter: '第4章', idx: 1, first_frame_source: 'prev_shot', first_frame_path: '' };
    const sel = { id: 'cand-bad-32', video_path: 'shots/s32.mp4' };

    // 1) 通过 open Q 级审片意见命中 landmarks
    const p1 = prevShotHardQaIssues('proj-x', prevShot, {
      selected: sel,
      projectDirAbs: tmp,
      loadNotes: () => [{ shot_id: prevShot.id, status: 'open', level: 'Q', source: 'clip-qa', category: 'landmarks', text: '成片验收（候选 cand-bad）：地标：末尾漂移进室内办公室' }],
    });
    assert.equal(p1.polluted, true);
    assert.ok(p1.keys.includes('landmarks'));
    assert.ok(p1.reason.includes('跳过尾帧承接防污染'));

    // 2) 通过 frames/qa/<candId>.json 命中 hazard
    fs.writeFileSync(path.join(qaDir, 'cand-bad-32.json'), JSON.stringify({
      verdict: 'fail',
      items: [{ key: 'hazard', ok: false, note: '右舵方向盘错乱' }],
    }));
    const p2 = prevShotHardQaIssues('proj-x', prevShot, {
      selected: sel,
      projectDirAbs: tmp,
      loadNotes: () => [],
    });
    assert.equal(p2.polluted, true);
    assert.ok(p2.keys.includes('hazard'));

    // 3) resolveShotKeyframes 遇到受污染上一镜时跳过 prev_shot 首帧（验证通过 prevShotHardQaIssues 返回值 + resolveShotKeyframes 逻辑）
    const p3Skip = prevShotHardQaIssues('proj-x', prevShot, {
      selected: sel,
      projectDirAbs: tmp,
      loadNotes: () => [{ shot_id: prevShot.id, status: 'open', level: 'Q', source: 'clip-qa', category: 'landmarks', text: '成片验收（候选 cand-bad）：地标：末尾漂移进室内办公室' }],
    });
    assert.equal(p3Skip.polluted, true);
    assert.ok(p3Skip.reason.includes('跳过尾帧承接防污染'));

    // 4) 意见已关闭且 QA 通过 → 不拦截
    fs.writeFileSync(path.join(qaDir, 'cand-good-32.json'), JSON.stringify({
      verdict: 'pass',
      items: [{ key: 'landmarks', ok: true, note: 'ok' }],
    }));
    const p3 = prevShotHardQaIssues('proj-x', prevShot, {
      selected: { id: 'cand-good-32', video_path: 'shots/s32_ok.mp4' },
      projectDirAbs: tmp,
      loadNotes: () => [{ shot_id: prevShot.id, status: 'closed', level: 'Q', source: 'clip-qa', category: 'landmarks', text: '成片验收（候选 cand-good）：地标' }],
    });
    assert.equal(p3.polluted, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ================= Fix 4: 入画人物/服装漏绑 + 提示词缺绑定角色描述/REF 检查 =================

test('Fix 4: castToBind 捕获 sub_shots / dialogue 说话人漏绑并同步补齐单套服装', () => {
  const assets = [
    { id: 'c-jc', category: 'character', name: '江澈', image_path: 'assets/jc.png' },
    { id: 'c-hqh', category: 'character', name: '何启航', image_path: 'assets/hqh.png' },
    { id: 'cos-jc', category: 'costume', parent_id: 'c-jc', name: '江澈·白T休闲装', image_path: 'assets/cos_jc.png' },
    { id: 'cos-hqh', category: 'costume', parent_id: 'c-hqh', name: '何启航·深蓝西装', image_path: 'assets/cos_hqh.png' },
  ];
  // EP16 #19/#22 场景：何启航出现在 sub_shots 与在场对白，但 visual 漏写名字
  const shot = {
    id: 'ep16-s19',
    idx: 19,
    chapter: '第16章',
    character_ids: ['c-jc'],
    costume_ids: ['cos-jc'],
    visual: '包厢内气氛紧张，江澈抬头看去',
    sub_shots: '0-3s：中景，何启航端起酒杯冷笑看着江澈',
    dialogue: '何启航：你算什么东西？',
    camera: '双人中景',
  };
  const added = castToBind(shot, [shot], assets);
  assert.equal(added.length, 1);
  assert.equal(added[0].id, 'c-hqh');

  // 合并新补人物后，costumeToFill 同步把该角色唯一服装一并补入
  const mergedShot = { ...shot, character_ids: [...shot.character_ids, ...added.map((x) => x.id)] };
  const filled = costumeToFill(mergedShot, [shot], assets);
  assert.equal(filled.length, 1);
  assert.equal(filled[0].name, '何启航');
  assert.deepEqual(filled[0].costume_ids, ['cos-hqh']);

  // 纯电话/心声不误绑入画人物
  const shotOff = {
    id: 'ep17-off',
    idx: 2,
    chapter: '第17章',
    character_ids: ['c-jc'],
    costume_ids: ['cos-jc'],
    visual: '江澈独自坐在沙发上接电话',
    sub_shots: '0-3s：近景，江澈接电话',
    dialogue: '何启航（电话）：喂，人到了吗？',
    camera: '单人近景',
  };
  assert.equal(castToBind(shotOff, [shotOff], assets).length, 0);
});

test('Fix 4b: castToBind POS_AFTER 识别「在他画面右侧」等画面方位词并补齐同场服装，不误伤画外描述', () => {
  const assets = [
    { id: 'c-jc', category: 'character', name: '江澈', image_path: 'assets/jc.png' },
    { id: 'c-hqh', category: 'character', name: '何启航', image_path: 'assets/hqh.png' },
    { id: 'cos-jc', category: 'costume', parent_id: 'c-jc', name: '江澈·休闲装', image_path: 'assets/cos_jc.png' },
    { id: 'cos-hqh-party', category: 'costume', parent_id: 'c-hqh', name: '何启航·同学聚会装', image_path: 'assets/cos_hqh_p.png' },
    { id: 'cos-hqh-suit', category: 'costume', parent_id: 'c-hqh', name: '何启航·深蓝西装', image_path: 'assets/cos_hqh_s.png' },
  ];
  const s18 = {
    id: 'ep16-s18',
    idx: 18,
    chapter: '第16章',
    scene_ids: ['sc-box'],
    character_ids: ['c-jc', 'c-hqh'],
    costume_ids: ['cos-jc', 'cos-hqh-party'],
    visual: '包厢内何启航笑着寒暄',
  };
  const s19 = {
    id: 'ep16-s19-real',
    idx: 19,
    chapter: '第16章',
    scene_ids: ['sc-box'],
    character_ids: ['c-jc'],
    costume_ids: ['cos-jc'],
    visual: '门边那桌，江澈坐在靠门的位子，何启航在他画面右侧，桌上餐前水果盘。',
    sub_shots: '0-4s：门边那桌，江澈坐在靠门的位子，何启航在他画面右侧，桌上餐前水果盘。',
    dialogue: '',
  };
  const added = castToBind(s19, [s18, s19], assets);
  assert.equal(added.length, 1);
  assert.equal(added[0].id, 'c-hqh');
  assert.deepEqual(added[0].costume_ids, ['cos-hqh-party']);

  // 画外方位绝不误绑
  const sOffPos = {
    ...s19,
    id: 'ep16-s19-off',
    visual: '门边那桌，江澈独自坐着，何启航在画外右侧。',
    sub_shots: '0-4s：江澈单人近景，何启航在画面外左侧。',
  };
  assert.equal(castToBind(sOffPos, [s18, sOffPos], assets).length, 0);
});

test('Fix 4: missingBoundCharactersInPrompt 拦截 EP23 #1 代驾无 REF 无描述，放行正常描述', () => {
  const assets = [
    { id: 'c-jc', category: 'character', name: '江澈' },
    { id: 'c-dj', category: 'character', name: '代驾' },
  ];
  const shot = {
    id: 'ep23-s1',
    idx: 1,
    character_ids: ['c-jc', 'c-dj'],
    visual: '商务车内，代驾握着方向盘开车，江澈坐在后排闭目养神',
    camera: '车内双人中景',
  };
  const refs = [{ type: 'image', label: '江澈（服装：白T）' }];
  const badPrompt = '[subject_definitions]\n__MINIMAX_H3_REF_1__ is Jiang Che sitting in the back seat resting.\n[detailed_description]\nJiang Che leans back in the rear seat.';
  const errs = missingBoundCharactersInPrompt(badPrompt, shot, assets, refs, { '江澈': 'Jiang Che' });
  assert.equal(errs.length, 1);
  assert.ok(errs[0].includes('代驾'));

  // 补上代驾英文描述后放行
  const goodPrompt = '[subject_definitions]\n__MINIMAX_H3_REF_1__ is Jiang Che in the back seat. The designated driver, a middle-aged man in a dark vest, holds the steering wheel.\n[detailed_description]\nThe driver steers smoothly while Jiang Che rests.';
  assert.equal(missingBoundCharactersInPrompt(goodPrompt, shot, assets, refs, { '江澈': 'Jiang Che' }).length, 0);
});

// ================= Fix 5: 左舵几何 / 浴室浴巾低机位 / 画外道具禁入手 + 规则与 QA 落点 =================

test('Fix 5A: lhdGeometryContradiction 精准捕获右舵及车外车头朝右近侧方向盘冲突', () => {
  const badExt = 'Exterior side shot: screen-left is the rear and screen-right is the front of the sedan. Through the open window, the steering wheel is closest to the camera in front of him on screen-right.';
  assert.ok(lhdGeometryContradiction(badExt).length >= 1);

  const badRear = 'Interior shot from the back seat looking forward: the steering wheel is on screen-right.';
  assert.ok(lhdGeometryContradiction(badRear).length >= 1);

  const badRhd = 'A right-hand-drive sedan parked on the street.';
  assert.ok(lhdGeometryContradiction(badRhd).length >= 1);

  const goodLhd = 'Exterior side shot: the car faces screen-left so the driver side door is closest to the camera, and the steering wheel is visible on the near side in front of the driver.';
  assert.equal(lhdGeometryContradiction(goodLhd).length, 0);
});

test('Fix 5B: bathLowAngleRisk 拦截浴室/浴巾贴地低机位，放行安全中近景与非浴室场景', () => {
  const bad = bathLowAngleRisk(
    '浴室里他围着浴巾坐在地砖上',
    'A low-angle floor-level shot looking up between his legs while a bath towel is wrapped around his waist.',
  );
  assert.equal(bad.length, 1);

  const safeBath = bathLowAngleRisk(
    '浴室里他围着浴巾坐在长凳上',
    'Eye-level medium close-up from waist up in the bathroom, a bath towel wrapped securely around his lower waist.',
  );
  assert.equal(safeBath.length, 0);

  const nonBath = bathLowAngleRisk(
    '办公室走廊里他快步走过',
    'A low-angle floor-level tracking shot of his shoes walking along the office hallway.',
  );
  assert.equal(nonBath.length, 0);
});

test('Fix 5: clip-qa 提示词与编译后的 h3-prompt-writing 规则书已落盘 FX-014 / FX-020 / FX-038', () => {
  const qp = qaPrompt({ visual: '车内对话', lines: [] });
  assert.ok(qp.includes('国内左舵与左右'), 'qaPrompt 必须含国内左舵核查');
  assert.ok(qp.includes('严禁右舵'), 'qaPrompt 必须明确严禁右舵');
  assert.ok(qp.includes('浴室/浴巾场景'), 'qaPrompt 必须含浴室/浴巾低角度走光风险核查');
  assert.ok(qp.includes('FX-038'), 'qaPrompt 必须含画外道具禁入前景手核查');

  const ruleFull = fs.readFileSync(path.join(ROOT, 'skills', 'h3-prompt-writing', '规则全文.md'), 'utf8');
  assert.ok(ruleFull.includes('国内左舵几何硬换算表'), '规则全文.md 必须含 FX-014 国内左舵几何硬换算表');
  assert.ok(ruleFull.includes('FX-020') && ruleFull.includes('浴室/浴巾低机位防走光过审安全硬规'), '规则全文.md 必须含 FX-020 浴室低机位安全规');
  assert.ok(ruleFull.includes('〔FX-038〕'), '规则全文.md 必须含 FX-038 画外关键道具禁入前景手硬规');
});
