import { transitionOfRig, ensureCutSpace } from './shot-transition.js';
// 场景多视角（手册 13 号第六、八节；总导 11-28「先按这个迭代规则并入 IC 工作流」）：
// 每个地点：母本 → Blender 白模（四角俯视 O1–O4 + 平面/正/左/右正交 + 各镜机位单张）→ H3-Image 美术加工 → 逐张对白模审 → 统一调色 → 合成总图。
// 产物两种：「场景多视角总图」（每个地点一张）和「镜头机位场景图」（每镜一张），都在过审记录里登记了才算数，才会送进出片参考。
// 这里只放路径、机位表、过审记录、空间说明段这些纯计算 / 读写文件；跑 Blender、调 GPU、审图的编排在 lib/agent/scene-mv.js。
//
// 目录：<项目>/scene_master/<scene_id>/mv/
//   机位表.json          [{ id:'O1'|'S_<shotId8>', kind:'overview'|'shot', shot_id?, pos, eye, yaw, pitch, roll, lens_mm }]
//   白模/<id>/白模.png、深度.png、线稿.png；白模/平面图/白模.png 等正交视图
//   art/<id>.png          H3-Image 美术加工（未调色）
//   定稿/<id>.png         调色后的定稿（过审才进来）
//   总图.png              四角总览 + 平面图合成（3+2）
//   _审过记录.json         { overview:{ file, size, at }, shots:{ <shot_id>:{ id, file, size, cam, at } }, failed:{ <id>:说明 } }
import fs from 'node:fs';
import path from 'node:path';
import { sceneMasterDir, safeId, sceneMasterForAsset } from './scene-master.js';
import { yawDelta, bearing, hfovOf, wallSlots, rigOf } from './camera-rig.js';
import { orientationYaws } from './actor-orientation.js';

export const MV_ACCEPTED_FILE = '_审过记录.json';
export const MV_KIND = Object.freeze({ overview: 'scene_mv_overview', shot: 'shot_scene' });

export const mvDir = (projectId, sceneId) => path.join(sceneMasterDir(projectId), safeId(sceneId), 'mv');
export const mvRel = (sceneId, ...p) => ['scene_master', safeId(sceneId), 'mv', ...p].join('/');
export const shotCamId = (shotId) => 'S_' + String(shotId || '').slice(0, 8);

const arr = (x) => (Array.isArray(x) ? x : []);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r2 = (v) => Math.round(v * 100) / 100;

/** 母本里的高大实体（墙段、楼体、通高柱这类，高 ≥2 米、贴地）：总览机位不能落在里面，视线也不能穿过它。 */
function tallBoxes(M) {
  return arr(M.items).map((it) => it.box).filter((b) => Array.isArray(b) && b.length >= 6 && Math.abs(b[5] - b[2]) >= 2 && Math.min(b[2], b[5]) < 1)
    .map((b) => ({ x0: Math.min(b[0], b[3]), x1: Math.max(b[0], b[3]), y0: Math.min(b[1], b[4]), y1: Math.max(b[1], b[4]) }));
}
const inBox = (p, b, m = 0) => p[0] > b.x0 - m && p[0] < b.x1 + m && p[1] > b.y0 - m && p[1] < b.y1 + m;
const clearLine = (a, b, boxes) => { for (let i = 1; i < 40; i++) { const t = i / 40; const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; if (boxes.some((x) => inBox(q, x))) return false; } return true; };

/**
 * 四角俯视总览机位（O1 西南角望东北、O2 东南角望西北、O3 东北角望西南、O4 西北角望东南）。
 * 角落取「可走区域」的角，不取外框的角（大堂这类外框里包着电梯厅楼体、内墙的，外框的角会落在墙后）：
 * 在房间里按 0.5 米取点，去掉落在高大实体里或离它不到 0.5 米的点，取离外框那个角最近、且能直线看到可走区域中心的点；朝可走区域中心拍。
 * 高度：不高过吊顶下 0.3 米；房间高的抬到 0.4×层高。俯角按到中心的距离算，夹在 −18° 到 −40°。
 */
export function overviewCams(M) {
  const R = M.room || {}; const h = Number(R.h) || 3;
  const w = R.x1 - R.x0; const d = R.y1 - R.y0;
  const inset = clamp(Math.min(w, d) * 0.04, 0.4, 1.2);
  const eye = r2(clamp(Math.max(2.6, 0.4 * h), 1.6, h - 0.3));
  const boxes = tallBoxes(M);
  const free = [];
  for (let x = R.x0 + inset; x <= R.x1 - inset + 1e-6; x += 0.5) for (let y = R.y0 + inset; y <= R.y1 - inset + 1e-6; y += 0.5) if (!boxes.some((b) => inBox([x, y], b, 0.5))) free.push([x, y]);
  const c = free.length ? [free.reduce((a, p) => a + p[0], 0) / free.length, free.reduce((a, p) => a + p[1], 0) / free.length] : [(R.x0 + R.x1) / 2, (R.y0 + R.y1) / 2];
  const pickNear = (corner) => {
    const cand = (free.length ? free : [corner]).slice().sort((a, b) => Math.hypot(a[0] - corner[0], a[1] - corner[1]) - Math.hypot(b[0] - corner[0], b[1] - corner[1]));
    return cand.find((p) => clearLine(p, c, boxes)) || cand[0];
  };
  const corners = [['O1', '西南角望东北', [R.x0, R.y0]], ['O2', '东南角望西北', [R.x1, R.y0]], ['O3', '东北角望西南', [R.x1, R.y1]], ['O4', '西北角望东南', [R.x0, R.y1]]];
  return corners.map(([id, name, corner]) => {
    const pos = pickNear(corner);
    const dist = Math.hypot(c[0] - pos[0], c[1] - pos[1]);
    const pitch = -clamp(Math.atan2(eye - 0.8, dist * 0.55) * 180 / Math.PI, 18, 40);
    return { id, kind: 'overview', name: '总览·' + name, pos: pos.map(r2), eye, yaw: Math.round(bearing(pos, c)), pitch: Math.round(pitch), roll: 0, lens_mm: 18, angle: 'high' };
  });
}

/** 一镜的机位场景图机位：camera_rig.first（没有人，只出空场景）。 */
export function shotCam(shot, rig) {
  const transition = transitionOfRig(shot, rig);
  const f = rig && rig.first;
  if (!f || !Array.isArray(f.pos)) return null;
  return { id: shotCamId(shot.id), kind: 'shot', shot_id: shot.id, chapter: shot.chapter || '', idx: shot.idx, pos: f.pos, eye: f.eye, yaw: f.yaw, pitch: f.pitch || 0, roll: f.roll || 0, lens_mm: f.lens_mm || 28, ...(transition.type === 'cut' ? { scope: 'first', until_seconds: transition.at_seconds } : {}) };
}

