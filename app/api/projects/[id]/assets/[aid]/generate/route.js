// SwotAtmk/infinite-creation · 开源地址 https://github.com/SwotAtmk/infinite-creation
import { NextResponse } from 'next/server';
import { Assets, Queue, withWriteContext, logSubmitRequest } from '@/lib/core/index.js';
import { startAssetImageJob } from '@/lib/agent/index.js';
import { broadcast } from '@/lib/ws.js';
import { loadConfig } from '@/lib/core/config.js';
import { MV_KIND } from '@/lib/core/scene-mv.js';
import { startSceneMvJob, SCENE_MV_JOB } from '@/lib/agent/scene-mv.js';
import { Jobs } from '@/lib/core/index.js';
import { RATIO_LIST, IMAGE_RESOLUTIONS } from '@/lib/shared/index.js';

export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id, aid } = await params;
  const body = await req.json().catch(() => ({}));
  const a = Assets.get(aid);
  if (!a || a.project_id !== id) return NextResponse.json({ error: '资产不存在' }, { status: 404 });
  // 场景多视角两种资产（手册 13 号第八节）：「重新生成」走多视角流程，不走普通生图（普通生图会把 params 覆盖掉、也不按白模出）。
  //   多视角总图 → 重跑这个地点的四角总览 + 总图；机位场景图 → 只重跑这一镜（材质对照和调色以已有的 O1 定稿为准）。
  const kind = a.params && a.params.kind;
  if (kind === MV_KIND.overview || kind === MV_KIND.shot) {
    const sceneId = a.params.scene_id;
    const busy = (Jobs.list(id) || []).find((j) => j.type === SCENE_MV_JOB && j.status === 'running' && j.checkpoint && j.checkpoint.scene_id === sceneId);
    if (busy) return NextResponse.json({ error: '这个地点的多视角正在跑', code: 'ALREADY_RENDERING', jobId: busy.id }, { status: 409 });
    const opts = kind === MV_KIND.overview ? { shotIds: [], plan: false, overview: true } : { shotIds: [a.params.shot_id], skipOverview: true };
    const { job_id, done } = withWriteContext('POST /api/projects/:id/assets/:aid/generate (scene-mv)', () => startSceneMvJob(id, sceneId, loadConfig(), opts));
    done.catch(() => {});
    logSubmitRequest(req, { route: 'POST /api/projects/:id/assets/:aid/generate', projectId: id, jobId: job_id });
    return NextResponse.json({ ok: true, jobId: job_id, sceneMv: true });
  }
  // 同一素材已有排队/执行中的渲染（可能来自流水线）：直接拒绝，避免重复渲染与重复扣费
  const active = Queue.activeByDedupe('asset:' + aid);
  if (active) {
    return NextResponse.json(
      { error: '该素材已有渲染任务在排队或执行中', code: 'ALREADY_RENDERING', jobId: active.jobId, queueId: active.id },
      { status: 409 },
    );
  }
  const mode = body?.mode === 'i2i' ? 'i2i' : 't2i';
  const prompt = body?.prompt != null ? String(body.prompt) : (a.prompt || '');
  const reference_image_path = body?.reference_image_path ? String(body.reference_image_path) : '';
  const ratio = body?.ratio ? String(body.ratio) : '';
  const resolution = body?.resolution ? String(body.resolution) : '';
  if (ratio && !RATIO_LIST.includes(ratio)) {
    return NextResponse.json({ error: 'ratio 只能是 ' + RATIO_LIST.join('/') + '（当前：' + ratio + '）' }, { status: 400 });
  }
  if (resolution && !IMAGE_RESOLUTIONS.includes(resolution)) {
    return NextResponse.json({ error: 'resolution 只能是 ' + IMAGE_RESOLUTIONS.join('/') + '（当前：' + resolution + '）' }, { status: 400 });
  }
  // 记录本次生成参数（供「重试」复用）并置为生成中
  withWriteContext('POST /api/projects/:id/assets/:aid/generate', () => {
    Assets.update(aid, { params: { mode, prompt, reference_image_path, ratio, resolution }, status: 'generating' });
  });
  // 去重检查通过后入全局队列，逐个执行
  const job = startAssetImageJob({ projectId: id, assetId: aid, mode, prompt, referenceImagePath: reference_image_path, ratio, resolution, onProgress: (p) => broadcast(p) });
  logSubmitRequest(req, { route: 'POST /api/projects/:id/assets/:aid/generate', projectId: id, jobId: job && job.id });
  return NextResponse.json(job);
}
