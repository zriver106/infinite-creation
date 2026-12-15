// 场景多视角（手册 13 号第六、八节；总导 11-28）：一个地点出「场景多视角总图」+ 各镜「镜头机位场景图」。
//   GET  ?scene_id=…   → { accepted（过审记录）, last_run（最近一次运行记录）, running }
//   POST { scene_id, shot_ids?, chapters?, plan?: true, skipOverview?: false } → 后台跑，回 { job_id }
import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { Jobs, Assets, withWriteContext } from '@/lib/core/index.js';
import { loadConfig } from '@/lib/core/config.js';
import { getSceneMaster } from '@/lib/core/scene-master.js';
import { mvDir, loadAccepted, setSiteCheck } from '@/lib/core/scene-mv.js';
import { startSceneMvJob, SCENE_MV_JOB } from '@/lib/agent/scene-mv.js';

// 美术引擎（站位 12-04）：engine:'qwen_cn' 用深度＋线稿 ControlNet 锁白模几何、参考镜＋总图定材质；不传用设置里的 sceneMv.artEngine（默认 h3_edit）
const ENGINE = (body) => (['qwen_cn', 'h3_edit'].includes(body && body.engine) ? body.engine : '');
export const dynamic = 'force-dynamic';

function runningJob(id, sceneId) {
  return Jobs.list ? (Jobs.list(id) || []).find((j) => j.type === SCENE_MV_JOB && j.status === 'running' && j.checkpoint && j.checkpoint.scene_id === sceneId) || null : null;
}

export async function GET(req, { params }) {
  const { id } = await params;
  const sceneId = new URL(req.url).searchParams.get('scene_id') || '';
  if (!getSceneMaster(id, sceneId)) return NextResponse.json({ error: '场景母本不存在：' + sceneId }, { status: 404 });
  const dir = mvDir(id, sceneId);
  let last = null;
  try { const f = fs.readdirSync(dir).filter((x) => x.startsWith('运行记录_')).sort().pop(); if (f) last = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch {}
  const j = runningJob(id, sceneId);
  return NextResponse.json({ scene_id: sceneId, accepted: loadAccepted(id, sceneId), last_run: last, running: j ? { job_id: j.id, phase: j.phase, detail: j.detail } : null });
}

export async function POST(req, { params }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  // 孤儿图迁移（总导 12-15）：{ action:'migrate_orphans', scene_id?, chapters?, dry? } → 没有机位场景图的活镜按机位朝向借同地点作废旧镜的验收图或锚点
  if (body.action === 'migrate_orphans') {
    const { migrateSceneOrphans, migrateOrphansAll } = await import('@/lib/core/mv-migrate.js');
    const { Shots } = await import('@/lib/core/index.js');
    const opts = { chapters: Array.isArray(body.chapters) && body.chapters.length ? body.chapters.map(String) : null, dry: body.dry === true, getAsset: (x) => Assets.get(x) };
    const all = Shots.list(id, { includeObsolete: true });
    const res = body.scene_id ? [migrateSceneOrphans(id, String(body.scene_id), all, opts)] : migrateOrphansAll(id, all, opts);
    return NextResponse.json({ dry: opts.dry, migrated: res.reduce((n, r) => n + r.migrated.length, 0), skipped: res.reduce((n, r) => n + r.skipped.length, 0), scenes: res });
  }
  const sceneId = String(body.scene_id || '');
  if (!getSceneMaster(id, sceneId)) return NextResponse.json({ error: '场景母本不存在：' + sceneId }, { status: 400 });
  const j = runningJob(id, sceneId);
  // 站位验收（站位会话交结论）：{ action:'site_check', scene_id, items:[{ id:'overview'|<shot_id>, ok, note, reuse_from? }] }。
  // 过的标验收过（之后才送出片）；退回的带着意见、换一批种子自动重出（重出后又回到待验收）。
  if (body.action === 'site_check') {
    if (!Array.isArray(body.items) || !body.items.length) return NextResponse.json({ error: 'items 要列每张的结论' }, { status: 400 });
    return withWriteContext('POST /api/projects/:id/scene-mv site_check', async () => {
      const r = setSiteCheck(id, sceneId, body.items, { Assets });
      let rerun = null;
      if (r.rejected.some((x) => x.kind !== 'reuse_bad')) {
        if (j) return NextResponse.json({ ...r, rerun: null, note: '这个地点的多视角正在跑，退回的等它跑完再重提' });
        const shotIds = r.rejected.filter((x) => x.id !== 'overview' && x.kind !== 'view' && x.kind !== 'anchor' && x.kind !== 'reuse_bad' && x.id !== 'furniture_ref').map((x) => x.id);
        // 投影法锚点退回：按原机位、带意见重出（重出后又回到待验收）
        const anchors = r.rejected.filter((x) => x.kind === 'anchor' && x.cam && Array.isArray(x.cam.pos)).map((x) => ({ id: x.id, ...x.cam }));
        // 锚定视角退回：资产已恢复原图，按原机位带着意见重出，重出后又回到待验收
        const views = r.rejected.filter((x) => x.kind === 'view' && x.cam && Array.isArray(x.cam.pos)).map((x) => ({ asset_id: x.asset_id, ...x.cam }));
        const notes = Object.fromEntries(r.rejected.map((x) => [x.id, x.note]));
        // 「沿用某镜」：{ id, ok:false, reuse_from:<已验收的镜 id> } → 重出时直接复用那张（按焦段推进裁切），不重画（站位 12-04）
        const reuse = Object.fromEntries(body.items.filter((x) => x && x.reuse_from && x.id !== 'overview').map((x) => [String(x.id), String(x.reuse_from)]));
        const ov = r.rejected.some((x) => x.id === 'overview');
        const { job_id, done } = startSceneMvJob(id, sceneId, loadConfig(), { shotIds, skipOverview: !ov, plan: false, notes, engine: ENGINE(body), reuse, ...(views.length ? { views } : {}), ...(anchors.length ? { anchors } : {}) });
        done.catch(() => {}); rerun = job_id;
      }
      return NextResponse.json({ ...r, rerun });
    });
  }
  if (j) return NextResponse.json({ error: '这个地点的多视角正在跑', job_id: j.id }, { status: 409 });
  const opts = {
    // 只出锚定视角（views）、没给 shot_ids 时不跑任何镜（站位 12-04）
    shotIds: Array.isArray(body.shot_ids) && body.shot_ids.length ? body.shot_ids.map(String) : ((Array.isArray(body.views) && body.views.length) || (Array.isArray(body.anchors) && body.anchors.length) ? [] : null),
    chapters: Array.isArray(body.chapters) && body.chapters.length ? body.chapters.map(String) : null,
    plan: body.plan !== false, skipOverview: body.skipOverview === true,
    engine: ENGINE(body),
    ...(Array.isArray(body.views) && body.views.length ? { views: body.views } : {}),
    // 投影法锚点（12-05）：[{ pos, yaw, eye?, pitch?, lens_mm? }]；method：proj（默认）| legacy
    ...(Array.isArray(body.anchors) && body.anchors.length ? { anchors: body.anchors } : {}),
    ...(body.method ? { method: String(body.method) } : {}),
    ...(body.anchor === false ? { anchor: false } : typeof body.anchor === 'string' && body.anchor ? { anchor: body.anchor } : {}),
  };
  return withWriteContext('POST /api/projects/:id/scene-mv', async () => {
    const { job_id, done } = startSceneMvJob(id, sceneId, loadConfig(), opts);
    done.catch(() => {});
    return NextResponse.json({ started: true, job_id });
  });
}
