// 资产分析任务（Andy 11-26「V3 不用从头再分析，但是要掌握这个技能，我们现在要迭代好系统」；adapt J-004 + J2「资产制作」分卷）：
// 外部 Agent 的受限工具集 + 任务提示词。只读本项目原著和规则书，写地点表、戏份说明、缺图单；不出图、不出片、不改分镜。
// 被 runner.js（提示词、工具集名）和 mcp-server.mjs（工具过滤、专用工具）引用；任务提交在 asset-analyze.js。
import fs from 'node:fs';
import path from 'node:path';
import { Chapters, Assets, Projects, projectDir } from '../core/index.js';
import { getLocations, saveLocations } from '../core/locations.js';
import { listSceneNotes, getSceneNote, saveSceneNote } from '../core/scene-notes.js';
import { getGapList, mergeGapList, gapCoverage, renderGapListMd, createAssetSlots } from '../core/asset-gaps.js';
import { nameAlignment, renameAsset } from '../core/name-align.js';
import { viewReferenceAsset, imagePayload } from '../core/reference-assets.js';
import { loadRuleIndex } from '../core/rule-book.js';
import { readSkillLines, skillDir } from './skill-engine.js';
import { FACE_HURT_RE } from '../core/asset-image-work.js';

export const ASSET_ANALYZE_TOOLSET = 'asset-analyze';
export const ASSET_ANALYZE_SKILL = 'adapt-rules';
export const ASSET_ANALYZE_REFS = ['戏份说明模板.md', '戏份说明例_虚构.md', '资产出图与审图.md'];
// 规则书里实际有的才要求读（新参考文件随规则书上线，没上之前不卡任务）
export function requiredAnalyzeRefs() {
  let dir = '';
  try { dir = path.join(skillDir(ASSET_ANALYZE_SKILL), 'references'); } catch { return ASSET_ANALYZE_REFS.slice(0, 2); }
  return ASSET_ANALYZE_REFS.filter((r) => fs.existsSync(path.join(dir, r)));
}
const READ_CHARS_MAX = 20000;