// —— 过审记录 ——
export function loadAccepted(projectId, sceneId) {
  try { return JSON.parse(fs.readFileSync(path.join(mvDir(projectId, sceneId), MV_ACCEPTED_FILE), 'utf8')); } catch { return { overview: null, shots: {}, failed: {} }; }
}
export function saveAccepted(projectId, sceneId, rec) {
  const dir = mvDir(projectId, sceneId); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, MV_ACCEPTED_FILE), JSON.stringify(rec, null, 1));
}
/** 文件还在、大小和过审时记的一样，才算过审（图被换过就不算）。 */
function stillAccepted(projectId, e) {
  if (!e || !e.file) return null;
  const abs = path.join(sceneMasterDir(projectId), '..', e.file);
  try { return fs.statSync(abs).size === e.size ? abs : null; } catch { return null; }
}
/** 过审的多视角总图：{ abs, rel } 或 null。site=true 时还要站位验收过（送出片用；总导 11-28「参考图先交站位验收，再给出片用」）。 */
export function mvOverviewFor(projectId, sceneId, { site = false } = {}) {
  const e = loadAccepted(projectId, sceneId).overview;
  if (site && !(e && e.site_ok === true)) return null;
  const abs = stillAccepted(projectId, e);
  return abs ? { abs, rel: e.file } : null;
}
/** 过审的本镜机位场景图：{ abs, rel, cam } 或 null。site 同上。 */
export function mvShotImageFor(projectId, sceneId, shotId, { site = false } = {}) {
  const e = (loadAccepted(projectId, sceneId).shots || {})[shotId];
  if (site && !(e && e.site_ok === true)) return null;
  const abs = stillAccepted(projectId, e);
  return abs ? { abs, rel: e.file, cam: e.cam } : null;
}

/**
 * 站位验收（站位会话看过总图和各镜空场图后交结论）：items:[{ id:'overview'|<shot_id>, ok, note }]。
 * 过的标 site_ok；不过的标 site_ok=false、记退回意见（重出时带上），返回 { passed:[], rejected:[{ id, note }] }。
 */
export function setSiteCheck(projectId, sceneId, items) {
  const rec = loadAccepted(projectId, sceneId); rec.shots = rec.shots || {};
  const passed = []; const rejected = [];
  for (const it of arr(items)) {
    const e = it.id === 'overview' ? rec.overview : rec.shots[it.id];
    if (!e) continue;
    e.site_ok = it.ok === true; e.site_at = Date.now(); e.site_note = String(it.note || '').slice(0, 1000);
    (e.site_ok ? passed : rejected).push(e.site_ok ? it.id : { id: it.id, note: e.site_note });
  }
  saveAccepted(projectId, sceneId, rec);
  return { passed, rejected };
}

// —— 美术加工提示词 ——
/** 母本 finish（主材、档次、不能像、不画）→ 一段材质说明；桌面摆设这类随剧情变的不写（空场景）。 */
export function finishText(M) {
  const f = M.finish || {};
  if (typeof f === 'string') return f;
  const keep = Object.entries(f).filter(([k]) => !/^桌面|source|来源/.test(k));
  return keep.map(([k, v]) => k + '：' + v).join('；');
}

/**
 * H3-Image 美术加工的编辑指令（白模当 <Picture 1>；不喂材质参考图，材质写在这里）。
 * walls：按机位逐面写的墙和门窗（keyframe-rig.viewNote 的结果）；总览和单镜都用。
 */
/** 母本里标了圆形的件（名字写「圆」「直径」）：白模用方块拼近似，提示词要写明它们是圆的，不然模型画成方的。 */
export function roundHint(M) {
  const plain = (n) => String(n || '').replace(/（[^）]*）|\([^)]*\)/g, '').replace(/^[A-Z]{1,3}\d+[A-Z]?\s+/, '').replace(/^.*?(主桌|旁桌|门边桌|.{0,4}桌)·/, '$1').replace(/·/g, '').trim();
  // 编号不同、名字相同的同类件只列一次（八张桌的桌面 → 「桌面」「玻璃转盘」各一次）
  const names = [...new Set(arr(M.items).filter((it) => /圆|直径/.test(String(it.name || ''))).map((it) => plain(it.name).replace(/^.*(桌面|转盘|花艺台|吊灯)$/, (m, k) => (k === '桌面' ? 'round tabletops' : k === '转盘' ? 'glass lazy susans' : m))).filter(Boolean))];
  return names.length ? 'These are round in reality even where the block model approximates them with flat facets; draw them perfectly circular, never square: ' + names.slice(0, 6).join(', ') + '.' : '';
}

/** 母本里写了数量的件（「水晶吊灯 8 盏」这类）：提示词写明全屋一共几个，画面里只出现看得到的那几个。 */
export function countHint(M) {
  const out = [];
  const seen = new Set();
  for (const it of arr(M.items)) {
    const m = /^(.*?)\s*(\d+)\s*(盏|张|把|个|台|组|根|扇)/.exec(String(it.name || ''));
    if (!m) continue;
    const name = m[1].replace(/^[A-Z]{1,3}\d+[A-Z]?\s+/, '').trim(); if (!name || seen.has(name)) continue; seen.add(name);
    out.push(name + ': exactly ' + m[2] + ' in the whole room');
  }
  // 有座位表的（宴会厅）：桌数按座位分组算（总导 11-28：总图每个视角都不止 8 张桌）
  const tables = new Set(arr(M.seats).map((s) => s.table).filter(Boolean));
  if (tables.size) out.push('tables: exactly ' + tables.size + ' in the whole room, each with exactly the chairs shown in <Picture 1>');
  return out.length ? 'Counts from the scene plan (only the ones inside this view appear; never add more): ' + out.join('; ') + '.' : '';
}

/**
 * 画面里看得到的标志性陈设（背景墙、柜、屏风、端景、标志墙这类）照母本说明画出来（总导 11-28：牡丹厅北墙的牡丹背景墙没画出来）。
 * 说明取物件自己的 detail，没有就取同编号的说明条目。只列在视场里的。
 */
export function featureNote(M, cam) {
  const R = M.room || {}; const hf = hfovOf(cam.lens_mm || 28) / 2;
  const FEAT = /背景墙|标志墙|端景|屏风|挂画|壁画|酒水|备餐柜|酒柜|前台|花艺台/;
  const detailOf = (it) => it.detail || (arr(M.items).find((x) => x.id === String(it.id || '').replace(/[a-z]$/i, '') && x.detail) || {}).detail || '';
  const out = []; const seen = new Set();
  for (const it of arr(M.items)) {
    const nm = String(it.name || ''); if (!FEAT.test(nm) || /圆面近似|·/.test(nm)) continue;
    const c = centerOf(it); if (!c) continue;
    const base = cleanName(nm) || nm.replace(/（[^）]*）/g, ''); if (seen.has(base)) continue;
    const d = yawDelta(cam.yaw, bearing(cam.pos, c)); if (Math.abs(d) > hf) continue;
    seen.add(base);
    const where = d < -hf / 3 ? 'on the left of the frame' : d > hf / 3 ? 'on the right of the frame' : 'straight ahead in the background';
    const det = String(detailOf(it)).replace(/第\d+章[^；;]*[；;]?/g, '').slice(0, 90);
    out.push(base + (det ? '（' + det + '）' : '') + ' ' + where);
  }
  return out.length ? 'Preserve only the portions of these features visible in the white-model framing, at their stated positions; do not move, duplicate or bring cropped or hidden parts into view: ' + out.join('; ') + '.' : '';
}

