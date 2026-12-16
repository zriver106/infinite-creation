// 衔接状态（Andy 12-05：衔接首帧 / 衔接尾帧 / 无需衔接，读剧情判断；同一场戏相邻镜、跨集默认衔接）
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
const ROOT = process.cwd();
registerHooks({ resolve(spec, ctx, next) {
  if (spec.startsWith('@/')) return next(pathToFileURL(path.join(ROOT, spec.slice(2))).href, ctx);
  if (spec === 'next/server') return next('next/server.js', ctx);
  return next(spec, ctx);
} });

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-link-'));
writeTempIcConfig(tmp);
let core; let tools; let C; let L;
before(async () => { core = await import('../lib/core/index.js'); tools = await import('../lib/agent/tools.js'); C = await import('../lib/core/cut-type.js'); L = await import('../lib/core/lead-in.js'); });

test('规范化：三种叫法都认；理由必填；乱写报错', () => {
  assert.equal(C.normalizeLink({ state: '衔接首帧', reason: '同一动作' }).state, 'head');
  assert.equal(C.normalizeLink({ state: '衔接尾帧', reason: 'x' }).state, 'tail');
  assert.throws(() => C.normalizeLink({ state: '无需衔接' }), /理由/);
  assert.throws(() => C.normalizeLink({ state: '叠化', reason: 'x' }), /只能是/);
});

test('自动判：同一场相邻→衔接首帧；换场、本镜插入→无需衔接；插入镜后一镜衔接首帧且接的是插入镜前一镜；跨集默认衔接', () => {
  const p = core.Projects.create({ name: '自动衔接', auto_script: false });
  core.Chapters.create(p.id, { title: '第2章', script: 'x' });
  const mk = (ch, idx, scene, extra = {}) => core.Shots.create(p.id, { chapter: ch, idx, visual: extra.visual || 'v', scene_name: scene, mode: extra.mode || '' });
  mk('第1章', 9, '【第3场｜上午｜办公室】');
  const a1 = mk('第2章', 1, '【第1场｜上午｜办公室】'); const a2 = mk('第2章', 2, '【第1场｜上午｜办公室】');
  const ins = mk('第2章', 3, '【第1场｜上午｜办公室】', { mode: 'ui_insert', visual: '插入：手机短信' }); const a4 = mk('第2章', 4, '【第1场｜上午｜办公室】');
  const b5 = mk('第2章', 5, '【第2场｜傍晚｜街口】');
  const r = tools.autoFillLinks(p.id, '第2章');
  const st = (s) => C.linkOf(core.Shots.get(s.id)).state;
  assert.equal(st(a1), 'head', '跨集默认衔接'); assert.equal(st(a2), 'head'); assert.equal(st(ins), 'none'); assert.equal(st(a4), 'head'); assert.equal(st(b5), 'none');
  const list = core.Shots.listInNarrativeOrder(p.id);
  assert.equal(L.leadInPrevOf(core.Shots.get(a4.id), list).id, a2.id, '插入镜后一镜接插入镜前一镜');
  assert.equal(r.filled.length, 5);
});

test('set_link_states：衔接尾帧＝下一镜衔接首帧；标首帧却换了场、服装绑定不一样 → 报矛盾', async () => {
  const p = core.Projects.create({ name: '衔接写', auto_script: false });
  core.Chapters.create(p.id, { title: '第3章', script: 'x' });
  const jc = core.Assets.create(p.id, { category: 'character', name: '江澈' }).id;
  const c1 = core.Assets.create(p.id, { category: 'costume', name: '江澈·上班装', parent_id: jc }).id; const c2 = core.Assets.create(p.id, { category: 'costume', name: '江澈·睡衣', parent_id: jc }).id;
  const mk = (idx, scene, cos) => { const s = core.Shots.create(p.id, { chapter: '第3章', idx, visual: 'v', scene_name: scene }); core.Shots.update(s.id, { character_ids: [jc], costume_ids: [cos] }); return s; };
  mk(1, '【第1场｜上午｜办公室】', c1); mk(2, '【第1场｜上午｜办公室】', c1); mk(3, '【第2场｜夜｜出租屋】', c2); mk(4, '【第2场｜夜｜出租屋】', c1);
  const ctx = tools.createToolRuntime({ projectId: p.id, chapter: '第3章' });
  const r = JSON.parse(await tools.runTool(ctx, 'set_link_states', { chapter: '第3章', items: [
    { idx: 1, state: '衔接尾帧', reason: '下一镜接着站起来' }, { idx: 3, state: '衔接首帧', reason: '接着' }, { idx: 4, state: '衔接首帧', reason: '同一场接着' } ] }));
  assert.equal(C.linkOf(core.Shots.list(p.id).find((s) => s.idx === 2)).state, 'head', '1 标衔接尾帧 → 2 衔接首帧');
  assert.ok(r.contradictions.some((x) => /第3镜.*不在同一场/.test(x)));
  assert.ok(r.contradictions.some((x) => /第4镜.*服装绑定却不一样/.test(x)));
});

