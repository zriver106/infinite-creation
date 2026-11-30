// 首尾帧控制（总导 11-28；临时规则 docs/临时规则/首尾帧控制审图_临时规则.md）：一镜的机位落位、灰模、首尾帧出图与审图。
//   GET                                               → { camera_rig, keyframe_review, validation, running }
//   POST { action: 'set', rig }                        手工写机位（校验过才存）
//   POST { action: 'plan' }                            LLM 落机位（读镜头说明 + 场景母本），校验不过重写一次
//   POST { action: 'run', engine?: 'qwen'|'h3'|'h3-scene', seeds?: [7,11], apply?: true } 显式选引擎；默认 qwen，不自动回退
//   POST { action:'local_edit', which, source, prompt, localEdit, seed, identity_role?, pose_guide_role? } 单候选待审，拒绝采用；pose仅当前端点CPU粗模
//     source_which:'first', which:'last' 仅从当前采用首帧按显式source_sha256派生完全同机尾帧；其余路径不变
//   POST { action:'review_local', run_id } 现有局部候选整帧场景+全部身份复核，不生成、不采用
import { NextResponse } from 'next/server';
import { Shots, withWriteContext } from '@/lib/core/index.js';
import { loadConfig } from '@/lib/core/config.js';
import { getSceneMaster } from '@/lib/core/scene-master.js';
import { rigOf, validateRig } from '@/lib/core/camera-rig.js';
import { blockingForShot, completeFixedActorRig, rigBlockingErrorsBeforeCompletion, withBlockingValidation } from '@/lib/core/blocking.js';
import { planRig, runKeyframeRig, leadInOf } from '@/lib/agent/keyframe-rig.js';
import { previewUiProjection, reviewUiProjection, applyUiProjection } from '@/lib/agent/ui-projection.js';
import { prepareKeyframeLocalEdit, runKeyframeLocalEdit, localEditReviewOf, prepareKeyframeLocalReview, reviewKeyframeLocalEdit, recordLocalTaskError } from '@/lib/agent/keyframe-local-edit.js';

export const dynamic = 'force-dynamic';

const running = globalThis.__icKeyframeRigRunning || (globalThis.__icKeyframeRigRunning = new Map());

function view(id, shot) {
  const rig = rigOf(shot);
  let validation = null;
  if (rig && rig.scene_id) {
    const sm = getSceneMaster(id, rig.scene_id);
    let li = { on: false, prevRig: null };
    try { li = leadInOf(id, shot, loadConfig()); } catch { /* validateRig reports an invalid CUT declaration below. */ }
    const bk = blockingForShot(id, shot);
    const completed = completeFixedActorRig(shot, rig, bk);
    validation = sm ? withBlockingValidation(validateRig(sm.master, completed, { prevRig: li.on ? li.prevRig : null, shot }), bk, completed) : { ok: false, errors: ['场景母本不存在：' + rig.scene_id], warnings: [] };
    const existingErrors = rigBlockingErrorsBeforeCompletion(bk, rig, shot);
    if (existingErrors.length) validation = { ...validation, ok: false, errors: [...new Set([...validation.errors, ...existingErrors])] };
  }
  return { shot_id: shot.id, idx: shot.idx, camera_rig: rig, keyframe_review: localEditReviewOf(id, shot), validation, running: running.get(shot.id) || null };
}

export async function GET(req, { params }) {
  const { id, sid } = await params;
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== id) return NextResponse.json({ error: '分镜不存在' }, { status: 404 });
  return NextResponse.json(view(id, shot));
}