/** Carry opening construction and visible state, not just its wall/name. */
export function openingDetailNote(M, cam) {
  const R = M.room || {};
  const halfFov = hfovOf(cam.lens_mm || 28) / 2;
  const yaw = cam.yaw * Math.PI / 180;
  const tangent = Math.tan(halfFov * Math.PI / 180);
  const visibleSegment = (a, b) => {
    if (![...a, ...b, ...cam.pos].every(Number.isFinite)) return false;
    const local = ([x, y]) => { const dx = x - cam.pos[0], dy = y - cam.pos[1]; return [dx * Math.cos(yaw) - dy * Math.sin(yaw), dx * Math.sin(yaw) + dy * Math.cos(yaw)]; };
    const [x0, z0] = local(a), [x1, z1] = local(b);
    let lo = 0, hi = 1;
    // Clip the actual wall interval against the three half-planes of the view.
    // A bounding circle overestimates long windows seen along their own wall.
    for (const [f0, f1] of [[z0 - 1e-6, z1 - 1e-6], [z0 * tangent - x0, z1 * tangent - x1], [z0 * tangent + x0, z1 * tangent + x1]]) {
      if (f0 < 0 && f1 < 0) return false;
      if (f0 < 0) lo = Math.max(lo, f0 / (f0 - f1));
      else if (f1 < 0) hi = Math.min(hi, f0 / (f0 - f1));
    }
    return lo <= hi;
  };
  const notes = [];
  for (const o of arr(M.openings)) {
    if (!o.detail || !Number.isFinite(Number(o.from)) || !Number.isFinite(Number(o.to))) continue;
    const endpoints = { north: [[Number(o.from), R.y1], [Number(o.to), R.y1]], south: [[Number(o.from), R.y0], [Number(o.to), R.y0]], east: [[R.x1, Number(o.from)], [R.x1, Number(o.to)]], west: [[R.x0, Number(o.from)], [R.x0, Number(o.to)]] }[o.side];
    if (!endpoints || !visibleSegment(...endpoints)) continue;
    notes.push(o.side + ' wall, ' + (o.name || o.kind || 'opening') + ': ' + String(o.detail).replace(/[\x00-\x1f]/g, ' ').slice(0, 600));
  }
  return notes.length ? 'For openings visible in the white model, preserve these construction and state details, including door leaves, handles, curtains and exterior view; do not add openings outside the framing. A door swing direction or fully-open limit describes its construction, not its current open/closed state: keep the white-model state unless an explicit current scene state overrides it. Details: ' + notes.join('; ') + '.' : '';
}

/** 本机位画左 / 画右 / 背景各有哪些家具（按几何算，美术和审图都用；大堂 O3 前台被画到近景中央）。 */
export function layoutNote(M, cam) {
  const fc = frameContents(M, cam);
  const pick = (k) => fc[k].filter((x) => !x.wall).map((x) => x.en);
  const parts = [];
  if (pick('left').length) parts.push('on the left of the frame: ' + pick('left').join(', '));
  if (pick('back').length) parts.push('in the middle distance / background: ' + pick('back').join(', '));
  if (pick('right').length) parts.push('on the right of the frame: ' + pick('right').join(', '));
  return parts.length ? 'Furniture positions in this view (keep them exactly there): ' + parts.join('; ') + '.' : '';
}

export function artPrompt(M, { walls = '', closeUp = false, layout = '', features = '' } = {}) {
  return [
    closeUp ? 'Keep the exact close framing of <Picture 1>; do not zoom out and do not show more of the room than <Picture 1> shows.' : '',
    'Edit <Picture 1>: it is a plain 3D block model (white model) of an empty interior: ' + (M.name || '') + '.',
    'Turn it into a photorealistic photograph of that place, taken with a full-frame camera from exactly the same camera position and angle.',
    'Keep the geometry exactly: every wall, window, door, table, chair, counter, column, light and ceiling element stays in the same place with the same size, count and facing; add and remove nothing; do not move the camera.',
    'Only replace the flat colors with real materials and physically plausible lighting consistent with the specified scene and time of day; do not introduce daylight or extra windows as a default. Materials and finish (keep to these): ' + finishText(M) + '.',
    layout,
    features,
    roundHint(M),
    countHint(M),
    'Nobody in the room, no text, no logos, no signs with readable words.',
    walls,
  ].filter(Boolean).join(' ');
}

/** 实墙补窗的二次编辑（手册 13 号第六节第 6 条）：只把实墙上多出的窗抹成实墙，窗墙保留。 */
export function wallFixPrompt(M, cam) {
  const sides = { north: 'north', south: 'south', east: 'east', west: 'west' };
  const isWin = (o) => o.kind === 'window' || /窗|幕墙/.test(o.name || '');
  const win = new Set(arr(M.openings).filter(isWin).map((o) => o.side));
  const hf = hfovOf(cam.lens_mm || 28) / 2; const R = M.room || {};
  const mid = { north: [(R.x0 + R.x1) / 2, R.y1], south: [(R.x0 + R.x1) / 2, R.y0], east: [R.x1, (R.y0 + R.y1) / 2], west: [R.x0, (R.y0 + R.y1) / 2] };
  const inView = Object.keys(sides).filter((s) => Math.abs(yawDelta(cam.yaw, bearing(cam.pos, mid[s]))) <= hf + 25);
  const solid = inView.filter((s) => !win.has(s)); const keep = inView.filter((s) => win.has(s));
  if (!solid.length) return '';
  return 'Edit <Picture 1>: the ' + solid.join(' and ') + ' wall' + (solid.length > 1 ? 's are' : ' is') + ' solid; any window or outdoor view on ' + (solid.length > 1 ? 'them' : 'it') + ' must not exist: replace it with continuous solid wall matching the surrounding wall. '
    + (keep.length ? 'Keep the windows on the ' + keep.join(' and ') + ' wall exactly as they are. ' : '')
    + 'Keep everything else exactly unchanged: camera, framing, furniture, doors, light.';
}

// —— 空间说明段（出片提示词用；手册 13 号第八节）——
const COMPASS_ZH = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
const COMPASS_EN = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const compassIdx = (yaw) => Math.round((((Number(yaw) || 0) % 360) + 360) % 360 / 45) % 8;
const SIDE_ZH = { north: '北墙', south: '南墙', east: '东墙', west: '西墙' };

/** 物件名去掉括号说明和「·桌面」这类部件后缀；圆面近似、桌脚之类部件不单列。 */
export function cleanName(n) {
  const s = String(n || '');
  if (/圆面近似|桌脚|·桌面|·玻璃转盘|·插花|^插花|^椅|^座位|^凳/.test(s)) return '';
  if (/[东南西北]墙|幕墙|楼体|墙（|墙\(|墙$/.test(s) && !/标志墙|背景墙|端景/.test(s)) return '';   // 墙段由墙的说明负责，不当家具列   // 单把椅子太碎，不单列
  // 去括号说明、部件后缀；开头的编号（T7、F01 这类）不进提示词：「T1 主桌」→「主桌」，「T4 中排西」→「中排西桌」
  let t = s.replace(/（[^）]*）|\([^)]*\)/g, '').replace(/·.*$/, '').trim();
  const coded = /^[A-Z]{1,3}\d+[A-Z]?\s+/.test(t);
  t = t.replace(/^[A-Z]{1,3}\d+[A-Z]?\s+/, '').trim();
  t = t.replace(/\s+[A-Z]{1,3}\d+[A-Z]?$/, '').trim();   // 结尾的编号（「电梯 F16」）也去掉
  if (coded && /^T\d/.test(s) && !/桌/.test(t)) t += '桌';
  return t;
}
const centerOf = (it) => (Array.isArray(it.center) ? it.center : Array.isArray(it.box) && it.box.length >= 6 ? [(it.box[0] + it.box[3]) / 2, (it.box[1] + it.box[4]) / 2] : null);

