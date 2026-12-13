// 12-12 总导：指向退役镜的屏幕母版槽自动关单，不派图。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.IC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-orphan-'));
const core = await import('../lib/core/index.js');
const { closeOrphanUiMasters } = await import('../lib/agent/asset-image.js');

test('指向退役镜、没图、没人绑 → 关；指向现役镜 / 有图 / 现役镜绑着 / 没写指向 / 刚建 → 不动', () => {
  const p = core.Projects.create({ name: '母版关单', auto_script: false });
  const A = (name, description, extra = {}) => { const a = core.Assets.create(p.id, { category: 'prop', name, description }); if (Object.keys(extra).length) core.Assets.update(a.id, extra); return core.Assets.get(a.id); };
  core.Shots.create(p.id, { chapter: '第22章', idx: 17, visual: 'x' });
  const old = core.Shots.create(p.id, { chapter: '第22章', idx: 10017, visual: 'x' });
  core.Shots.update(old.id, { status: 'obsolete' });
  const dead = A('同学戊的手机·屏幕·第10017镜内容·正视UI母版', 'UI 母版（第22章 镜10017）：手机特写');
  const gone = A('手机·屏幕·第10099镜内容·正视UI母版', 'UI 母版（第22章 镜10099）：手机特写');
  const live = A('同学戊的手机·屏幕·第17镜内容·正视UI母版', 'UI 母版（第22章 镜17）：手机特写');
  const drawn = A('手机·屏幕·有图·正视UI母版', 'UI 母版（第22章 镜10017）', { image_path: 'x.png' });
  const noPtr = A('手机·屏幕·没写镜·正视UI母版', '手机特写');
  const bound = A('手机·屏幕·现役在用·正视UI母版', 'UI 母版（第22章 镜10017）');
  core.Shots.create(p.id, { chapter: '第22章', idx: 18, visual: 'x', prop_ids: [bound.id] });
  const rows = [dead, gone, live, drawn, noPtr, bound].map((a) => ({ asset_id: a.id, name: a.name }));
  const w = { items: { [dead.id]: { status: 'idle', history: [] } } };
  const later = Date.now() + 31 * 60000;
  const out = closeOrphanUiMasters(p.id, w, rows, { now: later });
  assert.deepEqual(out.sort(), [dead.id, gone.id].sort());
  assert.equal(core.Assets.get(dead.id).status, 'archived');
  assert.equal(w.items[dead.id].status, 'dropped');
  assert.notEqual(core.Assets.get(live.id).status, 'archived');
  const fresh = A('手机·屏幕·刚建·正视UI母版', 'UI 母版（第22章 镜10017）');
  assert.deepEqual(closeOrphanUiMasters(p.id, { items: {} }, [{ asset_id: fresh.id, name: fresh.name }]), []);
});
