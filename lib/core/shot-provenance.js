// 每镜来源审计（主会话 seq2227；Andy 11-26「查看下我们修复的bug 有多少ic文档没用上」「1–31 章 都要排查一次」）。
// 只读：按章列出每镜 video_prompt / visual 现值是谁写的、写时的规则书版本，标出「规则版本落后 / 外部 PATCH 写的 / 旧流程写的」。
// 依据：change_logs（每次写入的整行快照 + source + meta）；meta 里没有版本时（本功能上线前的写入），
// 用 <项目>/rule_usage.jsonl 里同一镜、时间相差 ≤5 秒的 save_ack 补版本。
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './db.js';
import { Shots } from './db.js';
import { projectDir } from './config.js';
import { loadRuleIndex } from './rule-book.js';

const H3 = 'h3-prompt-writing';
const ADAPT = 'adapt-rules';
const ACK_WINDOW_MS = 5000;

/** 写入来源归类：ic_write = IC 写稿任务；external_patch = 外部直接 PATCH / 建镜；legacy_agent = 旧流程 Agent（分镜生成、update_shot 等）；other。 */
export function classifyWriteSource(source) {
  const s = String(source || '');
  if (s === 'agent:save_shot_video_prompt' || s === 'agent:save_shot_visual' || /move-dialogue$/.test(s)) return 'ic_write';
  if (/^(PATCH|POST|PUT) \/api\/projects\/:id\/shots/.test(s) || s === 'PUT /api/projects/:id/chapters/:cid/storyboard') return 'external_patch';
  if (s.startsWith('agent:') || s.startsWith('job:')) return 'legacy_agent';
  if (s === 'rollback') return 'rollback';
  return 'other';
}

const parse = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };

function readAcks(projectId) {
  const out = [];
  try {
    const f = path.join(projectDir(projectId), 'rule_usage.jsonl');
    if (!fs.existsSync(f)) return out;
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { const r = JSON.parse(line); if (r.tool === 'save_ack' && r.shot_id && r.version) out.push({ ts: Number(r.ts) || 0, shot_id: r.shot_id, version: r.version, skill: r.skill || H3 }); } catch {}
    }
  } catch {}
  return out;
}

/** 规则书版本先后：按项目里各版本第一次出现的时间排（rule_usage 里的 save_ack），当前版本排最后。 */
function versionOrder(acks, current) {
  const first = new Map();
  for (const a of acks) if (!first.has(a.version) || first.get(a.version) > a.ts) first.set(a.version, a.ts);
  const list = [...first.entries()].sort((x, y) => x[1] - y[1]).map((x) => x[0]);
  if (current && !list.includes(current)) list.push(current);
  return list;
}

export function lastWriteOf(logs, field, cur) {
  for (let i = logs.length - 1; i >= 0; i--) {
    const l = logs[i];
    const a = parse(l.after); const b = parse(l.before);
    if (!a) continue;
    const av = a[field] == null ? '' : String(a[field]);
    const bv = b && b[field] != null ? String(b[field]) : '';
    if (l.action === 'create' ? av !== '' : av !== bv) {
      return { ts: Number(l.ts), source: l.source, meta: parse(l.meta) || {}, matches_current: av === cur };
    }
  }
  return null;
}

/**
 * 提示词过期（总导 12-05：5-23/5-27 支架青年描述已按主图改，提示词写死旧外貌，重出照抄）：
 * 本镜绑定的人物、服装资产 description 最后一次改动晚于 video_prompt 最后一次写入 → 列出来。
 * 返回 [{ asset_id, name, desc_ts, prompt_ts }]；提示词查不到写入记录的不报（交给来源检查）。
 */
export function stalePromptAssets(shot, { logsOf = null, assets = [] } = {}) {
  if (!shot || !String(shot.video_prompt || '').trim()) return [];
  const db = logsOf ? null : getDb();
  const get = logsOf || ((entity, id) => db.prepare('SELECT ts, source, action, before, after, meta FROM change_logs WHERE entity = ? AND entity_id = ? ORDER BY ts ASC').all(entity, id));
  const pw = lastWriteOf(get('shot', shot.id), 'video_prompt', String(shot.video_prompt || ''));
  if (!pw) return [];
  const ids = [...new Set([...(shot.character_ids || []), ...(shot.costume_ids || [])].filter(Boolean))];
  const out = [];
  for (const id of ids) {
    const a = assets.find((x) => x.id === id); if (!a || !['character', 'costume'].includes(a.category)) continue;
    const dw = lastWriteOf(get('asset', id), 'description', String(a.description || ''));
    if (dw && dw.ts > pw.ts) out.push({ asset_id: id, name: a.name, desc_ts: dw.ts, prompt_ts: pw.ts });
  }
  return out;
}

