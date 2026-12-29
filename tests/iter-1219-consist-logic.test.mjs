// 12-19 一致性与逻辑性首轮闭环单测：光幕超30字/禁系统口播/多行卡、动态底图锁句/浅景深/首帧感知、原著数字/必见落点/异常拼音缩写提醒。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-iter1219-'));
const cfgPath = path.join(tmp, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
process.env.IC_CONFIG = cfgPath;

const core = await import('../lib/core/index.js');
const PO = await import('../lib/core/panel-overlay.js');
const CP = await import('../lib/core/camera-plate.js');
const PWM = await import('../lib/agent/prompt-write-mcp.js');
const SG = await import('../lib/agent/stage-guards.js');

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

test('panel-overlay：超 30 字不丢弃且按斜杠拆行不劈词；4 行结构化面板不截断；禁把系统纯口播画进框；靠右按钮按下高亮', () => {
  const OPEN = 'the upper part of the frame at screen-right stays open background.';
  const script = '【必见：【交易系统】【当前可交易物品：黄金】【交易所需物品：蛋炒饭 / 青椒拌饭 / 麻辣鸭血粉丝汤 / 猪脚饭】【累计交易100次，便可解锁新的物品！】【取消交易】【立即交易】】';
  const sLong = { id: 's1', idx: 12, status: 'done', chapter: '第8章', duration: 6, video_prompt: OPEN, visual: '光幕叠字【当前可交易物品：黄金】【交易所需物品：蛋炒饭 / 青椒拌饭 / 麻辣鸭血粉丝汤 / 猪脚饭】【当前累计交易次数：1】', sub_shots: '0-6s：光幕【当前可交易物品：黄金】【交易所需物品：蛋炒饭 / 青椒拌饭 / 麻辣鸭血粉丝汤 / 猪脚饭】【当前累计交易次数：1】｜中景', dialogue: '' };
  const sTap = { id: 's2', idx: 14, status: 'done', chapter: '第8章', duration: 10, video_prompt: OPEN, visual: '光幕【取消交易】【立即交易】', sub_shots: '0-3s：他耸了下肩。｜近景\n3-7s：食指悬在光幕底部靠右的按钮上，按下。光幕叠字【取消交易】【立即交易】。｜中景\n7-10s：金砖出现。｜中近景', dialogue: '' };
  const sChat = { id: 's3', idx: 24, status: 'done', chapter: '第8章', duration: 4, video_prompt: OPEN, visual: '身前浮出半透明光幕', sub_shots: '0-4s：身前浮出半透明光幕｜中景｜系统：主人我在，系统面板已打开！', dialogue: '系统：主人我在，系统面板已打开！' };
  const m = PO.panelSpecsOfChapter([sLong, sTap, sChat], (s) => s.duration, { script });
  assert.ok(m.has('s1'), '32 字行不再被 30 字正则丢弃');
  assert.equal(m.get('s1').lines.length, 3);
  assert.deepEqual(m.get('s1').buttons, ['取消交易', '立即交易']);
  assert.deepEqual(PO.splitRow('蛋炒饭 / 青椒拌饭 / 麻辣鸭血粉丝汤 / 猪脚饭'), ['蛋炒饭 / 青椒拌饭', '麻辣鸭血粉丝汤', '猪脚饭']);
  assert.deepEqual(m.get('s2').press, { label: '立即交易', start: 6.5, end: 7.4 });
  assert.ok(!m.has('s3'), '系统纯口播应答不画进 UI 面板框');
  const four = PO.ownPanelLines('【交易系统】【当前可交易物品：黄金】【交易所需物品：盖浇饭】【当前累计交易次数：1】');
  assert.equal(four.length, 4, '四行规则不被 MAX_LINES 截断');
  assert.deepEqual(PO.panelBlocks(four), [['交易系统', '当前可交易物品：黄金', '交易所需物品：盖浇饭', '当前累计交易次数：1']], '四行短规则同屏一张卡片');
});

test('camera-plate：动态 plateLockLine 允许背景微动、有人走入不冲突、MOVE 镜不硬锁机位；plateDepthPrompt 补浅景深；frameAnchorBrief 感知首帧底图', async () => {
  const p = core.Projects.create({ name: 'plate1219' });
  const ch = core.Chapters.list(p.id)[0].title;
  const dir = core.projectDir(p.id);
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets', 'p.png'), 'x');
  const plate = await CP.createPlate(p.id, {
    name: '甲机位', camera: '中近景，固定', background: '左后第一桌，寸头男，淡黄衬衫；右后第二桌，短发女，驼色开衫',
    source: { path: 'assets/p.png' },
  }, { ffmpeg: async (a) => fs.writeFileSync(a[a.length - 1], 'img') });
  CP.approvePlate(p.id, plate.id, plate.source.rel, '审图员');

  const sStatic = core.Shots.create(p.id, { chapter: ch, idx: 1, duration: 4, camera: '中近景，固定', visual: '甲坐在工位上看屏幕。', sub_shots: '0-4s：甲坐在工位上看屏幕。｜中近景，固定' });
  const sEnter = core.Shots.create(p.id, { chapter: ch, idx: 2, duration: 5, camera: '中近景，固定', visual: '乙从后排过道走进来，来到甲桌前。', sub_shots: '0-5s：乙从后排过道走进来。｜中近景，固定' });
  const sMove = core.Shots.create(p.id, { chapter: ch, idx: 3, duration: 4, camera: '中景，缓推到近景', visual: '直接切。甲抬头。', sub_shots: '0-4s：直接切。甲抬头。｜中景，缓推到近景' });
  CP.applyPlate(p.id, plate.id, [sStatic.id, sEnter.id, sMove.id], { allowConsecutive: true });
  // 恢复 sMove 的 MOVE 机位测试动态锁句
  core.Shots.update(sMove.id, { camera: 'MOVE，中景缓推到近景' });

  const lockStatic = CP.plateLockLine(p.id, core.Shots.get(sStatic.id));
  assert.match(lockStatic, /subtle natural office micro-motions/);
  assert.match(lockStatic, /No extra unscripted person appears/);
  assert.match(lockStatic, /never moves, zooms or cuts/);

  const lockEnter = CP.plateLockLine(p.id, core.Shots.get(sEnter.id));
  assert.ok(!/No extra unscripted person appears in the background and no seated/.test(lockEnter), '有人走进时不硬锁背景禁止出现人');
  assert.match(lockEnter, /Only the scripted entering or exiting character moves along clear aisle paths/);

  const lockMove = CP.plateLockLine(p.id, core.Shots.get(sMove.id));
  assert.ok(!/never moves, zooms or cuts/.test(lockMove), 'MOVE 镜头不注入 camera never moves');
  assert.match(lockMove, /following the scripted camera move/);

  const dp = CP.plateDepthPrompt('Add a monitor on the desk', { hasBackgroundCrowd: true });
  assert.match(dp, /shallow depth of field/i);
  assert.equal(CP.plateDepthPrompt(dp, { hasBackgroundCrowd: true }), dp, '已有浅景深不重复拼接');

  const nav = core.Shots.listInNarrativeOrder(p.id);
  const brief2 = PWM.frameAnchorBrief({ projectId: p.id }, core.Shots.get(sEnter.id), nav);
  assert.equal(brief2.first_frame.is_camera_plate, true);
  assert.equal(brief2.first_frame.plate_id, plate.id);
  assert.match(brief2.first_frame.plate_background, /驼色开衫/);
  assert.match(brief2.first_frame_rule, /跳过从零生成式/);
  assert.match(brief2.first_frame_rule, /承接上镜尾帧/);
});

test('stage-guards：NOVEL_NUM_MISSING / MUST_SEEN_DROPPED / SCRIPT_PINYIN_SLANG 精准告警且不误判', () => {
  // NOVEL_NUM_MISSING
  assert.deepEqual(SG.novelNumbersMissing('他月薪三千五，十一点下班，一共两百三十万。', '他月薪3500元，11:00下班，卖了230万元。'), []);
  const mn = SG.novelNumbersMissing('他点点头就走了。', '他月薪3500元，约定11:00交货。');
  assert.ok(mn.includes('3500元') && mn.includes('11:00'));

  // MUST_SEEN_DROPPED
  const script = [
    '【必见：11:00】',
    '【必见：肥肠盖浇饭 ¥8】',
    '【必见：399元/位】',
    '【必见：扣款成功 -550,000.00】',
    '【必见：【交易系统】【累计交易100次，便可解锁新的物品！】【取消交易】【立即交易】】',
  ].join('\n');
  const shots = [
    { status: 'done', visual: '他在桌边坐着', sub_shots: '0-11s：他在桌边坐着｜中景', dialogue: '甲：三百九十九一位，扣款成功，负五十五万。', narration: '' },
    { status: 'obsolete', visual: '插入：11:00 肥肠盖浇饭 ¥8', sub_shots: '', dialogue: '', narration: '' },
  ];
  const dropped = SG.mustSeenDropped(script, shots);
  assert.ok(dropped.includes('11:00'), '分镜 0-11s 秒数不得误放行 11:00');
  assert.ok(dropped.includes('肥肠盖浇饭 ¥8'), '删掉插入镜后真丢必见必须告警');
  assert.ok(dropped.includes('累计交易100次，便可解锁新的物品！'), '嵌套必见子项不截断');
  assert.ok(!dropped.includes('399元/位'), '台词口语三百九十九一位已落点，不误判');
  assert.ok(!dropped.includes('扣款成功 -550,000.00'), '台词负五十五万已落点，不误判');
  assert.ok(!dropped.includes('取消交易'), '纯操作按钮不误报');

  // SCRIPT_PINYIN_SLANG
  const slangScript = [
    '甲：我cy，这也太贵了吧！',
    '乙：卧c，真的假的？',
    '丙：这个UI和PPT给VIP客户看，OK吗？开着奥迪A6去，用Q版效果。',
  ].join('\n');
  const sl = SG.pinyinSlangInScript(slangScript);
  assert.ok(sl.includes('我cy') && sl.includes('卧c'));
  assert.ok(!sl.some((x) => /UI|PPT|VIP|OK|A6|Q/i.test(x)), '合法英文缩写全部放行');
});
