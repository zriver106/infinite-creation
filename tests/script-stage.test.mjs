// 剧本阶段（Andy 11-26「怎么这么多旁白」「v2 3204 字剧本到 v3 才一千多」）：先读规则再给原著正文；存盘自检只报不拦；skill_lines 读过 H2 才算。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-script-'));
let core; let tools; let SG; let cfgMod;

before(async () => {
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ llm: { baseUrl: 'http://127.0.0.1:9/v1', model: 'mock' }, comfyui: { baseUrl: 'http://127.0.0.1:9' } }));
  process.env.IC_DATA_DIR = path.join(tmp, 'data');
  process.env.IC_CONFIG = cfgPath;
  core = await import('../lib/core/index.js');
  cfgMod = await import('../lib/core/config.js');
  tools = await import('../lib/agent/tools.js');
  SG = await import('../lib/agent/stage-guards.js');
});

const NOVEL = '江澈正坐在工位上发愣。\n“江澈，上班时间还敢发呆摸鱼，扣200！”韩志成拍了拍桌子。\n江澈心里一沉。';

test('checkScriptDraft：旁白多 / 旁白长 / 没有 [画面：] / 心声第三人称 / 比原著短 / 原著台词找不到', () => {
  const bad = '【第1场｜上午｜公司办公室】\n出场人物：江澈、韩志成\n旁白：江澈正坐在工位上发愣，脑海里忽然响起一个清晰无比的声音。\n旁白：韩志成走了过来。\n江澈（心声）：江澈心想这下完了。';
  const codes = SG.checkScriptDraft(bad, NOVEL + NOVEL).map((x) => x.code);
  for (const c of ['NARRATION_MANY', 'NARRATION_LONG', 'NO_PICTURE_LINE', 'OS_THIRD_PERSON', 'SCRIPT_SHORTER', 'NOVEL_LINE_MISSING', 'NO_BEAT_TABLE', 'NO_SCENE_LOCK', 'NO_CONVERSION_NOTE']) assert.ok(codes.includes(c), c + ' in ' + codes.join(','));
  const NT = '';   // 剧本精简（总导 11-28）：不再写叙述转换表，章末一两行【转换说明】
  const CN = '\n【转换说明】作者的叙述转成了画面和心声。';
  const LOCK = '**场头锁定**\n- **地点：** 公司办公室\n- **在场：** 江澈、韩志成\n- **服装：** 江澈浅灰衬衫\n- **站位：** 江澈坐中间，韩志成从右后来\n';
  const good = '## 本章节拍表\n| 拍 | 原著 |\n\n' + NT + '## 【第1场｜上午｜公司办公室】\n' + LOCK + '[画面：江澈坐在工位上发愣，盯着屏幕一动不动。]\n\n[画面：韩志成从过道快步走来，一掌拍在桌上。]\n韩志成：江澈！上班时间还敢发呆摸鱼，扣两百！\n江澈（OS）：完了。她说等稳定，房租都快交不上。\n[画面：江澈缩了缩脖子，赶紧把手放回键盘。]\n【衔接→第2场】切前：江澈缩脖子；方式：承接；切后：江澈拿手机；声音：键盘声延续\n## 【第2场｜上午｜公司办公室】\n**地点、时段光线、在场、服装、站位：** 同第 1 场。\n[画面：江澈拿起手机。]\n【衔接→下一章】切前：江澈看手机；方式：跳时；切后：次日清晨；声音：铃声起' + CN;
  assert.deepEqual(SG.checkScriptDraft(good, NOVEL), [], '有节拍表、场头锁定（含合并写法「地点、…站位：同第 1 场」）、场间和章末都有【衔接】、数字两种写法、「她说」说别人、有画面行都不报');
  const END = '\n【衔接→下一章】方式：跳时' + CN;
  const runs = SG.checkScriptDraft('## 本章节拍表\n' + NT + '## 【第1场｜夜｜家】\n' + LOCK + '[画面：江澈躺着。]\n江澈（OS）：一。\n江澈（OS）：二。\n江澈（OS）：三。' + END, '');
  assert.deepEqual(runs.map((x) => x.code), ['OS_RUN', 'OS_PER_SCENE'], 'Rule 20：同一场连续 3 句心声（超 OS_PER_SCENE_MAX=2 且触发 OS_RUN；全章 3 句未超 OS_CHAPTER_MAX=6）');
  const longPic = SG.checkScriptDraft('## 本章节拍表\n' + NT + '## 【第1场｜夜｜家】\n' + LOCK + '[画面：江澈推门进屋，把包扔在沙发上，弯腰换鞋，抬头看见桌上的外卖盒，愣了一下。]' + END, '');
  assert.deepEqual(longPic.map((x) => x.code), ['PICTURE_LONG'], '一条画面行塞了多个动作');
  assert.deepEqual(SG.checkScriptDraft('## 本章节拍表\n' + NT + '## 【第1场｜夜｜家】\n**场头锁定**\n- **地点：** 家\n- **在场：** 江澈\n- **服装：** 睡衣\n[画面：躺着。]' + END, '').map((x) => x.detail.replace(/^.*：/, '')), ['场头锁定缺 站位']);
  const noTr = SG.checkScriptDraft('## 本章节拍表\n' + NT + '## 【第1场｜夜｜家】\n' + LOCK + '[画面：躺着。]\n## 【第2场｜夜｜家】\n' + LOCK + '[画面：坐起。]', '');
  assert.deepEqual(noTr.map((x) => x.code).filter((c) => c !== 'NO_CONVERSION_NOTE'), ['NO_TRANSITION', 'NO_TRANSITION'], '场间没衔接 + 末场没【衔接→下一章】');
  // 剧本精简：第 1 场不认「同第N场」；其余场认「同第N场；变化：…」，地点和引用那场不同要写全；衔接多行要压成一行；没写【转换说明】软提示
  assert.match(SG.checkScriptDraft('## 本章节拍表\n## 【第1场｜夜｜家】\n**场头锁定：** 同第1场\n[画面：躺着。]' + END, '').map((x) => x.detail).join(), /第 1 场要写全场头锁定/);
  const LOCK2 = '**场头锁定：** 同第1场；变化：江澈坐起\n';
  assert.deepEqual(SG.checkScriptDraft('## 本章节拍表\n## 【第1场｜夜｜家】\n' + LOCK + '[画面：躺着。]\n【衔接→第2场】切前：躺｜方式：承接｜切后：坐｜声音：静\n## 【第2场｜夜｜家】\n' + LOCK2 + '[画面：坐起。]' + END, '').map((x) => x.code), [], '其余场「同第N场；变化：…」算齐');
  const moved = SG.checkScriptDraft('## 本章节拍表\n## 【第1场｜夜｜家】\n' + LOCK + '[画面：躺着。]\n【衔接→第2场】切前：躺｜方式：跳｜切后：走｜声音：静\n## 【第2场｜夜｜街上】\n**场头锁定：** 同第1场\n- **地点：** 楼下街边\n[画面：走着。]' + END, '');
  assert.match(moved.map((x) => x.detail).join(), /地点「楼下街边」和第 1 场「公司办公室」不同，场头锁定要写全/);
  const multi = SG.checkScriptDraft('## 本章节拍表\n## 【第1场｜夜｜家】\n' + LOCK + '[画面：躺着。]\n【衔接→第2场】\n切前：躺着\n方式：承接\n## 【第2场｜夜｜家】\n' + LOCK2 + '[画面：坐起。]' + END, '');
  assert.match(multi.map((x) => x.detail).join(), /衔接写成了多行/);
  assert.deepEqual(SG.checkScriptDraft('## 本章节拍表\n## 【第1场｜夜｜家】\n' + LOCK + '[画面：躺着。]\n【衔接→下一章】方式：跳时', '').map((x) => x.code), ['NO_CONVERSION_NOTE']);
  assert.deepEqual(SG.checkScriptDraft('## 本章节拍表\n' + NT + '## 【第1场｜夜｜家】\n' + LOCK + '[画面：江澈躺着。]\n江澈（OS）：一。\n【表演说明：这里声音放轻，眼睛一直看着天花板，不要转头，也不要动手，保持三秒后再接下一句。】\n江澈（OS）：二。' + END, '').map((x) => x.code), [], 'Rule 20：单场 2 句心声（≤ OS_PER_SCENE_MAX=2）且被表演说明隔开，不报 OS_PER_SCENE / NO_PICTURE_LINE / OS_RUN');
  assert.deepEqual(SG.checkScriptDraft('## 本章节拍表\n' + NT + '## 【第1场｜夜｜家】\n' + LOCK + '[画面：江澈站在窗边看着楼下的车流慢慢散开。]' + END, '').map((x) => x.code), [], '两个逗号以内、80 字以内不报');
});

