// 总导 12-04 第1章镜5/11/13 一致性问题的修复（upload=false，不上传、不渲染）：
// ① 本镜机位场景图验收过、没有总图也送；② 主人没绑进本镜的服装（光幕 UI 母版）单独送；③ 绑了场景却一张场景图都没送要报；
// ④ 比喻被写成发光的提示词句子能挑出来；⑤ 分镜工位号对站位表；⑥ 复制、同步带总图、归档按源镜号的机位场景图。
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';

installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-consist1204-'));
writeTempIcConfig(tmp);

const M = { scene_id: 'X-室', name: '测试办公室', room: { x0: 0, y0: 0, x1: 12, y1: 10, h: 3 }, openings: [], zones: [], items: [] };

describe('一致性 12-04', { concurrency: 1 }, () => {
  let core; let SM; let SMs; let PW; let SG; let BP; let PC; let AS;
  before(async () => {
    core = await import('../lib/core/index.js');
    SM = await import('../lib/core/scene-mv.js');
    SMs = await import('../lib/core/scene-master.js');
    PW = await import('../lib/agent/prompt-write-mcp.js');
    SG = await import('../lib/agent/stage-guards.js');
    BP = await import('../lib/agent/blocking-precheck.js');
    PC = await import('../lib/core/project-copy.js');
    AS = await import('../lib/core/asset-sync.js');
  });
  const img = (pid, rel, body = 'PNG') => { const abs = path.join(core.projectDir(pid), rel); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, body); return rel; };
  function mk(name) {
    const p = core.Projects.create({ name, auto_script: false });
    fs.mkdirSync(SMs.sceneMasterDir(p.id), { recursive: true });
    fs.writeFileSync(path.join(SMs.sceneMasterDir(p.id), 'X-室.json'), JSON.stringify({ ...M, asset_ids: [] }));
    const jc = core.Assets.create(p.id, { category: 'character', name: '江澈' });
    core.Assets.update(jc.id, { image_path: img(p.id, 'assets/c/jc.png'), status: 'done' });
    const sys = core.Assets.create(p.id, { category: 'character', name: '系统' });
    const ui = core.Assets.create(p.id, { category: 'costume', name: '系统·光幕A版', parent_id: sys.id });
    core.Assets.update(ui.id, { image_path: img(p.id, 'assets/c/ui.png'), status: 'done' });
    const ov = core.Assets.create(p.id, { category: 'scene', name: '测试办公室·多视角总图' });
    core.Assets.update(ov.id, { params: { kind: SM.MV_KIND.overview, scene_id: 'X-室' }, image_path: img(p.id, 'assets/s/ov.png'), status: 'done' });
    return { p, jc, sys, ui, ov };
  }
  const run = (p, shot) => core.assembleShotReferences({ cfg: core.loadConfig(), project: core.Projects.get(p.id), shot, assets: core.Assets.list(p.id), upload: false });

  test('总图没验收、本镜机位场景图验收过：机位场景图照送，总图不送；什么场景图都没有要报', async () => {
    const { p, jc, ov } = mk('mv-noov');
    const shot = { id: 'shot-aaaa-1', idx: 1, chapter: '第1章', character_ids: [jc.id], scene_ids: [ov.id], visual: '江澈坐在工位' };
    const r0 = await run(p, shot);
    assert.ok(!r0.references.some((r) => r.sceneMv));
    assert.ok(r0.facingNotes.some((n) => /没有一张场景图能送/.test(n)));
    const pc0 = BP.precheckShot(p.id, shot, 'x', r0.references, { listAssets: () => [] });
    assert.ok(pc0.open.some((o) => /实发参考里没有一张场景图/.test(o)));
    assert.ok(pc0.open.some((o) => /没落机位/.test(o)));
    img(p.id, SM.mvRel('X-室', '总图.png'), 'o'.repeat(30)); img(p.id, SM.mvRel('X-室', '定稿', 'S_shot.png'), 's'.repeat(40));
    SM.saveAccepted(p.id, 'X-室', { overview: { file: SM.mvRel('X-室', '总图.png'), size: 30, site_ok: false }, shots: { 'shot-aaaa-1': { file: SM.mvRel('X-室', '定稿', 'S_shot.png'), size: 40, site_ok: true } }, failed: {} });
    const r1 = await run(p, shot);
    assert.deepEqual(r1.references.filter((r) => r.sceneMv).map((r) => r.sceneMv), ['shot']);
    assert.ok(!r1.facingNotes.some((n) => /没有一张场景图能送/.test(n)));
  });

  test('光幕服装的主人没绑进本镜：人物镜不送（后期合成），插入镜按 UI 母版单独送', async () => {
    const { p, jc, ui } = mk('orphan-ui');
    const r0 = await run(p, { id: 's2', idx: 2, character_ids: [jc.id], costume_ids: [ui.id], visual: '光幕特写' });
    assert.ok(!r0.references.some((x) => x.orphanCostume));
    const r = await run(p, { id: 's2', idx: 2, mode: 'ui_insert', character_ids: [jc.id], costume_ids: [ui.id], visual: '插入：光幕' });
    const u = r.references.find((x) => x.orphanCostume);
    assert.ok(u && /UI 母版/.test(u.label) && u.filename.includes(ui.id.slice(0, 8)));
  });

  test('比喻被写成发光：眼睛＋发光挑出来；别的东西发光、本镜标了特效的不算', () => {
    assert.equal(PW.figurativeGlowSentences('3-5s: his eyes, fixed on the panel, slowly light up, a gleam growing in them.').length, 1);
    assert.equal(PW.figurativeGlowSentences('A bright cyan gleam grows in his eyes.').length, 1);
    assert.deepEqual(PW.figurativeGlowSentences('His eyes widen; the panel glows behind him.'), []);
    assert.deepEqual(PW.figurativeGlowSentences('his eyes slowly light up.', '【表现】特效：双眼金光'), []);
  });

  test('分镜工位号对站位表：写错的人和工位报出来，对的不报', () => {
    const doc = { scenes: [{ no: 1, scene_id: 'X-室', shots: [1, 9], people: [{ role: '男同事', shots: [1, 9], note: 'WS-R3-E2，江澈东边' }, { role: '女同事', shots: [1, 9], note: 'WS-R3-W2' }] }] };
    const n = SG.storyboardSeatNotes(doc, [{ idx: 5, visual: '男同事在江澈左侧（WS-R3-W2，隔小过道），斜他一眼' }, { idx: 6, visual: '女同事（WS-R3-W2）抬头' }]);
    assert.equal(n.length, 1); assert.match(n[0], /镜5.*男同事 写成 R3-W2，站位表是 R3-E2/);
    assert.deepEqual(SG.storyboardSeatNotes(null, [{ idx: 1, visual: 'R3-W2' }]), []);
  });

  test('复制项目带过审总图、不带本镜机位场景图；按源镜号的机位场景图资产在副本归档；同步同理', async () => {
    const { p } = mk('copy-src');
    img(p.id, SM.mvRel('X-室', '总图.png'), 'o'.repeat(30)); img(p.id, SM.mvRel('X-室', '定稿', 'S_x.png'), 's'.repeat(40));
    SM.saveAccepted(p.id, 'X-室', { overview: { file: SM.mvRel('X-室', '总图.png'), size: 30, site_ok: true }, shots: { 'src-shot': { file: SM.mvRel('X-室', '定稿', 'S_x.png'), size: 40, site_ok: true } }, failed: {} });
    const sh = core.Assets.create(p.id, { category: 'scene', name: '测试办公室·第1章第1镜机位场景图' });
    core.Assets.update(sh.id, { params: { kind: SM.MV_KIND.shot, scene_id: 'X-室', shot_id: 'src-shot' } });
    const c = PC.copyProjectForTest(p.id, { name: 'copy-dst' });
    assert.equal(c.mv_overviews, 1); assert.equal(c.archived_shot_scene, 1);
    assert.ok(SM.mvOverviewFor(c.project_id, 'X-室', { site: true }));
    assert.deepEqual(SM.loadAccepted(c.project_id, 'X-室').shots, {});
    const arch = core.Projects.get(c.project_id).context.archived_asset_ids || core.Projects.get(c.project_id).context[(await import('../lib/core/asset-archive.js')).ARCHIVED_ASSETS_KEY];
    assert.equal(arch.length, 1);
    // 同步：源里新加一张机位场景图，不同步过去
    const sh2 = core.Assets.create(p.id, { category: 'scene', name: '测试办公室·第1章第2镜机位场景图' });
    core.Assets.update(sh2.id, { params: { kind: SM.MV_KIND.shot, scene_id: 'X-室', shot_id: 'src-shot-2' } });
    const dry = AS.syncAssetsFrom(c.project_id, { source: p.id, dryRun: true });
    assert.ok(!dry.plan.some((x) => x.source_id === sh2.id));
    assert.equal(dry.mv_overviews, 0);   // 目标已经有总图
  });
});
