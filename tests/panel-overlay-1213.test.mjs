import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const PO = await import('../lib/core/panel-overlay.js');

const OPEN = 'He looks up; the upper part of the frame at screen-right stays open background.';
const sh = (o) => ({ status: 'done', chapter: '第1章', dialogue: '', video_prompt: OPEN, ...o });
test('光幕后期合成：光幕那几刻叠带字的光幕；字只取本镜【…】、念的、非口播系统条（12-19 禁把系统纯口播画进框）；没字不叠（Andy 12-13 空面板）', () => {
  const list = [
    sh({ id: 'a', idx: 10, duration: 6, sub_shots: '0-3s：江澈坐着。｜近景\n3-6s：身旁光幕亮起。｜近景', dialogue: '系统：主人我在，系统面板已打开！' }),
    sh({ id: 'a2', idx: 11, duration: 6, sub_shots: '0-3s：江澈坐着。｜近景\n3-6s：身旁光幕亮起。｜近景', dialogue: '系统：叮——检测到可交易物品，请问是否立刻交易！' }),
    sh({ id: 'b', idx: 12, mode: 'ui_insert', status: 'obsolete', visual: '插入：【交易系统】【当前可交易物品：黄金】。光幕正面' }),
    sh({ id: 'c', idx: 13, duration: 4, sub_shots: '0-2s：江澈凑近光幕看。｜近景\n2-4s：他抬头。｜近景' }),
    sh({ id: 'd', idx: 14, duration: 4, sub_shots: '0-2s：江澈打字。｜近景\n2-4s：他喝水。｜近景' }),
    sh({ id: 'e', idx: 20, duration: 3, visual: '身旁光幕一闪【交易系统】', video_prompt: 'the upper part of the frame at screen-left stays open background.' }),
  ];
  const m = PO.panelSpecsOfChapter(list);
  assert.ok(!m.has('a'), '系统纯口播应答（主人我在，系统面板已打开）不抓成 UI 面板框');
  assert.deepEqual(m.get('a2'), { windows: [{ start: 3, end: 6 }], lines: ['检测到可交易物品'], side: 'right' });
  assert.ok(!m.has('c'), '本镜没自己的字：不沿用插入镜的，不叠');
  assert.ok(!m.has('d'), '没写光幕的镜不叠');
  assert.equal(m.get('e').side, 'left');
  assert.deepEqual(m.get('e').windows, [{ start: 0, end: 3 }]);
  assert.equal(PO.panelSpecOf(sh({ id: 'x', duration: 3, visual: '身旁光幕一闪' })), null, '一个字都没有就不叠，不出空面板');
  assert.equal(PO.panelSpecOf(sh({ id: 'old', duration: 3, visual: '身旁光幕一闪【交易系统】', video_prompt: 'a holographic panel beside him' })), null, '旧规则写的片（模型自己画了光幕）不叠，免得两块');
  assert.deepEqual(PO.panelBlocks(['交易系统', '当前可交易物品：黄金', '交易所需物品：方圆十米暂未检测到可交易物品']), [['交易系统', '当前可交易物品：黄金'], ['交易所需物品：', '方圆十米暂未检测到', '可交易物品']], '长句拆块依次浮现，不缩字号；每行不超过 10 字，切在虚字后');
  assert.deepEqual(PO.panelBlocks(['累计交易100次，便可解锁新的物品！']), [['累计交易100次，', '便可解锁新的物品！']], '切在标点后');
  for (const r of PO.splitRow('累计交易一百次便可解锁新的物品，奖励十倍')) assert.ok(r.length <= 10);
  const f2 = PO.panelFilter({ windows: [{ start: 0, end: 4 }], side: 'right' }, 1280, 736, 2);
  assert.match(f2, /between\(t,0\.00,2\.00\)/); assert.match(f2, /between\(t,2\.00,4\.00\)/);
  const f = PO.panelFilter(m.get('a2'), 1280, 736);
  assert.match(f, /fade=in:st=3\.00/); assert.match(f, /between\(t,3\.00,6\.00\)/);
});

