// 复制项目做测试副本（总导 12-04：改编剧本迭代要一个绑原项目资产、但不动原项目正式剧本的测试项目，IC 没有现成的复制）。
// 复制：项目设置和 context、全部资产（新 id，parent_id 照映射改）、章节（原著；剧本可选）、
//       资产文件、地点表、戏份说明、站位表、项目 context 目录、画外音声源、场景母本 JSON（不含多视角出图 mv/，那是 GB 级渲染）。
// 不复制：分镜、候选视频、导出、抽帧、日志、各类 jsonl 历史。复制出来的 JSON 里原资产 id 一律换成新 id。
// 原项目只读，不改一个字段。
import fs from 'node:fs';
import path from 'node:path';
import { Projects, Assets, Chapters, Shots } from './db.js';
import { projectDir } from './config.js';
import { recordCopyMap } from './asset-sync.js';
import { copyMvOverviews, MV_KIND } from './scene-mv.js';
import { ARCHIVED_ASSETS_KEY } from './asset-archive.js';

const COPY_DIRS = ['assets', 'scene_notes', 'blocking', 'context', '画外音声源'];
const COPY_FILES = ['locations.json'];
const JSON_EXT = /\.(json|jsonl|md|txt)$/i;

function copyTree(src, dst, { skipDir = () => false } = {}) {
  if (!fs.existsSync(src)) return 0;
  let n = 0;
  const st = fs.statSync(src);
  if (st.isFile()) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); return 1; }
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.isDirectory() && skipDir(e.name, path.join(src, e.name))) continue;
    n += copyTree(path.join(src, e.name), path.join(dst, e.name), { skipDir });
  }
  return n;
}