test('衔接时间：被接段最后 1 秒有人声 → 报；接链段 0.92 秒内开口 → 报；不衔接不报', () => {
  const t = '0-0.5s: Jiang Che says <d>喂</d>\n1-3s: no dialogue; nobody says a word.\n9-12s: the only voice in this shot; a system voice';
  assert.equal(C.linkTimingProblems(t, { duration: 12, isTail: true }).length, 1);
  assert.equal(C.linkTimingProblems(t, { duration: 12, isHead: true }).length, 1);
  assert.deepEqual(C.linkTimingProblems(t, { duration: 12 }), []);
  assert.deepEqual(C.linkTimingProblems('5-8s: the only spoken line <d>好</d>', { duration: 12, isTail: true, isHead: true }), []);
  // 12-16：接缝两边各留 1.5 秒（1 秒开口、结尾前 1.2 秒还在说都要报）
  assert.equal(C.linkTimingProblems('1-4s: Jiang Che says <d>好</d>', { duration: 6, isHead: true }).length, 1);
  assert.equal(C.linkTimingProblems('1-4.8s: Jiang Che says <d>好</d>', { duration: 6, isTail: true }).length, 1);
  assert.deepEqual(C.linkTimingProblems('1.5-4.5s: Jiang Che says <d>好</d>', { duration: 6, isTail: true, isHead: true }), []);
});

test('HTTP：POST /chapters/:cid/link-states auto 补标、GET 列出每镜状态', async () => {
  const p = core.Projects.create({ name: '衔接接口', auto_script: false });
  const ch = core.Chapters.create(p.id, { title: '第4章', script: 'x' });
  core.Shots.create(p.id, { chapter: '第4章', idx: 1, visual: 'v', scene_name: '【第1场｜上午｜办公室】' });
  core.Shots.create(p.id, { chapter: '第4章', idx: 2, visual: 'v', scene_name: '【第1场｜上午｜办公室】' });
  const R = await import('../app/api/projects/[id]/chapters/[cid]/link-states/route.js');
  const prm = { params: Promise.resolve({ id: p.id, cid: ch.id }) };
  const post = await (await R.POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ auto: true }) }), prm)).json();
  assert.equal(post.auto_filled, 2);
  const get = await (await R.GET(new Request('http://x/'), prm)).json();
  assert.equal(get.shots.find((s) => s.idx === 2).head_label, '衔接首帧');
});

test('衔接状态压过旧开关：场头残留 prev_clip22 但标了无需衔接 → 不承接；标了衔接首帧、旧开关 none → 承接；没标才看旧开关', async () => {
  const { leadInDecision } = await import('../lib/core/lead-in.js');
  const prev = { id: 'p', chapter: '第1章', idx: 8, scene_ids: ['a'] };
  const none = JSON.stringify({ state: 'none', reason: '换到第2场', auto: true });
  const head = JSON.stringify({ state: 'head', reason: '同场相邻' });
  assert.equal(leadInDecision({ chapter: '第1章', idx: 9, first_frame_source: 'prev_clip22', cut_in: none, scene_ids: ['a'] }, prev).on, false);
  assert.equal(leadInDecision({ chapter: '第1章', idx: 9, first_frame_source: 'none', cut_in: head, scene_ids: ['a'] }, prev).on, true);
  assert.equal(leadInDecision({ chapter: '第1章', idx: 9, first_frame_source: 'prev_clip22', scene_ids: ['a'] }, prev).on, true);
  assert.equal(leadInDecision({ chapter: '第1章', idx: 9, first_frame_source: 'assets/x.png', cut_in: head, scene_ids: ['a'] }, prev).on, false, '用首帧图的镜不叠承接');
});

