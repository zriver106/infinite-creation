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
import { createHash } from 'node:crypto';
import { sceneMasterDir, safeId, sceneMasterForAsset } from './scene-master.js';
import { yawDelta, bearing, hfovOf, wallSlots, rigOf } from './camera-rig.js';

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
  const f = rig && rig.first;
  if (!f || !Array.isArray(f.pos)) return null;
  return { id: shotCamId(shot.id), kind: 'shot', shot_id: shot.id, chapter: shot.chapter || '', idx: shot.idx, pos: f.pos, eye: f.eye, yaw: f.yaw, pitch: f.pitch || 0, roll: f.roll || 0, lens_mm: f.lens_mm || 28 };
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
export function setSiteCheck(projectId, sceneId, items, deps = {}) {
  const rec = loadAccepted(projectId, sceneId); rec.shots = rec.shots || {}; rec.views = rec.views || {};
  const passed = []; const rejected = [];
  rec.anchors = rec.anchors || {};
  for (const it of arr(items)) {
    // 投影法锚点（12-05）：A_* 过了才当机位图的壳来源；退回带意见按原机位重出
    if (rec.anchors[it.id]) {
      const a = rec.anchors[it.id];
      a.site_ok = it.ok === true; a.site_at = Date.now(); a.site_note = String(it.note || '').slice(0, 1000);
      if (a.site_ok) passed.push(it.id); else rejected.push({ id: it.id, kind: 'anchor', cam: a.cam, note: a.site_note });
      continue;
    }
    // 已验收图升为锚点（12-05 总导定 A）：{ id:'promote', from:<镜头 id 或 V_ 视角 id>, as?:'A_x' }。
    // 锚点来源先限定为站位验收过的照片级图；升上来直接算验收过，米制深度在下次 scene-mv（投影法）时补渲
    if (it.id === 'promote') {
      const src = rec.shots[it.from] || (rec.views || {})[it.from];
      if (!src || !src.file || src.site_ok !== true || !src.cam) { rejected.push({ id: 'promote', note: '只能升站位验收过、有机位的图：' + String(it.from || '') }); continue; }
      const aid = it.as && /^A_\w+$/.test(String(it.as)) ? String(it.as) : 'A_' + (Object.keys(rec.anchors).length + 1);
      rec.anchors[aid] = { id: aid, file: src.file, size: src.size, cam: src.cam, z: '', at: Date.now(), site_ok: true, from: String(it.from), site_note: '由已验收图升为锚点' };
      passed.push(aid);
      continue;
    }
    // 手工锚点导入（12-05 站位：新地点手工空壳锚点出在 IC 外面）：{ id:'import_anchor', file:<本机图片路径>, cam:{ pos:[x,y], eye, yaw, pitch, lens_mm }, as?:'A_x', note? }。
    // 拷进本地点 mv 目录、记成验收过的锚点；只收 png/jpg 图，机位要齐；米制深度同 promote，下次 scene-mv 补渲
    if (it.id === 'import_anchor') {
      const r = importAnchorFile(projectId, sceneId, rec, it);
      if (r.error) rejected.push({ id: 'import_anchor', note: r.error }); else passed.push(r.id);
      continue;
    }
    // 家具参考图（12-05）：{ id:'furniture_ref', from:<锚点/镜头/视角 id> }，站位从已验收的图里挑一张
    if (it.id === 'furniture_ref') {
      const src = rec.anchors[it.from] || rec.shots[it.from] || (rec.views || {})[it.from];
      const abs = src && src.file ? path.join(sceneMasterDir(projectId), '..', src.file) : '';
      if (!abs || !fs.existsSync(abs)) { rejected.push({ id: 'furniture_ref', note: '找不到 from 指的那张图：' + String(it.from || '') }); continue; }
      const rel = mvRel(sceneId, '家具参考.png'); const to = path.join(sceneMasterDir(projectId), '..', rel);
      fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(abs, to);
      rec.furniture_ref = { file: rel, size: fs.statSync(to).size, from: String(it.from), at: Date.now(), site_ok: true };
      passed.push('furniture_ref');
      continue;
    }
    // 锚定视角：id 可以是 V_<资产前8位> 或资产 id（站位 12-04）
    const vk = rec.views[it.id] ? it.id : Object.keys(rec.views).find((k) => rec.views[k].asset_id === it.id) || legacyView(projectId, sceneId, rec, it.id, deps);
    if (vk) {
      const v = rec.views[vk];
      v.site_ok = it.ok === true; v.site_at = Date.now(); v.site_note = String(it.note || '').slice(0, 1000);
      if (v.site_ok) { applyViewToAsset(projectId, sceneId, v, deps); passed.push(vk); }
      else { restoreViewAsset(projectId, v, deps); rejected.push({ id: vk, kind: 'view', asset_id: v.asset_id, cam: v.cam, note: v.site_note }); }
      continue;
    }
    // 借用同场已验收图（站位 12-05）：{ id:<shot>, ok:true, reuse_from:<已验收的 shot_id> } → 那张图直接记成本镜的场景图，标明借用
    if (it.ok === true && it.reuse_from && it.id !== 'overview') {
      // 也能借本场站位验收过的锚点（{ reuse_from:'A_x' }，站位 12-05：L10、L12 只有锚点、没有验收过的镜头图）
      const src = rec.shots[String(it.reuse_from)] || (rec.anchors || {})[String(it.reuse_from)];
      if (!src || !src.file || src.site_ok !== true) { rejected.push({ id: it.id, kind: 'reuse_bad', note: '借用的那张还没验收：' + String(it.reuse_from) }); continue; }
      rec.shots[it.id] = { ...(rec.shots[it.id] || {}), file: src.file, size: src.size, cam: src.cam, site_ok: true, site_at: Date.now(), reused_from: String(it.reuse_from), site_note: ('借用 ' + String(it.reuse_from) + ' 的已验收图' + (it.note ? '：' + String(it.note) : '')).slice(0, 1000) };
      passed.push(it.id);
      continue;
    }
    const e = it.id === 'overview' ? rec.overview : rec.shots[it.id];
    if (!e) continue;
    e.site_ok = it.ok === true; e.site_at = Date.now(); e.site_note = String(it.note || '').slice(0, 1000);
    (e.site_ok ? passed : rejected).push(e.site_ok ? it.id : { id: it.id, note: e.site_note });
  }
  saveAccepted(projectId, sceneId, rec);
  return { passed, rejected };
}