test('get_chapter：本章还没剧本、没读 script-rules → 不给原著正文；读完就给（总导 12-06：写剧本只读 script-rules）', async () => {
  const p = core.Projects.create({ name: 'sc', auto_script: true });
  const ch = core.Chapters.list(p.id)[0];
  core.Chapters.update(ch.id, { novel: NOVEL });
  const ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jsc' });
  const r1 = JSON.parse(await tools.runTool(ctx, 'get_chapter', { chapter: ch.title }));
  assert.equal(r1.novel, ''); assert.equal(r1.novel_chars, NOVEL.length); assert.match(r1.novel_withheld, /script-rules/);
  assert.ok(!/adapt-rules|sd-storyboard-engine|样稿/.test(r1.novel_withheld));
  await tools.runTool(ctx, 'skill', { name: 'script-rules' });
  assert.equal(JSON.parse(await tools.runTool(ctx, 'get_chapter', { chapter: ch.title })).novel, NOVEL);
  // 已有剧本的章：任务里只给剧本（分镜只拿剧本做，不留例外）；只读原著的任务（提示词、配乐、资产分析）照常给
  core.Chapters.update(ch.id, { script: 'x' });
  const ctx2 = tools.createToolRuntime({ projectId: p.id, jobId: 'jsc2' });
  const r2 = JSON.parse(await tools.runTool(ctx2, 'get_chapter', { chapter: ch.title }));
  assert.equal(r2.novel, NOVEL, '分镜并进提示词后撤回「拆镜不给原著」'); assert.equal(r2.script, 'x');
  const ctx3 = tools.createToolRuntime({ projectId: p.id, jobId: 'jsc3' }); ctx3.readNovel = true;
  assert.equal(JSON.parse(await tools.runTool(ctx3, 'get_chapter', { chapter: ch.title })).novel, NOVEL);
});

