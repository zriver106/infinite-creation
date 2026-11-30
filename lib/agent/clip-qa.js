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

export const QA_KEYS = Object.freeze(['blocking', 'landmarks', 'crowd', 'duplicates']);

export function qaPrompt(spaceZh) {
  return [
    '你是短剧成片验收员。下面三张是同一条成片的首、中、尾帧，按「本镜应有的样子」逐项核，只看画面。',
    '本镜应有的样子（由机位和站位表算出）：' + spaceZh,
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

/** 验收一条候选（有空间段的镜才做）。返回结论或 null（不适用）。 */
export async function qaClip(ctx, shot, videoRel, candId, references, deps = {}) {
  const sp = spaceOfShot(ctx.projectId, shot, references || []);
  if (!sp || !sp.zh) return null;
  const abs = resolveProjectPath(ctx.projectId, videoRel); if (!abs || !fs.existsSync(abs)) return null;
  const dir = path.join(projectDir(ctx.projectId), 'frames', 'qa'); fs.mkdirSync(dir, { recursive: true });
  const info = await (deps.probe || probeVideoInfo)(abs).catch(() => ({}));
  const dur = Number(info && info.duration) || Number(shot.duration) || 5;
  const frames = [];
  for (const [k, t] of [['a', 0.3], ['b', dur / 2], ['c', Math.max(0, dur - 0.3)]]) {
    const f = path.join(dir, candId + '_' + k + '.jpg');
    try { await (deps.extract || extractFrame)(abs, f, { atSec: t }); if (fs.existsSync(f)) frames.push(f); } catch { /* 抽不出这一帧就少一张 */ }
  }
  if (!frames.length) return null;
  const urls = frames.map((f) => { const im = imageToDataUrl(f); return im ? 'data:' + im.mimeType + ';base64,' + im.data : ''; }).filter(Boolean);
  const r = await (deps.chat || brainChat)(ctx.cfg, [{ role: 'system', content: '你是短剧成片验收员，只输出 JSON。' }, buildVisionUserMessage(qaPrompt(sp.zh), urls)], { json: true, temperature: 0.1, maxTokens: 1200 });
  let parsed = null; try { parsed = extractJson(r.content || ''); } catch { parsed = null; }
  const res = parsed ? normalizeQa(parsed) : { verdict: 'fail', items: [], failed: ['验收输出读不出 JSON'] };
  const out = { ...res, shot_id: shot.id, chapter: shot.chapter, idx: shot.idx, video: videoRel, at: Date.now(), frames: frames.map((f) => path.basename(f)) };
  fs.writeFileSync(path.join(dir, candId + '.json'), JSON.stringify(out, null, 1));
  return out;
}

/** 出片后后台跑（不 await）：只报不拦。 */
export function qaClipInBackground(ctx, shot, videoRel, candId, references) {
  if ((ctx.cfg && ctx.cfg.generation || {}).clipQa === false) return;
  qaClip(ctx, shot, videoRel, candId, references).then((r) => {
    if (!r) return;
    const line = '第' + shot.idx + '镜成片验收' + (r.verdict === 'pass' ? '过' : '有问题：' + r.failed.join('；'));
    (r.verdict === 'pass' ? logger.info : logger.warn)(line, { shot: shot.id, cand: candId });
    try { ctx.report && ctx.report({ phase: '成片验收', detail: line.slice(0, 600) }); } catch { /* 任务结束了就不报 */ }
  }).catch((e) => logger.warn('第' + shot.idx + '镜成片验收出错：' + e.message));
}
