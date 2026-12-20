// Batch 2（iter-1220-batch2-severe）四项系统性根因回归单测：
// 1. 手机/道具【必见】轻量侧边信息气泡叠字 + 防系统口播中文大写覆写光幕
// 2. 剧本→分镜失同步强门禁 & sub_shots s单位越界 / camera、sub_shots 非空校验
// 3. 同工装保留角色脸发外貌 + 同工装脸发区分检查 + 底图同源裁切派生 derivePlate
// 4. 防误建手机 UI 母版 + 字幕断行禁劈词 & 拟声词/脏符号清洗 + 单套服装自动补绑
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-b2-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');

const PO = await import('../lib/core/panel-overlay.js');
const { validateSubShots, parseSubShotEndSeconds } = await import('../lib/core/prompts.js');
const { validateShotContent } = await import('../lib/core/shot-write.js');
const SS = await import('../lib/core/storyboard-stale.js');
const { assembleShotReferences } = await import('../lib/core/refs.js');
const { sameUniformFaceDistinction } = await import('../lib/core/prompt-lints.js');
const CP = await import('../lib/core/camera-plate.js');
const SG = await import('../lib/agent/stage-guards.js');
const UMC = await import('../lib/core/ui-master-compose.js');
const { stripSubtitleSfx, spokenTextOf } = await import('../lib/core/subtitle-text.js');
const { buildSrt } = await import('../lib/core/srt.js');
const { wrapLine } = await import('../lib/core/srt-wrap.js');
const { costumeToFill, missingCostumesOf } = await import('../lib/core/cast-autobind.js');
const { exportBlockers } = await import('../lib/agent/export-ready.js');

// ── 1. 轻量侧边信息气泡 + 防中文大写覆写光幕 ──
test('1a. 光幕优先取剧本结构化【必见】阿拉伯数字原文，不被系统口播中文大写覆写（EP4 22小时18分钟）', () => {
  const script = '【第2场｜中午｜派出所】\n【必见：交易冷却时间：22小时18分钟。】\n系统：交易冷却时间，二十二小时十八分钟。';
  const shot = {
    id: 's11', idx: 11, duration: 4, status: 'done',
    visual: '江澈看向身旁半空浮现的系统光幕，脸色一沉。',
    sub_shots: '0-4s：江澈看向身旁光幕｜近景｜系统：交易冷却时间，二十二小时十八分钟。',
    dialogue: '系统：交易冷却时间，二十二小时十八分钟。',
    video_prompt: 'The upper part of the frame at screen-right stays open background.',
  };
  const specs = PO.panelSpecsOfChapter([shot], undefined, { script });
  assert.ok(specs.has('s11'));
  assert.deepEqual(specs.get('s11').lines, ['交易冷却时间：22小时18分钟']);
});

