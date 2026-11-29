// 场景多视角（手册 13 号第六、八节；总导 11-28）：一个地点出「场景多视角总图」+ 各镜「镜头机位场景图」。
//   GET  ?scene_id=…   → { accepted（过审记录）, last_run（最近一次运行记录）, running }
//   POST { scene_id, shot_ids?, chapters?, plan?: true, skipOverview?: false } → 后台跑，回 { job_id }
import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { Jobs, withWriteContext } from '@/lib/core/index.js';
import { loadConfig } from '@/lib/core/config.js';
import { getSceneMaster } from '@/lib/core/scene-master.js';
import { mvDir, loadAccepted, setSiteCheck } from '@/lib/core/scene-mv.js';
import { startSceneMvJob, SCENE_MV_JOB } from '@/lib/agent/scene-mv.js';
import { validateMaterialLocalRepair } from '@/lib/core/scene-mv-repair.js';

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
  const sceneId = String(body.scene_id || '');
  if (!getSceneMaster(id, sceneId)) return NextResponse.json({ error: '场景母本不存在：' + sceneId }, { status: 400 });
  const j = runningJob(id, sceneId);
  // 站位验收（站位会话交结论）：{ action:'site_check', scene_id, items:[{ id:'overview'|<shot_id>, ok, note }] }。
  // 单镜材质局部返修：该 item 加 repair:{mode:'material-local',geometry_checked:true,source:{file,size,sha256},cam:{pos,eye,yaw,pitch,lens_mm,roll}}。
  // 过的标验收过（之后才送出片）；退回的带着意见、换一批种子自动重出（重出后又回到待验收）。
  if (body.action === 'site_check') {
    if (!Array.isArray(body.items) || !body.items.length) return NextResponse.json({ error: 'items 要列每张的结论' }, { status: 400 });
    // Local repair is explicit and single-shot only; ordinary rejection keeps its old behavior.
    const local = body.items.filter((it) => it.repair != null);
    if (local.length) {
      if (body.items.length !== 1 || local[0].ok !== false || local[0].id === 'overview') return NextResponse.json({ error: 'material-local 仅支持一次退回一个单镜，ok 必须为 false' }, { status: 400 });
      if (j) return NextResponse.json({ error: '这个地点的多视角正在跑，不能开始局部返修', job_id: j.id }, { status: 409 });
      try { validateMaterialLocalRepair(id, sceneId, local[0].id, local[0].repair, local[0].note); }
      catch (e) { return NextResponse.json({ error: e.message }, { status: 400 }); }
    }
    return withWriteContext('POST /api/projects/:id/scene-mv site_check', async () => {
      const r = setSiteCheck(id, sceneId, body.items);
      let rerun = null;
      if (r.rejected.length) {
        if (j) return NextResponse.json({ ...r, rerun: null, note: '这个地点的多视角正在跑，退回的等它跑完再重提' });
        const shotIds = r.rejected.filter((x) => x.id !== 'overview').map((x) => x.id);
        const notes = Object.fromEntries(r.rejected.map((x) => [x.id, x.note]));
        const ov = r.rejected.some((x) => x.id === 'overview');
        const repairs = local.length ? { [local[0].id]: local[0].repair } : undefined;
        const { job_id, done } = startSceneMvJob(id, sceneId, loadConfig(), { shotIds, skipOverview: !ov, plan: false, notes, seedBase: 31, ...(repairs ? { repairs } : {}) });
        done.catch(() => {}); rerun = job_id;
      }
      return NextResponse.json({ ...r, rerun });
    });
  }
  if (j) return NextResponse.json({ error: '这个地点的多视角正在跑', job_id: j.id }, { status: 409 });
  const opts = {
    shotIds: Array.isArray(body.shot_ids) && body.shot_ids.length ? body.shot_ids.map(String) : null,
    chapters: Array.isArray(body.chapters) && body.chapters.length ? body.chapters.map(String) : null,
    plan: body.plan !== false, skipOverview: body.skipOverview === true,
  };
  return withWriteContext('POST /api/projects/:id/scene-mv', async () => {
    const { job_id, done } = startSceneMvJob(id, sceneId, loadConfig(), opts);
    done.catch(() => {});
    return NextResponse.json({ started: true, job_id });
  });
}
