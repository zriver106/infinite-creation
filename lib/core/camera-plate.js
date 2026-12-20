// 机位底图（Andy 12-17：办公室「一会一个样」）：一个机位只定一张底图，同机位的镜都从这张图起首帧。
// 隔板、显示器、后排同事的人数、座位、发型、衣服都定在图里；后排同事另有一段固定文字（background），挂底图时写进画面，提示词照写。
// 存放：<项目>/frames/plates/<id>/plate.json ＋ 候选图。审过（approve）才能挂到镜上。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Shots } from './db.js';
import { projectDir } from './config.js';
import { resolveProjectPath } from './refs.js';
import { runFfmpeg } from './ffmpeg.js';
import { momentsOfShot, isCutBetween } from './shot-split.js';

export const PLATE_DIR = 'frames/plates';
export const MAX_TRIES = 3;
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

/** 把审过的底图挂到同机位的镜：首帧用这张图，机位统一成底图的机位，后排名单写进画面；提示词清空待重写，不接上一镜。dry 只报会怎样。 */
export function applyPlate(projectId, id, shotIds, { dry = false } = {}) {
  const p = getPlate(projectId, id); if (!p) throw fail('底图不存在', 'NOT_FOUND');
  if (!p.approved) throw fail('底图还没审过，不能挂');
  const applied = []; const skipped = [];
  for (const sid of shotIds || []) {
    const s = Shots.get(sid); const why = !s || s.project_id !== projectId ? '分镜不存在' : plateBlocker(s);
    if (why) { skipped.push({ shot_id: sid, idx: s && s.idx, why }); continue; }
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