test('跨集首镜：只看上一章最后一个【衔接→下一章】的方式；条件句、说不清看本镜分镜「接第N章末帧」', async () => {
  const { crossChapterLink } = await import('../lib/core/cut-type.js');
  const S = (way) => '【衔接→第2场】切前：x｜方式：明确跳时，硬切｜切后：y\n…\n【衔接→下一章】切前：a｜方式：' + way + '｜切后：b｜声音：c';
  assert.equal(crossChapterLink(S('承接（钉本章末 22 帧）'), {}).ok, true, '章内第2场的跳时不影响');
  assert.equal(crossChapterLink(S('第2章接着这通电话就承接，跳了时间就硬切'), {}).ok, false, '条件句又看不出同场：不衔接（总导 12-06：写了承接才衔接）');
  assert.equal(crossChapterLink(S('跳时硬切'), { visual: '画面' }).ok, false);
  assert.equal(crossChapterLink(S('跳时硬切'), { visual: '接第1章末帧，江澈仍举着手机' }).ok, true, '分镜明写接上一章末帧以分镜为准');
  assert.equal(crossChapterLink('', {}).ok, false, '没写：不衔接');
  assert.equal(crossChapterLink('【衔接→下一集】承接', {}).ok, true, '定稿格式：】后直接写方式');
});

test('跨集条件句：看本镜和上一章末镜是不是同一个场景；写了「承接上一章」照接', async () => {
  const { crossChapterLink } = await import('../lib/core/cut-type.js');
  const S = '【衔接→下一章】切前：a｜方式：接着吃饭就承接，散席后就硬切｜切后：b';
  assert.equal(crossChapterLink(S, { scene_ids: ['hall'] }, { scene_ids: ['room'] }).ok, false);
  assert.equal(crossChapterLink(S, { scene_ids: ['room'] }, { scene_ids: ['room'] }).ok, true);
  assert.equal(crossChapterLink(S, { scene_ids: ['hall'], visual: '承接上一章：他放下筷子' }, { scene_ids: ['room'] }).ok, true);
});

test('同一分镜里以「直接切」开头的镜不接上一镜尾帧；接着演的、人工标的照接', async () => {
  const { linkOf, autoLink, autoCutIn } = await import('../lib/core/cut-type.js');
  const { chainDecision } = await import('../lib/agent/continuity.js');
  const { leadInDecision } = await import('../lib/core/lead-in.js');
  const auto = JSON.stringify({ state: 'head', reason: '同一分镜内连续（系统装段）' });
  const prev = { id: 'a', chapter: '第1章', idx: 1, segment_no: 3, visual: '甲坐着。', scene_name: '【第1场】' };
  const cut = { id: 'b', chapter: '第1章', idx: 2, segment_no: 3, visual: '直接切。乙抬头。', cut_in: auto, scene_name: '【第1场】' };
  const go = { ...cut, visual: '同一镜头继续。甲抬头。' };
  assert.equal(linkOf(cut).state, 'none'); assert.equal(linkOf(go).state, 'head');
  for (const v of ['快切。乙笑。', '视线切。桌上的手机。', '动作匹配切。手落下。', '切回人，甲抬头。', '声音先行，直接切。椅子一刮。', '老人挥手落下直接切。甲应声。', '【表现】特效 直接切。江澈低头。']) assert.equal(linkOf({ ...cut, visual: v }).state, 'none', v);
  assert.equal(linkOf({ ...cut, visual: '【表现】特效 光从掌心亮起。' }).state, 'head');
  assert.equal(linkOf({ ...cut, visual: '同一镜头继续，乙说完直接切。' }).state, 'head');
  assert.equal(leadInDecision(cut, prev).on, false, '不钉尾帧时也不能改成钉 22 帧');
  assert.equal(chainDecision(cut, prev).on, false); assert.equal(chainDecision(go, prev).on, true);
  assert.equal(autoLink({ ...cut, cut_in: '' }, prev).state, 'none'); assert.equal(autoLink({ ...go, cut_in: '' }, prev).state, 'head');
  const manual = { ...cut, cut_in: JSON.stringify({ state: 'head', reason: '手动承接上一镜尾帧' }) };
  assert.equal(linkOf(manual).state, 'head'); assert.equal(autoCutIn(manual), false); assert.equal(autoCutIn(cut), true);
});

test('同一镜头继续：写稿给上一镜提示词的客人和最后机位', async () => {
  const { promptEnd } = await import('../lib/agent/brief-context.js');
  const p = 'detailed_description:\nSpace: a hall.\nBackground guests: a man in a plaid shirt and a woman in a lilac dress.\n[Shot 1] 0-3s: wide shot.\n[Shot 2] 3-6s: cut. Medium close-up of A.\noverall_soundscape: quiet.';
  const e = promptEnd(p);
  assert.match(e, /plaid shirt/); assert.match(e, /Medium close-up of A/); assert.doesNotMatch(e, /wide shot|quiet/);
  assert.equal(promptEnd(''), '');
});