/**
 * 提示词比分镜旧（12-14 29-33：重写画面时台词从 6 句改成 2 句，提示词没跟着重写，出片照旧提示词多念 3 句）：
 * 本镜 visual / dialogue / sub_shots / duration 最后一次改动晚于 video_prompt 最后一次写入 → 返回改过的字段 [{ field, ts, prompt_ts }]。
 * 提示词查不到写入记录的不报（交给来源检查）。
 */
export const PROMPT_SOURCE_FIELDS = ['visual', 'dialogue', 'sub_shots', 'duration'];
export function stalePromptFields(shot, { logsOf = null } = {}) {
  if (!shot || !String(shot.video_prompt || '').trim()) return [];
  const get = logsOf || ((entity, id) => getDb().prepare('SELECT ts, source, action, before, after, meta FROM change_logs WHERE entity = ? AND entity_id = ? ORDER BY ts ASC').all(entity, id));
  const logs = get('shot', shot.id);
  const pw = lastWriteOf(logs, 'video_prompt', String(shot.video_prompt || ''));
  if (!pw) return [];
  // 比的是「值」不是时间：提示词写入那一刻这个字段是什么，现在还是不是它（回滚把分镜回到写提示词时的样子，不算改过）
  const at = new Map();
  for (const l of logs) { if (Number(l.ts) > pw.ts) break; const a = parse(l.after); if (a) for (const f of PROMPT_SOURCE_FIELDS) if (f in a) at.set(f, a[f] == null ? '' : String(a[f])); }
  const out = [];
  for (const f of PROMPT_SOURCE_FIELDS) {
    const cur = shot[f] == null ? '' : String(shot[f]);
    if (!at.has(f) || at.get(f) === cur) continue;
    const w = lastWriteOf(logs, f, cur);
    if (w && w.ts > pw.ts) out.push({ field: f, ts: w.ts, prompt_ts: pw.ts });
  }
  return out;
}

/**
 * 章节剧本来源（总导 12-05：局部改剧本走 patch_chapter_script；剧本最后一次写入不是 agent:* 的报 WARN）。
 * 返回 [{ chapter, source, ts, job_id, requirement, kind:'agent'|'other'|'no_record', warn }]。
 */
export function chapterScriptProvenance(projectId, { chapter = '', logsOf = null, chapters = null } = {}) {
  const chs = (chapters || getDb().prepare('SELECT id, title, script FROM chapters WHERE project_id = ?').all(projectId)).filter((c) => !chapter || c.title === chapter);
  const stmt = logsOf ? null : getDb().prepare("SELECT ts, source, action, before, after, meta FROM change_logs WHERE entity = 'chapter' AND entity_id = ? ORDER BY ts ASC");
  const get = logsOf || ((id) => stmt.all(id));
  return chs.filter((c) => String(c.script || '').trim()).map((c) => {
    const w = lastWriteOf(get(c.id), 'script', String(c.script || ''));
    if (!w) return { chapter: c.title, kind: 'no_record', warn: '剧本查不到写入记录' };
    const kind = String(w.source || '').startsWith('agent:') ? 'agent' : 'other';
    return { chapter: c.title, source: w.source, ts: w.ts, job_id: w.meta.job_id || '', requirement: w.meta.requirement || '', kind,
      ...(kind === 'agent' ? {} : { warn: '剧本最后一次写入来源是「' + w.source + '」，不是 IC 写稿（agent:*）；局部改剧本请用 patch_chapter_script' }) };
  });
}

/**
 * @param {string} projectId
 * @param {{ chapter?: string, okFrom?: string, logsOf?: Function, acks?: any[], currentVersions?: {h3?:string, adapt?:string} }} [opt]
 * @returns {{ current_versions, chapters: [{ chapter, shots: [...], counts }] }}
 */
