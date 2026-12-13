// UI 母版折行和字幕同一套断行规则；合成后看图逐字＋折行＋版式承载物自动审（12-12 30-21「药｜名」、14-4 句号落行首、「两｜盆」）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const PY = process.platform === 'win32' ? 'python' : 'python3';
function havePy() { try { execFileSync(PY, ['-c', 'pass'], { stdio: 'ignore' }); return true; } catch { return false; } }
const py = (code, ...args) => JSON.parse(execFileSync(PY, ['-X', 'utf8', '-c', 'import sys, json\nsys.path.insert(0, ' + JSON.stringify(path.resolve('tools')) + ')\nsys.path.insert(0, ' + JSON.stringify(path.resolve('tools/ui_master')) + ')\n' + code, ...args], { encoding: 'utf8' }));

test('断行：标点后断，不拆词，标点不落行首；检查能抓出拆词和行首标点', { skip: !havePy() && '没有 python' }, () => {
  const out = py('from textbreak_zh import break_lines, check_breaks\nfit=lambda n:(lambda s:len(s)<=n)\nprint(json.dumps([break_lines(sys.argv[1],fit(12)), break_lines(sys.argv[2],fit(12)), check_breaks(["回去先找这一页，把这个药","名核准。"]), check_breaks(["周一全清","。家具电器都留下，院里两","盆树也要。"])], ensure_ascii=False))',
    '回去先找这一页，把这个药名核准。', '八百万，今天签，周一全清。家具电器都留下，院里两盆树也要。');
  assert.deepEqual(out[0], ['回去先找这一页，', '把这个药名核准。']);
  for (const row of out[1]) assert.ok(!/^[，。、！？]/.test(row), row);
  assert.ok(!out[1].some((r) => r.endsWith('两')), JSON.stringify(out[1]));
  assert.equal(out[2].length, 1);
  assert.ok(out[3].some((p) => p.includes('开头是标点')) && out[3].some((p) => p.includes('拆开了词')), JSON.stringify(out[3]));
});

test('折行一项：合成记下的行过断行规则；没有记录算不过', { skip: !havePy() && '没有 python' }, () => {
  const good = [{ line: '回去先找这一页，把这个药名核准。', rows: ['回去先找这一页，', '把这个药名核准。'] }];
  const bad = [{ line: '回去先找这一页，把这个药名核准。', rows: ['回去先找这一页，把这个药', '名核准。'] }];
  const out = py('from auto_review import review\nprint(json.dumps([review("x.png",rows=json.loads(sys.argv[1]))["ok"], review("x.png",rows=json.loads(sys.argv[2]))["ok"], review("nope.png")["ok"]]))', JSON.stringify(good), JSON.stringify(bad));
  assert.deepEqual(out, [true, false, false]);
});

test('看图提示词带上要上屏的字、本镜画面和没关的审片意见（版式、承载物要对）', async () => {
  const { visionPrompt } = await import('../lib/agent/ui-master-autoreview.js');
  const t = visionPrompt({ lines: ['40多分钟后'], kind: 'title', visual: '载体是平放在洗手台上的手机，锁屏一亮', notes: ['不是洗手台上亮起的手机，是黑底字卡'] });
  for (const k of ['「40多分钟后」', '字卡', '洗手台', '黑底字卡', 'carrier_ok']) assert.ok(t.includes(k), k);
});

test('IC 侧：过了按批准写回，没过记原因留待审；同一张图只审一次', async () => {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-uiauto-'));
  process.env.IC_DATA_DIR = TMP;
  const core = await import('../lib/core/index.js');
  const { autoReviewUiMaster } = await import('../lib/agent/ui-master-autoreview.js');
  const { Projects, Assets, withWriteContext } = core;
  const p = withWriteContext('test', () => Projects.create({ name: 'uiauto' }));
  const mk = (name) => withWriteContext('test', () => { const a = Assets.create(p.id, { category: 'prop', name }); return Assets.update(a.id, { image_path: 'assets/props/' + name + '.png', status: 'review', source: 'composed', params: { ui_master: { auto: true, v: 4, kind: 'phone', text: '「回去」' } } }); });
  const good = mk('a'); const bad = mk('b');
  const approved = [];
  const pass = { breaks: () => ({ ok: true, problems: [] }), vision: async () => ({ ok: true, problems: [] }) };
  const r1 = await autoReviewUiMaster(p.id, good.id, {}, { ...pass, approve: async (pid, aid) => { approved.push(aid); } });
  assert.equal(r1.approved, true); assert.deepEqual(approved, [good.id]);
  const r2 = await autoReviewUiMaster(p.id, bad.id, {}, { breaks: () => ({ ok: true, problems: [] }), vision: async () => ({ ok: false, problems: ['版式或承载物和本镜画面、审片意见对不上'] }), approve: async () => { throw new Error('不该批'); } });
  assert.equal(r2.approved, false);
  assert.match(Assets.get(bad.id).error, /自动审没过/);
  let calls = 0;
  const r3 = await autoReviewUiMaster(p.id, bad.id, {}, { breaks: () => { calls++; return { ok: true, problems: [] }; }, vision: async () => { calls++; return { ok: true, problems: [] }; } });
  assert.equal(r3.skipped, true); assert.equal(calls, 0);
  // 出片时现合成、不在出图工作台的母版：判过报 NO_ITEM 时直接写定稿，不让出片任务失败（12-12 15-17）
  const fresh = mk('c');
  const r4 = await autoReviewUiMaster(p.id, fresh.id, {}, { ...pass, approve: async () => { throw Object.assign(new Error('这一行还没进 IC 出图，没有可判的图'), { code: 'NO_ITEM' }); } });
  assert.equal(r4.approved, true); assert.equal(Assets.get(fresh.id).status, 'done');
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 库文件还开着，留给系统清 */ }
});

test('折行检查：字高低于画面高 4% 报字太小（12-12 4-13 调解记录挤成小字）', () => {
  const rows = [{ line: '调解记录：检查治疗费', rows: ['调解记录：检查治疗费'], size: 36, canvas_h: 1080 }];
  const [ok, probs] = py('from auto_review import review\nr=review("x.png",rows=json.loads(sys.argv[1]))\nprint(json.dumps([r["ok"], r["problems"]], ensure_ascii=False))', JSON.stringify(rows));
  assert.equal(ok, false);
  assert.match(probs.join(), /字太小/);
});