test('preferStructuredPanelLines：逐行对齐防跨场景剧透与极性翻转（fix-1221-panel-spoiler）', () => {
  // 1. 复现 V4 EP2 idx 13：1 行「检测到可交易物品」绝不能命中片尾 L194 整张 5 行冷却卡片
  const ep2Groups = [
    {
      lines: ['交易系统', '当前可交易物品：黄金', '交易所需物品：肥肠盖浇饭', '累计交易100次，便可解锁新的物品！'],
      buttons: ['取消交易', '立刻交易'],
    },
    {
      lines: ['交易系统', '当前可交易物品：黄金', '交易所需物品：方圆十米暂未检测到可交易物品', '累计交易100次，便可解锁新的物品！', '交易冷却时间：23小时25分钟。'],
      buttons: [],
    },
  ];
  const ep2Idx13 = PO.preferStructuredPanelLines(['检测到可交易物品'], ep2Groups);
  assert.deepEqual(ep2Idx13, ['检测到可交易物品']);
  assert.ok(!ep2Idx13.join('').includes('暂未'));
  assert.ok(!ep2Idx13.join('').includes('23小时25分钟'));

  // 2. 正例：中文大写数字逐行升级为阿拉伯数字原文，且不拽入同组其它无关行
  const ep4Groups = [
    {
      lines: ['交易系统', '交易冷却时间：22小时18分钟。', '累计交易100次，便可解锁新的物品！'],
      buttons: [],
    },
  ];
  assert.deepEqual(
    PO.preferStructuredPanelLines(['交易冷却时间：二十二小时十八分钟'], ep4Groups),
    ['交易冷却时间：22小时18分钟'],
  );

  // 3. 极性反例：肯定句绝不替换为含否定词的条目（即使含数字/高长度比）
  assert.deepEqual(
    PO.preferStructuredPanelLines(['可交易物品'], [{ lines: ['暂未检测到可交易物品'], buttons: [] }]),
    ['可交易物品'],
  );
  assert.deepEqual(
    PO.preferStructuredPanelLines(['检测到二十件可交易物品'], [{ lines: ['暂未检测到20件可交易物品'], buttons: [] }]),
    ['检测到二十件可交易物品'],
  );
});

test('panelSpecOf：ownPanelLines 写中文大写数字时也自动升级为剧本【必见】阿拉伯数字原文（fix-1221-panel-own-digits）', () => {
  const shot = sh({
    id: 'ep3-idx1',
    idx: 1,
    duration: 4,
    visual: '身旁半空光幕一闪【交易冷却时间：二十三小时二十四分钟。】',
    sub_shots: '0-4s：身旁半空光幕一闪【交易冷却时间：二十三小时二十四分钟。】｜近景',
  });
  const groups = [{ lines: ['交易系统', '交易冷却时间：23小时24分钟。'], buttons: [] }];
  const spec = PO.panelSpecOf(shot, 4, { groups });
  assert.ok(spec);
  assert.deepEqual(spec.lines, ['交易冷却时间：23小时24分钟']);
});