function importAnchorFile(projectId, sceneId, rec, it) {
  const src = String(it.file || '');
  if (!src || !path.isAbsolute(src)) return { error: 'file 要给本机绝对路径' };
  const ext = path.extname(src).toLowerCase();
  if (!['.png', '.jpg', '.jpeg'].includes(ext)) return { error: '只收 png/jpg：' + path.basename(src) };
  let st; try { st = fs.statSync(src); } catch { return { error: '文件不存在：' + path.basename(src) }; }
  if (!st.isFile() || st.size < 1000 || st.size > 40 * 1024 * 1024) return { error: '文件大小不对：' + path.basename(src) };
  const head = Buffer.alloc(4); const fd = fs.openSync(src, 'r'); try { fs.readSync(fd, head, 0, 4, 0); } finally { fs.closeSync(fd); }
  const isPng = head[0] === 0x89 && head[1] === 0x50; const isJpg = head[0] === 0xff && head[1] === 0xd8;
  if (!isPng && !isJpg) return { error: '不是图片文件：' + path.basename(src) };
  const c = it.cam || {}; const num = (v) => Number.isFinite(+v);
  if (!Array.isArray(c.pos) || c.pos.length < 2 || !c.pos.every(num) || !num(c.yaw) || !num(c.lens_mm)) return { error: 'cam 要有 pos:[x,y]、yaw、lens_mm' };
  const cam = { pos: [+c.pos[0], +c.pos[1]], eye: num(c.eye) ? +c.eye : 1.6, yaw: +c.yaw, pitch: num(c.pitch) ? +c.pitch : 0, lens_mm: +c.lens_mm };
  const aid = it.as && /^A_\w+$/.test(String(it.as)) ? String(it.as) : 'A_' + (Object.keys(rec.anchors).length + 1);
  const rel = mvRel(sceneId, '锚点_' + aid + (isPng ? '.png' : '.jpg')); const to = path.join(sceneMasterDir(projectId), '..', rel);
  fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(src, to);
  rec.anchors[aid] = { id: aid, file: rel, size: fs.statSync(to).size, cam, z: '', at: Date.now(), site_ok: true, from: 'import:' + path.basename(src), site_note: String(it.note || '手工锚点导入').slice(0, 1000) };
  return { id: aid };
}