test('set_chapter_script：只要读过 script-rules；存盘照存，检查结果返回给写手并记 script_checks.jsonl', async () => {
  const p = core.Projects.create({ name: 'sc2', auto_script: true });
  const ch = core.Chapters.list(p.id)[0];
  core.Chapters.update(ch.id, { novel: NOVEL });
  const ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jsc3' });
  await assert.rejects(tools.runTool(ctx, 'set_chapter_script', { chapter: ch.title, script: 'x' }), /script-rules/);
  SG.noteSkillServed(ctx, 'script-rules');
  const r = JSON.parse(await tools.runTool(ctx, 'set_chapter_script', { chapter: ch.title, script: '【第1场｜上午｜办公室】\n旁白：江澈正坐在工位上发愣，脑海里忽然响起一个声音。' }));
  assert.ok(r.chars > 0); assert.ok(r.checks.some((c) => c.code === 'NO_PICTURE_LINE'));
  assert.ok(r.checks.some((c) => c.code === 'HEAD_LACK'));
  assert.match(r.checks_rule, /overwrite=true/);
  assert.ok(core.Chapters.get(ch.id).script.includes('旁白'), '只报不拦：剧本已存');
  const log = fs.readFileSync(path.join(cfgMod.projectDir(p.id), 'script_checks.jsonl'), 'utf8');
  assert.match(log, /NO_PICTURE_LINE/);
});

test('checkScriptW：情绪、表演说明、表现不算说明；其余说明行、镜头语言、两个地点、缺在场/服装、超 3500 字、心声超 6 句都报；合格稿不报', async () => {
  const good = ['【第1场｜白天｜饭馆·后厨】', '在场：林远、周经理', '服装：林远·学徒工服；周经理·西装', '道具：菜筐', '情绪：憋屈→窃喜', '[画面：周经理掀翻菜筐。林远低头。]', '周经理：扣三百！', '林远（OS）：系统，你在不在？', '系统：交易功能已开启。', '【必见：可交易物品 黄金】', '【表演说明：喜是憋着的。】', '【表现：Q版林远蹦起来】', '【衔接→下一集】'].join('\n');
  assert.deepEqual(SG.checkScriptW(good), []);
  const codes = (t) => SG.checkScriptW(t).map((x) => x.code);
  assert.ok(codes(good + '\n本章节拍表：第一拍').includes('EXTRA_LINES'));
  assert.ok(codes(good.replace('周经理掀翻菜筐', '特写，周经理掀翻菜筐')).includes('CAMERA_WORDS'));
  assert.ok(codes(good.replace('饭馆·后厨', '饭馆·后厨⇄家')).includes('TWO_PLACES'));
  assert.ok(codes(good.replace('服装：林远·学徒工服；周经理·西装\n', '')).includes('HEAD_LACK'));
  assert.ok(codes(good.replace('周经理：扣三百！', '林远（OS）：一。\n林远（OS）：二。\n林远（OS）：三。\n林远（OS）：四。\n林远（OS）：五。\n林远（OS）：六。')).includes('OS_TOTAL'));
  assert.ok(codes(good.replace('【衔接→下一集】', '')).includes('NO_TRANSITION'));
});

