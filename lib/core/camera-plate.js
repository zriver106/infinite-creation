// 机位底图（Andy 12-17：办公室「一会一个样」）：一个机位只定一张底图，作该机位建立或切回时的首帧锚点（相邻连续镜禁止重复挂同一静态底图，改走尾帧承接或新机位）。
// 隔板、显示器、后排同事的人数、座位、发型、衣服都定在图里；后排同事另有一段固定文字（background），挂底图时写进画面，提示词照写。
// 存放：<项目>/frames/plates/<id>/plate.json ＋ 候选图。审过（approve）才能挂到镜上。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Shots } from './db.js';
import { projectDir } from './config.js';
import { resolveProjectPath } from './refs.js';
import { runFfmpeg, probeVideoInfo } from './ffmpeg.js';
import { momentsOfShot, isCutBetween, camKey } from './shot-split.js';

export const PLATE_DIR = 'frames/plates';
export const MAX_TRIES = 3;
/** Rule 26D：判断首帧路径是否为静态机位底图（frames/plates/）。 */
export const isPlatePath = (p) => /^frames\/plates\//.test(String(p || '').trim().replace(/\\/g, '/'));
const safe = (s) => /^[0-9a-z][0-9a-z-]{2,40}$/.test(String(s || ''));
const fail = (msg, code = 'BAD_PLATE') => Object.assign(new Error(msg), { code });
const fileOf = (projectId, id) => path.join(projectDir(projectId), PLATE_DIR, id, 'plate.json');

export function getPlate(projectId, id) {
  if (!safe(id)) return null;
  try { return JSON.parse(fs.readFileSync(fileOf(projectId, id), 'utf8')); } catch { return null; }
}
export function listPlates(projectId) {
  try { return fs.readdirSync(path.join(projectDir(projectId), PLATE_DIR)).map((d) => getPlate(projectId, d)).filter(Boolean); } catch { return []; }
}
export function savePlate(projectId, p) {
  const f = fileOf(projectId, p.id); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify(p, null, 1)); fs.renameSync(f + '.tmp', f);
  return p;
}

/** 建底图：来源是项目里的一张图（path），或一条视频的某一刻（video、t）；副本可以写 project_id 从原项目取，只读。来源图只当起点，还没审过。 */
export async function createPlate(projectId, { name = '', camera = '', background = '', source = {} } = {}, { ffmpeg = (a) => runFfmpeg(a, { timeoutMs: 60000 }) } = {}) {
  if (!String(name).trim() || !String(camera).trim()) throw fail('底图要写名字和机位（camera）');
  if (String(background).trim().length < 10) throw fail('要写清后排固定的人：每人在哪、发型、衣服');
  const src = resolveProjectPath(source.project_id || projectId, source.video || source.path || '');
  if (!src || !fs.existsSync(src)) throw fail('来源图或视频不在项目目录里');
  const id = 'plate-' + crypto.randomBytes(4).toString('hex'); const rel = PLATE_DIR + '/' + id + '/source.png';
  const out = path.join(projectDir(projectId), rel); fs.mkdirSync(path.dirname(out), { recursive: true });
  await ffmpeg(['-y', ...(source.video ? ['-ss', String(Math.max(0, Number(source.t) || 0))] : []), '-i', src, '-frames:v', '1', out]);
  if (!fs.existsSync(out)) throw fail('来源没抽出图');
  return savePlate(projectId, { id, name: String(name).trim(), camera: String(camera).trim(), background: String(background).trim(), source: { ...source, rel }, tries: 0, candidates: [], approved: '', shots: [], at: Date.now() });
}

/**
 * 归一化裁切框 [x0,y0,x1,y1]（0–1）转为源图上的精确 16:9 偶数像素框（保持中心点、不拉伸、不越界）。
 */