// 上线前已经直接写进资产的锚定视角（没有 rec.views 记录）：按资产 params.scene_mv_view 补一条，让它也能退回
function legacyView(projectId, sceneId, rec, id, deps) {
  const A = deps.Assets; if (!A) return '';
  const aid = /^V_/.test(String(id)) ? (A.list(projectId) || []).find((a) => a.id.startsWith(String(id).slice(2)))?.id : id;
  const a = aid ? A.get(aid) : null;
  const pv = a && a.params && a.params.scene_mv_view;
  if (!pv || pv.scene_id !== sceneId) return '';
  const k = 'V_' + a.id.slice(0, 8);
  rec.views[k] = { id: k, asset_id: a.id, file: '', size: 0, cam: pv.cam, at: pv.at || 0, site_ok: false, applied_image: a.image_path, prev: { image_path: '', status: 'pending', source: 'none' } };
  return k;
}
function applyViewToAsset(projectId, sceneId, v, deps) {
  const A = deps.Assets; if (!A || !v.file) return;
  const a = A.get(v.asset_id); if (!a || a.project_id !== projectId) return;
  const src = path.join(sceneMasterDir(projectId), '..', v.file); if (!fs.existsSync(src)) return;
  const image = 'assets/scenes/' + String(a.name || v.id).replace(/[\/:*?"<>|\s]+/g, '_').slice(0, 60) + '_' + v.id.slice(2) + '.png';
  const to = path.join(sceneMasterDir(projectId), '..', image); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(src, to);
  if (!v.prev) v.prev = { image_path: a.image_path || '', status: a.status || 'pending', source: a.source || 'none' };
  v.applied_image = image;
  A.update(a.id, { image_path: image, status: 'done', source: 'scene_mv', params: { ...(a.params || {}), scene_mv_view: { scene_id: sceneId, cam: v.cam, at: Date.now() } } });
}
// 退回：资产恢复成写回前的图（只在资产现在用的正是这张视角图时动；人工换过图的不碰）
function restoreViewAsset(projectId, v, deps) {
  const A = deps.Assets; if (!A || !v.applied_image) return;
  const a = A.get(v.asset_id); if (!a || a.image_path !== v.applied_image) return;
  const { scene_mv_view, ...rest } = a.params || {};
  const p = v.prev || { image_path: '', status: 'pending', source: 'none' };
  A.update(a.id, { image_path: p.image_path, status: p.status, source: p.source, params: rest });
  v.applied_image = '';
}

// —— 美术加工提示词 ——
/** 母本 finish（主材、档次、不能像、不画）→ 一段材质说明；桌面摆设这类随剧情变的不写（空场景）。 */
export function finishText(M) {
  const f = M.finish || {};
  if (typeof f === 'string') return f;
  const keep = Object.entries(f).filter(([k]) => !/^桌面|source|来源/.test(k));
  // 成排工位的家具做法（站位 12-04：finish 只管墙地顶，隔板、桌、显示器、椅子交给模型自由发挥，14 镜隔板三种样子）
  const ws = M.workstations && M.workstations.detail ? ['工位（每个工位同款，各镜一样）：' + M.workstations.detail] : [];
  return [...keep.map(([k, v]) => k + '：' + v), ...ws].join('；');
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
export function featureNote(M, cam, names = {}) {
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
    // 标志墙、前台背景这类带徽标、招牌的位置：写成正面表述「无字的装饰墙面」，不写 no text / no logo 否定句（站位 12-04：O4 徽标下出了可读的字）
    const signy = /标志墙|徽标|logo|LOGO|招牌|店名|标识/.test(nm + det);
    // 固定英文描述（站位 12-04：牡丹背景墙中文说明进英文提示词，各镜各自理解，有的画成水墨山水）：同一地点一次译定、各镜逐字复用
    const fixedEn = names && names['feature:' + base];
    out.push((fixedEn ? fixedEn : base + (signy ? '（a plain decorative wall panel with a smooth, uninterrupted surface）' : det ? '（' + det + '）' : '')) + ' ' + where);
  }
  return out.length ? 'These features must be clearly visible exactly where stated, drawn as described: ' + out.join('; ') + '.' : '';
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

export function artPrompt(M, { walls = '', closeUp = false, layout = '', features = '', lit = false } = {}) {
  return [
    closeUp ? 'Keep the exact close framing of <Picture 1>; do not zoom out and do not show more of the room than <Picture 1> shows.' : '',
    lit ? 'Edit <Picture 1>: it is a 3D render of an empty interior with base materials and lighting already in place: ' + (M.name || '') + '. Keep its layout, colours and light direction; only make every surface look real.' : 'Edit <Picture 1>: it is a plain 3D block model (white model) of an empty interior: ' + (M.name || '') + '.',
    'Turn it into a photorealistic photograph of that place, taken with a full-frame camera from exactly the same camera position and angle.',
    'Keep the geometry exactly: every wall, window, door, table, chair, counter, column, light and ceiling element stays in the same place with the same size, count and facing; add and remove nothing; do not move the camera.',
    'Only replace the flat colors with real materials and add natural light. Materials and finish (keep to these): ' + finishText(M) + '.',
    layout,
    features,
    roundHint(M),
    countHint(M),
    'The room is empty of people. Every wall, sign area and feature wall shows plain decorative surfaces only: smooth panels, stone, wood grain or fabric.',
    walls,
  ].filter(Boolean).join(' ');
}

/** 实墙补窗的二次编辑（手册 13 号第六节第 6 条）：只把实墙上多出的窗抹成实墙，窗墙保留。 */
export function wallFixPrompt(M, cam) {
  const sides = { north: 'north', south: 'south', east: 'east', west: 'west' };
  const isWin = (o) => (o.kind ? o.kind === 'window' : (/窗|幕墙/.test(o.name || '') && !/门/.test(o.name || '')));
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
 * 按机位把母本里的墙、门窗、家具分到画左 / 画右 / 背景 / 镜头背后。纯几何，不靠模型猜。
 * 返回 { left:[], right:[], back:[], behind:[]（背后 ≥120°）, off:[]（画框两侧之外） }，每项 { zh, en }。
 */
export function frameContents(M, cam, { maxPer = 3 } = {}) {
  const hf = hfovOf(cam.lens_mm || 28) / 2; const R = M.room || {};
  const out = { left: [], right: [], back: [], behind: [], off: [] };
  const slot = (d) => (Math.abs(d) >= 120 ? 'behind' : Math.abs(d) > hf + 20 ? 'off' : d < -hf / 3 ? 'left' : d > hf / 3 ? 'right' : 'back');
  const isWin = (o) => (o.kind ? o.kind === 'window' : (/窗|幕墙/.test(o.name || '') && !/门/.test(o.name || '')));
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
 * 朝向：人物朝向和「人物看向镜头」的夹角 ≤45° 正面对镜头、≤120° 侧面（脸朝画左 / 画右）、其余背对镜头。位置：横向画左 / 画面中间 / 画右；出画返回 ''。
 */
export function personFacing(cam, p) {
  if (!cam || !Array.isArray(cam.pos) || typeof p.x !== 'number') return null;
  const toCam = bearing([p.x, p.y], cam.pos);
  const d = yawDelta(toCam, Number(p.yaw) || 0);   // 人物朝向相对「看向镜头」的偏角
  const ad = Math.abs(d);
  // 侧面时脸朝画面哪边：人物朝向在镜头朝向的右手边（顺时针）＝脸朝画右
  const toRight = yawDelta(Number(cam.yaw) || 0, Number(p.yaw) || 0) > 0;
  const kind = ad <= 45 ? 'front' : ad <= 120 ? 'side' : 'back';
  const zh = kind === 'front' ? '正面对镜头' : kind === 'back' ? '背对镜头' : '侧身，脸朝画面' + (toRight ? '右' : '左');
  const en = kind === 'front' ? 'facing the camera' : kind === 'back' ? 'back to the camera' : 'in profile, face turned to frame ' + (toRight ? 'right' : 'left');
  const hf = hfovOf(cam.lens_mm || 28) / 2; const dd = yawDelta(cam.yaw, bearing(cam.pos, [p.x, p.y]));
  const where = Math.abs(dd) > hf ? null : dd < -hf / 3 ? ['画面左侧', 'on the left of the frame'] : dd > hf / 3 ? ['画面右侧', 'on the right of the frame'] : ['画面中间', 'in the middle of the frame'];
  return { kind, zh, en, whereZh: where ? where[0] : '', whereEn: where ? where[1] : '' };
}

/** 人物在哪件家具旁、面朝哪（最近的有名固定物；面朝另一个剧中人物时写人名）。 */
export function personAnchor(M, p, others = []) {
  // 吊在头顶的（吊灯、灯带、吊顶）不当锚点
  const overhead = (it) => /吊灯|灯带|吊顶|天花/.test(String(it.name || '')) || (Array.isArray(it.box) && it.box.length >= 6 && Math.min(it.box[2], it.box[5]) >= 2.0);
  const items = [...arr(M.items).filter((it) => !overhead(it)).map((it) => ({ c: centerOf(it), name: cleanName(it.name) })).filter((x) => x.c && x.name), ...groupFixtures(M).map((g) => ({ c: g.c, name: g.ws ? '工位' : g.name, en: g.en }))];
  let best = null; let bd = 1e9;
  for (const x of items) { const dd = Math.hypot(x.c[0] - p.x, x.c[1] - p.y); if (dd < bd) { bd = dd; best = x; } }
  // 站位表给了座位：直接说坐在哪张桌（「坐在主桌」），不找最近的物件
  if (p.table) {
    const it = arr(M.items).find((x) => String(x.name || '').startsWith(p.table + ' '));
    const nm = it ? cleanName(it.name) : p.table + ' 桌';
    best = { name: nm, en: nm, seatOf: true }; bd = 0;
  }
  const face = others.find((o) => o !== p && Math.abs(yawDelta(p.yaw, bearing([p.x, p.y], [o.x, o.y]))) <= 40);
  const ci = compassIdx(p.yaw);
  if (best && best.seatOf) {
    const sit = p.pose !== 'stand';
    return {
      zh: (sit ? '坐在' : '站在') + best.name + (sit ? '' : '旁') + '，面朝' + (face ? face.role : COMPASS_ZH[ci]),
      en: (sit ? 'seated at ' : 'standing at ') + best.en + ', facing ' + (face ? face.role : COMPASS_EN[ci]),
    };
  }
  return {
    zh: (best && bd <= 2.5 ? (best.name === '工位' ? (p.pose === 'sit' ? '坐在工位上' : '站在工位旁') : '在' + best.name + '旁') : '在' + placeOf(M, [p.x, p.y]).zh) + (zoneAt(M, p) ? '，' + zoneAt(M, p) + '里' : '') + '，面朝' + (face ? face.role : COMPASS_ZH[ci]),
    en: (best && bd <= 2.5 ? (best.name === '工位' ? (p.pose === 'sit' ? 'seated at a workstation' : 'standing by a workstation') : 'beside ' + (best.en || best.name)) : 'in ' + placeOf(M, [p.x, p.y]).en) + (zoneAt(M, p) ? ' (' + zoneAt(M, p) + ')' : '') + ', facing ' + (face ? face.role : COMPASS_EN[ci]),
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
  zh.push('镜头位于' + pl.zh + '，朝向' + COMPASS_ZH[ci] + '，' + hw.zh + '。');
  en.push('The camera stands in ' + pl.en + ', facing ' + COMPASS_EN[ci] + ', ' + hw.en + '.');
  if (fc.left.length) { zh.push('画面左侧是' + list(fc.left, 'zh') + '。'); en.push('On the left of the frame: ' + list(fc.left, 'en') + '.'); }
  if (fc.right.length) { zh.push('画面右侧是' + list(fc.right, 'zh') + '。'); en.push('On the right of the frame: ' + list(fc.right, 'en') + '.'); }
  if (fc.back.length) { zh.push('背景是' + list(fc.back, 'zh') + '。'); en.push('In the background: ' + list(fc.back, 'en') + '.'); }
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
    const a = personAnchor(M, p, cast); const f = personFacing(cam, p);
    const dep = depthOf(cam, p);
    zh.push(p.role + a.zh + (f ? '，' + f.zh + (f.whereZh ? '，在' + f.whereZh + '，' + dep.zh : '，在画外') : '') + '。');
    en.push(p.role + ' is ' + a.en + (f ? ', ' + f.en + (f.whereEn ? ', ' + f.whereEn + ', ' + dep.en : ', outside the frame') : '') + '.');
  }
  // 站位表给了空座和每桌人数（总导 11-28）：画面里看得到的桌、空座、背景人数都由程序算，写稿不自己写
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
      zh.push('画面里看得到约 ' + t.length + ' 张桌，背景约 ' + bg + ' 人（不含上面写到的人物）。');
      en.push('About ' + t.length + ' table' + (t.length > 1 ? 's are' : ' is') + ' visible, with about ' + bg + ' background ' + (bg === 1 ? 'person' : 'people') + ' besides the people named above.');
    } else if (cr && cr.total != null && String(cr.total).trim()) {
      // 没有桌位的地点（大堂这类）：站位表给的整场人数范围
      zh.push('整个场地背景约 ' + cr.total + ' 人（不含上面写到的人物），只在画面里看得到的位置出现。');
      en.push('About ' + cr.total + ' background people in the whole place besides the people named above; only those inside this view appear.');
    }
  }
  return { zh: zh.join(''), en: toEnglishNames(en.join(' '), names).replace(/(^|\. )([a-z])/g, (m, a, b) => a + b.toUpperCase()), facings: cast.map((p) => ({ role: p.role, ...(personFacing(cam, p) || {}) })) };
}

/** 人物离镜头多远：3 米内前景、8 米内中景、再远后景。 */
export function depthOf(cam, p) {
  const d = Math.hypot(p.x - cam.pos[0], p.y - cam.pos[1]);
  return d < 3 ? { zh: '前景', en: 'in the foreground' } : d < 8 ? { zh: '中景', en: 'in the middle ground' } : { zh: '后景', en: 'in the background' };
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
  const keys = Object.keys(names).filter((k) => k && typeof names[k] === 'string' && names[k]).sort((a, b) => b.length - a.length);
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
 * 本镜有没有过审的「本镜机位场景图」（不看总图）：有就返回地点 scene_id，否则 ''。site 同 mvShotImageFor。
 * 12-04 总导查出：mvSceneOfShot 要先有总图，L01 没总图、L09 总图被站位退回，第 16、17 章 45 镜站位验收过的机位场景图一张没送进出片。
 */
export function mvShotSceneOf(projectId, shot, { site = false } = {}) {
  if (!projectId || !shot) return '';
  const ids = [];
  const r = rigOf(shot);
  if (r && r.scene_id) ids.push(r.scene_id);
  for (const id of arr(shot.scene_ids)) { const m = sceneMasterForAsset(projectId, id); if (m && !ids.includes(m.scene_id)) ids.push(m.scene_id); }
  return ids.find((sid) => mvShotImageFor(projectId, sid, shot.id, { site })) || '';
}

/**
 * 保存提示词时补空间段（总导 11-28：不拦截，不在就由系统补到 detailed_description 开头并记 WARN）。
 * 返回 { text, added }。core 是去掉人物句的空间段。
 */
export function ensureSpaceParagraph(text, core) {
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
/**
 * 把朝向、左右这类词归到「它前面最近提到的那个人」（12-05 问题修复&&推进报 8-14：提示词其实是对的，
 * 预检按整句判——一句里有郑莉、王哥两个人，王哥的「facing the camera」算到了郑莉头上；「turns her head toward screen-left」
 * 是视线方向不是站位，也算成了「在画左」）。返回 { role: [归给他的短语片段] }；转头、看向、走向这类动作分句不算。
 */
export function attributeToPeople(text, facings, names = {}, { keepMotion = false } = {}) {
  const roles = (facings || []).filter((f) => f && f.role).map((f) => ({ role: f.role, alias: [f.role, ...((names && names[f.role]) || [])].filter(Boolean) }));
  const out = Object.fromEntries(roles.map((r) => [r.role, []]));
  // 转头、看向、走动这类动作描述的是变化中的状态，整段不拿来比站位朝向
  const MOTION = /\b(turns?|turned|turning|looks?|looking|glances?|glancing|gaze|walks?|walking|steps?|moves?|leans?|nods?|points?|swivels?)\b|转头|回头|看向|走向|扭头|侧过/i;
  const firstAt = (t, r) => Math.min(...r.alias.map((n) => { const i = t.indexOf(n); return i < 0 ? Infinity : i; }));
  for (const seg of String(text || '').split(/[.!?。！？\n;；]/)) {
    if (!seg.trim() || (!keepMotion && MOTION.test(seg))) continue;
    // 主语：这一段里最先出现的人；逗号、and 后面的分句以人名开头才换主语（「facing Zheng Li」里的郑莉是宾语）
    let subject = null; let best = Infinity;
    for (const r of roles) { const i = firstAt(seg, r); if (i < best) { best = i; subject = r.role; } }
    if (!subject) continue;
    for (const c of seg.split(/,|，|\band\b|\bwhile\b|\bthen\b/i)) {
      const head = c.trim().slice(0, 24);
      for (const r of roles) if (r.alias.some((n) => head.startsWith(n) || head.startsWith('the ' + n))) subject = r.role;
      out[subject].push(c);
    }
  }
  return out;
}

export function facingMismatches(text, facings, names = {}) {
  const out = [];
  const own = attributeToPeople(text, facings, names);
  const FRONTISH = /(three-quarter|3\/4|faces? (?:the )?camera|facing (?:the )?camera|towards? the camera|to the camera|looks? into the lens|正面|侧脸对镜头)/i;
  const BACKISH = /(back to the camera|from behind|back view|背对)/i;
  const PROFILE = /\bprofile\b|侧脸|侧面/i;   // 侧脸不算正对
  for (const f of facings || []) {
    if (!f || !f.kind) continue;
    const hits = own[f.role] || [];
    if (f.kind === 'back' && hits.some((t) => FRONTISH.test(t) && !BACKISH.test(t) && !PROFILE.test(t))) out.push(f.role + '：空间段是背对镜头，提示词里写成了对镜头的朝向（要他开口对口型就退回站位重落机位，不要写转身对镜头去补，会出两个同一人）');
    if (f.kind === 'front' && hits.some((t) => BACKISH.test(t))) out.push(f.role + '：空间段是正面对镜头，提示词里写成了背对');
  }
  return out;
}

// 提示词第一个机位里把人写到了画面另一边（总导 12-16 第5章第13镜：站位表算出江澈在画右，提示词写唐知夏坐画右、江澈在画外左边，
// 本镜又接上一镜 22 帧，模型照上一镜机位接着拍，唐知夏就坐进了江澈的椅子）。只看 [Shot 2] 之前；「看向 / 转向画面某边」是视线不是位置，去掉再比。
// 只认位置写法：on / at / in（the）screen-左右（side / part / half），不认 facing、off、past、edge 这类朝向和画外写法
const sideRe = (s) => new RegExp('(?<!off\\s)\\b(?:on|at|in)\\s+(?:the\\s+)?(?:lower\\s+|upper\\s+|far\\s+)?screen-' + s + '\\b(?!\\s+edge)(?!\\s+of\\s+(?:him|her|them|centre|center))|\\b(?:on|at|in)\\s+the\\s+' + s + '\\s+(?:side|part|half)\\s+of\\s+the\\s+frame', 'i');
export function sideMismatches(text, facings, names = {}) {
  const first = String(text || '').split(/\[Shot 2\]/)[0].replace(/__MINIMAX_H3_REF_\d+__/g, '').replace(/\(\s*\)/g, '');
  const out = [];
  const esc = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const aliasesOf = (role) => [role, ...((names && names[role]) || [])].filter((a) => a && !/^__/.test(a));
  const others = (role) => (facings || []).filter((f) => f && f.role && f.role !== role).flatMap((f) => aliasesOf(f.role));
  for (const f of facings || []) {
    const w = String((f && f.whereEn) || '');
    const want = /\bleft\b/.test(w) ? 'left' : /\bright\b/.test(w) ? 'right' : '';
    if (!want) continue;
    const opp = want === 'left' ? 'right' : 'left';
    // 本人做主语、同一小句里紧跟着写位置（中间不隔逗号、冒号、别的人名）：「Tang Zhixia sits at the screen-right side」
    for (const a of aliasesOf(f.role)) {
      const re = new RegExp(esc(a) + "(?!'s)" + '([^,;:.\\n]{0,70}?)(?:' + sideRe(opp).source + ')', 'gi');
      const hit = [...first.matchAll(re)].find((m) => !others(f.role).some((o) => m[1].includes(o)) && !/\b(?:looks?|looking|turn(?:s|ed)?|glances?|faces?|facing|toward|towards|past|beyond|off)\b/i.test(m[1]));
      if (hit) { out.push(f.role + '：站位表算出在画面' + (want === 'left' ? '左' : '右') + '，提示词第一个机位写在画面' + (opp === 'left' ? '左' : '右') + '（「' + hit[0].trim().slice(0, 80) + '」）'); break; }
    }
  }
  return out;
}

// 机位里背对镜头的人，提示词又让他转头、侧脸、露嘴说话（12-05 跟进2：V3 两个江澈就是「背对＋转三分之四对口型」，复制人，会扩散）。
// 按主语归属（attributeToPeople）只看这个人自己的分句；写了背对也照报——问题就出在同一句里两头都要。
export const BACK_TALK_RE = /\bturns? (?:his|her|their) head|\bover (?:his|her|their) (?:left |right )?shoulder|\b(?:face|mouth|lips)\b[^.;]{0,40}\b(?:to|toward|towards) the camera|three-quarter|\b3\/4\b|lip[- ]?sync|\blips? (?:move|moving)|\bmouth (?:moves|moving|opens)|转头|回头|侧过脸|转过脸|口型/i;
export function backTalkMismatches(text, facings, names = {}) {
  const own = attributeToPeople(text, facings, names, { keepMotion: true });
  const out = [];
  for (const f of facings || []) {
    if (!f || f.kind !== 'back') continue;
    if ((own[f.role] || []).some((t) => BACK_TALK_RE.test(t))) out.push(f.role + '：机位里背对镜头，提示词却让他转头 / 侧脸 / 露嘴说话（会出两个同一人）；改成画外音或背影说话（不对口型），或退回站位换一个看得到他脸的机位');
  }
  return out;
}

/**
 * 跨镜一致的参考（站位 12-04 报：同机位的两镜，一镜花艺台后是电梯厅、一镜成了木饰面壁龛；一镜地面偏暖黄）：
 * 本地点已经过站位验收的镜里，挑机位最近、朝向最接近的一张（转角 ≤ 60°），再加过了站位验收的总图。
 * 出图时两张都送（材质、陈设照它们），审图时拿最近那张比陈设。返回 { near:{abs, shot_id, dist, turn}|null, overview: abs|'' }。
 */
export function siteRefsFor(projectId, sceneId, cam, { exclude = '', M = null } = {}) {
  const mine = M ? new Set(featuresInView(M, cam)) : new Set();
  const rec = loadAccepted(projectId, sceneId);
  let near = null;
  for (const [sid, e] of Object.entries(rec.shots || {})) {
    if (sid === exclude || !e || e.site_ok !== true || !e.cam || !Array.isArray(e.cam.pos) || !cam || !Array.isArray(cam.pos)) continue;
    const abs = stillAccepted(projectId, e); if (!abs) continue;
    const dist = Math.hypot(e.cam.pos[0] - cam.pos[0], e.cam.pos[1] - cam.pos[1]);
    const turn = Math.abs((((Number(e.cam.yaw) - Number(cam.yaw)) % 360) + 540) % 360 - 180);
    if (!(turn <= 60)) continue;
    // 看得到同一件标志陈设（背景墙、端景）的已验收镜优先：它画对了，照它画（站位 12-04 牡丹墙）
    const shared = M && mine.size ? featuresInView(M, e.cam).filter((x) => mine.has(x)).length : 0;
    const score = dist + turn / 30 - shared * 3;
    if (!near || score < near.score) near = { abs, shot_id: sid, dist: +dist.toFixed(2), turn: Math.round(turn), score, cam: e.cam };
  }
  const ov = mvOverviewFor(projectId, sceneId, { site: true });
  if (near) delete near.score;
  return { near, overview: ov ? ov.abs : '' };
}

/**
 * 机位相同或相近就复用已验收的那张（站位 12-04「位置和朝向接近、焦段不同的镜，复用同一张已验收的场景图，裁切推拉出来」）。
 * 自动判定按站位实测（大堂沿第11镜视线前移 1.2–2.2 米、横移 ≤0.1 米、转角 0、30–35mm 的 8 镜沿用后都一致）：
 *   横向位移（垂直于视线）≤ reuseLateral（默认 0.3 米）、转角 ≤ reuseTurn（默认 10°）、沿视线前移 0–reuseForward（默认 2.5 米）。
 *   后退或焦段比参考镜更广（裁不出来）不复用。
 * 裁切比例 = 参考焦段 / 本镜焦段 ×（视线方向到墙的距离 − 前移）/ 到墙的距离：前移相当于往里推。
 * 返回 { from, crop, forward, lateral } 或 null。manual：站位验收指定的「沿用某镜」，不看位移，只要裁得出来。
 */
export function reusePlan(cam, near, { reuseLateral = 0.3, reuseTurn = 10, reuseForward = 2.5, manual = false, room = null } = {}) {
  if (!near || !near.cam || !cam) return null;
  const lens = Number(cam.lens_mm) || 28; const srcLens = Number(near.cam.lens_mm) || 28;
  // 本镜焦段比参考镜广：裁不出更宽的视野。站位手动指定的，差 15% 以内照用原图（不裁），超了才不行（站位 12-04 走廊第16镜 30mm 对 32mm）
  if (lens < srcLens - 0.5 && !(manual && srcLens / lens <= 1.15)) return null;
  const sp = near.cam.pos; const cp = cam.pos;
  let forward = 0; let lateral = 0;
  if (Array.isArray(sp) && Array.isArray(cp)) {
    const a = (Number(near.cam.yaw) || 0) * Math.PI / 180; const fx = Math.sin(a); const fy = Math.cos(a);
    const dx = cp[0] - sp[0]; const dy = cp[1] - sp[1];
    forward = dx * fx + dy * fy; lateral = Math.abs(dx * fy - dy * fx);
  }
  const turn = Number.isFinite(Number(near.turn)) ? Number(near.turn) : 0;
  if (!manual && !(lateral <= reuseLateral && turn <= reuseTurn && forward >= -0.05 && forward <= reuseForward)) return null;
  const wall = room && Array.isArray(sp) ? distToWall(room, sp, near.cam.yaw) : 0;
  const push = forward > 0 && wall > forward + 0.5 ? (wall - forward) / wall : 1;
  const crop = +Math.min(1, (srcLens / lens) * push).toFixed(3);
  if (crop < 0.25) return null;
  return { from: near.shot_id, crop, forward: +forward.toFixed(2), lateral: +lateral.toFixed(2) };
}
/** 从 pos 沿罗盘角 yaw 到房间外墙的距离（米）；室外或算不出给 0。 */
/**
 * 新地点的锚定镜（站位 12-04：新地点没有已验收的参考镜，14 镜一起跑各自发挥）：取看得最全的一镜——横向视场 × 到正前方墙的距离最大。
 * 返回 cams 里的一个 shot 机位。
 */
export function pickAnchor(M, shotCams) {
  const room = M && !M.exterior ? M.room : null;
  let best = null; let bs = -1;
  for (const c of shotCams) {
    const d = room ? Math.min(30, distToWall(room, c.pos, c.yaw) || 0) : 10;
    const s = hfovOf(c.lens_mm || 28) * d;
    if (s > bs) { bs = s; best = c; }
  }
  return best;
}
/** 这个地点有没有任何一张过了站位验收的图（总图或机位场景图）。 */
export function hasSiteAccepted(projectId, sceneId) {
  const rec = loadAccepted(projectId, sceneId);
  return !!((rec.overview && rec.overview.site_ok === true) || Object.values(rec.shots || {}).some((e) => e && e.site_ok === true));
}

export function distToWall(room, pos, yaw) {
  if (!room || !Number.isFinite(Number(room.x0))) return 0;
  const a = (Number(yaw) || 0) * Math.PI / 180; const fx = Math.sin(a); const fy = Math.cos(a);
  const ts = [];
  if (fx > 1e-6) ts.push((room.x1 - pos[0]) / fx); if (fx < -1e-6) ts.push((room.x0 - pos[0]) / fx);
  if (fy > 1e-6) ts.push((room.y1 - pos[1]) / fy); if (fy < -1e-6) ts.push((room.y0 - pos[1]) / fy);
  const t = Math.min(...ts.filter((x) => x > 0));
  return Number.isFinite(t) ? t : 0;
}
/** 指定镜（站位验收「沿用某镜」）：返回和 siteRefsFor 一样的 near 结构，不要求机位接近；没验收过的不给。 */
export function siteShotRef(projectId, sceneId, shotId, cam) {
  const e = (loadAccepted(projectId, sceneId).shots || {})[shotId];
  if (!e || e.site_ok !== true || !e.cam) return null;
  const abs = stillAccepted(projectId, e); if (!abs) return null;
  const dist = cam && Array.isArray(cam.pos) ? Math.hypot(e.cam.pos[0] - cam.pos[0], e.cam.pos[1] - cam.pos[1]) : 0;
  const turn = cam ? Math.abs((((Number(e.cam.yaw) - Number(cam.yaw)) % 360) + 540) % 360 - 180) : 0;
  return { abs, shot_id: shotId, dist: +dist.toFixed(2), turn: Math.round(turn), cam: e.cam };
}

/** 本机位看得到的标志陈设名（去编号），给参考镜挑选用：两镜看得到同一件陈设，就优先拿已验收的那镜当参考。 */
export function featuresInView(M, cam) {
  if (!M || !cam || !Array.isArray(cam.pos)) return [];
  const hf = hfovOf(cam.lens_mm || 28) / 2; const FEAT = /背景墙|标志墙|端景|屏风|挂画|壁画|酒水|备餐柜|酒柜|前台|花艺台/;
  const out = new Set();
  for (const it of arr(M.items)) {
    const nm = String(it.name || ''); if (!FEAT.test(nm) || /圆面近似|·/.test(nm)) continue;
    const c = centerOf(it); if (!c) continue;
    if (Math.abs(yawDelta(cam.yaw, bearing(cam.pos, c))) <= hf) out.add(cleanName(nm) || nm);
  }
  return [...out];
}
/**
 * 标志陈设的固定英文描述：每个地点一次译定，存进 names_en.json（键「feature:<名>」），各镜美术和审图逐字复用。
 * 要求写具体：画的题材、颜色、画种、装裱；站位或管理会话可以直接改这个文件里的句子，改了就以它为准。
 */
export async function ensureFeaturesEn(projectId, sceneId, M, chat) {
  const have = loadNamesEn(projectId, sceneId);
  const FEAT = /背景墙|标志墙|端景|屏风|挂画|壁画|酒水|备餐柜|酒柜|前台|花艺台/;
  const want = {};
  for (const it of arr(M.items)) {
    const nm = String(it.name || ''); if (!FEAT.test(nm) || /圆面近似|·/.test(nm)) continue;
    const base = cleanName(nm) || nm.replace(/（[^）]*）/g, '');
    if (have['feature:' + base] || want[base]) continue;
    const det = String(it.detail || (arr(M.items).find((x) => x.id === String(it.id || '').replace(/[a-z]$/i, '') && x.detail) || {}).detail || '').replace(/第\d+章[^；;]*[；;]?/g, '');
    want[base] = det ? base + '：' + det.slice(0, 160) : base;
  }
  const keys = Object.keys(want);
  if (!keys.length || !chat) return have;
  const r = await chat([{ role: 'system', content: '你是影视美术，把场景里的标志陈设写成给生图模型的英文描述。只输出 JSON 对象。' }, { role: 'user', content: '每件写一句具体的英文：是什么、题材、主色、画种或材质、装裱方式（例如背景墙上的牡丹画写成 a framed colorful Chinese gongbi painting of pink and rose-red peonies with green leaves on a cream background）。不写否定句，不写文字内容；带徽标、店名的位置写成 a plain decorative wall panel with a smooth, uninterrupted surface。只输出 JSON 对象 {"名":"English"}：\n' + JSON.stringify(want) }]);
  let got = {};
  try { const m = String((r && r.content) || '').match(/\{[\s\S]*\}/); got = m ? JSON.parse(m[0]) : {}; } catch { got = {}; }
  const merged = { ...have };
  for (const k of keys) if (typeof got[k] === 'string' && got[k].trim() && !/[一-鿿]/.test(got[k])) merged['feature:' + k] = got[k].trim().replace(/\.$/, '');
  fs.mkdirSync(mvDir(projectId, sceneId), { recursive: true });
  fs.writeFileSync(namesFile(projectId, sceneId), JSON.stringify(merged, null, 1));
  return merged;
}

/**
 * 母本主材底色（站位 12-04：材质光照层是白墙白地，H3 低降噪下几乎不改画面，出来是白模质感）：
 * 按母本 finish 的主材文字，一次定出地面、墙、吊顶、门、门框、椅、深木的 RGB，存进 names_en.json 的 palette（主材文字变了才重定）。
 * 返回 { floor:[r,g,b], ... } 或 {}；白模渲染时经 SM_PALETTE 传给 scene_master.py。
 */
export const PALETTE_KEYS = ['floor', 'wall', 'wall_dark', 'ceiling', 'door', 'door_frame', 'chair', 'dark_wood'];
export function cleanPalette(raw) {
  const out = {};
  for (const k of PALETTE_KEYS) {
    const v = raw && raw[k];
    if (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((x) => Number.isFinite(Number(x)))) out[k] = v.slice(0, 3).map((x) => Math.max(0, Math.min(255, Math.round(Number(x)))));
  }
  return out;
}
export async function ensurePalette(projectId, sceneId, M, chat) {
  const have = loadNamesEn(projectId, sceneId);
  const f = (M && M.finish) || {};
  const src = finishText(M);   // 全部材质说明（含工位家具做法；工位区这类地点没有「主材」一项）
  if (!src) return {};
  const sig = createHash('md5').update(src).digest('hex').slice(0, 10);
  if (have.palette && have.palette.sig === sig) return cleanPalette(have.palette.rgb);
  if (!chat) return {};
  const r = await chat([{ role: 'system', content: '你是影视美术，给三维白模定材质底色。只输出 JSON 对象。' }, { role: 'user', content: '按下面的主材，给这些表面各定一个最接近真实材质的平均 RGB（0–255 整数数组）：floor 地面、wall 南北墙、wall_dark 东西墙（比 wall 略暗）、ceiling 吊顶、door 门扇、door_frame 门框、chair 椅子（座面和椅背）、dark_wood 深色木作。主材没写到的表面按档次推一个合理的颜色。只输出 {"floor":[r,g,b],…}：' + '\n' + src }]);
  let got = {};
  try { const m = String((r && r.content) || '').match(/\{[\s\S]*\}/); got = m ? JSON.parse(m[0]) : {}; } catch { got = {}; }
  const rgb = cleanPalette(got);
  if (!Object.keys(rgb).length) return {};
  fs.mkdirSync(mvDir(projectId, sceneId), { recursive: true });
  fs.writeFileSync(namesFile(projectId, sceneId), JSON.stringify({ ...loadNamesEn(projectId, sceneId), palette: { sig, rgb } }, null, 1));
  return rgb;
}

/** 本地点所有过了站位验收的镜里找能复用的：reusePlan 成立的里头，横移最小、其次前移最少的那镜。返回 { near, plan } 或 null。 */
export function findReuse(projectId, sceneId, cam, { exclude = '', room = null, ...opt } = {}) {
  const rec = loadAccepted(projectId, sceneId);
  let best = null;
  for (const [sid, e] of Object.entries(rec.shots || {})) {
    if (sid === exclude || !e || e.site_ok !== true || !e.cam || e.reused_from) continue;   // 只认本身画出来的图，不拿复用图再复用
    const abs = stillAccepted(projectId, e); if (!abs) continue;
    const turn = Math.abs((((Number(e.cam.yaw) - Number(cam.yaw)) % 360) + 540) % 360 - 180);
    const near = { abs, shot_id: sid, turn: Math.round(turn), cam: e.cam, dist: 0 };
    const plan = reusePlan(cam, near, { ...opt, room });
    if (!plan) continue;
    const key = plan.lateral * 10 + plan.forward;
    if (!best || key < best.key) best = { near, plan, key };
  }
  return best ? { near: best.near, plan: best.plan } : null;
}

/**
 * 复制项目、增量同步时把源项目各地点「过审的多视角总图」带到目标项目（总导 12-04 批）：只带总图条目和那张图，
 * 不带本镜机位场景图（按源项目的镜头 id 记的，目标项目分镜重拆后对不上）。目标地点已经有自己的总图就不动。
 * 返回带过去的地点数。dryRun 只数不写。
 */
export function copyMvOverviews(srcProjectId, dstProjectId, { dryRun = false } = {}) {
  const srcRoot = sceneMasterDir(srcProjectId); const dstRoot = sceneMasterDir(dstProjectId);
  if (!fs.existsSync(srcRoot)) return 0;
  let n = 0;
  for (const e of fs.readdirSync(srcRoot, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    let rec; try { rec = JSON.parse(fs.readFileSync(path.join(srcRoot, e.name, 'mv', MV_ACCEPTED_FILE), 'utf8')); } catch { continue; }
    const ov = rec && rec.overview; if (!ov || !ov.file) continue;
    const srcFile = path.join(srcRoot, '..', ov.file); if (!fs.existsSync(srcFile)) continue;
    const dstRecFile = path.join(dstRoot, e.name, 'mv', MV_ACCEPTED_FILE);
    let cur = null; try { cur = JSON.parse(fs.readFileSync(dstRecFile, 'utf8')); } catch { /* 目标还没有 */ }
    if (cur && cur.overview && cur.overview.file && fs.existsSync(path.join(dstRoot, '..', cur.overview.file))) continue;
    n++;
    if (dryRun) continue;
    const dstFile = path.join(dstRoot, '..', ov.file);
    fs.mkdirSync(path.dirname(dstFile), { recursive: true }); fs.copyFileSync(srcFile, dstFile);
    fs.mkdirSync(path.dirname(dstRecFile), { recursive: true });
    fs.writeFileSync(dstRecFile, JSON.stringify({ ...(cur || { shots: {}, failed: {} }), overview: { ...ov, copied_from: srcProjectId } }, null, 1));
  }
  return n;
}
