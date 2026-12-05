// 手工锚点导入（site_check import_anchor）＋空壳描述按机位朝向写（12-05 站位）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-impanchor-'));
process.env.IC_DATA_DIR = path.join(tmp, 'data');
const SM = await import('../lib/core/scene-mv.js');
const SP = await import('../lib/agent/scene-proj.js');

const png = path.join(tmp, 'a.png');
fs.writeFileSync(png, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(2000)]));
const txt = path.join(tmp, 'a.png.txt'); fs.writeFileSync(txt, 'x'.repeat(2000));

test('import_anchor 拷图记成验收过的锚点，机位齐全', () => {
  const r = SM.setSiteCheck('p1', 'L10-店', [{ id: 'import_anchor', file: png, cam: { pos: [15.5, 1.5], eye: 1.6, yaw: 0, pitch: -3, lens_mm: 20 }, as: 'A_9' }]);
  assert.deepEqual(r.passed, ['A_9']);
  const a = SM.loadAccepted('p1', 'L10-店').anchors.A_9;
  assert.equal(a.site_ok, true); assert.deepEqual(a.cam.pos, [15.5, 1.5]); assert.equal(a.cam.lens_mm, 20);
  assert.ok(fs.existsSync(path.join(SM.mvDir('p1', 'L10-店'), path.basename(a.file))));
});

test('import_anchor 拒收：相对路径、非图片、机位缺 yaw', () => {
  const r = SM.setSiteCheck('p1', 'L10-店', [
    { id: 'import_anchor', file: 'a.png', cam: { pos: [1, 1], yaw: 0, lens_mm: 20 } },
    { id: 'import_anchor', file: txt, cam: { pos: [1, 1], yaw: 0, lens_mm: 20 } },
    { id: 'import_anchor', file: png, cam: { pos: [1, 1], lens_mm: 20 } },
  ]);
  assert.equal(r.passed.length, 0); assert.equal(r.rejected.length, 3);
});

test('空壳描述按机位：正对／左右／背后分开写，背后的门窗点名不画', () => {
  const M = { openings: [
    { name: '南墙落地玻璃', side: 'south', kind: 'window' }, { name: '暗红铁皮防盗门', side: 'north', kind: 'door' },
    { name: '楼梯口', side: 'west', kind: 'opening' }] };
  const v = SP.openingsByView(M, { yaw: 0 });
  assert.match(v.text, /正对镜头（北墙）：暗红铁皮防盗门/);
  assert.match(v.text, /画面左侧（西墙）：楼梯口（无门洞口/);
  assert.match(v.back, /南墙在镜头背后.*南墙落地玻璃一律不要画/);
  assert.deepEqual(SP.wallsInView({ yaw: 345 }), { front: 'north', right: 'east', back: 'south', left: 'west' });
  assert.equal(SP.openingsByView(M, null).back, '');
});

test('site_check ok:true＋reuse_from：借用同场已验收图记成本镜场景图；借的那张没验收就拒', () => {
  const rec = SM.loadAccepted('p2', 'L02-店'); rec.shots = { s1: { file: 'scene_master/L02-店/mv/定稿/s1.png', size: 9, cam: { pos: [1, 1] }, site_ok: true }, s3: { file: 'x.png', site_ok: false } }; SM.saveAccepted('p2', 'L02-店', rec);
  const r = SM.setSiteCheck('p2', 'L02-店', [{ id: 's2', ok: true, reuse_from: 's1', note: '同机位' }, { id: 's4', ok: true, reuse_from: 's3' }]);
  assert.deepEqual(r.passed, ['s2']); assert.equal(r.rejected[0].id, 's4');
  const s2 = SM.loadAccepted('p2', 'L02-店').shots.s2;
  assert.equal(s2.file, 'scene_master/L02-店/mv/定稿/s1.png'); assert.equal(s2.reused_from, 's1'); assert.equal(s2.site_ok, true);
});

test('reuse_from 也能借本场已验收的锚点', () => {
  const rec = SM.loadAccepted('p3', 'L10-店'); rec.anchors = { A_2: { id: 'A_2', file: 'scene_master/L10-店/mv/锚点_A_2.png', size: 5, cam: { pos: [1, 1], yaw: 90 }, site_ok: true } }; SM.saveAccepted('p3', 'L10-店', rec);
  const r = SM.setSiteCheck('p3', 'L10-店', [{ id: 's7', ok: true, reuse_from: 'A_2' }]);
  assert.deepEqual(r.passed, ['s7']);
  assert.equal(SM.loadAccepted('p3', 'L10-店').shots.s7.file, 'scene_master/L10-店/mv/锚点_A_2.png');
});

test('anchorRefsFor：按本镜朝向挑最近的锚点，标签写朝向和正对的墙', async () => {
  const R = await import('../lib/core/refs.js');
  const { projectDir } = await import('../lib/core/config.js');
  const fsx = await import('node:fs'); const pth = await import('node:path');
  const pid = 'p4'; const sid = 'L02-店';
  const rec = SM.loadAccepted(pid, sid);
  rec.anchors = {};
  for (const [id, yaw] of [['A_1', 0], ['A_2', 180], ['A_3', 90]]) {
    const rel = 'scene_master/' + sid + '/mv/锚点_' + id + '.png'; const abs = pth.join(projectDir(pid), rel);
    fsx.mkdirSync(pth.dirname(abs), { recursive: true }); fsx.writeFileSync(abs, 'x');
    rec.anchors[id] = { id, file: rel, cam: { pos: [1, 1], yaw }, site_ok: true };
  }
  SM.saveAccepted(pid, sid, rec);
  const out = R.anchorRefsFor(pid, sid, { id: 'sh', camera_rig: JSON.stringify({ first: { yaw: 170 } }) }, { max: 2 });
  assert.deepEqual(out.map((a) => a.id), ['A_2', 'A_3']);
  assert.match(out[0].label, /朝南拍：正对南墙.*左边是东墙、右边是西墙/);
});