export function normalizeCrop16x9(crop, imgW, imgH) {
  if (!Array.isArray(crop) || crop.length !== 4 || !crop.every((v) => Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 1)) {
    throw fail('crop 要是 [x0,y0,x1,y1]（0–1 之间）');
  }
  const [x0, y0, x1, y1] = crop.map(Number);
  if (x1 - x0 < 0.15 || y1 - y0 < 0.15) throw fail('crop 裁切区域太小（宽高至少 0.15）');
  const W = Math.max(16, Math.round(Number(imgW) || 0));
  const H = Math.max(16, Math.round(Number(imgH) || 0));
  let pw = (x1 - x0) * W;
  let ph = (y1 - y0) * H;
  const cx = ((x0 + x1) / 2) * W;
  const cy = ((y0 + y1) / 2) * H;
  const targetRatio = 16 / 9;
  if (pw / ph > targetRatio) {
    const nh = pw / targetRatio;
    if (nh <= H) ph = nh; else pw = ph * targetRatio;
  } else {
    const nw = ph * targetRatio;
    if (nw <= W) pw = nw; else ph = pw / targetRatio;
  }
  pw = Math.min(W, Math.max(16, Math.round(pw / 2) * 2));
  ph = Math.min(H, Math.max(16, Math.round(ph / 2) * 2));
  let px = Math.round(cx - pw / 2);
  let py = Math.round(cy - ph / 2);
  px = Math.max(0, Math.min(W - pw, px));
  py = Math.max(0, Math.min(H - ph, py));
  return { x: px, y: py, w: pw, h: ph };
}

/**
 * 同源裁切派生子机位底图（Batch 2：办公室甲→丙/丁近景、金店跨集共用底图）：
 * 从已审父底图按归一化 crop 做 16:9 Lanczos 裁切缩放到 1280×720，天然锁死墙面/桌椅/光线/后排像素同源。
 */