test('bubbleSpecsOfChapter：看图承接动作与强内容双命中击败早先仅划开外卖页镜，且不误挂纯闲聊镜（iter-1222-bubble-match）', () => {
  const script = '【第1场】\n【必见：肥肠盖浇饭 ¥8】\n';
  // 1) 复现 EP1 idx 19（早先刚划开外卖页，无数字无菜名）vs idx 47（盯着那张图念「八块钱的肥肠……能吃吗？」）
  const s19 = {
    id: 'ep1-19', idx: 19, duration: 5, status: 'done',
    visual: '江澈叹口气，从键盘右侧拿起自己的手机，拇指划开外卖页面，屏幕朝着他自己。',
    sub_shots: '0-5s：拿起手机划开外卖页面｜中近景',
    dialogue: '',
  };
  const s47 = {
    id: 'ep1-47', idx: 47, duration: 4, status: 'done',
    visual: '直接切。江澈盯着那张图，眉毛一挑。江澈小声嘀咕，犹豫地歪了歪头。',
    sub_shots: '0-4s：江澈盯着那张图小声嘀咕｜近景',
    dialogue: '江澈：八块钱的肥肠……能吃吗？',
  };
  const map1 = PO.bubbleSpecsOfChapter([s19, s47], undefined, { script });
  assert.ok(!map1.has('ep1-19'), '刚划开外卖页的早先镜不应误抢气泡');
  assert.ok(map1.has('ep1-47'), '盯着那张图并念出「八块钱的肥肠」的镜应唯一获得气泡');
  assert.deepEqual(map1.get('ep1-47').lines, ['肥肠盖浇饭', '¥8']);

  // 2) 无显式「手机」也无「盯着图」，但具备低头看动作 + 数字&领域词强双命中（非光幕镜）仍可命中
  const sDual = {
    id: 'ep1-dual', idx: 48, duration: 4, status: 'done',
    visual: '江澈低头看着手里，嘴角抽了抽。',
    sub_shots: '0-4s：江澈低头看着手里｜近景',
    dialogue: '江澈：八块钱的肥肠盖浇饭真敢卖？',
  };
  const map2 = PO.bubbleSpecsOfChapter([s19, sDual], undefined, { script });
  assert.ok(map2.has('ep1-dual') && !map2.has('ep1-19'));

  // 3) 纯无载体闲聊（无手机/无看屏看图动作/无数字）绝不误挂气泡
  const sChat = {
    id: 'ep1-chat', idx: 2, duration: 4, status: 'done',
    visual: '两人坐在办公室里闲聊，互相拍了拍肩膀。',
    sub_shots: '0-4s：两人互相拍肩膀闲聊｜中景',
    dialogue: '男同事：中午一起吃饭吧，听说肥肠不错。',
  };
  const map3 = PO.bubbleSpecsOfChapter([sChat], undefined, { script });
  assert.equal(map3.size, 0, '无载体无数字纯闲聊绝不误挂气泡');
});