/** 机位在房间里的方位词：站在哪个功能区（母本 zones 有框的），否则按九宫格说「西南角 / 南侧 / 中央」。 */
/** 区域名去掉括号说明（里面常有宽度、坐标这类数字）。 */
export const zoneName = (z) => String((z && (z.name || z.id)) || '').replace(/（[^）]*）|\([^)]*\)/g, '').replace(/\d+(\.\d+)?\s*(米|m)?/g, '').trim();

/** 成组工位（母本 workstations）和玻璃办公室（母本 office）也算家具：给出中心点和名字。 */
function groupFixtures(M) {
  const out = [];
  const ws = M.workstations;
  if (ws && Array.isArray(ws.rows) && Array.isArray(ws.cols)) for (const r of ws.rows) for (const c of ws.cols) out.push({ c: [Number(c.x), Number(r.y)], name: '工位', en: 'a low-partition workstation', ws: true });
  if (M.office && typeof M.office.x0 === 'number') out.push({ c: [(M.office.x0 + M.office.x1) / 2, (M.office.y0 + M.office.y1) / 2], name: String(M.office.name || '玻璃办公室').replace(/（[^）]*）/g, ''), en: 'the glass office' });
  return out;
}

export function placeOf(M, pos) {
  const z = arr(M.zones).find((z0) => [z0.x0, z0.y0, z0.x1, z0.y1].every((v) => typeof v === 'number') && pos[0] >= z0.x0 && pos[0] <= z0.x1 && pos[1] >= z0.y0 && pos[1] <= z0.y1);
  const R = M.room || {}; const w = R.x1 - R.x0; const d = R.y1 - R.y0;
  const ns = pos[1] < R.y0 + d / 3 ? '南' : pos[1] > R.y1 - d / 3 ? '北' : '';
  const ew = pos[0] < R.x0 + w / 3 ? '西' : pos[0] > R.x1 - w / 3 ? '东' : '';
  const grid = ns && ew ? ew + ns + '角' : (ns || ew) ? (ns || ew) + '侧' : '中央';
  const gridEn = ns && ew ? ({ 南: 'south', 北: 'north' }[ns]) + '-' + ({ 西: 'west', 东: 'east' }[ew]) + ' corner' : (ns || ew) ? ({ 南: 'south', 北: 'north', 西: 'west', 东: 'east' }[ns || ew]) + ' side' : 'middle';
  const zn = z ? zoneName(z) : '';
  return { zh: '房间' + grid + (zn ? '的' + zn : ''), en: 'the ' + gridEn + ' of the room' + (zn ? ' (' + zn + ')' : '') };
}

/** 高度和俯仰的说法；平视只在分镜写了平视时才说（angle='eye'）。 */
export function heightWords(cam, angle = '') {
  const p = Number(cam.pitch) || 0; const e = Number(cam.eye) || 1.5;
  if (p <= -25) return { zh: '高机位俯拍', en: 'high camera looking down steeply' };
  if (p <= -10) return { zh: (e >= 2 ? '高机位' : '约人眼高度') + '，略俯', en: (e >= 2 ? 'high camera' : 'about eye height') + ', tilted slightly down' };
  if (p >= 10) return { zh: '低机位仰拍', en: 'low camera looking up' };
  if (p >= 5) return { zh: (e <= 1.2 ? '低机位' : '约人眼高度') + '，略仰', en: (e <= 1.2 ? 'low camera' : 'about eye height') + ', tilted slightly up' };
  if (angle === 'eye') return { zh: '平视', en: 'level camera' };
  return e <= 1.2 ? { zh: '低机位', en: 'low camera' } : e >= 2 ? { zh: '高机位', en: 'high camera' } : { zh: '约人眼高度', en: 'about eye height' };
}

/**
 * 按水平偏角把母本分到画左 / 画右 / 中部方向 / 镜头背后；back 是历史字段名，不代表物体深度或可见性。
 * 返回 { left:[], right:[], back:[], behind:[]（背后 ≥120°）, off:[]（画框两侧之外） }，每项 { zh, en }。
 */
export function frameContents(M, cam, { maxPer = 3 } = {}) {
  const hf = hfovOf(cam.lens_mm || 28) / 2; const R = M.room || {};
  const out = { left: [], right: [], back: [], behind: [], off: [] };
  const slot = (d) => (Math.abs(d) >= 120 ? 'behind' : Math.abs(d) > hf + 20 ? 'off' : d < -hf / 3 ? 'left' : d > hf / 3 ? 'right' : 'back');
  const isWin = (o) => o.kind === 'window' || /窗|幕墙/.test(o.name || '');
  if (!M.exterior) {
    const mid = { north: [(R.x0 + R.x1) / 2, R.y1], south: [(R.x0 + R.x1) / 2, R.y0], east: [R.x1, (R.y0 + R.y1) / 2], west: [R.x0, (R.y0 + R.y1) / 2] };
    const slots = wallSlots(M, cam); const wallSlot = (side) => slots[side];
    for (const side of ['north', 'east', 'south', 'west']) {
      const os = arr(M.openings).filter((o) => o.side === side);
      const wins = os.filter(isWin); const doors = os.filter((o) => !isWin(o));
      const m = 0.8; const near = (b) => (side === 'north' || side === 'south' ? Math.abs(b[4] - b[1]) < 1.0 : Math.abs(b[3] - b[0]) < 1.0) && (side === 'north' ? Math.max(b[1], b[4]) > R.y1 - m : side === 'south' ? Math.min(b[1], b[4]) < R.y0 + m : side === 'east' ? Math.max(b[0], b[3]) > R.x1 - m : Math.min(b[0], b[3]) < R.x0 + m);
      const curtain = arr(M.items).some((it) => /幕墙/.test(it.name || '') && Array.isArray(it.box) && it.box.length >= 6 && near(it.box));
      if (curtain && !wins.length) {
        out[wallSlot(side)].push({ zh: SIDE_ZH[side] + '（通高玻璃幕墙' + (doors.length ? '，' + doors.map((o) => o.name).join('、') : '') + '）', en: 'the ' + side + ' wall (full-height glass curtain wall' + (doors.length ? ' with ' + doors.map((o) => 'the ' + o.name).join(' and ') : '') + ')', wall: side, win: true });
        continue;
      }
      const zhDesc = SIDE_ZH[side] + (wins.length ? '（' + wins.map((o) => o.name).join('、') + '）' : '（实墙' + (doors.length ? '，只有' + doors.map((o) => o.name).join('、') : '，没有窗') + '）');
      const enDesc = 'the ' + side + ' wall' + (wins.length ? ' with its windows' : ' (solid wall, no window' + (doors.length ? '; only ' + doors.map((o) => (o.name ? 'the ' + o.name : 'a door')).join(' and ') : '') + ')');
      out[wallSlot(side)].push({ zh: zhDesc, en: enDesc, wall: side, win: wins.length > 0 });
    }
  }
  // 家具：按到机位的距离由近到远，同名只列一次
  const seen = new Set();
  const items = arr(M.items).map((it) => ({ it, c: centerOf(it), name: cleanName(it.name) })).filter((x) => x.c && x.name && !/^MUL|^UPW|^AC\d/.test(x.it.id || ''))
    .sort((a, b) => Math.hypot(a.c[0] - cam.pos[0], a.c[1] - cam.pos[1]) - Math.hypot(b.c[0] - cam.pos[0], b.c[1] - cam.pos[1]));
  for (const { it, c, name } of items) {
    if (seen.has(name)) continue; seen.add(name);
    const s = slot(yawDelta(cam.yaw, bearing(cam.pos, c)));
    if (s === 'behind' || s === 'off') continue;
    if (out[s].filter((x) => !x.wall).length >= maxPer) continue;
    out[s].push({ zh: name, en: name, id: it.id });
  }
  // 成组工位按画左 / 画右 / 背景各说一次「工位」，玻璃办公室单列
  for (const g of groupFixtures(M)) {
    const s = slot(yawDelta(cam.yaw, bearing(cam.pos, g.c)));
    if (s === 'behind' || s === 'off') continue;
    const key = s + ':' + g.name; if (seen.has(key)) continue; seen.add(key);
    out[s].push({ zh: g.ws ? '低隔断工位' : g.name, en: g.ws ? 'low-partition workstations' : g.en });
  }
  return out;
}