export async function derivePlate(projectId, parentId, { name = '', camera = '', background = '', crop, source_project_id = '', targetW = 1280, targetH = 720 } = {}, deps = {}) {
  const srcPid = source_project_id || projectId;
  const parent = getPlate(srcPid, parentId);
  if (!parent) throw fail('父底图不存在', 'NOT_FOUND');
  if (!parent.approved) throw fail('父底图还没审过（approved 为空），不能派生子机位底图');
  if (!String(name).trim() || !String(camera).trim()) throw fail('子底图要写名字和机位（camera）');
  const bg = String(background || parent.background || '').trim();
  if (bg.length < 10) throw fail('要写清后排固定的人（或继承父底图 background）');
  const srcAbs = resolveProjectPath(srcPid, parent.approved);
  if (!srcAbs || !fs.existsSync(srcAbs)) throw fail('父底图已审文件不存在');
  const probe = deps.probe || probeVideoInfo;
  const ffmpeg = deps.ffmpeg || ((a) => runFfmpeg(a, { timeoutMs: 60000 }));
  const info = await probe(srcAbs);
  const rect = normalizeCrop16x9(crop, info.width || 1280, info.height || 720);
  const id = 'plate-' + crypto.randomBytes(4).toString('hex');
  const rel = PLATE_DIR + '/' + id + '/source.png';
  const out = path.join(projectDir(projectId), rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const vf = 'crop=' + rect.w + ':' + rect.h + ':' + rect.x + ':' + rect.y + ',scale=' + targetW + ':' + targetH + ':flags=lanczos';
  await ffmpeg(['-y', '-i', srcAbs, '-vf', vf, '-frames:v', '1', out]);
  if (!fs.existsSync(out)) throw fail('同源裁切派生底图失败');
  return savePlate(projectId, {
    id,
    name: String(name).trim(),
    camera: String(camera).trim(),
    background: bg,
    parent_plate_id: parent.id,
    derived_from: parent.approved,
    crop: crop.map(Number),
    crop_px: rect,
    source: { path: parent.approved, ...(source_project_id ? { project_id: source_project_id } : {}), rel },
    tries: 0,
    candidates: [],
    approved: '',
    shots: [],
    at: Date.now(),
  });
}

/** 审过一张候选（或直接用来源图）。 */
export function approvePlate(projectId, id, rel, by = '') {
  const p = getPlate(projectId, id); if (!p) throw fail('底图不存在', 'NOT_FOUND');
  if (![p.source.rel, ...p.candidates.map((c) => c.rel)].includes(rel)) throw fail('只能审过这张底图自己的候选');
  if (!String(by).trim()) throw fail('要写谁审过的');
  return savePlate(projectId, { ...p, approved: rel, approved_by: String(by).trim(), approved_at: Date.now() });
}

/** 这一镜能不能挂底图：首帧只锁得住开头，镜里切了机位的先拆开。返回不能挂的原因，能挂返回 ''。 */
export function plateBlocker(shot) {
  if (!shot || /obsolete|deleted/.test(String(shot.status || ''))) return '分镜不存在或已作废';
  if (shot.status === 'generating' || shot.status === 'queued') return '正在出片';
  if (shot.mode && !/^(reference|auto)$/.test(shot.mode)) return '这种模式（' + shot.mode + '）不用首帧底图';
  const ms = momentsOfShot(shot);
  if (ms && ms.some((m, i) => i > 0 && isCutBetween(ms[i - 1], m))) return '镜里还切了机位，先拆镜';
  return '';
}
const BG_MARK = '后排同事固定不变：';
const withBackground = (text, bg) => String(text || '').replace(new RegExp('\\s*' + BG_MARK + '[^\\n｜]*?（固定名单完）', 'g'), '').trimEnd() + BG_MARK + bg.replace(/[。\s]+$/, '') + '。（固定名单完）';

const isLiveNonInsert = (s) => s && !/obsolete|deleted/.test(String(s.status || '')) && s.mode !== 'ui_insert';

function adjacentShotsOf(shot, orderedByChapter) {
  const list = orderedByChapter.get(String(shot.chapter || '')) || [];
  const i = list.findIndex((x) => x.id === shot.id);
  if (i < 0) return { prev: null, next: null };
  return { prev: i > 0 ? list[i - 1] : null, next: i + 1 < list.length ? list[i + 1] : null };
}

function groupLiveByChapter(shots) {
  const map = new Map();
  for (const s of shots || []) {
    if (!isLiveNonInsert(s)) continue;
    const ch = String(s.chapter || '');
    if (!map.has(ch)) map.set(ch, []);
    map.get(ch).push(s);
  }
  for (const list of map.values()) list.sort((a, b) => (Number(a.idx) || 0) - (Number(b.idx) || 0));
  return map;
}

/**
 * 把审过的底图挂到同机位的镜：首帧用这张图，机位统一成底图的机位，后排名单写进画面；提示词清空待重写，不接上一镜。
 * 默认禁止相邻非作废非插入镜（含同一批次内连续镜）共用同一张静态底图，避免人物姿态/表情/道具被反复重置回第 0 帧；
 * Rule 26D：同时默认阻止向绑定人物集合明显不一致的跨剧情阶段镜滥用旧静态底图，以及阻止挂入显式标注的返修镜（isRewrite/rewriteShotIds）；
 * 确需覆盖时显式传 allowConsecutive / allowMismatch / force: true。dry 只报会怎样。
 */
export function applyPlate(projectId, id, shotIds, { dry = false, allowConsecutive = false, allowMismatch = false, isRewrite = false, rewriteShotIds = null, force = false } = {}) {
  const p = getPlate(projectId, id); if (!p) throw fail('底图不存在', 'NOT_FOUND');
  if (!p.approved) throw fail('底图还没审过，不能挂');
  const applied = []; const skipped = [];
  const skipConsec = force || allowConsecutive;
  const skipMismatch = force || allowMismatch;
  const rwSet = rewriteShotIds instanceof Set ? rewriteShotIds : new Set(Array.isArray(rewriteShotIds) ? rewriteShotIds : []);
  const allShots = skipConsec && skipMismatch && force ? [] : Shots.list(projectId);
  const byChapter = skipConsec ? new Map() : groupLiveByChapter(allShots);
  const claimedIds = new Set(skipConsec ? [] : allShots.filter((s) => isLiveNonInsert(s) && String(s.first_frame_path || '').trim() === p.approved).map((s) => s.id));
  const charSetOf = (s) => {
    let ids = s && s.character_ids;
    if (typeof ids === 'string') { try { ids = JSON.parse(ids || '[]'); } catch { ids = []; } }
    return new Set(Array.isArray(ids) ? ids.filter(Boolean) : []);
  };
  // Rule 26D/26E：基准人物集合与基准章节（优先取已挂此底图的首镜或底图记录的源镜；禁跨章/跨集复用静态底图）
  let anchorCharSet = new Set();
  let anchorChapter = '';
  if (!force) {
    const anchoredShots = allShots.filter((s) => isLiveNonInsert(s) && (String(s.first_frame_path || '').trim() === p.approved || (p.shots || []).includes(s.id)));
    anchoredShots.sort((a, b) => (Number(a.idx) || 0) - (Number(b.idx) || 0));
    if (anchoredShots.length && anchoredShots[0].chapter) anchorChapter = String(anchoredShots[0].chapter);
    else if (p.source && p.source.shot_id) {
      const srcShot0 = Shots.get(p.source.shot_id);
      if (srcShot0 && srcShot0.chapter) anchorChapter = String(srcShot0.chapter);
    } else if (p.source && p.source.chapter) {
      anchorChapter = String(p.source.chapter);
    }
    if (!skipMismatch) {
      const refShot = anchoredShots.find((s) => charSetOf(s).size > 0);
      if (refShot) anchorCharSet = charSetOf(refShot);
      else if (p.source && p.source.shot_id) {
        const srcShot = Shots.get(p.source.shot_id);
        if (srcShot) anchorCharSet = charSetOf(srcShot);
      }
    }
  }
  const runBlockedIds = new Set();
  const candidates = [];
  for (const sid of shotIds || []) {
    const s = Shots.get(sid);
    const why = !s || s.project_id !== projectId ? '分镜不存在' : plateBlocker(s);
    if (why) { skipped.push({ shot_id: sid, idx: s && s.idx, why }); continue; }
    candidates.push(s);
  }
  if (!skipConsec) {
    candidates.sort((a, b) => String(a.chapter || '').localeCompare(String(b.chapter || '')) || (Number(a.idx) || 0) - (Number(b.idx) || 0));
  }
  for (const s of candidates) {
    const sid = s.id;
    if (!force && (isRewrite || rwSet.has(sid))) {
      skipped.push({
        shot_id: sid,
        idx: s.idx,
        why: '返修重撰镜默认禁止挂载旧静态机位底图「' + p.name + '」（会锁死原机位/站位/台面，Rule 26D）；确需覆盖请显式传 force: true',
      });
      continue;
    }
    if (!force && anchorChapter && String(s.chapter || '') && String(s.chapter) !== anchorChapter) {
      skipped.push({
        shot_id: sid,
        idx: s.idx,
        why: '严禁跨集复用静态首帧底图（Rule 26E）：底图「' + p.name + '」已归属「' + anchorChapter + '」，不能跨章挂入「' + s.chapter + '」；确需强制覆盖请传 force: true',
      });
      continue;
    }
    if (!skipMismatch) {
      const sChars = charSetOf(s);
      if (anchorCharSet.size > 0 && sChars.size > 0) {
        let overlap = 0;
        for (const cid of sChars) if (anchorCharSet.has(cid)) overlap++;
        const union = anchorCharSet.size + sChars.size - overlap;
        if (overlap === 0 || overlap / Math.max(1, union) < 0.5) {
          skipped.push({
            shot_id: sid,
            idx: s.idx,
            why: '绑定人物集合与底图「' + p.name + '」源/首镜明显不一致（交集 ' + overlap + '/' + union + '），禁止跨剧情阶段滥用旧静态底图（Rule 26D）；确需覆盖请传 allowMismatch: true 或 force: true',
          });
          continue;
        }
      }
    }
    if (!skipConsec) {
      const { prev, next } = adjacentShotsOf(s, byChapter);
      const hitNeighbor = [prev, next].find((n) => n && (claimedIds.has(n.id) || runBlockedIds.has(n.id)));
      if (hitNeighbor) {
        runBlockedIds.add(sid);
        skipped.push({
          shot_id: sid,
          idx: s.idx,
          why: '相邻镜（第' + hitNeighbor.idx + '镜）已使用同一静态机位底图「' + p.name + '」，禁止连续复用以免人物/表情/道具重置；连续镜请改走承接上镜尾帧或换新机位底图',
        });
        continue;
      }
      claimedIds.add(sid);
    }
    if (!force && !anchorChapter && s.chapter) anchorChapter = String(s.chapter);
    if (!skipMismatch && anchorCharSet.size === 0) {
      const sChars = charSetOf(s);
      if (sChars.size > 0) anchorCharSet = sChars;
    }
    applied.push({ shot_id: sid, chapter: s.chapter, idx: s.idx });
    if (dry) continue;
    const ms = momentsOfShot(s);
    const lines = String(s.sub_shots || '').split('\n').map((l, i) => {
      const parts = l.split('｜'); if (parts.length < 2) return l;
      if (i === 0) parts[0] = withBackground(parts[0], p.background);
      parts[1] = p.camera; return parts.join('｜');
    });
    Shots.update(sid, { visual: withBackground(s.visual, p.background), camera: ms ? ms.map(() => p.camera).join('；') : p.camera, sub_shots: lines.join('\n'), video_prompt: '', status: 'pending' });
    Shots.setFrameAnchor(sid, { first_frame_path: p.approved, first_frame_source: 'upload', first_frame_from_shot_id: '', first_frame_from_video_id: '' });
    Shots.setCutIn(sid, { state: 'none', reason: '首帧用机位底图「' + p.name + '」', at: Date.now() });
  }
  if (!dry && applied.length) savePlate(projectId, { ...p, shots: [...new Set([...p.shots, ...applied.map((x) => x.shot_id)])] });
  return { applied, skipped };
}

/**
 * 扫描连续非作废非插入镜共用完全相同非空 first_frame_path 的区段。
 * 默认仅返回「后续重复镜里存在 trim_head_frames === 0」的高风险区段（会直接把第 0 帧静态姿态/表情反复播出来）。
 */
export function sharedFirstFrameRuns(shots, { trimOf = () => 0, includeTrimmed = false } = {}) {
  const byChapter = new Map();
  for (const s of shots || []) {
    if (!s || /obsolete|deleted/.test(String(s.status || ''))) continue;
    const ch = String(s.chapter || '');
    if (!byChapter.has(ch)) byChapter.set(ch, []);
    byChapter.get(ch).push(s);
  }
  const runs = [];
  for (const [chapter, list] of byChapter.entries()) {
    list.sort((a, b) => (Number(a.idx) || 0) - (Number(b.idx) || 0));
    let cur = [];
    const flush = () => {
      if (cur.length >= 2) {
        const items = cur.map((s) => ({
          shot_id: s.id,
          idx: Number(s.idx) || 0,
          first_frame_source: String(s.first_frame_source || ''),
          trim_head_frames: Math.max(0, Math.trunc(Number(trimOf(s)) || 0)),
        }));
        const untrimmedRepeatIdxs = items.slice(1).filter((x) => x.trim_head_frames === 0).map((x) => x.idx);
        if (includeTrimmed || untrimmedRepeatIdxs.length) {
          runs.push({
            chapter,
            first_frame_path: String(cur[0].first_frame_path || '').trim(),
            idxs: items.map((x) => x.idx),
            untrimmed_repeat_idxs: untrimmedRepeatIdxs,
            items,
          });
        }
      }
      cur = [];
    };
    for (const s of list) {
      if (s.mode === 'ui_insert') { flush(); continue; }
      const ffp = String(s.first_frame_path || '').trim();
      if (!ffp) { flush(); continue; }
      if (cur.length && String(cur[0].first_frame_path || '').trim() === ffp) cur.push(s);
      else { flush(); cur = [s]; }
    }
    flush();
  }
  return runs;
}

export function sharedFirstFrameWarnText(runs) {
  if (!Array.isArray(runs) || !runs.length) return '';
  return runs.map((r) => {
    const label = (r.first_frame_path.match(/^frames\/plates\/([^/]+)\//) || [])[1] || path.basename(r.first_frame_path);
    const tail = r.untrimmed_repeat_idxs && r.untrimmed_repeat_idxs.length ? '，未裁头帧：#' + r.untrimmed_repeat_idxs.join('、#') : '';
    return (r.chapter ? r.chapter + ' ' : '') + '#' + r.idxs.join('/#') + ' 共用静态首帧 ' + label + tail;
  }).join('；') + '（易致人物姿态/表情/道具重置，建议改走尾帧承接或清掉重复底图）';
}

/** 若本镜首帧是某张已审的机位底图，返回该底图对象；否则 null。 */
export function plateOfShot(projectId, shot) {
  const m = String((shot && shot.first_frame_path) || '').match(/^frames\/plates\/([^/]+)\//);
  const p = m && getPlate(projectId, m[1]);
  return p && p.approved === shot.first_frame_path ? p : null;
}

const DEPTH_ALREADY_RE = /shallow depth of field|softly out of focus|bokeh|浅景深|虚化/i;
/** 底图/关键帧含远景后排群演时，补充自然浅景深/后景柔和虚化引导，避免 480p 远景出现涂抹鬼脸。 */
export function plateDepthPrompt(prompt, { hasBackgroundCrowd = true } = {}) {
  const base = String(prompt || '').trim();
  if (!base || !hasBackgroundCrowd || DEPTH_ALREADY_RE.test(base)) return base;
  return base.replace(/[。\s]+$/, '') + '. Natural shallow depth of field: distant background colleagues and far rows are softly out of focus so far faces stay natural without smeared distortion.';
}

// 镜头里有人物进出画或明显走动：不用「nobody else appears / leaves」硬锁，免得与走入画面冲突
const PLATE_INOUT_RE = /(走进|走来|走近|走过来|走过去|走出|走开|离开|推门|进门|出门|入画|来到[^，。；]{0,6}(?:桌前|桌边|身旁|身边|工位)|从[^，。；]{0,8}(?:走来|走进|走出|过来|走过)|经过[^，。；]{0,6}(?:过道|桌)|起身走|站起走)/;
const PLATE_CAM_MOVE_RE = /(\bMOVE\b|ONE-TAKE|推近|推进|缓推|拉远|拉开|缓拉|摇镜|横移|跟拍|跟随|升降|环绕)/;
const PLATE_CAM_FIXED_RE = /(固定|FIXED|机位不动)/;

/** 首帧是某张机位底图的镜：出片时补在提示词末尾的条件式锁定句；不是底图返回 ''。 */
export function plateLockLine(projectId, shot) {
  const p = plateOfShot(projectId, shot);
  if (!p) return '';
  const body = String((shot && shot.visual) || '') + '\n' + (typeof (shot && shot.sub_shots) === 'string' ? shot.sub_shots : JSON.stringify((shot && shot.sub_shots) || ''));
  const cam = String((shot && shot.camera) || '');
  const hasInOut = PLATE_INOUT_RE.test(body);
  const hasCamMove = PLATE_CAM_MOVE_RE.test(cam) && !PLATE_CAM_FIXED_RE.test(cam);
  const camLock = hasCamMove
    ? 'the video starts on exactly the supplied first frame and keeps the same base space while following the scripted camera move without sudden cuts.'
    : 'the video starts on exactly the supplied first frame and the camera never moves, zooms or cuts.';
  const crowdMove = 'Every background colleague visible in that first frame stays at the same seat with the same face, hair and clothes, continuing subtle natural office micro-motions (typing softly, glancing at monitors, turning pages) instead of freezing like a still image.';
  const inOutLock = hasInOut
    ? 'Only the scripted entering or exiting character moves along clear aisle paths without passing through desks or partitions; no other unscripted stranger appears.'
    : 'No extra unscripted person appears in the background and no seated background colleague leaves.';
  return 'Opening-frame lock: ' + camLock + ' Every desk, partition, monitor, chair, door and wall stays where it is in that first frame. ' + crowdMove + ' ' + inOutLock;
}

const sceneIdList = (s) => {
  if (!s) return [];
  if (Array.isArray(s.scene_ids)) return s.scene_ids.filter(Boolean);
  try { const a = JSON.parse(s.scene_ids || '[]'); return Array.isArray(a) ? a.filter(Boolean) : []; } catch { return []; }
};

/** 去掉场次/时段前缀，提取核心地点名（如「【第3场｜白天·上午｜江澈公司办公室·工位区】」→「江澈公司办公室·工位区」）。 */
export function coreScenePlace(sceneName) {
  const raw = String(sceneName || '').trim().replace(/^[【\[［]+|[】\]］]+$/g, '').trim();
  if (!raw) return '';
  const parts = raw.split(/[｜|]/).map((x) => x.trim()).filter(Boolean);
  const place = parts.length >= 3 ? parts.slice(2).join('·') : (parts.length === 2 ? parts[1] : parts[0]);
  return place.replace(/^第\s*\d+\s*场\s*/, '').trim();
}

function plateMatchesSceneName(plate, place) {
  if (!plate || !place || place.length < 2) return false;
  const hay = String(plate.name || '') + ' ' + String(plate.camera || '');
  if (hay.includes(place)) return true;
  // 去掉「·」再比（如「五缘金店·店门外」与「五缘金店门外」）
  const compactPlace = place.replace(/·/g, '');
  const compactHay = hay.replace(/[·_\s]/g, '');
  if (compactPlace.length >= 3 && compactHay.includes(compactPlace)) return true;
  // 拆主地点/子区：若子区明确（如「工位区」「走廊」「门外」）则必须不与室内/室外冲突
  const segs = place.split('·').map((x) => x.trim()).filter(Boolean);
  const wantOut = /门外|店外|门口|路边|人行道|广场/.test(place);
  const hayOut = /门外|店外|门口|路边|人行道|广场/.test(hay);
  const wantIn = /店内|柜台|室内|大堂|大厅/.test(place);
  const hayIn = /店内|柜台|室内|大堂|大厅/.test(hay);
  if ((wantOut && hayIn && !hayOut) || (wantIn && hayOut && !hayIn)) return false;
  if (segs.length >= 2) {
    const [main, sub] = segs;
    if (sub && sub.length >= 2 && hay.includes(sub) && (!main || hay.includes(main.slice(-3)) || /办公室|工位/.test(hay))) return true;
    if (main && main.length >= 3 && hay.includes(main) && (!sub || !/办公室/.test(sub) || hay.includes(sub))) return true;
  } else {
    // 单段地点名（如「江澈公司走廊」→ 末尾「走廊」匹配「走廊门墙」）
    const tail = place.replace(/^.{2,6}(?:公司|大厦|小区|酒店)/, '').trim();
    if (tail && tail.length >= 2 && hay.includes(tail)) return true;
  }
  return false;
}

function buildPlateSceneIndex(projectId, shotsList = null) {
  const plates = listPlates(projectId).filter((p) => p && p.approved);
  if (!plates.length) return [];
  const allShots = Array.isArray(shotsList) ? shotsList : Shots.list(projectId);
  const byId = new Map(allShots.map((s) => [s.id, s]));
  return plates.map((p) => {
    const linked = new Set(Array.isArray(p.shots) ? p.shots : []);
    for (const s of allShots) {
      if (s && s.status !== 'obsolete' && s.first_frame_path === p.approved) linked.add(s.id);
    }
    const sceneIds = new Set();
    const places = new Set();
    for (const sid of linked) {
      const s = byId.get(sid);
      if (!s || s.status === 'obsolete') continue;
      for (const id of sceneIdList(s)) sceneIds.add(id);
      const cp = coreScenePlace(s.scene_name);
      if (cp) places.add(cp);
    }
    return { plate: p, sceneIds, places };
  });
}

function shotMatchesIndexedPlate(shot, entry) {
  const sIds = sceneIdList(shot);
  if (sIds.some((id) => entry.sceneIds.has(id))) return true;
  const cp = coreScenePlace(shot && shot.scene_name);
  if (cp && entry.places.has(cp)) return true;
  return plateMatchesSceneName(entry.plate, cp);
}

/**
 * 找出与本镜同场景（共享任一 scene_id 或核心地点名一致）的所有已审底图；
 * 若本镜已直接挂已审底图，默认返回空数组（includeSelf=true 时包含同场景其它底图）。
 */
export function sceneApprovedPlatesForShot(projectId, shot, { includeSelf = false, _index = null } = {}) {
  if (!shot || typeof shot !== 'object') return [];
  const selfPlate = plateOfShot(projectId, shot);
  if (selfPlate && !includeSelf) return [];
  const idx = _index || buildPlateSceneIndex(projectId);
  return idx
    .filter((e) => (!selfPlate || e.plate.id !== selfPlate.id) && shotMatchesIndexedPlate(shot, e))
    .map((e) => e.plate);
}

const CAM_DIR_RE = /朝[东南西北]/;
const CAM_SIZE_RE = /(?:大特写|特写|近景|中近景|中景|中全景|全景|远景)/;
function cameraMatchesAnyPlate(shotCamera, plates) {
  const sc = String(shotCamera || '').trim();
  if (!sc) return false;
  const sk = camKey(sc);
  const sDir = (sc.match(CAM_DIR_RE) || [])[0] || '';
  const sSize = (sc.match(CAM_SIZE_RE) || [])[0] || '';
  const sSolo = /(?:单人|只取|只拍|画里(?:只有)?一人|左右邻座裁在画外)/.test(sc);
  for (const p of plates || []) {
    const pc = String(p.camera || '').trim();
    if (!pc) continue;
    const pk = camKey(pc);
    if (sk && pk && (sk === pk || sk.includes(pk) || pk.includes(sk))) return true;
    const pDir = (pc.match(CAM_DIR_RE) || [])[0] || '';
    const pSize = (pc.match(CAM_SIZE_RE) || [])[0] || '';
    const pSolo = /(?:单人|只取|只拍|画里(?:只有)?一人|左右邻座裁在画外)/.test(pc);
    if (sDir && pDir && sDir === pDir && sSize && pSize && sSize === pSize && sSolo === pSolo) return true;
  }
  return false;
}

/**
 * 扫描本章所有非作废非插入镜，统计底图覆盖率并分类未挂底图镜头：
 *   - direct_plate：所属场景有已审底图、无拆镜阻断、机位匹配且相邻镜未挂同一底图，可直接挂底图
 *   - neighbor_same_plate：机位虽匹配但相邻镜已挂同一已审底图，避免连续复用重置姿态，优先承接上镜尾帧或不绑底图
 *   - split_then_plate：所属场景有已审底图但本镜含多机位切换等阻断（plateBlocker 非空），需先拆镜再挂
 *   - other_angle：所属场景有已审底图、无阻断但本镜为未建底图的新角度/景别
 */
export function plateCoverageOfChapter(projectId, chapter, { shotsList = null } = {}) {
  const allShots = Array.isArray(shotsList) ? shotsList : Shots.list(projectId);
  const index = buildPlateSceneIndex(projectId, allShots);
  const chShots = allShots
    .filter((s) => s && s.chapter === chapter && !/obsolete|deleted/.test(String(s.status || '')) && s.mode !== 'ui_insert')
    .sort((a, b) => (Number(a.idx) || 0) - (Number(b.idx) || 0));
  let anchored = 0;
  const unanchored = [];
  for (let i = 0; i < chShots.length; i++) {
    const s = chShots[i];
    if (String(s.first_frame_path || '').trim()) { anchored++; continue; }
    const matching = sceneApprovedPlatesForShot(projectId, s, { _index: index });
    if (!matching.length) continue;
    const neighborPaths = new Set([
      i > 0 ? chShots[i - 1].first_frame_path : '',
      i + 1 < chShots.length ? chShots[i + 1].first_frame_path : '',
    ].map((x) => String(x || '').trim()).filter(Boolean));
    const safeMatching = matching.filter((p) => !neighborPaths.has(p.approved));
    const blocker = plateBlocker(s);
    const reason = blocker
      ? 'split_then_plate'
      : (cameraMatchesAnyPlate(s.camera, safeMatching)
        ? 'direct_plate'
        : (cameraMatchesAnyPlate(s.camera, matching) ? 'neighbor_same_plate' : 'other_angle'));
    unanchored.push({
      id: s.id,
      idx: s.idx,
      scene_name: s.scene_name || '',
      reason,
      blocker,
      matching_plates: matching.map((p) => ({ id: p.id, name: p.name })),
    });
  }
  return { chapter, total: chShots.length, anchored, unanchored };
}
