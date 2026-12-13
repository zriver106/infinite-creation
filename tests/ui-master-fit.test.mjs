// UI 母版（总导 12-11）：数字、字以本镜必见为准才复用；版式分 title/computer/app/phone/panel；合成母版只画屏幕本体、待审才出片；
// 出片时用本镜场景图虚化压暗垫底；母版写的地点和本镜场景对不上只提醒。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-uifit-'));
process.env.IC_DATA_DIR = TMP;
const F = await import('../lib/core/ui-master-fit.js');
const UI = await import('../lib/core/ui-insert.js');
const UM = await import('../lib/core/ui-master-compose.js');
const SG = await import('../lib/agent/stage-guards.js');
const core = await import('../lib/core/index.js');
const { shouldSkipAssetImage } = await import('../lib/shared/asset-policy.js');
const { loadWork } = await import('../lib/core/asset-image-work.js');

// 第3章付款页母版（H3 出的，说明里写了读得清的字）
const PAY = { id: 'pay', category: 'prop', name: '江澈的手机·屏幕·付款成功·正视UI母版', image_path: 'assets/props/pay.png', status: 'done',
  description: 'UI 母版 1 张（第3章 L07 花店买玫瑰付款）：竖屏9:16正视。读得清的字只有「付款成功」和「398.00」；原著花店无店名（只写「附近花店」）。' };
// 第29章光幕母版：七行母版字，背景写三楼露台
const PANEL = { id: 'pan', category: 'costume', name: '系统·光幕F版·祛病丸已解锁', image_path: 'assets/costumes/f.png', status: 'done',
  description: '系统角色 UI 母版，F 版。\n背景：只取本项目 L18「龙津小区1301号别墅·三楼露台廊檐·白天」审过的图。\n母版字：【交易系统】\n母版字：【当前可交易物品：黄金、祛病丸】\n母版字：【交易所需物品：面粉】\n母版字：【累计交易200次，便可解锁新的物品！】\n母版字：【当前累计交易次数：100】\n母版字：【交易冷却时间：23小时59分】\n母版字（最下面一行、字号略小）：【祛病丸】服之可消灾除病。\n「母版字：」是标记，不入图。' };
const KITCHEN = { id: 'k', category: 'scene', name: '龙津小区1301号别墅·一楼厨房餐厅·上午', image_path: 'assets/scenes/k.png' };
const TERRACE = { id: 't', category: 'scene', name: '龙津小区1301号别墅·三楼露台廊檐·白天', image_path: 'assets/scenes/t.png' };

test('数字归一：阿拉伯数字去千分位、中文数字、万/亿；占位 4,7xx 不算', () => {
  assert.deepEqual([...F.numbersOf('扣款成功 -550,000.00')], ['550000']);
  assert.deepEqual([...F.numbersOf('扣款金额五十五万')], ['550000']);
  assert.deepEqual([...F.numbersOf('提前结清金额 三万六千八百')], ['36800']);
  assert.deepEqual([...F.numbersOf('到账 七十七万九千')], ['779000']);
  assert.deepEqual([...F.numbersOf('55万')], ['550000']);
  assert.deepEqual([...F.numbersOf('余额 4,7xx,xxx.xx元')], []);
  assert.deepEqual([...F.numbersOf('一小时后')], [], '单个中文数字不当数');
  assert.equal(F.parseCnNumber('二百三十万'), 2300000);
});

test('2b H3 镜：母版显示 398.00，本镜扣款五十五万 → 不复用，按缺图报，新名字带数字（第10章镜3）', () => {
  const shot = { id: 's3', idx: 3, visual: '手机屏幕特写插入：付款成功提示，扣款金额五十五万，屏幕上的字以UI母版为准，画面中不另外生成任何字。', prop_ids: ['pay'] };
  const fit = F.uiMasterFit(shot, PAY);
  assert.equal(fit.ok, false); assert.match(fit.why[0], /550000.*398/);
  const g = SG.uiMasterGaps([shot], [PAY]);
  assert.equal(g.length, 1); assert.equal(g[0].mismatch.name, PAY.name);
  assert.equal(g[0].wants[0].existing, undefined);
  assert.equal(g[0].wants[0].full, '江澈的手机·屏幕·付款成功·五十五万·正视UI母版');
  assert.match(SG.uiMasterNotes(g)[0], /绑的 UI 母版「江澈的手机·屏幕·付款成功·正视UI母版」和本镜对不上.*缺「江澈的手机·屏幕·付款成功·五十五万·正视UI母版」/);
  // 数字一样的照常复用，不报
  assert.deepEqual(SG.uiMasterGaps([{ ...shot, visual: '手机屏幕特写插入：付款成功，金额398.00，屏幕上的字以UI母版为准。' }], [PAY]), []);
  // 按名字认同一张之前也先比数字：名字像、数字不对的不算已有
  const g2 = SG.uiMasterGaps([{ id: 'x', idx: 4, visual: '插入手机付款成功页：550000，屏幕数字按UI母版。', prop_ids: [] }], [PAY]);
  assert.equal(g2[0].wants[0].existing, undefined); assert.match(g2[0].wants[0].full, /550000/);
  const g3 = SG.uiMasterGaps([{ id: 'x', idx: 4, visual: '插入手机付款成功页：398.00，屏幕数字按UI母版。', prop_ids: [] }], [PAY]);
  assert.equal(g3[0].wants[0].existing, PAY.name);
});