const zoneAt = (M, p) => { const z = arr(M.zones).find((z0) => [z0.x0, z0.y0, z0.x1, z0.y1].every((v) => typeof v === 'number') && p.x >= z0.x0 && p.x <= z0.x1 && p.y >= z0.y0 && p.y <= z0.y1); return z ? zoneName(z) : ''; };

/**
 * 人物相对镜头的朝向和画面位置（总导 11-28：EP16 第 25 镜机位定的是侧背对镜头，提示词写成三分之二侧脸，同桌空座又没写死，模型补出第二个同一人）。
 * yaw 只表示身体占位朝向，不表示独立头部转向或眼神目标。位置仅为横向投影，不证明垂直入画或无遮挡。
 */
export function personFacing(cam, p) {
  if (!cam || !Array.isArray(cam.pos) || typeof p.x !== 'number') return null;
  const toCam = bearing([p.x, p.y], cam.pos);
  const d = yawDelta(toCam, Number(p.yaw) || 0);
  const ad = Math.abs(d);
  // 平面透视导数的符号相对人物视线射线求解，而非相机主轴。
  // 偏轴人物向消失点移动时，朝向可以与画面投影左右相反。
  // 不含独立头眼/身体高度；滚转会混合横纵投影，此处不猜左右。
  const rolled = Math.abs(Number(cam.roll) || 0) > 1e-6;
  const headingProjection = Math.sin(yawDelta(bearing(cam.pos, [p.x, p.y]), Number(p.yaw) || 0) * Math.PI / 180);
  const toRight = headingProjection > 0;
  const directionKnown = !rolled && Math.abs(headingProjection) > 1e-6;
  const kind = ad <= 15 ? 'front' : ad <= 120 ? 'side' : 'back';
  const viewZh = ad <= 15 ? '身体近正面对镜头' : ad < 75 ? '身体斜前侧对镜头' : ad <= 105 ? '身体侧面对镜头' : ad < 165 ? '身体斜后侧对镜头' : '身体背对镜头';
  const viewEn = ad <= 15 ? 'body nearly facing the camera' : ad < 75 ? 'body seen obliquely from the front' : ad <= 105 ? 'body seen in profile' : ad < 165 ? 'body seen in an oblique back view' : 'body with its back to the camera';
  const zh = viewZh + (directionKnown && ad > 15 && ad < 165 ? '，身体朝向平面投影偏画面' + (toRight ? '右' : '左') : '');
  const en = viewEn + (directionKnown && ad > 15 && ad < 165 ? ', body heading in plan-view perspective projects toward frame ' + (toRight ? 'right' : 'left') : '');
  const hf = hfovOf(cam.lens_mm || 28) / 2; const dd = yawDelta(cam.yaw, bearing(cam.pos, [p.x, p.y]));
  const where = Math.abs(dd) > hf ? null : dd < -hf / 3 ? ['画面左侧', 'on the left of the frame'] : dd > hf / 3 ? ['画面右侧', 'on the right of the frame'] : ['画面中间', 'in the middle of the frame'];
  return { kind, zh, en, whereZh: !rolled && where ? where[0] : '', whereEn: !rolled && where ? where[1] : '', ...(rolled ? { placementUnknown: true } : {}) };
}

/** Separate authored upper-body/head headings from the legacy lower-body basis.
 * Missing head/gaze remain unknown even if the neutral proxy follows the torso. */
export function personOrientationFacing(cam, p) {
  if (!p.orientation || !Object.keys(p.orientation).length) return null;
  const y = orientationYaws(p), o = p.orientation;
  const base = personFacing(cam, p), torso = personFacing(cam, { ...p, yaw: y.torso }), head = personFacing(cam, { ...p, yaw: y.head });
  if (!base || !torso || !head) return null;
  const zh = ['下身基准：' + base.zh.replaceAll('身体', '下身'),
    Object.hasOwn(o, 'torso_yaw') ? '上身：' + torso.zh.replaceAll('身体', '上身') : '上身未另行核定，粗模沿下身基准',
    Object.hasOwn(o, 'head_yaw') ? '头部：' + head.zh.replaceAll('身体', '头部') : '头部未另行核定，鼻子仅为随上身的中性占位',
    o.gaze ? '目光目标：' + o.gaze.role + '的脸；不据此改变上身或头部方向' : '目光目标未指定，不从身体或头部推断'];
  const en = ['lower-body basis: ' + base.en.replaceAll('body', 'lower body'),
    Object.hasOwn(o, 'torso_yaw') ? 'upper torso: ' + torso.en.replaceAll('body', 'upper torso') : 'upper torso not separately authored; proxy follows the lower-body basis',
    Object.hasOwn(o, 'head_yaw') ? 'head: ' + head.en.replaceAll('body', 'head') : 'head direction not separately authored; nose is a neutral proxy following the torso',
    o.gaze ? 'gaze target: ' + o.gaze.role + '\'s face; do not turn the torso or head automatically to match this target' : 'gaze target unspecified; do not infer it from body or head heading'];
  return { zh: zh.join('；'), en: en.join('; '), placementUnknown: base.placementUnknown === true,
    parts: { base: base.kind, torso: Object.hasOwn(o, 'torso_yaw') ? torso.kind : null, head: Object.hasOwn(o, 'head_yaw') ? head.kind : null } };
}