export const ASSET_ANALYZE_READ_TOOLS = new Set(['skill', 'skill_lines', 'skill_reference', 'get_project', 'report', 'report_rule_gap']);
export const ARCHIVED_ASSETS_KEY = 'archived_asset_ids';
const chArg = { type: 'integer' };
export const ASSET_ANALYZE_EXTRA_TOOLS = [
  { type: 'function', function: { name: 'search_novel', description: '全书关键词检索本项目原著：返回命中的章号和所在句子（可限章节范围）。用地点名、人物名、区域词找某个地点的生命周期（第一次和最后一次真正出现在戏里的章）。读完规则才能用。', parameters: { type: 'object', properties: { keywords: { type: 'array', items: { type: 'string' } }, chapter_from: chArg, chapter_to: chArg, max_hits: { type: 'integer', description: '最多返回多少条命中句（缺省 200，上限 600）' } }, required: ['keywords'] } } },
  { type: 'function', function: { name: 'read_chapter_novel', description: '读本项目某一章的原著正文（按章号；长章可用 from / to 字符位置分段读，单次最多 20000 字）。只读生命周期内的相关章。读完规则才能用。', parameters: { type: 'object', properties: { chapter: { type: 'integer', description: '章号（第 N 章的 N）' }, from: { type: 'integer' }, to: { type: 'integer' } }, required: ['chapter'] } } },
  { type: 'function', function: { name: 'list_assets', description: '读本项目资产库（名字、类别、描述摘要、有没有图）。已归档的旧资产不列（不当已有定稿用）。', parameters: { type: 'object', properties: { category: { type: 'string' } }, required: [] } } },
  { type: 'function', function: { name: 'get_locations', description: '读本项目地点表（地点 ID｜地点名｜生命周期首末章｜变体｜资产 ID）和存疑。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'save_locations', description: '保存本项目地点表（整份覆盖，旧版留档）。rows 每项 {id, name（全剧唯一写法）, aliases, first_chapter, last_chapter, kind（内景/外景…）, variants:[{name, asset_id, note}], asset_ids, note}；doubts 每项 {question, chapters, options}：拿不准是不是同一个地方的列这里，不自己拍板。', parameters: { type: 'object', properties: { rows: { type: 'array', items: { type: 'object' } }, doubts: { type: 'array', items: { type: 'object' } } }, required: ['rows'] } } },
  { type: 'function', function: { name: 'list_scene_notes', description: '列出本项目已写的戏份说明（key、字数）。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'get_scene_note', description: '读一份戏份说明（key = 地点 ID 或资产名）。', parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } } },
  { type: 'function', function: { name: 'save_scene_note', description: '保存一份戏份说明（md，按戏份说明模板写：生命周期、逐章出场与引文、功能区、人数峰值、动线、规模口径〔原著明写 / 想象补写分开标〕、跨章状态、存疑、布局表）。key = 地点 ID（场景）或资产名（人物服装 / 道具）。覆盖时旧版留档。', parameters: { type: 'object', properties: { key: { type: 'string' }, text: { type: 'string' } }, required: ['key', 'text'] } } },
  { type: 'function', function: { name: 'save_gap_list', description: '更新本项目的完整缺图单（合并式：同名同类的行用这次的替换，没提到的旧行保留）。items 每项 {kind:scene|costume|prop|character, name, location_id, note_key（对应的戏份说明 key）, requirement（要画什么，引戏份说明和布局表）}；写了戏份说明但这次不出图的，也要列一行 {kind, name, note_key, need_image:false, reason}。只有明确不需人物板的独立 character 另写 image_requirement:"none"，reason 给现行依据，可给 voice_desc；复用图/服装板不算免图，恢复图要求用 "required"。voids：要作废的旧行 [{name, kind?, replaced_by（替代它的新行名称）, reason}]（比如旧口径的「光幕·不带可读文字」），作废后不留冲突行。保存后返回还没进缺图单的戏份说明 key，要补齐。会自动附 adapt J-009 原文，并另存一份当前缺图单.md。', parameters: { type: 'object', properties: { items: { type: 'array', items: { type: 'object' } }, voids: { type: 'array', items: { type: 'object' } }, note: { type: 'string' } }, required: [] } } },
  { type: 'function', function: { name: 'create_asset_slots', description: '按缺图单给有效、要出图的行及明确 image_requirement:none 的独立 character 建 IC 资产槽（只建行，不出图、不造音色）：人物 character；「角色名·…」的服装 / 状态变体（含系统的光幕版式）建成 costume 挂在角色下；场景、道具各自建。同名同类没归档的复用，已归档的不复用。缺图单每行写回 asset_id，地点表变体名对上的也写上。缺图单定稿后最后调一次。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'update_asset_description', description: '只改本项目资产的 description（记进改动日志）。资产描述和定稿图、戏份说明对不上的（写稿会读描述），用它改成和定稿图、戏份说明一致；名字、图、提示词都不动。', parameters: { type: 'object', properties: { asset_id: { type: 'string' }, text: { type: 'string' }, reason: { type: 'string' } }, required: ['asset_id', 'text', 'reason'] } } },
  { type: 'function', function: { name: 'view_asset_image', description: '只读看本项目资产库里已挂的图（V3 已审定稿是最高依据：布局表、桌数、人数峰值、出入口照它对齐；底图只在还没出定稿时用）。按 asset_id 或资产名。', parameters: { type: 'object', properties: { asset_id: { type: 'string' }, name: { type: 'string' } }, required: [] } } },
  { type: 'function', function: { name: 'view_reference_asset', description: '只读看参考项目（本项目登记过的，如 V2）的定稿资产：按 asset_id，或按名字 / 编号前缀（如 S434_MV）找；命中一个返回描述和图，命中多个返回候选清单。拿 V2 图做底图时，先用它亲眼看过底图再写布局表、戏份说明、出图要求；缺图单行（save_gap_list）和地点表变体用 base_ref {project_id, asset_id, name, cell} 记底图。不能写、不能改参考项目。', parameters: { type: 'object', properties: { asset_id: { type: 'string' }, name: { type: 'string' }, project_id: { type: 'string' }, with_image: { type: 'boolean' } }, required: [] } } },
  { type: 'function', function: { name: 'get_name_alignment', description: '剧本人名 / 地点名 ↔ 资产名对齐（纯读）：各章剧本的说话人、在场人物原文、场头地点，和资产库（未归档）人物资产名、地点表比对；列出剧本说话人里资产库没有的名字、场头地点里地点表没有的名字、没在任何剧本里出现的人物资产。不传 chapters 就用本次分析范围。', parameters: { type: 'object', properties: { chapters: { type: 'array', items: { type: 'number' }, description: '[起, 止]' } }, required: [] } } },
  { type: 'function', function: { name: 'rename_asset', description: '改资产名，以剧本叫法为准（asset_id 不变）：人物改名时挂在它下面的「旧名·…」服装/年龄变体一起改前缀；缺图单行、地点表变体名同步改；记 rename_log。同类已有同名会拒绝（列存疑，别改成重名）。', parameters: { type: 'object', properties: { asset_id: { type: 'string' }, new_name: { type: 'string' }, reason: { type: 'string' } }, required: ['asset_id', 'new_name'] } } },
  { type: 'function', function: { name: 'get_gap_list', description: '读本项目缺图单（含覆盖检查）。单子太长时必须按 names / asset_ids / kind 筛选，或用 offset、limit 分页，取得原行完整 requirement 后再更新；筛选不改源文件。', parameters: { type: 'object', properties: { names: { type: 'array', items: { type: 'string' } }, asset_ids: { type: 'array', items: { type: 'string' } }, kind: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 100 } }, required: [] } } },
];
const EXTRA_NAMES = new Set(ASSET_ANALYZE_EXTRA_TOOLS.map((t) => t.function.name));
const NEED_RULES = new Set(['search_novel', 'read_chapter_novel']);
const WRITE_TOOLS = new Set(['save_locations', 'save_scene_note', 'save_gap_list']);

export function isAssetAnalyzeToolAllowed(name) { return ASSET_ANALYZE_READ_TOOLS.has(name) || EXTRA_NAMES.has(name); }
export function isAssetAnalyzeExtraTool(name) { return EXTRA_NAMES.has(name); }
export function assetAnalyzeToolDefinitions(allDefs) {
  return [...(allDefs || []).filter((t) => ASSET_ANALYZE_READ_TOOLS.has(t.function.name)), ...ASSET_ANALYZE_EXTRA_TOOLS];
}

// 本任务进程里读过的规则：skill(adapt-rules) 基础段 + J2「资产制作」分卷（skill_lines 读）+ 参考文件。没读完不给原著。
const served = { skill: false, refs: new Set(), writes: 0, lines: [] };
/** J2「资产制作」分卷的行号（index.json 里 when 含 asset 的分卷）；没有返回 null。 */
export function j2Range() {
  try {
    const idx = loadRuleIndex(ASSET_ANALYZE_SKILL);
    const s = ((idx && idx.sections) || []).find((x) => (x.when || []).includes('asset') || x.id === 'J2');
    return s ? { from: s.start, to: s.end, title: s.title || 'J2' } : null;
  } catch { return null; }
}
export function j2Hint() { const r = j2Range(); return r ? 'skill_lines(name="' + ASSET_ANALYZE_SKILL + '", from=' + r.from + ', to=' + r.to + ')（J2「资产制作」分卷）' : ''; }
const coveredJ2 = () => { const r = j2Range(); if (!r) return true; for (let l = r.from; l <= r.to; l++) if (!served.lines.some(([a, b]) => a <= l && l <= b)) return false; return true; };
export function noteAssetAnalyzeToolCall(name, args) {
  const a = args || {};
  if (name === 'skill' && String(a.name || '').trim() === ASSET_ANALYZE_SKILL) served.skill = true;
  if (name === 'skill_reference' && String(a.name || '').trim() === ASSET_ANALYZE_SKILL && ASSET_ANALYZE_REFS.includes(String(a.ref || ''))) served.refs.add(String(a.ref));
  if (name === 'skill_lines' && String(a.name || '').trim() === ASSET_ANALYZE_SKILL) served.lines.push([Number(a.from) || 0, Number(a.to) || 0]);
}
export function _resetAssetAnalyzeServed() { served.skill = false; served.refs = new Set(); served.writes = 0; served.lines = []; }
export function assetAnalyzeRulesMissing() {
  const out = [];
  if (!served.skill) out.push('skill(name="' + ASSET_ANALYZE_SKILL + '")（基础段）');
  if (!coveredJ2()) out.push(j2Hint());
  for (const r of requiredAnalyzeRefs()) if (!served.refs.has(r)) out.push('skill_reference(name="' + ASSET_ANALYZE_SKILL + '", ref="' + r + '")');
  return out;
}

const chapterNo = (c) => { const m = String(c.title || '').match(/第\s*(\d+)\s*章/); return m ? Number(m[1]) : Number(c.seq) || 0; };
function chaptersOf(projectId) { return Chapters.list(projectId).map((c) => ({ ...c, no: chapterNo(c) })).sort((a, b) => a.no - b.no); }

/** J-009 原文（缺图单附带）：adapt-rules 规则全文里 〔J-009〕 那一节。 */
export function j009Text() {
  try {
    const idx = loadRuleIndex(ASSET_ANALYZE_SKILL);
    if (!idx) return '';
    // 规则书过了单次 skill_lines 上限（4 万字）后整本读会抛错、被 catch 成空 → 缺图单写「没读到 J-009 原文」（总导 11-26）。分段读。
    const total = idx.total_lines || 2000; const parts = [];
    for (let a = 1; a <= total; a += 150) parts.push(readSkillLines(ASSET_ANALYZE_SKILL, a, Math.min(total, a + 149)).text.replace(/\n$/, ''));
    const full = parts.join('\n').split('\n');
    const i = full.findIndex((l) => /^###\s*〔J-009〕/.test(l));
    if (i < 0) return '';
    let j = i + 1; while (j < full.length && !/^###\s|^##\s/.test(full[j])) j++;
    return full.slice(i, j).join('\n').trim();
  } catch { return ''; }
}

export async function runAssetAnalyzeExtraTool(ctx, name, args = {}) {
  if (NEED_RULES.has(name)) {
    const miss = assetAnalyzeRulesMissing();
    if (miss.length) throw new Error('先读规则再读原著。还没读：' + miss.join('、'));
  }
  const range = ctx.chapterRange || null;
  if (name === 'search_novel') {
    const kws = (Array.isArray(args.keywords) ? args.keywords : [args.keywords]).map((k) => String(k || '').trim()).filter(Boolean);
    if (!kws.length) throw new Error('keywords 为空');
    const from = Number(args.chapter_from) || 0; const to = Number(args.chapter_to) || 0;
    const max = Math.min(600, Math.max(1, Number(args.max_hits) || 200));
    const hits = []; const perChapter = {};
    for (const c of chaptersOf(ctx.projectId)) {
      if ((from && c.no < from) || (to && c.no > to)) continue;
      const sentences = String(c.novel || '').split(/(?<=[。！？!?…\n])/);
      for (const s of sentences) {
        const hit = kws.filter((k) => s.includes(k));
        if (!hit.length) continue;
        perChapter[c.no] = (perChapter[c.no] || 0) + 1;
        if (hits.length < max) hits.push({ chapter: c.no, keywords: hit, sentence: s.trim().slice(0, 160) });
      }
    }
    const chs = Object.keys(perChapter).map(Number).sort((a, b) => a - b);
    return JSON.stringify({ keywords: kws, chapters_hit: chs, first_chapter: chs[0] || null, last_chapter: chs[chs.length - 1] || null, per_chapter: perChapter, hits, truncated: Object.values(perChapter).reduce((a, b) => a + b, 0) > hits.length });
  }
  if (name === 'read_chapter_novel') {
    const no = Number(args.chapter);
    const c = chaptersOf(ctx.projectId).find((x) => x.no === no);
    if (!c) throw new Error('没有第 ' + no + ' 章');
    const text = String(c.novel || '');
    const from = Math.max(0, Number(args.from) || 0);
    const to = Math.min(text.length, Number(args.to) || from + READ_CHARS_MAX, from + READ_CHARS_MAX);
    return JSON.stringify({ chapter: no, title: c.title, chars: text.length, from, to, text: text.slice(from, to), ...(to < text.length ? { more: '还有 ' + (text.length - to) + ' 字，用 from=' + to + ' 接着读' } : {}), ...(range && (no < range[0] || no > range[1]) ? { note: '本章在本次分析范围（第 ' + range[0] + '–' + range[1] + ' 章）之外：只在确认生命周期时读' } : {}) });
  }
  if (name === 'list_assets') {
    const arch = new Set(((Projects.get(ctx.projectId) || {}).context || {})[ARCHIVED_ASSETS_KEY] || []);
    const rows = Assets.list(ctx.projectId).filter((a) => !arch.has(a.id) && (!args.category || a.category === args.category))
      .map((a) => ({ id: a.id, name: a.name, category: a.category, parent_id: a.parent_id || '', has_image: !!a.image_path, description: String(a.description || '').slice(0, 200) }));
    return JSON.stringify({ assets: rows, archived_hidden: arch.size });
  }
  if (name === 'get_locations') return JSON.stringify(getLocations(ctx.projectId));
  if (name === 'save_locations') { const doc = saveLocations(ctx.projectId, args, { source: 'asset-analyze', job_id: ctx.jobId || '' }); served.writes++; return JSON.stringify({ saved: true, rows: doc.rows.length, doubts: doc.doubts.length }); }
  if (name === 'list_scene_notes') return JSON.stringify(listSceneNotes(ctx.projectId));
  if (name === 'get_scene_note') return JSON.stringify(getSceneNote(ctx.projectId, args.key) || { key: args.key, text: '', note: '还没有这份戏份说明' });
  if (name === 'save_scene_note') { const r = saveSceneNote(ctx.projectId, args.key, args.text); served.writes++; return JSON.stringify({ saved: true, ...r }); }
  if (name === 'create_asset_slots') {
    const arch = ((Projects.get(ctx.projectId) || {}).context || {})[ARCHIVED_ASSETS_KEY] || [];
    const r = createAssetSlots(ctx.projectId, { archivedIds: arch, jobId: ctx.jobId || '' });
    const md = renderGapListMd(r.doc, { title: '已建资产槽', j009: j009Text(), style: (Projects.get(ctx.projectId) || {}).style || '' });
    const d = path.join(projectDir(ctx.projectId), 'asset_gaps'); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, '当前缺图单.md'), md);
    served.writes++;
    return JSON.stringify({ created: r.created.length, reused: r.reused.length, skipped: r.skipped, parent_rows_added: r.parent_rows, location_variants_filled: r.location_variants_filled, created_list: r.created.slice(0, 80) });
  }
  if (name === 'update_asset_description') {
    const a = Assets.get(String(args.asset_id || ''));
    if (!a || a.project_id !== ctx.projectId) throw new Error('资产不在本项目：' + args.asset_id);
    const text = String(args.text || '').trim();
    if (!text) throw new Error('text 为空');
    if (text.length > 4000) throw new Error('描述超过 4000 字');
    if (!String(args.reason || '').trim()) throw new Error('reason 要写为什么改（对不上哪张定稿图 / 哪份戏份说明）');
    const before = String(a.description || '');
    Assets.update(a.id, { description: text });
    served.writes++;
    return JSON.stringify({ updated: true, asset_id: a.id, name: a.name, before_chars: before.length, after_chars: text.length, reason: String(args.reason) });
  }
  if (name === 'view_asset_image') {
    const arch = new Set(((Projects.get(ctx.projectId) || {}).context || {})[ARCHIVED_ASSETS_KEY] || []);
    const all = Assets.list(ctx.projectId).filter((a) => !arch.has(a.id));
    const a = args.asset_id ? all.find((x) => x.id === String(args.asset_id)) : all.find((x) => x.name === String(args.name || '').trim()) || all.find((x) => x.name.includes(String(args.name || '').trim()));
    if (!a) return JSON.stringify({ found: 0, note: '本项目没有这个资产（已归档的不算）' });
    const meta = { found: 1, asset_id: a.id, name: a.name, category: a.category, source: a.source || '', image_updated_at: a.updated_at, description: String(a.description || '').slice(0, 2000) };
    if (!a.image_path) return JSON.stringify({ ...meta, note: '还没有图' });
    const img = imagePayload(path.join(projectDir(ctx.projectId), a.image_path));
    return img ? { text: JSON.stringify(meta), images: [img] } : JSON.stringify({ ...meta, note: '图太大没附上' });
  }
  if (name === 'view_reference_asset') {
    const r = viewReferenceAsset(ctx.projectId, { asset_id: args.asset_id, name: args.name, project_id: args.project_id, with_image: args.with_image !== false });
    return r && r.images ? r : JSON.stringify(r);
  }
  if (name === 'get_name_alignment') {
    const arch = ((Projects.get(ctx.projectId) || {}).context || {})[ARCHIVED_ASSETS_KEY] || [];
    const want = Array.isArray(args.chapters) && args.chapters.length === 2 ? args.chapters.map(Number) : (range || null);
    return JSON.stringify(nameAlignment(ctx.projectId, { chapters: want, archivedIds: arch }));
  }
  if (name === 'rename_asset') {
    const arch = ((Projects.get(ctx.projectId) || {}).context || {})[ARCHIVED_ASSETS_KEY] || [];
    const r = renameAsset(ctx.projectId, String(args.asset_id || ''), args.new_name, { reason: String(args.reason || ''), jobId: ctx.jobId || '', j009: j009Text(), archivedIds: arch });
    served.writes++;
    return JSON.stringify(r);
  }
  if (name === 'get_gap_list') {
    const doc = getGapList(ctx.projectId);
    const names = Array.isArray(args.names) ? new Set(args.names.map((v) => String(v).trim())) : null;
    const ids = Array.isArray(args.asset_ids) ? new Set(args.asset_ids.map((v) => String(v).trim())) : null;
    const kind = String(args.kind || '').trim();
    const rows = (doc.items || []).filter((row) => (!names || names.has(row.name))
      && (!ids || ids.has(row.asset_id)) && (!kind || row.kind === kind));
    const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
    const limit = args.limit == null ? rows.length : Math.max(1, Math.min(100, Math.floor(Number(args.limit) || 1)));
    const items = rows.slice(offset, offset + limit);
    return JSON.stringify({ ...doc, items, total: rows.length, returned: items.length,
      next_offset: offset + items.length < rows.length ? offset + items.length : null,
      coverage: gapCoverage(ctx.projectId, doc) });
  }
  if (name === 'save_gap_list') {
    const items = (Array.isArray(args.items) ? args.items : []).filter((x) => x && typeof x === 'object');
    const voids = (Array.isArray(args.voids) ? args.voids : []).filter((x) => x && typeof x === 'object');
    if (!items.length && !voids.length) throw new Error('items 和 voids 都为空');
    const { doc, voided } = mergeGapList(ctx.projectId, { items, voids }, { job_id: ctx.jobId || '' });
    const md = renderGapListMd(doc, { title: args.note ? String(args.note).slice(0, 60) : '', j009: j009Text(), style: (Projects.get(ctx.projectId) || {}).style || '' });
    const d = path.join(projectDir(ctx.projectId), 'asset_gaps'); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, '当前缺图单.md'), md);
    const snap = path.join(d, 'asset_analyze_' + Date.now() + '.md');
    fs.writeFileSync(snap, md);
    served.writes++;
    const cov = gapCoverage(ctx.projectId, doc);
    const active = doc.items.filter((x) => x.status !== 'void');
    return JSON.stringify({ saved: true, merged: true, active: active.length, need_image: active.filter((x) => x.need_image !== false).length, voided, file: 'asset_gaps/当前缺图单.md',
      ...(cov.missing.length ? { missing_notes: cov.missing, missing_rule: '这些戏份说明还没进缺图单：要出图的补一行；不出图的列一行 need_image:false 和原因。再调一次 save_gap_list 补齐' } : { coverage: '全部戏份说明都已在缺图单里' }) });
  }
  throw new Error('未知工具：' + name);
}

export function assetAnalyzeWriteCount() { return served.writes; }

// J-015 第 5 条（总导 12-13，韩子骁右脸微肿 4 轮连退）：脸上伤肿的描述写了颜色词 → 列出来，让本轮资产分析按现行规则改写
const FACE_COLOUR_RE = /泛红|发红|红肿|红晕|涨红|透红|带红|微红|偏红|潮红|通红|青紫|发紫|淤青|红印|发白|苍白|发青/;
// 人物底色写成过程词或否定句（晒黑、不晒黑）：底色是长相设定要保留，改成正面的底色（偏深的小麦色肤色），不改成「自然肤色」（总导 12-13）
const BASE_TONE_RE = /(?:不|没)?晒(?:黑|得黝黑)|黝黑/;
// 皮肤上的颜色词：身体部位后面不远跟着颜色词（衣服上的污渍不算，照 J-015 第 4 条写颜色）
const SKIN_PART = '(脸|颊|皮肤|肤|额|鼻|耳|脖|颈|手臂|胳膊|小腿|嘴唇|嘴角|身上)[^。；;，,]{0,14}';
const SKIN_COLOUR_RE = new RegExp(SKIN_PART + '(' + FACE_COLOUR_RE.source + ')');
const SKIN_BASE_RE = new RegExp(SKIN_PART + '(' + BASE_TONE_RE.source + ')|(' + BASE_TONE_RE.source + ')');
export function bodyStateColour(nameAndText, desc) { return (FACE_HURT_RE.test(nameAndText) && FACE_COLOUR_RE.test(desc)) || SKIN_COLOUR_RE.test(desc); }
/** 'state'：临时身体状态写了颜色词（改成只写形态质感）；'base'：人物底色写成晒黑 / 不晒黑（改成正面底色，保留深浅）；都不是返回 '' */
export function skinIssueKind(nameAndText, desc) { return bodyStateColour(nameAndText, desc) ? 'state' : (SKIN_BASE_RE.test(desc) ? 'base' : ''); }
export function faceColourItems(projectId) {
  const out = [];
  try {
    for (const it of (getGapList(projectId).items || [])) {
      const t = String(it.name || '') + String(it.requirement || '');
      const k = it.status !== 'void' ? skinIssueKind(t, String(it.requirement || '')) : ''; if (k) out.push({ where: '缺图单', name: it.name, kind: k });
    }
    for (const a of (Assets.list(projectId) || [])) {
      const t = String(a.name || '') + String(a.description || '');
      const k = skinIssueKind(t, String(a.description || '')); if (k) out.push({ where: '资产描述', name: a.name, kind: k });
    }
  } catch { /* 读不到不挡分析 */ }
  return out;
}

export function buildAssetAnalyzeAgentPrompt({ project, range, requirement }) {
  const fc = project && project.id ? faceColourItems(project.id) : [];
  const r = range ? '第 ' + range[0] + '–' + range[1] + ' 章' : '全书';
  return [
    '【IC「资产分析」任务】给项目「' + ((project && project.name) || '') + '」做资产分析，范围：' + r + '。只做分析和登记：地点表、戏份说明、缺图单。不出图、不出片、不改剧本和分镜。',
    '【外部 Agent 运行时】领域工具由本地 MCP 服务 ic 提供，工具名可能带 mcp__ic__ / ic__ / mcp_ic_ 等前缀，按同名工具调用即可。禁止使用你自身的 shell / 文件读写 / 联网 / 子代理工具；只读本项目原著（search_novel / read_chapter_novel）和规则书，不读项目外的任何文件。',
    ...(requirement ? ['【这次的要求】' + String(requirement).trim()] : []),
    ...(fc.some((x) => x.kind !== 'base') ? ['【按现行规则改写】下面这些行写了临时身体状态（伤、肿、脏、湿、热水冲过、冻、出汗），描述里皮肤带颜色词，不合 J-015 第 5 条（只写形态和质感，状态以外的肤色照这个人的底色）。这轮一并改写：缺图单行用 save_gap_list 改 requirement，资产描述用 update_asset_description 改：' + fc.filter((x) => x.kind !== 'base').slice(0, 20).map((x) => x.where + '「' + x.name + '」').join('、')] : []),
    ...(fc.some((x) => x.kind === 'base') ? ['【按现行规则改写】下面这些行把人物的肤色底色写成了过程词或否定句（晒黑、不晒黑），不合 J-015 第 5 条：底色是长相设定，保留深浅，改成正面写的底色（如「偏深的小麦色肤色」「白净的浅肤色」），照原著；不改成「自然肤色」：' + fc.filter((x) => x.kind === 'base').slice(0, 20).map((x) => x.where + '「' + x.name + '」').join('、')] : []),
    '先读规则（没读完不给原著）：skill(name="adapt-rules")（基础段；资产相关的 J-009～J-013（出图与验收、生命周期与地点表、四问、名副其实等）都在 J2「资产制作」分卷：' + (j2Hint() || 'skill_lines 按地图读 J2') + '）；skill_reference(name="adapt-rules", ref="戏份说明模板.md")；skill_reference(name="adapt-rules", ref="戏份说明例_虚构.md")（虚构教学示例，只学格式和深度，内容一律从本项目原著里找）；规则书里有 references/资产出图与审图.md 的，也读 skill_reference(name="adapt-rules", ref="资产出图与审图.md")。',
    '流程（照 J-010）：',
    '1. 列出范围内的场景（地点）：先 search_novel 用地点、场所类词扫一遍范围内各章，列候选地点；每个地点用地点名、相关人物、区域词再检索全书，定生命周期（第一次和最后一次真正在戏里的章；只嘴上提到的不算；回忆、闪回单独标；同名但不是同一个地方的分开）。',
    '2. 只读生命周期内的相关章（read_chapter_novel），写场所需求分析进戏份说明（save_scene_note，key 用地点 ID）：逐章在这里发生了什么、用到哪些区域（附原著引文）；功能区清单；人数峰值；动线；规模和档次、时段昼夜、跨章状态变化。原著明写的和你想象补写的分开标（规模、尺寸、陈设数量这类原著没写的，标「想象补写」）。',
    '3. 定地点身份进地点表（save_locations）：同一家店、同一间办公室在不同章出现，是同一个地点 ID；原著明写是不同的店（例如「几处位置偏的店」），分开立。拿不准的先读原著自己判断，推不出才写进 doubts，并写明倾向。每行：地点 ID｜地点名（全剧唯一写法）｜生命周期首末章｜内外景、门口、昼夜等变体｜对应的资产 ID（库里已有的才填，list_assets 看）。',
    '4. 一次定布局：在戏份说明里写布局表（生命周期内所有章要用的功能区放进同一张表）。',
    '5. 人物服装、道具也按各自生命周期追踪（服装状态、伤势、道具归属和数量），写进对应的戏份说明（key 用人物名·服装 或 道具名）。',
    '每份戏份说明（场景、人物、服装、道具）开头都先答 J-011 四问：① 生命周期（第几章到第几章，回忆单独标）；② 范围（场景：几个区域、人数峰值、相连空间；人物：和谁同场、在哪些地点；道具：数量、在谁手里、在哪些场景）；③ 功能（功能区和动线 / 要被拿、递、开合的动作 / 要演的动作——功能决定结构）；④ 状态（昼夜、换装、受伤、损毁、数量变化各几种）。按四问定大小和要出几张状态图，缺图单里写清每张状态图。',
    '6. 缺图单是一份合并的完整清单（get_gap_list 先看现有的）：save_gap_list 只传这次新增或改了的行，同名同类会替换旧行；旧口径要作废的行放进 voids（写原因），不留冲突行。写了戏份说明的资产都要进缺图单：要出图的写清要画什么、引哪份戏份说明（note_key）；不出图的列一行 need_image:false 和原因。保存后看返回的 missing_notes，补齐为止。',
    '6b. 资产描述（写稿会读）和定稿图、戏份说明对不上的，用 update_asset_description 改成一致（写明原因）；只改描述，名字、图不动。',
    '7. 缺图单定稿后调 create_asset_slots 建资产槽（只建行不出图，缺图单每行写回 asset_id），看返回的 skipped 有没有该建没建的。',
    '7a. 只需音色或明确按文字描述、不需人物板的独立角色：在 character 行显式登记 need_image:false、image_requirement:"none"、reason（引用现行戏份说明的免图依据），可给 voice_desc；create_asset_slots 会为其建/复用人物槽，音色仍走原生音色阶段。不把“本轮不出图”或“复用服装板”误当免图，需固定形象的角色不能免图；恢复要求时登记 image_requirement:"required"。已有音色不覆盖。',
    '7b. get_gap_list 返回太长时，用 names / asset_ids 筛选目标行或 offset、limit 分页，不因截断猜写原行，也不要求管理会话手工补原文。',
    '7b. 人名 / 地点名对齐（固定步骤，范围内各章有剧本就做）：get_name_alignment 看剧本说话人、在场人物、场头地点和资产名、地点表对不对得上。同一个人对不上的，以剧本叫法为准用 rename_asset 改资产名（asset_id 不变，缺图单和地点表变体会同步）；剧本叫法不规范（如各章叫法不一）或改了会重名的，不改，列进地点表 doubts 存疑。地点名对不上的，在地点表 aliases 里补上剧本叫法。',
    '8. 最后用几句话总结：分析了哪些地点（ID、首末章）、存疑几条、戏份说明几份、缺图几项、建了 / 复用了几个资产槽。',
    '硬性要求：不读项目外的文件；不出图、不出片、不改剧本 / 分镜 / 资产；拿不准的进存疑；规则里确实没写到的情况，自己判断并调用 report_rule_gap 登记；不要中途停下来提问，一直做到保存完成。',
  ].join('\n');
}