test('2b 屏幕插入镜：母版上的字和必见行数、内容不同不复用整张（第29章镜33/35）；spec.literals 也算母版字', () => {
  const s33 = { mode: 'ui_insert', visual: '插入：【交易系统】【当前可交易物品：黄金、祛病丸】【交易所需物品：面粉】【累计交易200次，便可解锁新的物品！】【当前累计交易次数：100】【交易冷却时间：23小时59分】。视线切。' };
  const f33 = F.uiMasterFit(s33, PANEL, { mustText: UM.mustSeeTextOf(s33), insert: true });
  assert.equal(f33.ok, false); assert.match(f33.why.join(), /7 行.*6 行/);
  assert.equal(F.masterDisplayOf(PANEL).lines.length, 7, '带括注的「母版字（…）：」也算一行');
  assert.deepEqual(F.linesOf('【祛病丸】服之可消灾除病'), ['【祛病丸】服之可消灾除病'], '括号外的后半句不丢');
  const s35 = { mode: 'ui_insert', visual: '插入：【祛病丸】服之可消灾除病。。' };
  assert.equal(F.uiMasterFit(s35, PANEL, { mustText: UM.mustSeeTextOf(s35), insert: true }).ok, false);
  const friend = { name: '客人手机屏幕·添加韩子骁好友页·正视UI母版', image_path: 'x.png', status: 'done', params: { ui_master: { auto: true, spec: { literals: ['添加好友', '韩子骁', '添加到通讯录'] } } } };
  assert.equal(F.uiMasterFit({}, friend, { mustText: '添加到通讯录　韩子骁', insert: true }).ok, false, '多一行「添加好友」');
  assert.equal(F.uiMasterFit({}, friend, { mustText: '添加好友 韩子骁 添加到通讯录', insert: true }).ok, true);
  // 12-12：出图模型画的（没有 auto）插入镜不复用
  assert.equal(F.uiMasterFit({}, { ...friend, params: { ui_master: { spec: friend.params.ui_master.spec } } }, { mustText: '添加好友 韩子骁 添加到通讯录', insert: true }).ok, false);
  // 旧版系统合成（_auto.png，屏幕外画了背景）不复用
  const legacy = { name: '手机·屏幕·一小时后·正视UI母版', image_path: 'assets/props/a_auto.png', status: 'done', description: '屏幕字插入镜的 UI 母版（系统本机合成，手机屏幕版式）：一小时后' };
  assert.equal(F.isLegacyAutoMaster(legacy), true);
  assert.match(F.uiMasterFit({}, legacy, { mustText: '一小时后', insert: true }).why.join(), /旧版/);
  // uiMasterOfShot 给了必见只挑对得上的
  assert.equal(UI.uiMasterOfShot({ costume_ids: ['pan'] }, [PANEL], { mustText: UM.mustSeeTextOf(s33) }), null);
  assert.equal(UI.uiMasterOfShot({ costume_ids: ['pan'] }, [PANEL]).id, 'pan');
});