test('只写剧本（重写模式）：只有要写的那一章不给旧剧本；上一章照常给剧本，好对末场（R-006 第6条）', async () => {
  const p = core.Projects.create({ name: 'sc-rw', auto_script: true });
  const c1 = core.Chapters.list(p.id)[0];
  const c2 = core.Chapters.create(p.id, { title: '第2章', novel: NOVEL });
  core.Chapters.update(c1.id, { novel: NOVEL, script: '上一章末场：江澈在走廊接电话' });
  core.Chapters.update(c2.id, { script: '旧第2章剧本' });
  const ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jsc-rw', chapter: c2.title });
  ctx.scriptRewrite = true;
  const prev = JSON.parse(await tools.runTool(ctx, 'get_chapter', { chapter: c1.title }));
  assert.equal(prev.script, '上一章末场：江澈在走廊接电话');
  assert.equal(prev.novel, NOVEL);
  const self = JSON.parse(await tools.runTool(ctx, 'get_chapter', { chapter: c2.title }));
  assert.equal(self.script, '');
});

test('只写剧本任务：只读 script-rules，不读 adapt-rules / sd-storyboard-engine / 参考文件；带读地点表和上一章', async () => {
  const SW = await import('../lib/agent/script-write.js');
  const names = SW.scriptWriteToolDefinitions(tools.TOOL_DEFINITIONS).map((t) => t.function.name);
  for (const n of ['get_locations', 'get_chapter', 'set_chapter_script', 'list_assets']) assert.ok(names.includes(n), n);
  const t = SW.buildScriptWriteAgentPrompt({ project: { name: 'x' }, chapter: '第2章' });
  assert.match(t, /skill\(name="script-rules"\)[\s\S]*get_locations[\s\S]*上一章/);
  assert.ok(!/adapt-rules|sd-storyboard-engine|skill_reference|每句说出口的引号台词/.test(t));
  assert.ok(!/set_storyboard/.test(t), '剧本任务只写剧本，拆段归提示词任务');
});

test('Rule 20（原 R-009）心声：每场超过 2 句报 OS_PER_SCENE，全章超过 6 句报 OS_TOTAL；心里的引号话不算漏台词', async () => {
  const { checkScriptDraft } = await import('../lib/agent/stage-guards.js');
  const script = ['本章节拍表', '【第1场｜上午｜办公室】', '[画面：他坐着。]', '江澈（OS）：这是真的吗？', '[画面：他抬头。]', '江澈（OS）：先别声张。', '[画面：他抿唇。]', '江澈（OS）：再看一眼。', '【第2场｜上午｜走廊】', '[画面：他走。]', '江澈：喂。'].join('\n');
  const novel = '江澈心想：“这系统到底是真的还是假的？”他拿起电话：“喂，宝宝！”';
  const out = checkScriptDraft(script, novel);
  assert.ok(out.some((x) => x.code === 'OS_PER_SCENE' && /心声 3 句/.test(x.detail)));
  const miss = out.find((x) => x.code === 'NOVEL_LINE_MISSING');
  assert.ok(!miss || !/这系统到底/.test(miss.detail), '心里的引号话不要求照搬');
  const out2 = checkScriptDraft(script.replace('江澈：喂。', ['江澈（OS）：一。', '江澈（OS）：二。', '江澈（OS）：三。', '江澈（OS）：四。'].join('\n')), novel);
  assert.ok(out2.some((x) => x.code === 'OS_TOTAL'));
});

test('S-025 必见落镜、Rule 20 心声占比（>10%）：分镜存盘提示', async () => {
  const { storyboardScriptNotes } = await import('../lib/agent/stage-guards.js');
  const script = '[画面：插入手机短信。]\n[必见：到账 二百三十万]\n[必见：彩页背面写着空头公司]';
  const shots = [{ idx: 1, duration: 10, visual: '插入特写：手机短信「到账 二百三十万」', dialogue: '江澈（OS）：这下发财了，我真的发财了，谁能想到啊，这么多钱。' }, { idx: 2, duration: 5, visual: '江澈放下手机', dialogue: '' }];
  const n = storyboardScriptNotes(script, shots);
  assert.ok(n.some((x) => /彩页背面/.test(x)) && !n.some((x) => /到账/.test(x)));
  assert.ok(n.some((x) => /超过 10%/.test(x)));
});