test('cleanBlackScreenClip：纯黑屏 drawbox 净化 + -c:a copy 保音轨 + 缓存复用（iter-1222-black-screen-guard）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-black-clean-'));
  try {
    const src = path.join(tmp, 'shot1.mp4');
    fs.writeFileSync(src, 'fake-mp4-bytes');
    const workDir = path.join(tmp, 'post', 'black_clean');
    const calls = [];
    const fakeRun = async (args) => {
      calls.push(args);
      fs.writeFileSync(args[args.length - 1], 'cleaned-black-mp4');
    };
    const r1 = await PO.cleanBlackScreenClip({ input: src, workDir, run: fakeRun });
    assert.equal(r1.cached, false);
    assert.match(path.basename(r1.path), /^black_[0-9a-f]{12}\.mp4$/);
    assert.equal(calls.length, 1);
    const a = calls[0];
    assert.ok(a.includes('-vf') && a.includes('drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill'));
    assert.ok(a.includes('-c:a') && a[a.indexOf('-c:a') + 1] === 'copy');
    assert.ok(a.includes('-c:v') && a[a.indexOf('-c:v') + 1] === 'libx264');

    // 第二次命中缓存不再调 ffmpeg
    const r2 = await PO.cleanBlackScreenClip({ input: src, workDir, run: fakeRun });
    assert.equal(r2.cached, true);
    assert.equal(r2.path, r1.path);
    assert.equal(calls.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('applyPanelOverlays：纯黑场无光幕触发净化、实景镜零误杀、单镜失败降级不阻断（iter-1222-black-screen-guard）', async () => {
  const shots = [
    sh({ id: 'b1', idx: 1, duration: 5, camera: '黑场', visual: '纯黑场，无画面', dialogue: '系统：检测到宿主处于崩溃边缘，交易系统已激活！' }),
    sh({ id: 'l2', idx: 2, duration: 5, camera: '中景', visual: '江澈坐在工位前敲键盘。', dialogue: '江澈：今天真忙。' }),
    sh({ id: 't3', idx: 3, duration: 4, camera: '中景', visual: '黑场切入办公室全景，江澈抬头看门。', dialogue: '' }),
  ];
  const inputs = ['/tmp/s1.mp4', '/tmp/s2.mp4', '/tmp/s3.mp4'];
  const cleanedShots = [];
  const logs = [];
  const res = await PO.applyPanelOverlays({
    projectId: '__no_such_proj__',
    chapter: '第1章',
    shots,
    inputs,
    listAll: () => shots,
    workDir: '/tmp/post/panel_overlay',
    report: (m) => logs.push(m),
    blackClean: async ({ input, shot, workDir }) => {
      cleanedShots.push({ id: shot.id, input, workDir });
      return { path: '/tmp/post/black_clean/black_1.mp4', cached: false };
    },
  });
  assert.deepEqual(cleanedShots.map((x) => x.id), ['b1'], '仅纯黑场镜触发净化，普通实景与黑场切入镜零误杀');
  assert.equal(res.inputs[0], '/tmp/post/black_clean/black_1.mp4');
  assert.equal(res.inputs[1], '/tmp/s2.mp4');
  assert.equal(res.inputs[2], '/tmp/s3.mp4');
  assert.deepEqual(res.blackCleaned, [1]);
  assert.ok(logs.some((m) => m.includes('纯黑屏净化 1 镜：第1镜')));

  // 净化失败时优雅降级用原片、不阻断导出
  const failLogs = [];
  const resFail = await PO.applyPanelOverlays({
    projectId: '__no_such_proj__',
    chapter: '第1章',
    shots: [shots[0]],
    inputs: ['/tmp/s1.mp4'],
    listAll: () => [shots[0]],
    workDir: '/tmp/post/panel_overlay',
    report: (m) => failLogs.push(m),
    blackClean: async () => { throw new Error('ffmpeg boom'); },
  });
  assert.equal(resFail.inputs[0], '/tmp/s1.mp4');
  assert.deepEqual(resFail.blackCleaned, []);
  assert.ok(failLogs.some((m) => m.includes('纯黑屏净化失败')));
});

test('applyPanelOverlays：黑场同时含系统光幕时，先净化纯黑底再叠光幕（iter-1222-black-screen-guard）', async () => {
  const shot = sh({
    id: 'bp1',
    idx: 1,
    duration: 4,
    camera: '黑场',
    visual: '纯黑场，无画面，半空光幕亮起【交易系统】【检测到可交易物品】',
    sub_shots: '0-4s：纯黑场，半空光幕亮起【交易系统】【检测到可交易物品】｜黑场',
    dialogue: '',
  });
  const order = [];
  let overlayReceivedInput = '';
  const res = await PO.applyPanelOverlays({
    projectId: '__no_such_proj__',
    chapter: '第1章',
    shots: [shot],
    inputs: ['/tmp/raw_black.mp4'],
    listAll: () => [shot],
    workDir: '/tmp/post/panel_overlay',
    blackClean: async ({ input }) => {
      order.push('blackClean:' + input);
      return { path: '/tmp/post/black_clean/black_clean.mp4', cached: false };
    },
    overlay: async ({ input, spec }) => {
      order.push('overlay:' + input);
      overlayReceivedInput = input;
      return { path: '/tmp/post/panel_overlay/panel_on_black.mp4', spec };
    },
  });
  assert.deepEqual(order, [
    'blackClean:/tmp/raw_black.mp4',
    'overlay:/tmp/post/black_clean/black_clean.mp4',
  ], '必须先净化视频底为纯黑，再把净化后的路径交给光幕叠加');
  assert.equal(overlayReceivedInput, '/tmp/post/black_clean/black_clean.mp4');
  assert.equal(res.inputs[0], '/tmp/post/panel_overlay/panel_on_black.mp4');
  assert.deepEqual(res.blackCleaned, [1]);
  assert.deepEqual(res.overlaid, [1]);
});

test('bubbleSpecsOfChapter：时间气泡禁用裸「表」字误撞「表现/表情」并排除闪回背面镜（EP06 14:52 / EP13 16:00）', () => {
  const ep6Script = '【第2场】\n【必见：14:52】\n';
  const s7 = {
    id: 'ep6-7', idx: 7, duration: 11, status: 'done',
    visual: '【表现：段子——江澈身后长出一整片Q版小树。】闪一下（几分钟前）：唐知夏盯着青年低头在手机上把视频一条条删掉。手机屏幕朝青年自己，只看得到背面。',
    sub_shots: '0-4s：【表现：段子】Q版小树。｜近景\n8-11s：闪一下（几分钟前）：手机屏幕朝青年自己，只看得到背面。｜中景',
    dialogue: '',
  };
  const s16 = {
    id: 'ep6-16', idx: 16, duration: 3, status: 'done',
    visual: '他拿着自己的手机看了一眼，屏幕亮着锁屏，只占画面一部分，字不求读清，时间由后期合成到屏幕上。',
    sub_shots: '0-3s：江澈拿着自己的手机看了一眼，屏幕亮着锁屏，时间后期合成。｜近景',
    dialogue: '',
  };
  const m6 = PO.bubbleSpecsOfChapter([s7, s16], undefined, { script: ep6Script });
  assert.ok(!m6.has('ep6-7'), 'Q版表现+闪回背面手机镜绝不能抢贴 14:52');
  assert.ok(m6.has('ep6-16'), '锁屏看手机镜应唯一获得 14:52 气泡');
  assert.deepEqual(m6.get('ep6-16').items, ['14:52']);

  const ep13Script = '【第1场】\n【必见：16:00】\n';
  const e1 = {
    id: 'ep13-1', idx: 1, duration: 5, status: 'done',
    visual: '江澈坐在驾驶座，双手捏着手机，回了个「OK」的表情。',
    sub_shots: '0-5s：江澈看手机回表情。｜近景',
    dialogue: '',
  };
  const e36 = {
    id: 'ep13-36', idx: 36, duration: 10, status: 'done',
    visual: '直接切。江澈按了下侧键锁屏，又按亮，看了眼锁屏上的时间。',
    sub_shots: '8-10s：江澈按亮锁屏看了眼时间。｜中近景',
    dialogue: '',
  };
  const m13 = PO.bubbleSpecsOfChapter([e1, e36], undefined, { script: ep13Script });
  assert.ok(!m13.has('ep13-1'), '「表情」绝不能误撞时间气泡 16:00');
  assert.deepEqual(m13.get('ep13-36').items, ['16:00']);
});

test('bubbleSpecsOfChapter：来电气泡冲突排除与紧随邻镜说话人加分（EP12 银行客服 #28 不抢、#35 程晓棠来电命中、EP22 #16 不退化）', () => {
  const ep12Script = '【第1场】\n【必见：程晓棠 来电】\n';
  const s28 = {
    id: 'ep12-28', idx: 28, duration: 8, status: 'done',
    visual: '手机又响，来电铃声，他一愣。他拇指一划接听，把手机贴到右耳边。听筒里传来银行客服的声音，江澈闭着嘴听。',
    sub_shots: '0-8s：手机又响，听筒里传来银行客服的声音。｜近景',
    dialogue: '银行客服：您好，这里是银行客服中心。\n银行客服：系统显示您的账户近期有连续大额入账。',
  };
  const s35 = {
    id: 'ep12-35', idx: 35, duration: 5, status: 'done',
    visual: '铃声响着，左出风口支架上他自己的手机亮着来电界面，震个不停，字不求读清，后期合成。',
    sub_shots: '0-5s：支架上手机亮着来电界面，震个不停。｜近景',
    dialogue: '',
  };
  const s36 = { id: 'ep12-36', idx: 36, duration: 3, status: 'done', visual: '直接切。江澈接听电话。', sub_shots: '', dialogue: '' };
  const s37 = { id: 'ep12-37', idx: 37, duration: 4, status: 'done', visual: '程晓棠站在收银台旁夹着手机。', sub_shots: '', dialogue: '程晓棠：喂，江澈！在干嘛呢！' };
  const m12 = PO.bubbleSpecsOfChapter([s28, s35, s36, s37], undefined, { script: ep12Script });
  assert.ok(!m12.has('ep12-28'), '银行客服来电镜绝不能抢贴「程晓棠 来电」');
  assert.ok(m12.has('ep12-35'), '紧随程晓棠开口说话前的亮屏来电镜应命中');
  assert.deepEqual(m12.get('ep12-35').items, ['程晓棠 来电']);

  // EP22 #16 匿名亮屏来电镜（无冲突说话人）保持不退化
  const ep22Script = '【第1场】\n【必见：「江澈 来电」】\n';
  const e15 = { id: 'ep22-15', idx: 15, duration: 4, status: 'done', visual: '她低头从小包里摸出手机，屏幕暗着。', sub_shots: '', dialogue: '' };
  const e16 = { id: 'ep22-16', idx: 16, duration: 4, status: 'done', visual: '回忆：之前一个晚上，手机铃声响，许曼宁拿起手机，屏幕亮起来电。她看了一眼，不太耐烦地接起来。', sub_shots: '', dialogue: '' };
  const e17 = { id: 'ep22-17', idx: 17, duration: 4, status: 'done', visual: '许曼宁的脸在画面里。', sub_shots: '', dialogue: '许曼宁（回忆，画外）：你能不能别总跟我说这些？' };
  const m22 = PO.bubbleSpecsOfChapter([e15, e16, e17], undefined, { script: ep22Script });
  assert.ok(!m22.has('ep22-15'));
  assert.deepEqual(m22.get('ep22-16').items, ['江澈 来电']);
});

test('panelSpecOf：断开多光幕窗口仅部分自带【…】时，禁止把后面窗口文字倒灌到前面无字窗口（EP24 #27）', () => {
  const shot = sh({
    id: 'ep24-27',
    idx: 27,
    duration: 8,
    visual: '他手指在桌面一敲，半透明光幕在桌子上方浮出来。快切。三份外卖一闪消失。直接切。光幕朝着他，上面写着【当前累计交易次数：13】。',
    sub_shots: [
      '0-3s：他手指在桌面一敲，半透明光幕在桌子上方浮出来。｜中景',
      '3-6s：快切。三份外卖一闪消失，桌上落下三块金砖。｜特写',
      '6-8s：直接切。江澈抬头盯住光幕，光幕朝着他，上面写着【当前累计交易次数：13】。｜近景',
    ].join('\n'),
  });
  const spec = PO.panelSpecOf(shot, 8);
  assert.ok(spec);
  assert.deepEqual(spec.windows, [{ start: 6, end: 8 }], '仅保留自带【…】的 6-8s 窗口，禁止倒灌到 0-3s');
  assert.deepEqual(spec.lines, ['当前累计交易次数：13']);

  // 对照：两个断开窗口都无【…】（靠系统台词驱动）时仍保留两段
  const sysShot = sh({
    id: 'ep-sys-2win',
    idx: 28,
    duration: 8,
    visual: '光幕闪烁',
    sub_shots: '0-3s：身旁光幕亮起。｜中景\n3-6s：他低头看桌子。｜近景\n6-8s：他再看向光幕。｜近景',
    dialogue: '系统：检测到可交易物品',
  });
  const sysSpec = PO.panelSpecOf(sysShot, 8);
  assert.deepEqual(sysSpec.windows, [{ start: 0, end: 3 }, { start: 6, end: 8 }]);
});

test('panelSpecsOfChapter：跨镜同内容光幕去重（EP04 #10/#11）与无缝接续去淡入淡出闪烁', () => {
  const OPEN_L = 'He looks up; the upper part of the frame at screen-left stays open background.';
  const script = '【必见：【交易冷却时间：22小时18分钟】】\n';
  // 1) EP04 #10 末尾无系统口播提前挂光幕，紧接 #11 0s 系统口播同一块 → 移除 #10 重复窗口，仅保留 #11
  const s10 = sh({
    id: 'ep4-10', idx: 10, duration: 9, video_prompt: OPEN_L,
    visual: '直接切。江澈眼前光幕一闪【交易冷却时间：22小时18分钟】',
    sub_shots: '0-3s：民警甲说话。｜中近景\n3-6s：韩子骁和解。｜近景\n6-9s：江澈眼前光幕一闪【交易冷却时间：22小时18分钟】。｜近景',
    dialogue: '民警甲：你们两个当事人怎么说？\n韩子骁：我愿意和解！',
  });
  const s11 = sh({
    id: 'ep4-11', idx: 11, duration: 3, video_prompt: OPEN_L,
    visual: '直接切。江澈侧头看向身侧光幕，倒计时在跳。',
    sub_shots: '0-3s：江澈侧头看光幕。｜中近景',
    dialogue: '系统：交易冷却时间，二十二小时十八分钟。',
  });
  const m4 = PO.panelSpecsOfChapter([s10, s11], (s) => s.duration, { script });
  assert.ok(!m4.has('ep4-10'), '#10 末尾无口播重复光幕应移除，避免提前遮脸和 0.2s 后重复弹出');
  assert.ok(m4.has('ep4-11'), '#11 系统口播专镜应保留');
  assert.deepEqual(m4.get('ep4-11').lines, ['交易冷却时间：22小时18分钟']);
  assert.equal(m4.get('ep4-11').cutInStart, undefined, '首镜已移除时 #11 仍正常淡入');

  // 2) 相邻镜同侧无缝延续同一块光幕（非双口播）→ 接缝处标记 cutOutEnd/cutInStart，panelFilter 跳过淡出/淡入
  const c1 = sh({ id: 'c1', idx: 1, duration: 3, video_prompt: OPEN_L, visual: '光幕【交易冷却时间：22小时18分钟】', sub_shots: '0-3s：光幕【交易冷却时间：22小时18分钟】｜近景', dialogue: '系统：交易冷却时间，二十二小时十八分钟。' });
  const c2 = sh({ id: 'c2', idx: 2, duration: 4, video_prompt: OPEN_L, visual: '光幕【交易冷却时间：22小时18分钟】', sub_shots: '0-4s：光幕【交易冷却时间：22小时18分钟】｜近景', dialogue: '江澈：明天再来。' });
  const mc = PO.panelSpecsOfChapter([c1, c2], (s) => s.duration, { script });
  assert.equal(mc.get('c1').cutOutEnd, true);
  assert.equal(mc.get('c2').cutInStart, true);
  assert.ok(!/fade=out/.test(PO.panelFilter(mc.get('c1'), 1280, 720, 1)));
  assert.ok(!/fade=in/.test(PO.panelFilter(mc.get('c2'), 1280, 720, 1)));

  // 3) 中间隔着 ui_insert 或 gap > 0.5s → 不去重、不去淡入淡出
  const g1 = sh({ id: 'g1', idx: 1, duration: 10, video_prompt: OPEN_L, visual: '光幕【交易冷却时间：22小时18分钟】', sub_shots: '0-4s：光幕【交易冷却时间：22小时18分钟】｜近景\n4-10s：转身走。｜中景' });
  const g2 = sh({ id: 'g2', idx: 2, duration: 3, video_prompt: OPEN_L, visual: '光幕', sub_shots: '0-3s：光幕｜近景', dialogue: '系统：交易冷却时间，二十二小时十八分钟。' });
  const mg = PO.panelSpecsOfChapter([g1, g2], (s) => s.duration, { script });
  assert.ok(mg.has('g1') && mg.has('g2'));
  const ins = { id: 'ins', idx: 2, mode: 'ui_insert', status: 'done', visual: '插入：【其他】' };
  const s10b = { ...s10, id: 'u1', idx: 1 };
  const s11b = { ...s11, id: 'u3', idx: 3 };
  const mu = PO.panelSpecsOfChapter([s10b, ins, s11b], (s) => s.duration, { script });
  assert.ok(mu.has('u1') && mu.has('u3'), '中间有未作废插入镜时不应误删前一镜光幕');
});
