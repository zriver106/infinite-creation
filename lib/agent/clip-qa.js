// 出片后抽帧验收（总导 11-28 ⑥：加上站位这一项）：每条候选抽首、中、尾三帧，视觉模型按本镜空间段核
//   ① 站位：有名人物是否在应在的位置（画左 / 中 / 右、前后景、坐在哪张桌）、朝向；同一个人有没有出现两次、有没有撞衫的陌生人。
//   ② 地标：墙、门窗、背景墙、柜这些在画面哪边，镜头背后的墙有没有冒出来。
//   ③ 人数：画面里大致几桌、背景人数，空座有没有被人坐了。
// 只报不拦：结论存 <项目>/frames/qa/<候选id>.json，任务进度里报一行；不改选片、不删候选。后台跑，不挡出片流程。
import fs from 'node:fs';
import path from 'node:path';
import { projectDir, resolveProjectPath, imageToDataUrl, logger } from '../core/index.js';
import { extractFrame, probeVideoInfo } from '../core/ffmpeg.js';
import { buildVisionUserMessage, extractJson } from '../core/llm.js';
import { brainChat } from './brain.js';
import { spaceOfShot } from './prompt-write-mcp.js';
import { rigOf, validateRig } from '../core/camera-rig.js';
import { getSceneMaster } from '../core/scene-master.js';
import { blockingForShot, completeFixedActorRig, blockingBrief } from '../core/blocking.js';
import { blockingAtEndpoint } from '../core/actor-end-state.js';
import { withRigBackground } from '../core/rig-background.js';
import { spaceParagraph } from '../core/scene-mv.js';
import { backgroundVisibilityRule } from '../core/keyframe-context.js';

export const QA_KEYS = Object.freeze(['blocking', 'landmarks', 'crowd', 'duplicates']);

export function qaPrompt(spaceZh) {
  return [
    '你是短剧成片验收员。下面三张是同一条成片的首、中、尾帧，按「本镜应有的样子」逐项核，只看画面。',
    '本镜应有的样子（当前权威机位/站位及完整分镜，区分首尾状态与动作过程）：' + spaceZh,
    '三帧仅能核这些采样时点，不能证明整段连续动作、音色、对白或口型同步已通过。首尾端点不是要求中间帧同时呈现的动作清单；CUT按分镜切点判断，不把切前后布局混成同一机位。',
    backgroundVisibilityRule,
    '1. 站位（blocking）：写到的每个人在不在应在的位置（画左 / 中 / 右、前后景、坐在哪张桌），朝向对不对（写了背对的不许正脸）。',
    '2. 地标（landmarks）：写到的墙、门窗、背景墙、柜在画面哪边；写了「画面中不出现」的墙有没有冒出来。',
    '3. 人数（crowd）：看得到几桌、背景大约几人；写了空着的座位有没有被人坐。',
    '4. 重复（duplicates）：同一个人有没有出现两次，有没有穿着某人衣服的陌生人。',
    '只输出 JSON：{"verdict":"pass|fail","items":[{"key":"blocking|landmarks|crowd|duplicates","ok":true|false,"note":"一句话：哪一帧、画面哪里、错成什么"}]}',
  ].join('\n');
}
export function normalizeQa(raw) {
  const items = Array.isArray(raw && raw.items) ? raw.items : [];
  const byKey = new Map(items.filter((x) => x && QA_KEYS.includes(x.key)).map((x) => [x.key, { key: x.key, ok: x.ok === true, note: String(x.note || '') }]));
  const out = QA_KEYS.map((k) => byKey.get(k) || { key: k, ok: false, note: '验收没给这一项' });
  return { verdict: out.every((x) => x.ok) ? 'pass' : 'fail', items: out, failed: out.filter((x) => !x.ok).map((x) => x.key + '：' + x.note) };
}

/** QA evidence is independent of whether prompt writing requires a space block. */
export function clipQaEvidence(projectId, shot, references = []) {
  // This also rejects a stale rig against the authoritative chapter table. Do
  // not catch that conflict and pretend the rig is authoritative instead.
  const sp = spaceOfShot(projectId, shot, references);
  let kind = 'prompt_space', spatial = sp?.zh || '';
  if (!spatial) {
    const blocking = blockingForShot(projectId, shot);
    const rig = completeFixedActorRig(shot, rigOf(shot), blocking);
    const sm = rig?.scene_id ? getSceneMaster(projectId, rig.scene_id) : null;
    if (!rig?.first || !sm) throw new Error('缺当前机位或场景母本，不能建立成片QA空间依据');
    const validation = validateRig(sm.master, withRigBackground(sm.master, rig, blocking), { shot });
    if (!validation.ok) throw new Error('当前QA机位校验未过：' + validation.errors.join('；'));
    kind = 'rig_and_authoritative_source';
    spatial = ['first', 'last'].filter(which => rig[which]).map(which => {
      const people = (rig.people || []).filter(p => p.role && p.role !== 'bg' && (!p.only || p.only === which));
      const paragraph = spaceParagraph(sm.master, rig[which], { people, blocking: blockingAtEndpoint(blocking, which) });
      return (which === 'first' ? '仅开场端点：' : '仅结束端点：') + paragraph.zh + '\n该端点动作说明：' + (rig[which].desc || '未另写，以完整分镜时序为准');
    }).join('\n');
    if (blocking) spatial += '\n权威站位/空座/世界人数（不等于全部入画）：' + blockingBrief(blocking);
    if (sm.master.scene_notes) spatial += '\n场景固定设计：' + (typeof sm.master.scene_notes === 'string' ? sm.master.scene_notes : JSON.stringify(sm.master.scene_notes));
    if (validation.warnings?.length) spatial += '\n几何待核风险（不等于成片已错）：' + JSON.stringify(validation.warnings);
  }
  const source = { camera: shot.camera || '', visual: shot.visual || '', sub_shots: shot.sub_shots || '' };
  return { kind, source, zh: spatial + '\n完整分镜时序（只审实际画面，不添加字幕）：\n' + JSON.stringify(source) };
}