/** 人物的世界位置与身体朝向；不从附近人物猜测眼神/对话目标。 */
export function personAnchor(M, p) {
  // 吊在头顶的（吊灯、灯带、吊顶）不当锚点
  const overhead = (it) => /吊灯|灯带|吊顶|天花/.test(String(it.name || '')) || (Array.isArray(it.box) && it.box.length >= 6 && Math.min(it.box[2], it.box[5]) >= 2.0);
  const items = [...arr(M.items).filter((it) => !overhead(it)).map((it) => ({ c: centerOf(it), name: cleanName(it.name) })).filter((x) => x.c && x.name), ...groupFixtures(M).map((g) => ({ c: g.c, name: g.ws ? '工位' : g.name, en: g.en }))];
  let best = null; let bd = 1e9;
  for (const x of items) { const dd = Math.hypot(x.c[0] - p.x, x.c[1] - p.y); if (dd < bd) { bd = dd; best = x; } }
  // 站位表给了座位：直接说坐在哪张桌（「坐在主桌」），不找最近的物件
  if (p.table) {
    const it = arr(M.items).find((x) => String(x.name || '').startsWith(p.table + ' '));
    const nm = it ? cleanName(it.name) : p.table + ' 桌';
    const seats = arr(M.seats).filter((s) => s.table === p.table && Array.isArray(s.at));
    const c = (it && centerOf(it)) || (seats.length ? [seats.reduce((n, s) => n + s.at[0], 0) / seats.length, seats.reduce((n, s) => n + s.at[1], 0) / seats.length] : null);
    best = { name: nm, en: nm, seatOf: true, c }; bd = 0;
  }
  const ci = compassIdx(p.yaw);
  if (best && best.seatOf) {
    const sit = p.pose !== 'stand';
    const side = best.c && Math.hypot(p.x - best.c[0], p.y - best.c[1]) > 0.01 ? compassIdx(bearing(best.c, [p.x, p.y])) : null;
    return {
      zh: (sit ? '坐在' : '站在') + best.name + (side == null ? (sit ? '' : '旁') : '的世界' + COMPASS_ZH[side] + '侧') + '，身体朝向世界' + COMPASS_ZH[ci],
      en: (sit ? 'seated at ' : 'standing at ') + (side == null ? best.en : 'the world-' + COMPASS_EN[side] + ' side of ' + best.en) + ', body heading world-' + COMPASS_EN[ci],
    };
  }
  return {
    zh: (best && bd <= 2.5 ? (best.name === '工位' ? (p.pose === 'sit' ? '坐在工位上' : '站在工位旁') : '在' + best.name + '旁') : '在' + placeOf(M, [p.x, p.y]).zh) + (zoneAt(M, p) ? '，' + zoneAt(M, p) + '里' : '') + '，身体朝向世界' + COMPASS_ZH[ci],
    en: (best && bd <= 2.5 ? (best.name === '工位' ? (p.pose === 'sit' ? 'seated at a workstation' : 'standing by a workstation') : 'beside ' + (best.en || best.name)) : 'in ' + placeOf(M, [p.x, p.y]).en) + (zoneAt(M, p) ? ' (' + zoneAt(M, p) + ')' : '') + ', body heading world-' + COMPASS_EN[ci],
  };
}

/**
 * 出片提示词里的那一段空间说明（总导 11-28 定的格式）。坐标数字、P 编号、角度数一律不写，只写方位字；
 * 只写画面里看得到的门窗，镜头背后的墙明写「镜头背后是 X，画面中不出现」。
 * refs：{ overview:'__MINIMAX_H3_REF_k__', shot:'__MINIMAX_H3_REF_m__' | '' }；people：camera_rig.people 里的剧中人物（role 不是 bg）。
 * 返回 { zh, en }：en 进提示词（本项目提示词是英文），zh 给人看、写规则书例子。
 */
export function spaceParagraph(M, cam, { refs = {}, people = [], angle = '', blocking = null, names = null } = {}) {
  const fc = frameContents(M, cam);
  const pl = placeOf(M, cam.pos); const hw = heightWords(cam, angle);
  const ci = compassIdx(cam.yaw);
  const list = (xs, k) => xs.map((x) => x[k]).join(k === 'zh' ? '、' : ', ');
  const cast = people.filter((p) => p && p.role && p.role !== 'bg' && typeof p.x === 'number');
  const zh = [];
  const en = [];
  if (refs.overview) {
    zh.push('参考图 ' + refs.overview + ' 是' + (M.name || '') + '的多视角总图，只用来确定空间布局，不要在画面中出现拼图、分格或文字。');
    en.push(refs.overview + ' is the multi-view overview sheet of this location: use it only to fix the spatial layout; no collage, no panels and no text in the video.');
  }
  if (refs.shot) {
    zh.push('参考图 ' + refs.shot + ' 是本镜机位看到的场景。');
    en.push(refs.shot + ' is the empty set exactly as this camera sees it.');
  }
  zh.push('以下东南西北是场地世界方位；画面左右是观众所见，不能当作人物本人左右。身体朝向不指定头部或眼神，独立转头、看向和本人左右手动作按分镜执行。人物与家具的横向位置和远近层次只是平面投影估计；视场边缘、俯仰、滚转和实体遮挡须核实际同机位图，不保证脸手或物件可见。');
  en.push('Compass directions below are world directions; frame left/right are viewer-relative, never anatomical left/right. Body heading does not specify head orientation or gaze; follow the shot action for head turns, look targets and anatomical hand actions. Horizontal placement and rough distance of people and furniture are plan-view estimates only. Verify frame edges, pitch, roll and solid occlusion in the actual same-camera image; these estimates do not prove face, hand or object visibility.');
  zh.push('镜头位于' + pl.zh + '，朝向' + COMPASS_ZH[ci] + '，' + hw.zh + '。');
  en.push('The camera stands in ' + pl.en + ', facing ' + COMPASS_EN[ci] + ', ' + hw.en + '.');
  if (fc.left.length) { zh.push('画面左侧是' + list(fc.left, 'zh') + '。'); en.push('On the left of the frame: ' + list(fc.left, 'en') + '.'); }
  if (fc.right.length) { zh.push('画面右侧是' + list(fc.right, 'zh') + '。'); en.push('On the right of the frame: ' + list(fc.right, 'en') + '.'); }
  if (fc.back.length) { zh.push('画面中部方向是' + list(fc.back, 'zh') + '。'); en.push('In the direction of the frame center: ' + list(fc.back, 'en') + '.'); }
  const offWalls = fc.off.filter((x) => x.wall);
  if (offWalls.length) {
    zh.push(offWalls.map((x) => x.zh).join('、') + '在画框两侧之外，画面中不出现。');
    en.push(offWalls.map((x) => x.en).join(' and ').replace(/^the/, 'The') + (offWalls.length > 1 ? ' are' : ' is') + ' outside the frame to the side; never show ' + (offWalls.length > 1 ? 'them' : 'it') + '.');
  }
  const behindWalls = fc.behind.filter((x) => x.wall);
  if (behindWalls.length) {
    zh.push('镜头背后是' + behindWalls.map((x) => x.zh).join('、') + '，画面中不出现。');
    en.push('Behind the camera is ' + behindWalls.map((x) => x.en).join(' and ') + '; it never appears in the frame.');
  }
  for (const p of cast) {
    const a = personAnchor(M, p); const f = personFacing(cam, p);
    const orientation = personOrientationFacing(cam, p);
    if (orientation) { a.zh = a.zh.replace('身体朝向', '身体/下身基准朝向'); a.en = a.en.replace('body heading', 'body/lower-body basis heading'); }
    const dep = depthOf(cam, p);
    zh.push(p.role + a.zh + (f ? '，' + (orientation?.zh || f.zh) + (f.placementUnknown ? '，滚转后的画面位置须按实际投影核对' : f.whereZh ? '，在' + f.whereZh + '，' + dep.zh : '，在画外') : '') + '。');
    en.push(p.role + ' is ' + a.en + (f ? ', ' + (orientation?.en || f.en) + (f.placementUnknown ? ', frame placement requires checking the actual rolled projection' : f.whereEn ? ', ' + f.whereEn + ', ' + dep.en : ', outside the frame') : '') + '.');
  }
  // 桌心仅通过横向视场筛选；整桌的座位配置不等于画内可见人数。
  if (blocking) {
    const t = tablesInView(M, cam);
    const emptyHere = arr(blocking.empty).filter((e) => t.some((x) => x.id === e.table));
    if (emptyHere.length) {
      const by = new Map(); for (const e of emptyHere) by.set(e.table, (by.get(e.table) || 0) + 1);
      zh.push([...by].map(([id, n]) => (t.find((x) => x.id === id) || {}).zh + '有 ' + n + ' 个空座，椅子空着').join('；') + '。');
      en.push([...by].map(([id, n]) => (t.find((x) => x.id === id) || {}).en + ' has ' + n + ' empty seat' + (n > 1 ? 's' : '') + (n > 1 ? ', the chairs stay empty' : ', the chair stays empty')).join('; ') + '.');
    }
    const cr = blocking.crowd;
    if (cr && t.length) {
      // seated_per_table 是每桌总人数（含有名人物），扣掉站位表里坐这桌的有名人物；per_table / tables 已经不含有名人物
      const named = (tid) => arr(blocking.people).filter((p) => p.table === tid && p.pose !== 'stand').length;
      const per = (x) => (cr.seated_per_table && cr.seated_per_table[x.id] != null ? Math.max(0, Number(cr.seated_per_table[x.id]) - named(x.id)) : Number((cr.tables && cr.tables[x.id] != null) ? cr.tables[x.id] : cr.per_table || 0));
      const bg = t.reduce((n, x) => n + per(x), 0);
      zh.push('桌心落在横向视角范围内的 ' + t.length + ' 张桌，按权威站位共配置约 ' + bg + ' 名背景人物（不含站位表具名人物）；这是整桌世界人数，不是画内可见人数。仅呈现实际视场内且未被遮挡的部分，不为凑人数移人、补人或移动空椅。');
      en.push('The centers of ' + t.length + ' tables fall within the horizontal viewing angle. Their authoritative whole-table allocation totals about ' + bg + ' background people, excluding named blocking characters; this is world occupancy, not a visible head count. Show only portions actually in view and unoccluded; never move or add people or move empty chairs to meet this count.');
    } else if (cr && cr.total != null && String(cr.total).trim()) {
      // 没有桌位的地点（大堂这类）：站位表给的整场人数范围
      zh.push('整个场地背景约 ' + cr.total + ' 人（不含上面写到的人物），只在画面里看得到的位置出现。');
      en.push('About ' + cr.total + ' background people in the whole place besides the people named above; only those inside this view appear.');
    }
  }
  return { zh: zh.join(''), en: toEnglishNames(en.join(' '), names).replace(/(^|\. )([a-z])/g, (m, a, b) => a + b.toUpperCase()), facings: cast.map((p) => ({ role: p.role, ...(personFacing(cam, p) || {}), ...(personOrientationFacing(cam, p) ? { orientationParts: personOrientationFacing(cam, p).parts } : {}) })) };
}