test('R-005 节拍表缺「原著画面要素」栏报 BEAT_NO_VISUALS', async () => {
  const { checkScriptDraft } = await import('../lib/agent/stage-guards.js');
  const bad = checkScriptDraft('## 本章节拍表\n| 拍 | 原著 | 发生了什么 | 读者感受 |\n|---|---|---|---|\n| 1 | 叮 | 系统响 | 好奇 |\n## 【第1场｜上午｜办公室】\n[画面：a]', '');
  assert.ok(bad.some((x) => x.code === 'BEAT_NO_VISUALS'));
  const good = checkScriptDraft('## 本章节拍表\n| 1 | 叮 | 系统响 | 好奇 | 瞳孔一缩 |\n## 【第1场｜上午｜办公室】\n[画面：a]', '');
  assert.ok(!good.some((x) => x.code === 'BEAT_NO_VISUALS'));
});

test('第二批分镜提示：同场换服装没写换装、同场换场景状态图、道具两次没立资产、长台词一段、心声镜不动', async () => {
  const { storyboardContinuityNotes } = await import('../lib/agent/stage-guards.js');
  const assets = [{ id: 'c1', name: '江澈', category: 'character' }, { id: 'k1', name: '江澈·T恤', category: 'costume', parent_id: 'c1' }, { id: 'k2', name: '江澈·衬衫', category: 'costume', parent_id: 'c1' },
    { id: 's1', name: '客厅', category: 'scene' }, { id: 's2', name: '客厅·黄昏', category: 'scene', parent_id: 's1' }];
  const script = '【第1场｜上午｜客厅】\n- 道具：江澈手里一块金砖、桌上彩页';
  const long = '江澈：' + '这件事我想了很久还是要说清楚'.repeat(4);
  const shots = [
    { idx: 1, scene_name: '【第1场｜上午｜客厅】', costume_ids: ['k1'], scene_ids: ['s1'], visual: '江澈拿起金砖', sub_shots: '0-5秒：拿起', dialogue: long },
    { idx: 2, scene_name: '【第1场｜上午｜客厅】', costume_ids: ['k2'], scene_ids: ['s2'], visual: '金砖放在桌上', sub_shots: '', dialogue: '江澈（OS）：真沉。' },
  ];
  const n = storyboardContinuityNotes(script, shots, assets).join('\n');
  assert.match(n, /服装从「江澈·T恤」换成「江澈·衬衫」/);
  assert.match(n, /换了场景图/);
  assert.match(n, /金砖/);
  assert.match(n, /第1镜入画台词约/);
  assert.match(n, /第2镜是心声镜/);
  const quiet = storyboardContinuityNotes(script, [{ ...shots[0], dialogue: '' }, { ...shots[1], costume_ids: ['k1'], scene_ids: ['s1'], visual: '他换上衬衫，金砖放在桌上，镜头推近', dialogue: '' }], [...assets, { id: 'p', name: '金砖', category: 'prop' }]);
  assert.equal(quiet.length, 0, quiet.join('|'));
});

test('第三批：增补超两处、心声复述画面、静止空镜、有台词的配角没有人物资产', async () => {
  const { checkScriptDraft, storyboardContinuityNotes } = await import('../lib/agent/stage-guards.js');
  const sc = '## 本章节拍表\n## 【第1场｜上午｜办公室】\n[画面：光幕浮现：当前可交易物品黄金。]\n江澈（OS）：当前可交易物品是黄金。\n江澈：走。【增补｜转场】\n江澈：好。【增补｜交代】\n江澈：行。【增补｜交代】';
  const codes = checkScriptDraft(sc, '').map((x) => x.code);
  assert.ok(codes.includes('ADDITION_MANY')); assert.ok(codes.includes('OS_REPEATS_PICTURE'));
  const n = storyboardContinuityNotes('', [{ idx: 1, duration: 8, visual: '空荡的走廊', sub_shots: '', dialogue: '' }, { idx: 2, duration: 4, visual: '小孟走过来', dialogue: '小孟：江哥早。' }], [{ id: 'c', name: '江澈', category: 'character' }]).join('\n');
  assert.match(n, /第1镜 8 秒没有人声/); assert.match(n, /小孟/);
});