test('1b. 轻量侧边信息气泡命中手机/电子秤/单据【必见】，跳过实物与系统光幕，且能产出透明 PNG', () => {
  const script = [
    '【第1场】',
    '【必见：肥肠盖浇饭 ¥8】',
    '【必见：宝宝 来电】',
    '【必见：1000.00g】',
    '【必见：您尾号8999的银行卡收到一笔来自五缘金店的转账，转账金额：779000，请核实资金是否入账。】',
    '【必见：付款成功 ¥398.00】',
    '【必见：转账 ¥600.00　辛苦了】',
    '【必见：地上那颗带血的后槽牙】',
  ].join('\n');
  const shots = [
    { id: 'a', idx: 1, duration: 3, visual: '江澈拿起手机划开外卖页面。', sub_shots: '0-3s：划开外卖页面｜近景', dialogue: '' },
    { id: 'b', idx: 2, duration: 5, visual: '手机一震屏幕亮起来电，江澈接起电话。', sub_shots: '0-5s：手机来电｜近景', dialogue: '江澈：喂，宝宝！' },
    { id: 'c', idx: 3, duration: 6, visual: '金砖放上电子秤，绿色数字屏读数 1000.00g。', sub_shots: '0-3s：托起金砖｜中景\n3-6s：电子秤读数 1000.00g｜特写', dialogue: '' },
    { id: 'd', idx: 4, duration: 3, visual: '手机收到银行卡尾号8999到账短信779000。', sub_shots: '0-3s：看银行短信｜近景', dialogue: '' },
    { id: 'e', idx: 5, duration: 3, visual: '扫码后手机一震，付款成功页，字后期合成。', sub_shots: '0-3s：付款成功页，念三百九十八｜近景', dialogue: '' },
    { id: 'f', idx: 6, duration: 4, visual: '手机屏幕亮着转账记录，后期合成。', sub_shots: '0-4s：转账记录｜近景｜【必见：转账 ¥600.00　辛苦了】', dialogue: '江澈（念）：转账 ¥600.00　辛苦了' },
    { id: 'g', idx: 7, duration: 4, visual: '地上那颗带血的后槽牙特写。', sub_shots: '0-4s：地上后槽牙｜特写', dialogue: '' },
  ];
  const map = PO.bubbleSpecsOfChapter(shots, undefined, { script });
  assert.deepEqual(map.get('a')?.lines, ['肥肠盖浇饭', '¥8']);
  assert.deepEqual(map.get('b')?.lines, ['宝宝 来电']);
  assert.deepEqual(map.get('c')?.lines, ['1000.00g']);
  assert.deepEqual(map.get('c')?.windows, [{ start: 3, end: 6 }]);
  assert.deepEqual(map.get('d')?.lines, ['银行卡尾号8999 到账', '五缘金店', '¥779000']);
  assert.deepEqual(map.get('e')?.lines, ['付款成功', '¥398.00']);
  assert.deepEqual(map.get('f')?.lines, ['转账 ¥600.00', '辛苦了']);
  assert.equal(map.has('g'), false, '纯实物后槽牙不叠信息气泡');

  // 气泡承接后 mustSeenDropped 不误报丢失
  const dropped = SG.mustSeenDropped(script, shots);
  assert.equal(dropped.includes('肥肠盖浇饭 ¥8'), false);
  assert.equal(dropped.includes('付款成功 ¥398.00'), false);

  // compose_ui.py info_bubble 实测产出非空 PNG
  const png = path.join(tmp, 'bubble.png');
  execFileSync('python', ['-X', 'utf8', path.resolve('tools/ui_master/compose_ui.py'), 'info_bubble', png, '付款成功', '¥398.00']);
  assert.ok(fs.existsSync(png) && fs.statSync(png).size > 2000);
  // bubbleFilter 滤镜生成合法
  const flt = PO.bubbleFilter(map.get('e'), 1280, 720);
  assert.match(flt, /scale=358:-1/);
  assert.match(flt, /overlay=x=/);
});

// ── 2. 剧本→分镜失同步强门禁 & sub_shots s单位越界 / 非空校验 ──
test('2a. sub_shots 支持 s 单位越界与倒挂时间段校验；camera / sub_shots 写入非空校验不锁旧行', () => {
  assert.equal(parseSubShotEndSeconds('0-1.5s：抬头｜近景\n1.5-4.5s：开口｜近景'), 4.5);
  assert.ok(validateSubShots(3, '0-1.5s：抬头\n1.5-4.5s：开口'));
  assert.equal(validateSubShots(5, '0-1.5s：抬头\n1.5-4.5s：开口'), null);
  assert.match(validateSubShots(5, '3-2s：倒挂') || '', /起止无效/);

  // 显式写入空 camera / sub_shots 被拦（非 ui_insert）
  assert.ok(validateShotContent({ camera: '   ' }, { mode: '' }).some((e) => e.includes('camera 不能为空')));
  assert.ok(validateShotContent({ sub_shots: '' }, { mode: '' }).some((e) => e.includes('sub_shots 不能为空')));
  // ui_insert 允许空 sub_shots / camera；改无关字段不锁存量旧行
  assert.deepEqual(validateShotContent({ sub_shots: '', camera: '' }, { mode: 'ui_insert' }), []);
  assert.deepEqual(validateShotContent({ visual: '仅改画面' }, { camera: '', sub_shots: '', duration: 5 }), []);
});

test('2b. 剧本→分镜失同步强门禁：480p 默认也拦，ack 后放行，exportBlockers 同步拦截', () => {
  const proj = { id: 'p_stale', context: { delivery_preview: '480p' } };
  const ch = { id: 'c_stale', title: '第3章', script: '新剧本内容' };
  const shots = [{ id: 's1', idx: 1, chapter: '第3章', status: 'done', created_at: 100 }];
  assert.equal(SS.staleGateMode(proj), 'block');
  const bl = exportBlockers('p_stale', '第3章', {
    shots,
    project: proj,
    chapterRow: ch,
    checkStaleFn: () => ({ stale: true, block: true, text: SS.STALE_TEXT }),
  });
  assert.ok(bl.some((b) => b.kind === 'storyboard_stale'));
});

