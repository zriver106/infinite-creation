// 剧本已变、分镜过期（12-12 第22章：剧本 12-12 改成 v2 并局部修订，分镜仍是 12-10 按旧剧本拆的，
// 只局部改了两镜——导出就是两套剧本拼在一起）。
// 比内容不比时间：本章在用分镜拆镜那一刻（在用镜里最早的 created_at）的剧本，和现在的剧本不一样，就算过期
// （改了又改回去的不算）。章节列表标红；按章导出先标红提醒（不拦，返回 storyboard_stale）。
// 核对过、确认局部改已跟上的，导出时带 ack_script_change 记下当前剧本，之后不再标。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getDb } from './db.js';
import { projectDir } from './config.js';

const ackFile = (projectId) => path.join(projectDir(projectId), 'storyboard_ack.json');
const readAck = (projectId) => { try { return JSON.parse(fs.readFileSync(ackFile(projectId), 'utf8')) || {}; } catch { return {}; } };
const scriptOf = (j) => { try { const o = JSON.parse(j || 'null'); return o && typeof o.script === 'string' ? o.script : null; } catch { return null; } };
const hash = (s) => crypto.createHash('sha1').update(String(s || '').trim()).digest('hex').slice(0, 12);

/** 本章在时间 t 时的剧本（变更记录里 t 之前最后一版）；查不到返回 null。 */
export function scriptAt(chapterId, t, db = getDb()) {
  const r = db.prepare("SELECT after FROM change_logs WHERE entity='chapter' AND entity_id=? AND ts<=? AND after LIKE '%\"script\"%' ORDER BY ts DESC LIMIT 1").get(chapterId, t);
  return r ? scriptOf(r.after) : null;
}

/** 本章在用分镜按哪一版剧本拆的：在用镜（作废、删除的除外）里最早的建立时间；没有分镜返回 0。 */
export function storyboardAt(shots) {
  const live = (shots || []).filter((s) => s && !['obsolete', 'deleted'].includes(s.status));
  return live.length ? Math.min(...live.map((s) => Number(s.created_at) || Infinity)) : 0;
}

/** { stale, storyboard_at, acked }：拆镜时的剧本和现在不同，且现在这版没人确认过。查不到拆镜时剧本的不标。 */
export function storyboardStale(projectId, chapter, shots, deps = {}) {
  const storyboard_at = storyboardAt(shots);
  if (!storyboard_at || !Number.isFinite(storyboard_at)) return { stale: false, storyboard_at: 0, acked: false };
  const then = (deps.scriptAt || scriptAt)(chapter.id, storyboard_at);
  const now = String(chapter.script || '');
  if (then == null || then.trim() === now.trim()) return { stale: false, storyboard_at, acked: false };
  const acked = readAck(projectId)[chapter.id] === hash(now);
  return { stale: !acked, storyboard_at, acked };
}

/** 记下「现在这版剧本已核对，分镜已跟上（局部改过的）」。 */
export function ackScriptChange(projectId, chapter) {
  const cur = readAck(projectId);
  cur[chapter.id] = hash(chapter.script);
  fs.mkdirSync(path.dirname(ackFile(projectId)), { recursive: true });
  fs.writeFileSync(ackFile(projectId), JSON.stringify(cur, null, 2));
  return cur[chapter.id];
}

/**
 * 开关（项目 context.stale_gate）：'warn' 只提醒；'block' 拦导出；'auto'（默认）看交付标签：
 * 预出片标签低于 720p（如 480p）只提醒，720p 及以上或正式交付（标签空）拦导出——720p 重生和正式出片前必须拦。
 */
export function staleGateMode(project) {
  const ctx = (project && project.context) || {};
  const m = String(ctx.stale_gate || 'auto');
  if (m === 'warn' || m === 'block') return m;
  const pv = String(ctx.delivery_preview || '').trim();
  const n = /^(\d{3,4})p$/i.exec(pv);
  return n && Number(n[1]) < 720 ? 'warn' : 'block';
}

/** 导出、合成共用：{ stale, block, text }。ack=true 时记下确认并放行。 */
export function checkStaleForExport(project, chapter, shots, { ack = false } = {}) {
  const st = storyboardStale(project.id, chapter, shots);
  if (!st.stale) return { stale: false, block: false, text: '' };
  if (ack) { ackScriptChange(project.id, chapter); return { stale: false, block: false, text: '', acked: true }; }
  return { stale: true, block: staleGateMode(project) === 'block', text: STALE_TEXT };
}

export const STALE_TEXT = '剧本已变、分镜过期：本章剧本在拆分镜之后改过，分镜还是按旧剧本拆的，导出来会是两套剧本拼在一起。先整章重拆（或把改到的镜局部重写后带 ack_script_change 确认）';