test('Rule 20（原 R-009）：单句心声超过 15 字报 OS_LONG；心声字数超过全章台词 10% 报 OS_RATIO；低声自语不算心声', async () => {
  const { checkScriptDraft } = await import('../lib/agent/stage-guards.js');
  const talk = '韩志成：' + '你这个方案到底还要拖到什么时候才能交给我啊'.repeat(10);
  const NL = String.fromCharCode(10);
  const s1 = ['本章节拍表', '【第1场｜上午｜办公室】', '[画面：他坐着。]', talk, '江澈（OS）：这到底是真的还是假的，我得先想办法仔细确认一下是不是真的才行。'].join(NL);
  const c1 = checkScriptDraft(s1, '').map((x) => x.code);
  assert.ok(c1.includes('OS_LONG') && c1.includes('OS_RATIO'), c1.join(','));
  const s2 = ['本章节拍表', '【第1场｜上午｜办公室】', '[画面：他坐着。]', talk, '江澈（低声自语）：这到底是真的还是假的，我得先想办法确认一下才行。'].join(NL);
  const c2 = checkScriptDraft(s2, '').map((x) => x.code);
  assert.ok(!c2.some((c) => /^OS_/.test(c)), c2.join(','));
  assert.ok(c2.includes('MULTI_PERSON_SELF_TALK'), '办公室有两人在场写低声自语须报 MULTI_PERSON_SELF_TALK');
});

test('R-009 第 3 条（12-04 第 1–10 章重测）：自语每场超 1 句、全章超 3 句、单句超 15 字报；原著粗口写成谐音「我cy」不算漏台词', async () => {
  const { checkScriptDraft } = await import('../lib/agent/stage-guards.js');
  const NL = String.fromCharCode(10);
  const sc = (n, k) => ['【第' + n + '场｜上午｜出租屋】', '[画面：他坐着。]'].concat(Array.from({ length: k }, (_, i) => '江澈（低声自语）：第' + n + '场第' + i + '句。'));
  const s1 = ['本章节拍表'].concat(sc(1, 2), sc(2, 1), sc(3, 1)).join(NL);
  const c1 = checkScriptDraft(s1, '').map((x) => x.code);
  assert.ok(c1.includes('SELF_TALK_PER_SCENE') && c1.includes('SELF_TALK_TOTAL'), c1.join(','));
  const s2 = ['本章节拍表', '【第1场｜上午｜出租屋】', '[画面：他坐着。]', '江澈（低声自语，掰着手指）：两百再加绩效五六百没了三千五的工资还得交房租'].join(NL);
  assert.ok(checkScriptDraft(s2, '').some((x) => x.code === 'SELF_TALK_LONG'));
  const s3 = ['本章节拍表', '【第1场｜上午｜办公室】', '[画面：他蹦起来。]', '男同事：我cy，江澈你干嘛，吓我一跳！'].join(NL);
  assert.ok(!checkScriptDraft(s3, '男同事骂道：“卧槽，江澈你干嘛，吓我一跳！”').some((x) => x.code === 'NOVEL_LINE_MISSING'));
});

test('第二轮（12-04 第 1–10 章重测）：正文超原著 2.5 倍报 SCRIPT_LONG、画面行超 60 报 PICTURE_MANY、表演说明超 40 字报 PERF_NOTE_LONG、必见超 4 条或写「照母版」报 MUST_MANY/MUST_VAGUE', async () => {
  const { checkScriptDraft } = await import('../lib/agent/stage-guards.js');
  const NL = String.fromCharCode(10);
  const pics = Array.from({ length: 61 }, (_, i) => '[画面：江澈在屋里走了第' + i + '步，停下来看一眼窗外。]');
  const musts = ['[必见：余额 照母版定]', '[必见：一]', '[必见：二]', '[必见：三]', '[必见：四]'];
  const s = ['本章节拍表', '【第1场｜上午｜出租屋】', '【表演说明：他在心里把这几天发生的事情从头到尾想了一遍，越想越觉得不可思议，又不敢相信是真的。】'].concat(pics, musts).join(NL);
  const c = checkScriptDraft(s, '原著'.repeat(300)).map((x) => x.code);
  for (const k of ['SCRIPT_LONG', 'PICTURE_MANY', 'PERF_NOTE_LONG', 'MUST_MANY', 'MUST_VAGUE']) assert.ok(c.includes(k), k + ' in ' + c.join(','));
});