export async function POST(req, { params }) {
  const { id, sid } = await params;
  const body = await req.json().catch(() => ({}));
  const shot = Shots.get(sid);
  if (!shot || shot.project_id !== id) return NextResponse.json({ error: '分镜不存在' }, { status: 404 });
  if (shot.status === 'generating' || shot.status === 'queued') return NextResponse.json({ error: '第' + shot.idx + '镜正在出片，等出完再动首尾帧' }, { status: 409 });
  if (running.get(sid)) return NextResponse.json({ error: '这一镜的首尾帧流程正在跑', running: running.get(sid) }, { status: 409 });
  const action = String(body.action || '');
  const cfg = loadConfig();
  const ctx = { projectId: id, cfg, report: () => {} };
  return withWriteContext('POST /api/projects/:id/shots/:sid/rig', async () => {
    try {
      if (action === 'local_edit' || action === 'review_local') {
        const prepared = action === 'local_edit' ? prepareKeyframeLocalEdit(ctx, sid, body) : prepareKeyframeLocalReview(ctx, sid, body);
        running.set(sid, { action, run_id: prepared.id, at: prepared.at });
        let task;
        try { task = action === 'local_edit' ? runKeyframeLocalEdit(ctx, prepared) : reviewKeyframeLocalEdit(ctx, prepared); }
        catch (e) { running.delete(sid); throw e; }
        task
          .catch((e) => { recordLocalTaskError(id, sid, e); })
          .finally(() => running.delete(sid));
        return NextResponse.json({ started: true, action, run_id: prepared.id, status: 'running', applied: false });
      }
      if (['ui_preview', 'ui_review', 'ui_apply'].includes(action)) {
        running.set(sid, { action, at: Date.now() });
        try {
          const result = action === 'ui_preview' ? await previewUiProjection(ctx, sid, body) : action === 'ui_review' ? await reviewUiProjection(ctx, sid, body) : applyUiProjection(ctx, sid, body);
          return NextResponse.json(result);
        } finally { running.delete(sid); }
      }
      if (action === 'set') {
        let rig = body.rig;
        if (!rig || !rig.scene_id) return NextResponse.json({ error: '缺 rig 或 rig.scene_id' }, { status: 400 });
        const sm = getSceneMaster(id, rig.scene_id);
        if (!sm) return NextResponse.json({ error: '场景母本不存在：' + rig.scene_id }, { status: 400 });
        const bk = blockingForShot(id, shot);
        const existingErrors = rigBlockingErrorsBeforeCompletion(bk, rig, shot);
        if (existingErrors.length) return NextResponse.json({ error: '机位校验没过', validation: { ok: false, errors: existingErrors, warnings: [] } }, { status: 400 });
        rig = completeFixedActorRig(shot, rig, bk);
        const li = leadInOf(id, shot, cfg);
        const v = withBlockingValidation(validateRig(sm.master, rig, { prevRig: li.on ? li.prevRig : null, shot }), bk, rig);
        if (!v.ok) return NextResponse.json({ error: '机位校验没过', validation: v }, { status: 400 });
        Shots.setRigFields(sid, { camera_rig: { ...rig, set_at: Date.now(), validation: v } });
        return NextResponse.json(view(id, Shots.get(sid)));
      }
      if (action === 'plan') {
        running.set(sid, { action: 'plan', at: Date.now() });
        try { await planRig(ctx, sid); } finally { running.delete(sid); }
        return NextResponse.json(view(id, Shots.get(sid)));
      }
      if (action === 'run') {
        const engine = body.engine === undefined ? 'qwen' : body.engine;
        if (!['qwen', 'h3', 'h3-scene'].includes(engine)) return NextResponse.json({ error: 'engine 只能是 qwen / h3 / h3-scene' }, { status: 400 });
        const seeds = Array.isArray(body.seeds) && body.seeds.length ? body.seeds.map(Number).filter(Number.isFinite).slice(0, 4) : [7, 11];
        const log = [];
        running.set(sid, { action: 'run', engine, at: Date.now(), log });
        ctx.report = (r) => { log.push((r && r.detail) || String(r)); if (log.length > 50) log.shift(); };
        runKeyframeRig(ctx, sid, { seeds, apply: body.apply !== false, engine })
          .catch((e) => { Shots.setRigFields(sid, { keyframe_review: { verdict: 'error', error: e.message, at: Date.now() } }); })
          .finally(() => running.delete(sid));
        return NextResponse.json({ started: true, seeds, engine });
      }
      return NextResponse.json({ error: 'action 只能是 set / plan / run / local_edit / review_local / ui_preview / ui_review / ui_apply' }, { status: 400 });
    } catch (e) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
  });
}