export function shotProvenance(projectId, opt = {}) {
  const shots = Shots.list(projectId).filter((s) => !opt.chapter || s.chapter === opt.chapter);
  const acks = opt.acks || readAcks(projectId);
  const cur = opt.currentVersions || { h3: (loadRuleIndex(H3) || {}).version || '', adapt: (loadRuleIndex(ADAPT) || {}).version || '' };
  const order = versionOrder(acks.filter((a) => a.skill === H3), cur.h3);
  // ok_from：这个版本及之后的 h3 版本都算不落后（规则书每次编辑都换版本号，排查时按「某条规则上线的版本」划线）
  const okFrom = String(opt.okFrom || '');
  const stmt = opt.logsOf ? null : getDb().prepare("SELECT ts, source, action, before, after, meta FROM change_logs WHERE entity = 'shot' AND entity_id = ? ORDER BY ts ASC");
  const logsOf = opt.logsOf || ((id) => stmt.all(id));
  const acksByShot = new Map();
  for (const a of acks) { if (!acksByShot.has(a.shot_id)) acksByShot.set(a.shot_id, []); acksByShot.get(a.shot_id).push(a); }

  const byCh = new Map();
  for (const s of shots) {
    const logs = logsOf(s.id);
    const row = { shot_id: s.id, idx: s.idx, status: s.status || '', flags: [] };
    for (const [field, skill, curV] of [['video_prompt', H3, cur.h3], ['visual', ADAPT, cur.adapt]]) {
      const val = s[field] == null ? '' : String(s[field]);
      if (!val) { row[field] = { empty: true }; continue; }
      const w = lastWriteOf(logs, field, val);
      if (!w) { row[field] = { kind: 'no_record' }; row.flags.push(field + ':no_record'); continue; }
      const kind = classifyWriteSource(w.source);
      let version = w.meta.rules_version || '';
      let versionFrom = version ? 'meta' : '';
      if (!version && field === 'video_prompt' && kind === 'ic_write') {
        const near = (acksByShot.get(s.id) || []).filter((a) => a.skill === skill && Math.abs(a.ts - w.ts) <= ACK_WINDOW_MS).sort((x, y) => Math.abs(x.ts - w.ts) - Math.abs(y.ts - w.ts))[0];
        if (near) { version = near.version; versionFrom = 'rule_usage'; }
      }
      const info = { kind, source: w.source, ts: w.ts, job_id: w.meta.job_id || '', rules_version: version, ...(versionFrom ? { version_from: versionFrom } : {}), ...(w.matches_current ? {} : { drift: true }) };
      if (version && curV && version !== curV && !(okFrom && field === 'video_prompt' && order.indexOf(version) >= order.indexOf(okFrom) && order.indexOf(okFrom) >= 0)) {
        info.behind = true;
        if (field === 'video_prompt') { const i = order.indexOf(version); if (i >= 0) info.versions_behind = order.length - 1 - i; }
      }
      row[field] = info;
      if (kind === 'external_patch') row.flags.push(field + ':external_patch');
      if (kind === 'legacy_agent') row.flags.push(field + ':legacy_agent');
      // visual 的版本本功能上线前没记过，不当问题报；video_prompt 是 IC 写的却查不到版本才报
      if (kind === 'ic_write' && !version && field === 'video_prompt') row.flags.push(field + ':no_version');
      if (info.behind) row.flags.push(field + ':rules_behind');
      if (info.drift) row.flags.push(field + ':drift');
    }
    if (!byCh.has(s.chapter)) byCh.set(s.chapter, []);
    byCh.get(s.chapter).push(row);
  }
  const chapters = [...byCh.entries()].map(([chapter, rows]) => {
    rows.sort((a, b) => (Number(a.idx) || 0) - (Number(b.idx) || 0));
    const counts = {};
    for (const r of rows) for (const f of r.flags) counts[f] = (counts[f] || 0) + 1;
    return { chapter, total: rows.length, flagged: rows.filter((r) => r.flags.length).length, counts, shots: rows };
  });
  const num = (t) => { const m = /第(\d+)/.exec(t || ''); return m ? Number(m[1]) : 1e9; };
  chapters.sort((a, b) => num(a.chapter) - num(b.chapter));
  return { current_versions: cur, version_order: order, chapters };
}