test('2c 版式：字卡 / 电脑 / App / 通知 / 光幕', () => {
  const k = (visual, must, assets = [], extra = {}) => F.kindOf({ visual, ...extra }, assets, must);
  assert.equal(k('插入：一小时后。字卡：一小时后。', '一小时后'), 'title');
  assert.equal(k('插入：次日。', '次日'), 'title');
  assert.equal(k('插入：网络连接失败。插入：接待台上的电脑屏幕，圆圈一圈一圈地转', '网络连接失败', [{ id: 'u', name: '手机·屏幕·网络连接失败·正视UI母版' }], { prop_ids: ['u'] }), 'computer', '旧母版名叫手机也按画面判电脑');
  assert.equal(k('插入：报名成功。', '报名成功', [{ id: 'lp', name: '前台的笔记本' }], { prop_ids: ['lp'] }), 'computer');
  assert.equal(k('插入：今日到账合计 二百三十万。手机屏幕插入镜。', '今日到账合计 二百三十万'), 'app');
  assert.equal(k('插入：添加到通讯录　韩子骁。客人手机屏幕：加好友页。', '添加到通讯录　韩子骁'), 'app');
  assert.equal(k('插入：爸：到哪了。', '爸：到哪了'), 'phone');
  assert.equal(k('插入：【交易系统】。光幕正面。', '【交易系统】'), 'panel');
});

test('2d 地点提醒：母版说明写三楼露台、本镜在一楼厨房 → 提醒；同一地点不提醒；没写地点不提醒', () => {
  assert.match(F.uiMasterPlaceNote(PANEL, [KITCHEN], [KITCHEN, TERRACE]), /三楼露台廊檐.*一楼厨房餐厅.*只提醒/);
  assert.equal(F.uiMasterPlaceNote(PANEL, [TERRACE], [KITCHEN, TERRACE]), '');
  assert.equal(F.uiMasterPlaceNote(PAY, [KITCHEN], [KITCHEN]), '');
});

test('2d 出片垫底：场景图虚化压暗＋母版等比居中；没场景图用纯深色；多视角总图不当底', () => {
  const withBg = UI.buildUiInsertArgs({ img: 'm.png', bg: 'k.png', dur: 1.5 });
  assert.ok(withBg.args.includes('k.png'));
  assert.match(withBg.filter[0], /^\[2:v\].*boxblur.*eq=brightness=-/);
  assert.match(withBg.filter[1], /force_original_aspect_ratio=decrease/);
  const noBg = UI.buildUiInsertArgs({ img: 'm.png', dur: 1.5 });
  assert.ok(noBg.args.some((a) => /^color=c=0x0e1013/.test(a)));
  assert.doesNotMatch(noBg.filter[0], /boxblur/);
  const mv = { id: 'mv', category: 'scene', name: '奥迪4S店展厅·多视角总图', image_path: 'scene_master/L12/mv/总图.png' };
  assert.equal(UI.bedSceneOf({ scene_ids: ['mv', 'k'] }, [mv, KITCHEN]).id, 'k');
  assert.equal(UI.bedSceneOf({ scene_ids: ['mv'] }, [mv]), null);
});

