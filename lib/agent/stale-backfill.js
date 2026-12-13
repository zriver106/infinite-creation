// 一次性补标（总导 12-13）：承接已断（「承接断开」），提示词却写于断开之前的镜，统一标提示词过期，
// 下次出片（含 720p）前先重写。新断开的镜由 review-fix breakLink 当场标，这里只补上线前留下的。
import fs from 'node:fs';
import path from 'node:path';
import { getDb, Shots } from '../core/db.js';
import { DATA_DIR } from '../core/config.js';
import { withWriteContext } from '../core/changelog.js';

const MARK = path.join(DATA_DIR, '.once', 'stale-backfill-broken-link-1213.json');

function promptChangedSince(db, shotId, at) {
  for (const r of db.prepare('SELECT before, after FROM change_logs WHERE entity_id = ? AND ts >= ? ORDER BY ts').all(shotId, at)) {
    let b = null; let a = null;
    try { b = JSON.parse(r.before || '{}'); a = JSON.parse(r.after || '{}'); } catch { continue; }
    if (a && a.video_prompt !== undefined && (!b || a.video_prompt !== b.video_prompt)) return true;
  }
  return false;
}

/** 找出要补标的镜（不写）：[{ id, project_id, chapter, idx }] */
export function brokenLinkStaleShots(db = getDb()) {
  const out = [];
  for (const s of db.prepare("SELECT id, project_id, chapter, idx, cut_in, plan_stale, video_prompt FROM shots WHERE status != 'obsolete' AND cut_in LIKE '%承接断开%'").all()) {
    let cut = null; try { cut = JSON.parse(s.cut_in); } catch { cut = null; }
    if (!cut || cut.state !== 'none' || !cut.at || !String(s.video_prompt || '').trim()) continue;
    let st = null; try { st = s.plan_stale ? JSON.parse(s.plan_stale) : null; } catch { st = null; }
    if (st && st.at) continue;
    if (promptChangedSince(db, s.id, Number(cut.at))) continue;
    out.push({ id: s.id, project_id: s.project_id, chapter: s.chapter, idx: s.idx });
  }
  return out;
}

/** 启动时跑一次；跑过（有记号文件）就不再跑。返回 { ran, marked } */
export function runBrokenLinkStaleBackfill({ logger = console } = {}) {
  if (fs.existsSync(MARK)) return { ran: false, marked: [] };
  const list = brokenLinkStaleShots();
  withWriteContext('backfill:broken-link-stale', () => {
    for (const s of list) Shots.setPlanFields(s.id, { plan_stale: { at: Date.now(), what: ['衔接断开（上线补标）'] } });
  });
  fs.mkdirSync(path.dirname(MARK), { recursive: true });
  fs.writeFileSync(MARK, JSON.stringify({ at: new Date().toISOString(), count: list.length, shots: list.map((s) => s.chapter + '-' + s.idx + ' ' + s.id) }, null, 1));
  logger.info('一次性补标：承接已断、提示词写于断开前的镜标为提示词过期 ' + list.length + ' 镜', { shots: list.map((s) => s.chapter + '-' + s.idx) });
  return { ran: true, marked: list };
}