test('S-026 取景（总导 12-05）：有入画台词的镜画里绑了超过 3 个有名人物报 SPEAK_CROWD；无台词定场、电话那头不算', async () => {
  const { storyboardContinuityNotes, speakCrowdShots } = await import('../lib/agent/stage-guards.js');
  const A = ['甲', '乙', '丙', '丁', '戊'].map((n, i) => ({ id: 'c' + i, name: n, category: 'character' }));
  const byId = new Map(A.map((a) => [a.id, a]));
  const shots = [
    { idx: 1, dialogue: '甲：我愿意和解。', character_ids: ['c0', 'c1', 'c2', 'c3'] },
    { idx: 2, dialogue: '', character_ids: ['c0', 'c1', 'c2', 'c3', 'c4'] },
    { idx: 3, dialogue: '甲：喂？\n丁（电话）：在吗', character_ids: ['c0', 'c1', 'c2', 'c3'] },
    { idx: 4, dialogue: '系统：叮', character_ids: ['c0', 'c1', 'c2', 'c3'] },
  ];
  assert.deepEqual(speakCrowdShots(shots, byId).map((x) => x.idx), [1]);
  assert.ok(storyboardContinuityNotes("", shots, A).some((n) => /超过 3 个/.test(n) && /第1镜/.test(n) && !/过肩/.test(n)));
});

test('R-009 第 6 条（总导 12-05）：原著决定、动机句在剧本正文里找不到落点，一章 ≥3 处报 MOTIVE_MISSING；表演说明不算落点', async () => {
  const { checkScriptDraft, motiveMissing } = await import('../lib/agent/stage-guards.js');
  const NL = String.fromCharCode(10);
  const novel = ['爷爷很希望他能继承衣钵。', '最终他还是选择了金融专业，没有学医。', '既然没有了经济压力，他想去追求别的东西。', '剩下这条路，他想自己走一遍。'].join(NL);
  const bad = ['本章节拍表', '【第1场｜白天｜阳台】', '【表演说明：他想起爷爷希望他继承衣钵、自己选择了金融，这条路想自己走。】', '[画面：江澈坐在阳台喝茶。]'].join(NL);
  assert.ok(checkScriptDraft(bad, novel).some((x) => x.code === 'MOTIVE_MISSING'));
  const good = ['本章节拍表', '【第1场｜白天｜阳台】', '[画面：江澈坐在阳台喝茶。]', '江澈（电话）：妈，爷爷当年希望我继承衣钵，我选择了金融没学医。', '母亲（电话）：既然没有经济压力了，你想追求什么就去。', '江澈：剩下这条路，我想自己走一遍。'].join(NL);
  assert.equal(motiveMissing(good, novel).miss.length, 0);
});

test('总导 12-05 MONOLOGUE_RUN：同一人连说、中间没人或系统回应——画面里没别人时 ≥2 句，或对着不在场的对象 ≥3 句，合计 ≥40 字就报；对电话那头、对在场的人说不算', async () => {
  const { checkScriptDraft } = await import('../lib/agent/stage-guards.js');
  const NL = String.fromCharCode(10);
  const has = (s) => checkScriptDraft(s, '').some((x) => x.code === 'MONOLOGUE_RUN');
  const alone = ['本章节拍表', '【第1场｜傍晚｜客房】', '[画面：江澈站在窗前，光幕安安静静浮着。]', '江澈（冲着光幕）：系统，我五十多度的近视没了？以后看人不自带美颜，也不会六亲不认了。', '[画面：他掰着手指头数。]', '江澈（冲着光幕）：跑得快了，耳朵也灵了，一口气爬五楼，气都不喘。'].join(NL);
  assert.ok(has(alone), '画面里没别人、光幕不回应');
  const replied = alone.replace('[画面：他掰着手指头数。]', '系统：宿主体质已提升。');
  assert.ok(!has(replied), '系统回话打断');
  const photo = ['本章节拍表', '【第1场｜午后｜阳台】', '[画面：江澈看着照片，唐知夏在楼下喊他。]', '唐知夏：学长！', '江澈（对着照片）：爷爷，您希望我学医，我偏选了金融。', '江澈：钱是挣着了，医也没学成，差点两头空。', '江澈：剩下这条路，我想自己走一遍。'].join(NL);
  assert.ok(has(photo), '对着照片连说三句');
  const talk = ['本章节拍表', '【第1场｜白天｜门前】', '[画面：民警站在江澈两侧。]', '民警甲：怎么回事？', '江澈：几位警官，这位是我女朋友，她劈腿了，这小白脸几番挑衅我。', '江澈：他先拿那些话羞辱我，我动了手，他也打了我一拳。', '江澈：那边有监控，你们可以去查一下！'].join(NL);
  assert.ok(!has(talk), '对在场的人说不算');
});