/** Three-frame visual QA. Unavailable evidence is recorded, never silent pass. */
export async function qaClip(ctx, shot, videoRel, candId, references, deps = {}) {
  const dir = path.join(projectDir(ctx.projectId), 'frames', 'qa'); fs.mkdirSync(dir, { recursive: true });
  const frames = [], frameErrors = []; let basis = null, res;
  try {
    if (ctx.cfg?.generation?.clipQa === false) throw new Error('配置已禁用成片QA');
    basis = clipQaEvidence(ctx.projectId, shot, references || []);
    const abs = resolveProjectPath(ctx.projectId, videoRel);
    if (!abs || !fs.existsSync(abs)) throw new Error('候选视频不存在或路径无效');
    const info = await (deps.probe || probeVideoInfo)(abs);
    const dur = Number(info?.duration);
    if (!Number.isFinite(dur) || dur <= 0) throw new Error('无法获取候选视频实际时长');
    for (const [k, t] of [['a', Math.min(.3, dur / 4)], ['b', dur / 2], ['c', dur - Math.min(.3, dur / 4)]]) {
      const f = path.join(dir, candId + '_' + k + '.jpg');
      try { await (deps.extract || extractFrame)(abs, f, { atSec: t }); if (!fs.existsSync(f)) throw new Error('抽帧未产生文件'); frames.push(f); }
      catch (e) { frameErrors.push({ which: k, file: path.basename(f), at_seconds: t, error: e.message }); }
    }
    if (frames.length !== 3) throw new Error('首中尾三帧不完整，不能完成本次视觉QA');
    const urls = frames.map(f => { const im = imageToDataUrl(f); if (!im) throw new Error('抽帧无法作为视觉输入'); return 'data:' + im.mimeType + ';base64,' + im.data; });
    const r = await (deps.chat || brainChat)(ctx.cfg, [{ role: 'system', content: '你是短剧成片验收员，只输出 JSON。' }, buildVisionUserMessage(qaPrompt(basis.zh), urls)], { json: true, temperature: 0.1, maxTokens: 1200 });
    if (r?.isError) throw new Error('视觉QA调用失败：' + String(r.content || '').slice(0, 500));
    const parsed = extractJson(r?.content || '');
    if (!parsed) throw new Error('验收输出读不出JSON');
    if (!Array.isArray(parsed.items) || QA_KEYS.some(key => {
      const matches = parsed.items.filter(item => item && item.key === key);
      return matches.length !== 1 || typeof matches[0].ok !== 'boolean';
    })) throw new Error('验收JSON结构不完整：四个QA项须各出现一次且ok为boolean');
    res = { ...normalizeQa(parsed), status: 'completed' };
  } catch (e) { res = { verdict: 'unavailable', status: 'unavailable', items: [], failed: ['成片QA未完成：' + e.message] }; }
  const out = { ...res, shot_id: shot.id, chapter: shot.chapter, idx: shot.idx, video: videoRel, at: Date.now(), frames: frames.map(f => path.basename(f)), frame_errors: frameErrors, basis, scope: 'sampled visual frames only; no audio/dialogue/lip-sync acceptance' };
  fs.writeFileSync(path.join(dir, candId + '.json'), JSON.stringify(out, null, 1));
  return out;
}

/** 出片后后台跑（不 await）：只报不拦。 */
export function qaClipInBackground(ctx, shot, videoRel, candId, references) {
  qaClip(ctx, shot, videoRel, candId, references).then((r) => {
    if (!r) return;
    const line = '第' + shot.idx + '镜成片验收' + (r.verdict === 'pass' ? '采样画面过' : r.verdict === 'unavailable' ? '未完成：' + r.failed.join('；') : '有问题：' + r.failed.join('；'));
    (r.verdict === 'pass' ? logger.info : logger.warn)(line, { shot: shot.id, cand: candId });
    try { ctx.report && ctx.report({ phase: '成片验收', detail: line.slice(0, 600) }); } catch { /* 任务结束了就不报 */ }
  }).catch((e) => logger.warn('第' + shot.idx + '镜成片验收出错：' + e.message));
}
