// 待出片积压（总导 12-05：18:26–20:30 GPU 空了两小时，排片器还在等「机位图已验收」，口径早改了，没人知道卡在哪）。
// 列出项目里提示词齐、还没出片的镜，逐镜给一个「为什么没在出」，按原因分组计数，看门狗空转告警和指挥页用。
// 排片器（脚本或任务）跳过一镜时调 recordRenderSkip 写原因，这里读最近一条。
import fs from 'node:fs';
import path from 'node:path';
import { projectDir } from './config.js';
import { Shots, Assets } from './db.js';
import { linkOf } from './cut-type.js';
import { leadInPrevOf } from './lead-in.js';

const BIND = ['character_ids', 'scene_ids', 'prop_ids', 'costume_ids', 'age_ids'];
const SKIP_FILE = (pid) => path.join(projectDir(pid), 'render_skips.jsonl');
const PRE_FILE = (pid) => path.join(projectDir(pid), 'blocking', 'precheck.jsonl');

/** 排片器跳过一镜时记原因：{ shot_id, reason, by }。 */
export function recordRenderSkip(pid, { shot_id, reason, by = '' }) {
  if (!shot_id || !String(reason || '').trim()) throw new Error('要给 shot_id 和 reason');
  const f = SKIP_FILE(pid); fs.mkdirSync(path.dirname(f), { recursive: true });
  const row = { ts: Date.now(), shot_id: String(shot_id), reason: String(reason).slice(0, 300), by: String(by || '').slice(0, 40) };
  fs.appendFileSync(f, JSON.stringify(row) + '\n');
  return row;
}

function lastBy(file, key, sinceMs) {
  const m = new Map();
  let txt = ''; try { txt = fs.readFileSync(file, 'utf8'); } catch { return m; }
  const lines = txt.split('\n'); const from = Math.max(0, lines.length - 5000);
  for (let i = from; i < lines.length; i++) { const l = lines[i]; if (!l) continue; try { const o = JSON.parse(l); if (o && o[key] && (!sinceMs || (o.ts || 0) >= sinceMs)) m.set(o[key], o); } catch { /* 坏行跳过 */ } }
  return m;
}

const hasVideo = (s) => s && s.status === 'done' && !!String(s.video_path || '').trim();

/**
 * 返回 { total, groups:[{ reason, who, count, shots:['第1章#9', …] }], items:[{ shot_id, chapter, idx, reason, who, detail }] }。
 * 只看提示词齐、没作废、还没出片（不是 done 带视频，也不在 generating/queued）的镜；chapters 给了就只看这几章。
 */
export function renderBacklog(pid, { chapters = null, sinceMs = Date.now() - 6 * 3600 * 1000 } = {}) {
  const all = Shots.listInNarrativeOrder(pid);
  const byId = new Map(Assets.list(pid).map((a) => [a.id, a]));
  const skips = lastBy(SKIP_FILE(pid), 'shot_id', sinceMs);
  const pre = lastBy(PRE_FILE(pid), 'shot_id', sinceMs);
  const want = chapters ? new Set(chapters) : null;
  const items = [];
  for (const s of all) {
    if (want && !want.has(s.chapter)) continue;
    if (!String(s.video_prompt || '').trim() || hasVideo(s) || ['generating', 'queued'].includes(s.status)) continue;
    let reason = ''; let who = ''; let detail = '';
    const miss = BIND.flatMap((k) => s[k] || []).map((id) => byId.get(id)).filter((a) => a && !(a.image_path && a.status === 'done')).map((a) => a.name);
    const sk = skips.get(s.id); const pc = pre.get(s.id);
    if (miss.length) { reason = '绑定的资产还没图'; who = '站位（出图）'; detail = miss.slice(0, 3).join('、'); }
    else if (pc && Array.isArray(pc.open) && pc.open.length && (!sk || pc.ts >= sk.ts)) { reason = '预检退回'; who = '问题修复（改稿）/站位'; detail = String(pc.open[0]).slice(0, 80); }
    else if ((linkOf(s) || {}).state === 'head' && !hasVideo(leadInPrevOf(s, all))) { reason = '在等上一镜出片（衔接首帧）'; who = '跟进2（按顺序出）'; const p = leadInPrevOf(s, all); detail = p ? p.chapter + '#' + p.idx : ''; }
    else if (sk) { reason = '排片器跳过：' + String(sk.reason).slice(0, 40); who = sk.by || '跟进2'; detail = sk.reason; }
    else { reason = '可以出，但没人提交'; who = '跟进2（提交）'; }
    items.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, reason, who, detail });
  }
  const g = new Map();
  for (const it of items) { const k = it.reason; if (!g.has(k)) g.set(k, { reason: k, who: it.who, count: 0, shots: [] }); const x = g.get(k); x.count++; if (x.shots.length < 8) x.shots.push(it.chapter + '#' + it.idx); }
  return { total: items.length, groups: [...g.values()].sort((a, b) => b.count - a.count), items };
}