test('2d 真跑：透明母版垫场景图出片，画面四角是场景（不是黑）；母版待审不出片', async () => {
  const dir = path.join(TMP, 'clip'); fs.mkdirSync(path.join(dir, 'assets', 'props'), { recursive: true }); fs.mkdirSync(path.join(dir, 'assets', 'scenes'), { recursive: true });
  execFileSync('python', ['-X', 'utf8', path.resolve('tools/ui_master/compose_ui.py'), 'phone', path.join(dir, 'assets', 'props', 'm.png'), '爸：到哪了'], { stdio: 'ignore' });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xC08040:s=640x360', '-frames:v', '1', path.join(dir, 'assets', 'scenes', 'k.png')]);
  const master = { id: 'm', category: 'prop', name: '手机·屏幕·爸到哪了·正视UI母版', image_path: 'assets/props/m.png', status: 'done' };
  const shot = { idx: 5, mode: 'ui_insert', duration: 1.2, prop_ids: ['m'], scene_ids: ['k'] };
  const r = await UI.makeUiInsertClip({ projectDirAbs: dir, shot, assets: [master, KITCHEN], chapterShots: [shot], resolvePath: (rel) => path.join(dir, rel), uid: () => 'bg' });
  assert.match(r.bg, /场景图「龙津小区1301号别墅·一楼厨房餐厅·上午」垫底/);
  const px = execFileSync('ffmpeg', ['-v', 'error', '-i', path.join(dir, r.rel), '-vf', 'crop=8:8:10:10,scale=1:1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  assert.ok(px[0] > 40 && px[0] > px[2], '角上是压暗的暖色场景，不是纯黑：' + [...px].join(','));
  await assert.rejects(() => UI.makeUiInsertClip({ projectDirAbs: dir, shot, assets: [{ ...master, status: 'review', params: { ui_master: { auto: true } } }, KITCHEN], chapterShots: [shot], resolvePath: (rel) => path.join(dir, rel) }), /待审图/);
});

test('2c 合成脚本：五种版式都出 1920x1080；除字卡外背景透明', () => {
  const out = path.join(TMP, 'kinds'); fs.mkdirSync(out, { recursive: true });
  for (const [kind, lines] of [['title', ['一小时后']], ['computer', ['网络连接失败']], ['app', ['今日到账合计', '二百三十万']], ['phone', ['爸：到哪了']], ['panel', ['【交易系统】', '【当前累计交易次数：100】']]]) {
    const f = path.join(out, kind + '.png');
    execFileSync('python', ['-X', 'utf8', path.resolve('tools/ui_master/compose_ui.py'), kind, f, ...lines], { stdio: 'ignore' });
    const b = fs.readFileSync(f);
    assert.equal(b.readUInt32BE(16), 1920); assert.equal(b.readUInt32BE(20), 1080);
    const corner = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', 'crop=4:4:2:2,scale=1:1,format=rgba', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
    if (kind === 'title') assert.equal(corner[3], 255, '字卡整张不透明'); else assert.equal(corner[3], 0, kind + ' 角上透明');
  }
});

test('ensureUiMaster：绑着的母版对不上 → 新合成（名字带数字、待审、登记工作台、换绑）；同字的下一镜直接复用', () => {
  const p = core.Projects.create({ name: 'uifit' });
  const ch = core.Chapters.list(p.id)[0];
  const phone = core.withWriteContext('t', () => core.Assets.create(p.id, { category: 'prop', name: '江澈的手机' }));
  const old = core.withWriteContext('t', () => { const a = core.Assets.create(p.id, { category: 'prop', name: '江澈的手机·屏幕·今日到账·正视UI母版', description: '屏幕字：今日到账合计 / 1,000,000' }); return core.Assets.update(a.id, { image_path: 'assets/props/old.png', status: 'done' }); });
  const s1 = core.Shots.create(p.id, { chapter: ch.title, idx: 20, mode: 'ui_insert', duration: 2, visual: '插入：今日到账合计 二百三十万。手机屏幕插入镜。', prop_ids: [phone.id, old.id] });
  const calls = [];
  const run = (py, args) => { calls.push(args); fs.mkdirSync(path.dirname(args[4]), { recursive: true }); fs.writeFileSync(args[4], 'png'); };
  const r = UM.ensureUiMaster(p.id, core.Shots.get(s1.id), { run });
  assert.equal(r.composed, true); assert.equal(r.kind, 'app');
  assert.match(r.reason, /数字不一致/);
  assert.equal(calls[0][3], 'app'); assert.deepEqual(calls[0].slice(5), ['今日到账合计', '二百三十万']);
  assert.equal(r.asset.name, '江澈的手机·屏幕·今日到账合计二百三十万·正视UI母版');
  assert.equal(r.asset.status, 'review'); assert.equal(r.asset.params.ui_master.auto, true);
  assert.match(r.asset.description, /显示值：二百三十万/);
  assert.equal(F.uiMasterReviewed(r.asset), false);
  assert.equal(shouldSkipAssetImage(r.asset), true, '待审的合成母版不交出图模型重画');
  const it = loadWork(p.id).items[r.asset.id];
  assert.equal(it.status, 'needs_human'); assert.equal(it.step, 'main');
  const bound = core.Shots.get(s1.id).prop_ids;
  assert.ok(bound.includes(r.asset.id) && bound.includes(phone.id) && !bound.includes(old.id), '旧母版换下、手机本体留着');
  // 再调一次：绑的已经对得上，不再合成
  assert.equal(UM.ensureUiMaster(p.id, core.Shots.get(s1.id), { run }).composed, false);
  // 别的镜同一段字：绑同一张，不重画
  const s2 = core.Shots.create(p.id, { chapter: ch.title, idx: 30, mode: 'ui_insert', duration: 2, visual: '插入：今日到账合计 二百三十万。', prop_ids: [] });
  const r2 = UM.ensureUiMaster(p.id, core.Shots.get(s2.id), { run });
  assert.equal(r2.composed, false); assert.equal(r2.asset.id, r.asset.id); assert.equal(calls.length, 1);
  assert.ok(core.Shots.get(s2.id).prop_ids.includes(r.asset.id));
});

test('合成母版起名：数字落在前 16 个字外面的补在名字后面；字卡、光幕、电脑各自的前缀', () => {
  assert.equal(UM.autoMasterName({ kind: 'title', text: '一小时后' }), '字卡·一小时后·UI母版');
  assert.equal(UM.autoMasterName({ kind: 'computer', text: '网络连接失败' }), '电脑·屏幕·网络连接失败·正视UI母版');
  assert.equal(UM.autoMasterName({ kind: 'panel', text: '【交易系统】【当前可交易物品：黄金、祛病丸】【交易所需物品：面粉】【当前累计交易次数：100】' }), '系统·光幕·交易系统当前可交易物品：黄金、祛·100·正视UI母版');
});

test('时间字写在手机锁屏上不是字卡；「不是黑底上的字卡」不算要字卡（12-12 30-2）', () => {
  const v = '插入：「40多分钟后」。直接切。载体是平放在洗手台台面上的江澈的手机，锁屏一亮，显示「40多分钟后」；画面就在一楼洗手间里，不是黑底上的字卡。';
  assert.equal(F.kindOf({ visual: v }, [], "40多分钟后"), "lock");   // 12-12 加锁屏版式后，锁屏亮起按锁屏画
  assert.equal(F.kindOf({ visual: "插入：「40多分钟后」。黑场字卡。" }, [], "40多分钟后"), "title");
  assert.equal(F.kindOf({ visual: "插入：「第二天」。" }, [], "第二天"), "title");
});

test('手机地图、导航屏幕按导航地图版式合成，不是白底通知卡（12-13；12-12 15-24 起地图单独版式）', () => {
  assert.equal(F.kindOf({ visual: '插入：距 乐安街出租屋 1公里。手机地图屏幕特写：距 乐安街出租屋 1公里' }, [], '距 乐安街出租屋 1公里'), 'map');
});

test('手机来电、锁屏各按自己的版式；背景里的电脑屏不算载体（12-12 1-16、1-26）', () => {
  assert.equal(F.kindOf({ visual: '插入：11:00。江澈握在手里的自己那部手机，亮着的真实锁屏界面：屏幕上方居中一行大号白色时间数字；背后是虚化的工位桌面和电脑屏幕' }, [], '11:00'), 'lock');
  assert.equal(F.kindOf({ visual: '插入：宝宝 来电。桌上江澈自己那部手机，屏幕朝上亮着真实的全屏来电界面：上方居中大字来电人名字，下方挂断和接听按钮' }, [], '宝宝 来电'), 'call');
  assert.equal(F.kindOf({ visual: '插入：电脑屏幕上的邮件。显示器正对镜头' }, [], '已发送'), 'computer');
  assert.equal(F.kindOf({ visual: '插入：「梅园国际酒店」。载体：江澈的手机屏幕，聊天App对话界面里对方发来的一张位置卡片（上半是地图缩略图和定位针，下半一行地点名），手机拿在江澈胸前' }, [], '梅园国际酒店'), 'location');
  assert.equal(F.kindOf({ visual: '插入：「哈哈，放心来，今晚有人请客！」。载体：江澈的手机屏幕，聊天App对话界面，上方是那张位置卡片，下面新弹出对方的一条文字消息气泡' }, [], '哈哈，放心来，今晚有人请客！'), 'chat_loc');
  assert.equal(F.kindOf({ visual: '插入：「到了吗」。载体：手机聊天框里对方发来的一条消息气泡' }, [], '到了吗'), 'chat');
  assert.equal(F.kindOf({ visual: '插入：「399元/位」。载体：餐厅入口迎宾台旁的价目牌一闪，牌面正对镜头占满画面' }, [], '399元/位'), 'sign');
  assert.equal(F.kindOf({ visual: '插入：「调解记录：检查治疗费 二千元已付」。载体：民警甲的本子上摊开的调解记录纸页' }, [], '调解记录'), 'paper');
  assert.equal(F.kindOf({ visual: '插入：「乙方签字：江澈」。茶几上摊开的纸质购房合同签字页，白纸黑字印着「乙方签字」，后面是江澈手写的签名，纸边压着一支签字笔，不是手机屏幕。' }, [], '乙方签字：江澈'), 'paper');
  assert.equal(F.kindOf({ visual: '插入：「回去先找这一页，把这个药名核准。」。视线切。载体是江澈的手机备忘录，新添的一行在取书那条下面；手机屏幕正对镜头占满画面' }, [], '回去先找这一页，把这个药名核准。'), 'memo');
  assert.equal(F.kindOf({ visual: '插入：肥肠盖浇饭 ¥8。江澈手里的手机亮着外卖App列表页面：一行一个商品，左边小方图，右边菜名和红色价格；背后是虚化的工位' }, [], '肥肠盖浇饭 ¥8'), 'list');
});