function rewriteIds(root, map) {
  if (!fs.existsSync(root)) return 0;
  const keys = [...map.keys()].sort((a, b) => b.length - a.length);
  if (!keys.length) return 0;
  const re = new RegExp(keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  let n = 0;
  const walk = (p) => {
    const st = fs.statSync(p);
    if (st.isDirectory()) { for (const e of fs.readdirSync(p)) walk(path.join(p, e)); return; }
    if (!JSON_EXT.test(p) || st.size > 20 * 1024 * 1024) return;
    const s = fs.readFileSync(p, 'utf8'); const t = s.replace(re, (m) => map.get(m));
    if (t !== s) { fs.writeFileSync(p, t); n++; }
  };
  walk(root);
  return n;
}

/**
 * @param {string} srcId 原项目 id
 * @param {{ name:string, chapters?:string[]|null, withScripts?:boolean }} opts chapters 只复制这些章（标题）；withScripts=false 时剧本留空
 * @returns {{ project_id:string, name:string, assets:number, chapters:number, files:number, rewritten:number }}
 */
export function copyProjectForTest(srcId, { name, chapters = null, withScripts = true, shots = null } = {}) {
  const p = Projects.get(srcId);
  if (!p) throw Object.assign(new Error('项目不存在'), { code: 'NOT_FOUND' });
  const nm = String(name || '').trim() || (p.name + '·测试副本');
  const want = Array.isArray(chapters) && chapters.length ? new Set(chapters.map(String)) : null;
  const rows = Chapters.list(srcId).filter((c) => !want || want.has(c.title)).map((c) => ({ title: c.title, novel: c.novel || '', script: withScripts ? (c.script || '') : '' }));
  // 指定了章节却一个都没对上（例如请求体编码不对、标题写错）：直接报错，不退回建一个空的第1章（12-04 建出过两个空副本）
  if (want && !rows.length) throw Object.assign(new Error('指定的章节一个都没找到：' + [...want].slice(0, 5).join('、') + '（检查章节标题和请求体编码是否 UTF-8）'), { code: 'BAD_CHAPTERS' });
  const np = Projects.create({ name: nm, type: p.type, style: p.style, video_resolution: p.video_resolution, video_aspect_ratio: p.video_aspect_ratio, video_width: p.video_width, video_height: p.video_height, image_resolution: p.image_resolution, target_duration: p.target_duration, enable_bgm: p.enable_bgm, enable_subtitles: p.enable_subtitles, auto_script: p.auto_script, enable_chibi: p.enable_chibi, enable_vfx: p.enable_vfx, enable_slang: p.enable_slang, enable_jokes: p.enable_jokes, chapters: rows });
  const map = new Map([[srcId, np.id]]);
  // 资产：先建（父在前），再按映射补全字段
  const assets = Assets.list(srcId);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const depth = (a, d = 0) => (a.parent_id && byId.has(a.parent_id) && d < 10 ? depth(byId.get(a.parent_id), d + 1) + 1 : 0);
  const order = [...assets].sort((a, b) => depth(a) - depth(b));
  for (const a of order) {
    const na = Assets.create(np.id, { category: a.category, name: a.name, description: a.description || '', parent_id: a.parent_id ? (map.get(a.parent_id) || '') : '', voice_desc: a.voice_desc || '', prompt: a.prompt || '', negative_prompt: a.negative_prompt || '', prompt_locked: a.prompt_locked ? 1 : 0 }, { allowDuplicate: true, dupCheck: '复制项目照源复制' });
    map.set(a.id, na.id);
  }
  const remap = (v) => JSON.parse(JSON.stringify(v ?? null).replace(new RegExp([...map.keys()].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '$^', 'g'), (m) => map.get(m)));
  for (const a of assets) {
    const { id, project_id, created_at, updated_at, ...rest } = a;
    Assets.update(map.get(id), { ...rest, parent_id: a.parent_id ? (map.get(a.parent_id) || '') : '', params: remap(a.params || {}), versions: a.versions || [] });
  }
  const nch = Chapters.list(np.id).length;
  // 文件
  const src = projectDir(srcId); const dst = projectDir(np.id);
  let files = 0;
  for (const d of COPY_DIRS) files += copyTree(path.join(src, d), path.join(dst, d));
  for (const f of COPY_FILES) files += copyTree(path.join(src, f), path.join(dst, f));
  files += copyTree(path.join(src, 'scene_master'), path.join(dst, 'scene_master'), { skipDir: (n) => n === 'mv' });
  const rewritten = rewriteIds(dst, map);
  // context 最后写（里面可能有资产 id）
  // 交付关掉：测试副本绝不能把成片复制进原项目的交付目录（EPn.mp4 会被覆盖）
  Projects.update(np.id, { context: remap({ ...(p.context || {}), delivery_enabled: false, delivery_dir: '', copied_from: { project_id: srcId, at: new Date().toISOString() } }) });
  recordCopyMap(np.id, srcId, map);   // 后面增量同步资产（asset-sync.js）直接用
  // 多视角：带上过审的总图（不带 GB 级 mv 出图）；源项目「第N章第M镜机位场景图」按源镜头记的，副本里没有文件也对不上新分镜，归档（总导 12-04 批）
  const mvOverviews = copyMvOverviews(srcId, np.id);
  const shotScene = assets.filter((a) => a.params && a.params.kind === MV_KIND.shot).map((a) => map.get(a.id)).filter(Boolean);
  if (shotScene.length) { const cur = new Set((((Projects.get(np.id) || {}).context || {})[ARCHIVED_ASSETS_KEY]) || []); shotScene.forEach((id) => cur.add(id)); Projects.setContextKey(np.id, ARCHIVED_ASSETS_KEY, [...cur]); }
  // 指定镜的分镜（12-17 小样）：shots = { '第1章': [3,4,5] }，只带内容和绑定，不带视频、提示词、首尾帧；镜号照原来的先后重排，从 1 起
  let nshots = 0;
  for (const [ch, idxs] of Object.entries(shots || {})) {
    const pick = Shots.list(srcId).filter((s) => s.chapter === ch && (idxs || []).map(Number).includes(Number(s.idx))).sort((a, b) => Number(a.idx) - Number(b.idx));
    pick.forEach((s, i) => {
      const f = remap({ chapter: s.chapter, scene_name: s.scene_name, camera: s.camera, visual: s.visual, dialogue: s.dialogue, narration: s.narration, sub_shots: s.sub_shots, duration: s.duration, character_ids: s.character_ids, scene_ids: s.scene_ids, prop_ids: s.prop_ids, costume_ids: s.costume_ids, age_ids: s.age_ids, audio_ids: s.audio_ids, resolution: s.resolution, aspect_ratio: s.aspect_ratio, mode: s.mode });
      const n = Shots.create(np.id, { ...f, idx: i + 1, status: 'pending' });
      Shots.setPlanFields(n.id, { segment_no: Number(s.segment_no) || 0, blocking: s.blocking || '', pending_names: '' });
      Shots.setCutIn(n.id, { state: 'none', reason: '小样副本：单独出，不接上一镜', at: Date.now() }); nshots++;
    });
  }
  return { project_id: np.id, name: nm, shots: nshots, assets: assets.length, chapters: nch, files, rewritten, mv_overviews: mvOverviews, archived_shot_scene: shotScene.length };
}