test('旁白按处数跨章算（本章加前 9 章超过 2 处提示）；原著出现、剧本里消失的角色和地点提示', async () => {
  const p = core.Projects.create({ name: 'sc-w2', auto_script: true });
  const c1 = core.Chapters.list(p.id)[0];
  core.Chapters.update(c1.id, { script: '【第1场｜白天｜后厨】\n在场：林远、周经理\n旁白：三年前。\n旁白：他还是学徒。\n周经理：扣三百！' });
  const c2 = core.Chapters.create(p.id, { title: '第2章', novel: '林远去找周经理理论，小吴躲在大堂。' });
  const ctx = tools.createToolRuntime({ projectId: p.id, jobId: 'jw2' });
  SG.noteSkillServed(ctx, 'script-rules');
  const script = ['【第1场｜白天｜后厨】', '在场：林远', '服装：林远·学徒工服', '道具：无', '情绪：憋屈→硬气', '旁白：一个月后。', '[画面：林远推门。]', '[画面：他停在门口。]', '旁白：他决定辞职。', '【衔接→下一集】'].join('\n');
  const r = JSON.parse(await tools.runTool(ctx, 'set_chapter_script', { chapter: c2.title, script }));
  const by = Object.fromEntries((r.checks || []).map((c) => [c.code, c.detail]));
  assert.match(by.NARRATION_TOTAL || '', /本章 2 处、前 9 章 1 处/);
  assert.match(by.NAMES_GONE || '', /这些角色或地点在剧本里消失了：周经理/);
  assert.ok(!r.checks.some((c) => c.code === 'TOO_LONG'));
});

test('剧本任务只写剧本：不能拆镜；旧的 part=both / storyboard 一律按只写剧本', async () => {
  const SW = await import('../lib/agent/script-write.js');
  assert.equal(SW.normScriptPart('both'), 'script'); assert.equal(SW.normScriptPart('storyboard'), 'script');
  assert.throws(() => SW.guardScriptWrite({ projectId: 'x', chapter: '第1章', scriptPart: 'both' }, 'set_storyboard', { shots: [] }), /只改剧本/);
});

test('改写剧本＝返工：带要求且已有剧本就给旧剧本、只许局部改；mode=rewrite 才从头写（12-12 第12章被整章重写）', async () => {
  const SW = await import('../lib/agent/script-write.js');
  assert.equal(SW.scriptReviseOf({ requirement: '余额写死某数', script: '【第1场｜白天｜某地】' }), true);
  assert.equal(SW.scriptReviseOf({ requirement: '余额写死某数', script: '【第1场】', mode: 'rewrite' }), false);
  assert.equal(SW.scriptReviseOf({ requirement: '', script: '【第1场】' }), false);
  assert.equal(SW.scriptReviseOf({ requirement: '加一场', script: '' }), false);
  assert.throws(() => SW.guardScriptWrite({ projectId: 'x', chapter: '第1章', scriptRevise: true }, 'set_chapter_script', { chapter: '第1章', script: 'x' }), /patch_chapter_script/);
  const p = SW.buildScriptWriteAgentPrompt({ project: { name: 'P' }, chapter: '第1章', requirement: '余额写死某数', revise: true });
  assert.match(p, /读本章现有剧本/); assert.match(p, /不调 set_chapter_script/);
  assert.doesNotMatch(p, /写本章剧本，set_chapter_script/);
  const q = SW.buildScriptWriteAgentPrompt({ project: { name: 'P' }, chapter: '第1章', requirement: '' });
  assert.match(q, /写本章剧本，set_chapter_script/);
  // 返工模式的 MCP 子进程：给旧剧本（不走重写模式）
  const mc = await import('../lib/agent/external/mcp-config.js');
  assert.equal(mc.mcpEnv({ projectId: 'x', scriptPart: 'script', scriptRevise: true }).IC_MCP_SCRIPT_REVISE, '1');
  assert.equal(mc.mcpEnv({ projectId: 'x', scriptPart: 'script' }).IC_MCP_SCRIPT_REVISE, undefined);
});