// ── 3. 同工装保留脸发 + 脸发区分检查 + 底图同源裁切派生 derivePlate ──
test('3a. assembleShotReferences 绑服装时保留角色本体脸发外貌摘要；同工装多人镜检查脸发区分词', async () => {
  const pid = 'p-refs-' + Date.now();
  const baseDir = path.join(process.env.IC_DATA_DIR, 'projects', pid);
  fs.mkdirSync(path.join(baseDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(baseDir, 'assets', 'c1.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(path.join(baseDir, 'assets', 'c2.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const assets = [
    { id: 'c1', category: 'character', name: '罗倩', description: '26岁女性，鹅蛋脸，黑色中长卷发偏分，淡妆精明', image_path: 'assets/c1.png' },
    { id: 'c2', category: 'character', name: '夏宁', description: '22岁年轻女孩，圆脸，齐肩直发带空气刘海，戴细框眼镜', image_path: 'assets/c2.png' },
    { id: 'co1', category: 'costume', parent_id: 'c1', name: '罗倩·深灰销售工装', description: '深灰色西装工装外套配白衬衫', image_path: 'assets/c1.png' },
    { id: 'co2', category: 'costume', parent_id: 'c2', name: '夏宁·深灰销售工装', description: '深灰色西装工装外套配白衬衫', image_path: 'assets/c2.png' },
  ];
  const r = await assembleShotReferences({
    cfg: {}, project: { id: pid },
    shot: { id: 'sh1', character_ids: ['c1', 'c2'], costume_ids: ['co1', 'co2'], scene_ids: [], prop_ids: [] },
    assets, upload: false, preview: true,
  });
  assert.match(r.characterDesc, /鹅蛋脸.*中长卷发/);
  assert.match(r.characterDesc, /圆脸.*空气刘海/);
  assert.match(r.characterDesc, /深灰色西装工装外套/);

  const bc = [
    { character: '罗倩', costume_name: '罗倩·深灰销售工装', description: '深灰工装' },
    { character: '夏宁', costume_name: '夏宁·深灰销售工装', description: '深灰工装' },
  ];
  const badPrompt = 'subject_definitions:\n__MINIMAX_H3_REF_1__ is Luo Qian, a car saleswoman in a charcoal suit.\n__MINIMAX_H3_REF_2__ is Xia Ning, a car saleswoman in a charcoal suit.\ndetailed_description: ...';
  assert.equal(sameUniformFaceDistinction(badPrompt, bc, r.references).length, 2);
  const goodPrompt = 'subject_definitions:\n__MINIMAX_H3_REF_1__ is Luo Qian, late twenties, oval face, side-parted wavy black hair, charcoal suit.\n__MINIMAX_H3_REF_2__ is Xia Ning, early twenties, round face, straight shoulder-length hair with wispy bangs and glasses, charcoal suit.\ndetailed_description: ...';
  assert.deepEqual(sameUniformFaceDistinction(goodPrompt, bc, r.references), []);
});

test('3b. camera-plate 同源裁切派生 derivePlate：16:9 归一化与派生元信息', async () => {
  const rect = CP.normalizeCrop16x9([0.2, 0.1, 0.8, 0.7], 1280, 720);
  assert.equal(rect.w % 2, 0);
  assert.equal(rect.h % 2, 0);
  assert.ok(Math.abs(rect.w / rect.h - 16 / 9) < 0.03);
  assert.throws(() => CP.normalizeCrop16x9([0.2, 0.2, 0.25, 0.25], 1280, 720), /太小/);

  const pid = 'p-plate-' + Date.now();
  const baseDir = path.join(process.env.IC_DATA_DIR, 'projects', pid);
  const srcRel = 'frames/plates/plate-parent01/source.png';
  fs.mkdirSync(path.join(baseDir, 'frames/plates/plate-parent01'), { recursive: true });
  fs.writeFileSync(path.join(baseDir, srcRel), Buffer.from('fake-png'));
  CP.savePlate(pid, {
    id: 'plate-parent01', name: '办公室甲机位', camera: '中全景，朝南',
    background: '左后排穿浅蓝衬衫男同事，右后排穿米色针织衫女同事',
    source: { rel: srcRel }, tries: 0, candidates: [], approved: srcRel, shots: [], at: Date.now(),
  });
  let gotArgs = null;
  const child = await CP.derivePlate(pid, 'plate-parent01', {
    name: '办公室丙近景', camera: '近景，朝南对着主角', crop: [0.25, 0.15, 0.75, 0.65],
  }, {
    probe: async () => ({ width: 1280, height: 720 }),
    ffmpeg: async (args) => { gotArgs = args; fs.writeFileSync(args[args.length - 1], Buffer.from('cropped-png')); },
  });
  assert.equal(child.parent_plate_id, 'plate-parent01');
  assert.equal(child.derived_from, srcRel);
  assert.match(gotArgs.join(' '), /crop=.*scale=1280:720:flags=lanczos/);
  assert.ok(fs.existsSync(path.join(baseDir, child.source.rel)));
});

// ── 4. 防误建手机 UI 母版 + 字幕断行禁劈词 & 拟声词清洗 + 单套服装自动补绑 ──
test('4a. 防误建手机 UI 母版：纯握持手机/实物必见不触发 uiMasterGaps 与 ensureUiMaster', () => {
  const assets = [{ id: 'ph', name: '江澈的手机' }];
  const physicalShots = [
    { id: 'x1', idx: 1, visual: '江澈拿起手机揣进裤兜，低头捧起金砖。【必见：金砖在掌心】', prop_ids: ['ph'] },
    { id: 'x2', idx: 2, visual: '他攥着手机站在原地，地上滚落一颗牙。【必见：地上那颗带血的后槽牙】', prop_ids: ['ph'] },
  ];
  assert.deepEqual(SG.uiMasterGaps(physicalShots, assets), []);
  assert.equal(UMC.isNonUiActionMust('金砖在掌心'), true);
  assert.equal(UMC.isNonUiActionMust('付款成功 ¥398.00'), false);
});

test('4b. 字幕断行禁劈「继续」等高频词 + 拟声词「叮——」/全角空格/读屏货币符号清洗', () => {
  assert.equal(stripSubtitleSfx('叮——'), '');
  assert.equal(stripSubtitleSfx('叮——检测到可交易物品！'), '检测到可交易物品！');
  assert.equal(stripSubtitleSfx('叮嘱你一句别忘了'), '叮嘱你一句别忘了');
  assert.equal(stripSubtitleSfx('转账 ¥600.00\u3000辛苦了'), '转账600元，辛苦了');
  assert.equal(spokenTextOf('叮——', {}), '');
  const srt = buildSrt([
    { idx: 1, duration: 2, dialogue: '系统：叮——', visual: '' },
    { idx: 2, duration: 4, dialogue: '江澈（念）：转账 ¥600.00\u3000辛苦了', visual: '' },
  ]);
  assert.doesNotMatch(srt, /叮——/);
  assert.match(srt, /转账600元，辛苦了/);

  // 断行不把「继续」劈到两行
  const lines = wrapLine('那你就安安静静在这里继续等着结果吧', 12);
  assert.equal(lines.join(''), '那你就安安静静在这里继续等着结果吧');
  assert.equal(lines.some((l) => l.endsWith('继')), false, '不得劈断「继续」：' + JSON.stringify(lines));
});

test('4c. 单套未归档服装自动补绑；多套报提醒不乱猜；costume_base 豁免段不补', () => {
  const assets = [
    { id: 'c1', category: 'character', name: '支架青年' },
    { id: 'c2', category: 'character', name: '江澈' },
    { id: 'co1', category: 'costume', parent_id: 'c1', name: '支架青年·黑卫衣', status: 'done' },
    { id: 'co2a', category: 'costume', parent_id: 'c2', name: '江澈·灰蓝T', status: 'done' },
    { id: 'co2b', category: 'costume', parent_id: 'c2', name: '江澈·白衬衫', status: 'done' },
  ];
  const shot = { id: 's1', chapter: '第5章', idx: 6, scene_name: '餐厅', character_ids: ['c1', 'c2'], costume_ids: [] };
  const filled = costumeToFill(shot, [shot], assets);
  assert.deepEqual(filled, [{ name: '支架青年', costume_ids: ['co1'], single_fallback: true }]);
  // costume_base 豁免时不补
  assert.deepEqual(costumeToFill(shot, [shot], assets, { costumeBase: [{ character_id: 'c1', chapter: 5 }] }), []);
  // 多套服装报提醒不乱猜
  const miss = missingCostumesOf(shot, assets);
  assert.equal(miss.length, 1);
  assert.equal(miss[0].name, '江澈');
});
