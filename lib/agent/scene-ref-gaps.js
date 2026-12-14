// 点出片时列出「没有场景图」的镜（总导 12-11：第21章 29 镜只绑了大堂多视角总图，总图站位验收没过，一张场景图都没送，出片时没人看见）。
// 只提醒、不拦截：结果写进任务记录 checkpoint.sceneRefGaps，页面点出片后弹一条、任务卡片里一直列着。
// 判断直接空跑出片时选参考图的那段（refs.js assembleShotReferences，不上传），所以提醒和实际送的一定一致。
import fs from 'node:fs';
import path from 'node:path';
import { Jobs, Shots, Assets, Projects, loadConfig, logger, projectDir } from '../core/index.js';
import { isUiInsert } from '../core/ui-insert.js';
import { assembleShotReferences, hasSceneImage, resolveProjectPath } from '../core/refs.js';
import { loadAccepted, MV_KIND } from '../core/scene-mv.js';
import { sceneMasterForAsset } from '../core/scene-master.js';

const parse = (v) => { try { return typeof v === 'string' ? JSON.parse(v || '{}') : (v || {}); } catch { return {}; } };

/** 这一镜绑的场景为什么一张都没送：{ place, reason }。 */
export function gapReason(projectId, shot, assets) {
  const scenes = (shot.scene_ids || []).map((id) => assets.find((a) => a.id === id)).filter(Boolean);
  const place = scenes.map((s) => s.name).join('、') || '绑定的场景资产已不在';
  if (!scenes.length) return { place, reason: '绑定的场景资产已不在' };
  const reasons = new Set();
  for (const s of scenes) {
    const p = parse(s.params); const m = sceneMasterForAsset(projectId, s.id);
    if (p.kind === MV_KIND.overview || p.kind === MV_KIND.shot) {
      const sid = p.scene_id || p.key || (m && m.scene_id) || ''; const rec = sid ? loadAccepted(projectId, sid) : {};
      const e = p.kind === MV_KIND.overview ? rec.overview : (rec.shots || {})[shot.id]; const what = p.kind === MV_KIND.overview ? '多视角总图' : '本镜机位场景图';
      if (!e || !e.file) reasons.add(what + '还没过审');
      else if (e.site_ok === false) reasons.add(what + '站位验收没过' + (e.site_note ? '：' + String(e.site_note).slice(0, 160) : ''));
      else if (e.site_ok !== true) reasons.add(what + '还没做站位验收');
      else {
        let size = -1; try { size = fs.statSync(path.join(projectDir(projectId), e.file)).size; } catch { /* 文件不在 */ }
        reasons.add(size < 0 ? what + '文件不在' : size !== e.size ? what + '验收后被换过，要重新验收' : what + '没送出去');
      }
    } else if (m && m.send_scene_image === false) reasons.add('场景母本设了不送场景图');
    else {
      const abs = s.image_path ? resolveProjectPath(projectId, s.image_path) : '';
      reasons.add(!s.image_path ? '场景还没出图' : !abs || !fs.existsSync(abs) ? '场景图文件不在' : '场景图没送出去');
    }
  }
  return { place, reason: [...reasons].join('；') };
}

/** 绑了场景、但出片时一张场景图都不会送的镜，按「地点＋原因」归并。没有返回 null。 */
export async function sceneRefGaps(projectId, shots, { cfg = loadConfig() } = {}) {
  const project = Projects.get(projectId); const assets = Assets.list(projectId); const groups = new Map(); let count = 0;
  for (const shot of shots) {
    if (!shot || shot.status === 'obsolete' || isUiInsert(shot) || !(shot.scene_ids || []).length) continue;
    // 机位落位出的首帧本身就是按场景图做的，不算没有场景图
    if (String(shot.first_frame_path || '').trim() && shot.first_frame_source !== 'prev_shot') continue;
    let refs = [];
    try { const r = await assembleShotReferences({ cfg, project, shot, assets, upload: false, preview: true }); refs = r.references || []; } catch { /* 一张参考图都没有的镜，出片时自己会报错；这里照样算没有场景图 */ }
    if (hasSceneImage(refs)) continue;
    const g = gapReason(projectId, shot, assets); const k = g.place + '\n' + g.reason;
    if (!groups.has(k)) groups.set(k, { ...g, idx: [] });
    groups.get(k).idx.push(shot.idx); count++;
  }
  return count ? { count, total: shots.length, groups: [...groups.values()] } : null;
}

// 放 globalThis：server.js 和 Next 路由各加载一份本模块，模块级状态各记各的会互相看不见（总导 12-13 排查，同类坑踩过两次）
const pending = globalThis.__icSceneRefGapsPending || (globalThis.__icSceneRefGapsPending = new Map());
/** 任务建好后、真正开渲前各调一次（排队期间总图可能验收过了，以开渲前的为准）：算出来写进任务记录并推给页面。不挡任务，出错只记日志。 */
export function noteSceneRefGaps(job, shots, emit) {
  const p = (async () => {
    await new Promise((r) => setImmediate(r));
    const gaps = await sceneRefGaps(job.projectId, shots);
    const cur = Jobs.get(job.id); if (!cur) return;
    const old = (cur.checkpoint || {}).sceneRefGaps || null;
    if (JSON.stringify(old) === JSON.stringify(gaps)) return;
    Jobs.update(job.id, { checkpoint: { ...(cur.checkpoint || {}), sceneRefGaps: gaps } });
    if (gaps) logger.warn('出片提醒：' + gaps.count + ' 镜没有场景图', { jobId: job.id, groups: gaps.groups });
    if (emit) emit({ sceneRefGaps: gaps });
  })().catch((e) => logger.warn('场景图提醒没算出来（不影响出片）：' + ((e && e.message) || e))).finally(() => pending.delete(job.id));
  pending.set(job.id, p);
  return p;
}
/** 路由用：等提醒算完（最多 ms 毫秒）再把任务返回给页面。 */
export async function jobWithSceneNote(job, ms = 4000) {
  const p = job && pending.get(job.id);
  if (p) { let t; await Promise.race([p, new Promise((r) => { t = setTimeout(r, ms); })]); clearTimeout(t); }
  return job ? { ...job, checkpoint: (Jobs.get(job.id) || job).checkpoint } : job;
}