/** 地面距离的粗略远近分档，不是光轴深度、景别或遮挡判定。 */
export function depthOf(cam, p) {
  const d = Math.hypot(p.x - cam.pos[0], p.y - cam.pos[1]);
  return d < 3 ? { zh: '按地面距离约属近处', en: 'roughly in the near distance by ground distance' } : d < 8 ? { zh: '按地面距离约属中等远近', en: 'roughly at an intermediate ground distance' } : { zh: '按地面距离约属远处', en: 'roughly in the far distance by ground distance' };
}

/** 母本座位按桌分组，桌心在横向视场里的桌（宴会厅这类有 seats 的场景）。 */
export function tablesInView(M, cam) {
  const g = new Map();
  for (const s of arr(M.seats)) { if (!s.table || !Array.isArray(s.at)) continue; const t = g.get(s.table) || { id: s.table, xs: 0, ys: 0, n: 0 }; t.xs += s.at[0]; t.ys += s.at[1]; t.n++; g.set(s.table, t); }
  const hf = hfovOf(cam.lens_mm || 28) / 2; const out = [];
  for (const t of g.values()) {
    const c = [t.xs / t.n, t.ys / t.n];
    if (Math.abs(yawDelta(cam.yaw, bearing(cam.pos, c))) > hf) continue;
    const it = arr(M.items).find((x) => String(x.name || '').startsWith(t.id + ' '));
    const nm = it ? cleanName(it.name) : '';
    out.push({ id: t.id, c, zh: nm || t.id + ' 桌', en: nm || 'table ' + t.id });
  }
  return out;
}

/** 空间段英文版里的中文名（地点、家具、人名）按译名表换成英文；表里没有的留原样。 */
export function toEnglishNames(text, names) {
  if (!names || typeof names !== 'object') return text;
  const keys = Object.keys(names).filter((k) => k && names[k]).sort((a, b) => b.length - a.length);
  let t = String(text);
  for (const k of keys) t = t.split(k).join(names[k]);
  return t;
}

/** 空间段里会出现的中文名：家具、区域、门窗、桌名、人名（给译名表用）。 */
export function namesToTranslate(M, roles = []) {
  const set = new Set();
  for (const it of arr(M.items)) { const n = cleanName(it.name); if (n) set.add(n); }
  for (const z of arr(M.zones)) { const n = zoneName(z); if (n) set.add(n); }
  for (const o of arr(M.openings)) if (o.name) set.add(o.name);
  for (const r of roles) if (r && r !== 'bg') set.add(r);
  return [...set].filter((s) => /[一-鿿]/.test(s));
}
export const namesFile = (projectId, sceneId) => path.join(mvDir(projectId, sceneId), 'names_en.json');
export function loadNamesEn(projectId, sceneId) { try { return JSON.parse(fs.readFileSync(namesFile(projectId, sceneId), 'utf8')); } catch { return {}; } }
/** 补齐译名表（缺的才请大模型译，译过的缓存在 mv/names_en.json）。chat：(messages) => Promise<{ content }>。 */
export async function ensureNamesEn(projectId, sceneId, M, roles, chat) {
  const have = loadNamesEn(projectId, sceneId);
  const need = namesToTranslate(M, roles).filter((n) => !have[n]);
  if (!need.length || !chat) return have;
  const r = await chat([{ role: 'system', content: '你是影视美术翻译。只输出 JSON 对象。' }, { role: 'user', content: '把这些中文名译成简短的英文（地点、家具、区域用普通英文名词短语；人名用汉语拼音，姓在前，首字母大写，例如「江澈」译成「Jiang Che」）。只输出 JSON 对象 {"中文":"English"}：\n' + JSON.stringify(need) }]);
  let got = {};
  try { const m = String((r && r.content) || '').match(/\{[\s\S]*\}/); got = m ? JSON.parse(m[0]) : {}; } catch { got = {}; }
  const merged = { ...have };
  for (const k of need) if (typeof got[k] === 'string' && got[k].trim() && !/[一-鿿]/.test(got[k])) merged[k] = got[k].trim();
  fs.mkdirSync(mvDir(projectId, sceneId), { recursive: true });
  fs.writeFileSync(namesFile(projectId, sceneId), JSON.stringify(merged, null, 1));
  return merged;
}

/**
 * 绑定硬检查（总导 11-28「没过审的不准绑定」）：要绑的 scene_ids 里有多视角两种图时，总图要过审；机位场景图要过审且是本镜的。
 * 返回错误说明数组（空＝可以绑）。getAsset 注入便于测试。
 */
export function mvBindingErrors(projectId, shotId, ids, getAsset) {
  const errs = [];
  for (const id of arr(ids)) {
    const a = getAsset(id);
    const k = a && a.params && a.params.kind;
    if (k === MV_KIND.overview) {
      if (!mvOverviewFor(projectId, a.params.scene_id)) errs.push('「' + a.name + '」没过审（或图被换过），不能绑');
    } else if (k === MV_KIND.shot) {
      if (a.params.shot_id !== shotId) errs.push('「' + a.name + '」是别的镜的机位场景图，不能绑到这一镜');
      else if (!mvShotImageFor(projectId, a.params.scene_id, shotId)) errs.push('「' + a.name + '」没过审（或图被换过），不能绑');
    }
  }
  return errs;
}

/**
 * 这一镜走不走场景多视角（refs.js 送图、写稿给空间段、规则书加载 F6 都按它）：本镜地点（camera_rig.scene_id，
 * 没有就取绑定场景里第一个挂了母本的）有过审的多视角总图，返回那个 scene_id，否则 ''。
 */
export function mvSceneOfShot(projectId, shot) {
  if (!projectId || !shot) return '';
  let sid = '';
  const r = rigOf(shot);
  if (r && r.scene_id) sid = r.scene_id;
  else for (const id of arr(shot.scene_ids)) { const m = sceneMasterForAsset(projectId, id); if (m) { sid = m.scene_id; break; } }
  return sid && mvOverviewFor(projectId, sid) ? sid : '';
}

/**
 * 保存提示词时补空间段（总导 11-28：不拦截，不在就由系统补到 detailed_description 开头并记 WARN）。
 * 返回 { text, added }。core 是去掉人物句的空间段。
 */
export function ensureSpaceParagraph(text, core) {
  const cut = ensureCutSpace(text, core);
  if (cut) return cut;
  const t = String(text || '');
  const sq = (x) => String(x || '').replace(/\s+/g, ' ').trim();
  if (!core || sq(t).includes(sq(core))) return { text: t, added: false };
  // 写手照规则放了空间段、只是把中文的家具 / 区域名翻成了英文（第17章实测），逐字比对不上：
  // 只要开头那句「<总图参考号> is the multi-view overview sheet」已经在，就算带了，不再补第二份
  // 规范化（去掉空白和标点）后包含也算
  const norm = (x) => String(x || '').replace(/[\s\p{P}\p{S}]+/gu, '');
  if (norm(t).includes(norm(core))) return { text: t, added: false };
  const head = /^(__MINIMAX_H3_REF_\d+__ is the multi-view overview sheet)/.exec(String(core).trim());
  if (head && t.includes(head[1])) return { text: t, added: false };
  const m = /detailed_description:\s*\n/.exec(t);
  if (m) return { text: t.slice(0, m.index + m[0].length) + core + '\n' + t.slice(m.index + m[0].length), added: true };
  return { text: core + '\n' + t, added: true };
}

/**
 * 场景资产是不是被多视角流程接管了（总导 11-28：有总图的地点不绑阶段变体和 _MV，缺件单也不列它们）：
 * 资产属于某个母本（母本 asset_ids 里有它，或名字带 _MV / 多视角定义图且挂在母本里），且那个母本的多视角总图过审了 → 返回总图资产 id；否则 ''。
 * 多视角两种资产本身不算（它们就是接管后的图）。getAsset / listAssets 注入便于测试。
 */
export function mvOverviewAssetFor(projectId, assetId, { getAsset, listAssets } = {}) {
  const a = getAsset ? getAsset(assetId) : null;
  if (a && a.params && (a.params.kind === MV_KIND.overview || a.params.kind === MV_KIND.shot)) return '';
  const m = sceneMasterForAsset(projectId, assetId);
  if (!m || !mvOverviewFor(projectId, m.scene_id)) return '';
  const ov = (listAssets ? listAssets() : []).find((x) => x.params && x.params.kind === MV_KIND.overview && x.params.scene_id === m.scene_id);
  return ov ? ov.id : '';
}

/**
 * 保存时比对人物朝向（总导 11-28：不一致只记 WARN，不拦截）：空间段说某人背对 / 侧身，提示词里提到他的句子却写了正脸对镜头这类说法。
 * names：{ 中文角色名: [提示词里可能的写法…] }。返回问题说明数组。
 */
export function facingMismatches(text, facings, names = {}) {
  const out = [];
  const sentences = String(text || '').split(/(?<=[.!?。！？\n])/);
  const FRONTISH = /(three-quarter|3\/4|faces? (?:the )?camera|facing (?:the )?camera|towards? the camera|to the camera|looks? into the lens|正面|侧脸对镜头)/i;
  const BACKISH = /(back to the camera|from behind|back view|背对)/i;
  for (const f of facings || []) {
    if (!f || !f.kind) continue;
    const alias = [f.role, ...((names && names[f.role]) || [])].filter(Boolean);
    const hits = sentences.filter((t) => alias.some((n) => t.includes(n)));
    if (f.orientationParts) {
      // The old whole-person heuristic conflates a turned head with the torso.
      const labels = { base: /(?:下身基准|lower-body basis)\s*[:：]([^；;。.!?]+)/ig, torso: /(?:上身|upper torso)\s*[:：]([^；;。.!?]+)/ig, head: /(?:头部|head)\s*[:：]([^；;。.!?]+)/ig };
      for (const [part, pattern] of Object.entries(labels)) for (const t of hits) for (const m of t.matchAll(pattern)) {
        if (f.orientationParts[part] === 'back' && FRONTISH.test(m[1]) && !BACKISH.test(m[1])) out.push(f.role + '：' + part + '朝向与显式端点契约冲突');
        if (f.orientationParts[part] === 'front' && BACKISH.test(m[1])) out.push(f.role + '：' + part + '朝向与显式端点契约冲突');
      }
      continue;
    }
    if (f.kind === 'back' && hits.some((t) => FRONTISH.test(t) && !BACKISH.test(t))) out.push(f.role + '：空间段是背对镜头，提示词里写成了对镜头的朝向');
    if (f.kind === 'front' && hits.some((t) => BACKISH.test(t))) out.push(f.role + '：空间段是正面对镜头，提示词里写成了背对');
  }
  return out;
}
