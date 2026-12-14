// 合并缺图单（站位会话 V3 资产打分，总导 11-26）：每次资产分析（含局部重跑）都并进同一份完整缺图单，
// 同名同类的行用新的替换；要作废的旧行标「作废」并写原因，不留互相冲突的两行。
// 覆盖检查：写了戏份说明的资产（scene_notes 的每个 key）都要在缺图单里——要出图的写要画什么，不出图的写 need_image:false 和原因。
// 存储：<项目>/asset_gaps/gaps.json（结构化）+ 当前缺图单.md（给人看 / 派 am）；每次合并前旧版存 gaps_history.jsonl。
import fs from 'node:fs';
import path from 'node:path';
import { projectDir } from './config.js';
import { listSceneNotes, getSceneNote, isRedirectNote } from './scene-notes.js';
import { Assets } from './db.js';
import { isArchivedAsset } from './asset-archive.js';
import { styleWithAnchor } from '../shared/index.js';
import { normBaseRef } from './reference-assets.js';
import { importMissingVoices } from './voice-import.js';
import { getLocations, saveLocations } from './locations.js';

const DIR = 'asset_gaps';
// 缺图单行的要求 / 理由里写明不出图（资产分析漏给 need_image:false 时按文字认）
const NO_IMAGE_TEXT = /不出图(?![标案形])|不派\s*am|只出声[、，,]?不入画|不出人物板/;
const VOICE_ONLY_TEXT = /挂音色|只出声|画外声|电话那头/;
const norm = (s) => String(s || '').replace(/[\s·・\-—_（）()【】\[\]]/g, '').toLowerCase();
export const gapKey = (x) => norm(x.kind) + '|' + norm(x.name);

// 人物 / 人群出图要求固定带这一句（总导 11-26：抽查「大厦门前·围观一批」围观者全是欧美长相）
// 画风样张（总导 11-26 定，前作 V2 定稿资产名）
export const STYLE_SAMPLES = { scene: ['S400_MV', 'S434_MV', 'S156'], character: ['C001_O57', 'C003_B', 'C005_B'] };
export const PEOPLE_LOOK = '中国人长相，当代中国城市普通市民穿着';
// 人数 3 起才算人群（「两位」「一位」是两三个人的对话，不是群戏：12-12 23-2 误报）
const CROWD_RE = /人群|围观|食客|乘客|路人|同事|顾客|客人|满员|满客|(?<![0-9０-９一二三四五六七八九十两几])(?:[0-9０-９]{2,}|[3-9３-９]|[三四五六七八九十][0-9０-９一二三四五六七八九十几]*|[一二两][–\-~～到至]?[三四五六七八九十3-9３-９][0-9０-９一二三四五六七八九十几]*)\s*[名人位]/;
/** 这行要不要带「中国人长相」：人物、服装、年龄；场景里有人的（人群变体，_MV 空场不算）。 */
export function needsPeopleLook(x) {
  const k = norm(x.kind);
  if (k === 'character' || k === 'costume' || k === 'age') return true;
  if (k !== 'scene' || /_MV/.test(String(x.name || ''))) return false;
  return CROWD_RE.test(String(x.name || '') + ' ' + String(x.requirement || ''));
}
export function withPeopleLook(x) {
  if (x.need_image === false || !needsPeopleLook(x) || String(x.requirement || '').includes(PEOPLE_LOOK)) return x;
  x.requirement = (String(x.requirement || '').replace(/[。；;，,\s]+$/, '') + '。' + PEOPLE_LOOK + '。').replace(/^。/, '');
  return x;
}

export function getGapList(projectId) {
  try { const f = path.join(projectDir(projectId), DIR, 'gaps.json'); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { items: [] }; } catch { return { items: [] }; }
}

// need_image:false 只表示本轮不出图（也可能复用已有图），不能据此免除出片依赖。
// 只有资产分析明确登记为无人物板角色，才允许保留音色槽而不要求人物图。
export function isImageOptionalCharacterRow(row) {
  return !!(row && row.status !== 'void' && norm(row.kind) === 'character'
    && !String(row.name || '').includes('·') && row.need_image === false
    && row.image_requirement === 'none' && String(row.reason || '').trim()
    && !row.base_ref && !row.base_image_from && !row.base_image_asset_id);
}

// 资产槽自己写明「不出人物板 / 不出图」且已挂音色的独立人物，也按免图处理：
// 这类槽常在资产分析之后才建（剧本改写给了台词），缺图单那行还停在「背景人不建槽」，
// 没有 asset_id 和 image_requirement，出片前依赖检查就把它的镜永久暂缓（12-11 第27章前三镜）。
export function isVoiceOnlySlot(a) {
  return !!(a && a.category === 'character' && !String(a.name || '').includes('·') && !a.parent_id
    && String(a.voice_ref || '').trim() && !String(a.image_path || '').trim()
    && NO_IMAGE_TEXT.test(String(a.description || '')));
}

export function imageOptionalCharacterIds(projectId) {
  const ids = new Set((getGapList(projectId).items || [])
    .filter((row) => row.asset_id && isImageOptionalCharacterRow(row)).map((row) => row.asset_id));
  let list = [];
  try { list = Assets.list(projectId) || []; } catch { list = []; }
  for (const a of list) if (isVoiceOnlySlot(a)) ids.add(a.id);
  return ids;
}

/**
 * 合并一批缺图项：items 里同名同类的替换旧行（active）；voids 里点名的旧行标作废（写原因）。
 * @param {{ items?: object[], voids?: {name:string, kind?:string, reason?:string}[] }} input
 */
export function mergeGapList(projectId, { items = [], voids = [] } = {}, meta = {}) {
  const doc = getGapList(projectId);
  const map = new Map((doc.items || []).map((x) => [x.key || gapKey(x), x]));
  const now = Date.now();
  for (const raw of items) {
    if (!raw || !String(raw.name || '').trim()) continue;
    const x = {
      kind: String(raw.kind || '').trim(), name: String(raw.name).trim(), location_id: String(raw.location_id || '').trim(),
      note_key: String(raw.note_key || '').trim(), requirement: String(raw.requirement || '').trim(),
      need_image: raw.need_image !== false && !(raw.need_image == null && NO_IMAGE_TEXT.test(String(raw.requirement || '') + String(raw.reason || ''))), reason: String(raw.reason || '').trim(),
      ...(normBaseRef(raw.base_ref) ? { base_ref: normBaseRef(raw.base_ref) } : {}),
      status: 'active', updated_by_job: meta.job_id || '', updated_at: now,
    };
    withPeopleLook(x);
    x.key = gapKey(x);
    // 同名同类替换旧行时，已建好的资产槽（asset_id 等）保留——资产 ID 不变，站位会话按它上传
    const prev = map.get(x.key);
    if (prev) for (const k of ['asset_id', 'parent_asset_id', 'base_image_from', 'base_image_asset_id', 'base_ref']) if (prev[k] && !raw[k]) x[k] = prev[k];
    if (raw.asset_id) x.asset_id = String(raw.asset_id);
    // 要求里写了「只出声 / 挂音色」却没给 image_requirement 的独立人物：按只建音色槽处理（总导 12-10：银行客服、路人甲到丁漏写 need_image，被当成要出图派给了 am）
    const voiceOnlyText = raw.need_image == null && raw.image_requirement == null && x.need_image === false && norm(x.kind) === 'character' && !x.name.includes('·') && VOICE_ONLY_TEXT.test(x.requirement + x.reason);
    if (voiceOnlyText && !x.reason) x.reason = x.requirement.slice(0, 200);
    const imageRequirement = raw.image_requirement ?? (voiceOnlyText && !x.base_ref && !x.base_image_from && !x.base_image_asset_id ? 'none' : (x.need_image === false ? prev?.image_requirement : undefined));
    if (imageRequirement != null) {
      if (!['required', 'none'].includes(imageRequirement)) throw new Error('image_requirement 只能是 required / none');
      x.image_requirement = imageRequirement;
      if (imageRequirement === 'none' && !isImageOptionalCharacterRow(x)) throw new Error('image_requirement:none 仅用于明确不需人物板的独立 character；需 need_image:false、非空 reason，且不能引用基础形象');
    }
    if (raw.voice_desc != null) x.voice_desc = String(raw.voice_desc).trim();
    else if (prev?.voice_desc) x.voice_desc = prev.voice_desc;
    map.set(x.key, x);
  }
  const voided = [];
  for (const v of voids || []) {
    if (!v || !String(v.name || '').trim()) continue;
    const hit = [...map.values()].filter((x) => norm(x.name) === norm(v.name) && (!v.kind || norm(x.kind) === norm(v.kind)) && x.status !== 'void');
    // J-011：被替代的行写「作废，由「新行」替代」
    const by = String(v.replaced_by || '').trim();
    for (const x of hit) { x.status = 'void'; x.void_reason = (by ? '作废，由「' + by + '」替代' : '作废') + (String(v.reason || '').trim() ? '：' + String(v.reason).trim() : ''); x.replaced_by = by; x.updated_by_job = meta.job_id || ''; x.updated_at = now; voided.push(x.name); }
  }
  const out = { updated_at: now, job_id: meta.job_id || '', items: [...map.values()] };
  const d = path.join(projectDir(projectId), DIR);
  fs.mkdirSync(d, { recursive: true });
  if ((doc.items || []).length) fs.appendFileSync(path.join(d, 'gaps_history.jsonl'), JSON.stringify({ ts: now, replaced_by_job: meta.job_id || '', old: doc }) + '\n');
  fs.writeFileSync(path.join(d, 'gaps.json'), JSON.stringify(out, null, 2));
  return { doc: out, voided };
}

/** 写了戏份说明、却不在缺图单（有效行）里的 key。按 note_key 或名字对上都算在。 */
export function gapCoverage(projectId, doc = getGapList(projectId)) {
  const active = (doc.items || []).filter((x) => x.status !== 'void');
  const has = (k) => active.some((x) => norm(x.note_key) === norm(k) || norm(x.name) === norm(k) || norm(x.location_id) === norm(k) || norm(x.name).includes(norm(k)));
  const notes = listSceneNotes(projectId);
  const redirect = (k) => isRedirectNote((getSceneNote(projectId, k) || {}).text);
  return { missing: notes.map((n) => n.key).filter((k) => !has(k) && !redirect(k)), notes: notes.length };
}

// —— 按缺图单建 IC 资产槽（总导 11-26：V3 资产导入）——
// 每条有效、要出图的行建一条资产（只建行，不出图）；服装 / 状态变体（「角色·…」）挂在角色下（costume，parent_id 指角色），
// 「系统」这类角色的光幕版式同理。同名同类（变体再加同一角色）且没归档的复用；已归档的不复用。行上写回 asset_id。
const SLOT_KIND = { character: 'character', scene: 'scene', prop: 'prop', costume: 'costume', age: 'age' };
export function slotPlanOf(row) {
  const kind = String(row.kind || '').trim().toLowerCase();
  const name = String(row.name || '').trim();
  const dot = name.indexOf('·');
  // 角色名·变体：服装 / 年龄，或人物类里带「·」的状态变体（如 系统·光幕A版）
  if ((kind === 'costume' || kind === 'age' || kind === 'character') && dot > 0) {
    return { category: kind === 'age' ? 'age' : 'costume', name, owner: name.slice(0, dot) };
  }
  if (kind === 'costume' || kind === 'age') return { error: '服装/年龄行要写成「角色名·…」才知道挂在谁下面' };
  return { category: SLOT_KIND[kind] || 'other', name, owner: '' };
}

export function createAssetSlots(projectId, { archivedIds = [], jobId = '' } = {}) {
  const doc = getGapList(projectId);
  const arch = new Set(archivedIds);
  const live = () => Assets.list(projectId).filter((a) => !arch.has(a.id));
  const find = (category, name, parent = '') => live().find((a) => a.category === category && norm(a.name) === norm(name) && String(a.parent_id || '') === parent);
  const noteText = (k) => { const t = (getSceneNote(projectId, k) || {}).text || ''; return isRedirectNote(t) ? '' : t; };
  const created = []; const reused = []; const skipped = []; const firstChild = new Map(); const parentRows = [];
  const ensure = (category, name, description, parent = '') => {
    const hit = find(category, name, parent);
    if (hit) { if (!reused.some((r) => r.asset_id === hit.id)) reused.push({ name, category, asset_id: hit.id }); return hit.id; }
    const a = Assets.create(projectId, { category, name, description: String(description || '').slice(0, 4000), parent_id: parent });
    created.push({ name, category, asset_id: a.id, ...(parent ? { parent_id: parent } : {}) });
    return a.id;
  };
  for (const row of doc.items || []) {
    if (row.status === 'void') continue;
    // 这一行建过的槽已关单 / 作废（drop_unused、孤儿母版自动关单）：不复用、也不另建新槽（12-13 小孟的合同关单后又被自动绑回去）
    if (row.asset_id) { const a0 = Assets.get(row.asset_id); if (a0 && isArchivedAsset(a0, arch)) { skipped.push({ name: row.name, reason: '已关单' }); continue; } }
    withPeopleLook(row); // 旧行补上「中国人长相」那句
    const imageOptional = isImageOptionalCharacterRow(row);
    if (row.need_image === false && !imageOptional) { skipped.push({ name: row.name, reason: '不出图：' + (row.reason || '') }); continue; }
    const plan = slotPlanOf(row);
    if (plan.error) { skipped.push({ name: row.name, reason: plan.error }); continue; }
    const desc = [row.requirement, row.note_key ? '戏份说明：' + row.note_key : ''].filter(Boolean).join('\n');
    let parent = '';
    if (plan.owner) parent = ensure('character', plan.owner, noteText(plan.owner).slice(0, 4000) || ('角色「' + plan.owner + '」（由缺图单「' + row.name + '」建槽）'));
    row.asset_id = ensure(plan.category, plan.name, desc, parent);
    // 新音色槽可以接受分析给出的声音描述；已有声音及其描述不覆盖。
    if (imageOptional && row.voice_desc) {
      const a = Assets.get(row.asset_id);
      if (a && !a.voice_ref && !a.voice_desc) Assets.update(a.id, { voice_desc: row.voice_desc });
    }
    if (parent) { row.parent_asset_id = parent; if (!firstChild.has(parent)) firstChild.set(parent, { owner: plan.owner, child: row.name, child_id: row.asset_id }); }
  }
  // 父角色行（总导 11-26）：服装 / 光幕版式挂在角色下时，角色本身也进缺图单——不单独出图，基础形象就是它的第一张服装板（或光幕 A 版），
  // 免得父行没图被当缺图。已有有效的同名人物行就不加。
  for (const [pid, f] of firstChild) {
    const has = (doc.items || []).some((x) => x.status !== 'void' && norm(x.kind) === 'character' && norm(x.name) === norm(f.owner));
    if (has) continue;
    const r = { kind: 'character', name: f.owner, location_id: '', note_key: f.owner, asset_id: pid, need_image: false, base_image_from: f.child, base_image_asset_id: f.child_id,
      requirement: '基础形象＝「' + f.child + '」', reason: '基础形象＝「' + f.child + '」：不单独出图，用这张图', status: 'active', updated_by_job: jobId, updated_at: Date.now() };
    r.key = gapKey(r);
    doc.items.push(r); parentRows.push(f.owner);
  }
  // 新建的人物：同名旧人物（已归档）或参考项目里的现成音色带过来（总导 11-26：重建人物把音色丢了）
  const newChars = created.filter((c) => c.category === 'character').map((c) => c.asset_id);
  if (newChars.length) { try { importMissingVoices(projectId, { onlyIds: newChars }); } catch { /* 带不过来就交音色阶段 */ } }
  const d = path.join(projectDir(projectId), DIR);
  fs.mkdirSync(d, { recursive: true });
  const out = { ...doc, updated_at: Date.now(), slots_job_id: jobId };
  fs.writeFileSync(path.join(d, 'gaps.json'), JSON.stringify(out, null, 2));
  // 地点表变体名对上的，也写上 asset_id（绑定、站位按它找）
  let locFilled = 0;
  try {
    const loc = getLocations(projectId);
    const byName = new Map((out.items || []).filter((x) => x.asset_id && x.status !== 'void').map((x) => [norm(x.name), x.asset_id]));
    for (const r of loc.rows || []) for (const v of r.variants || []) { const id = byName.get(norm(v.name)); if (id && v.asset_id !== id) { v.asset_id = id; locFilled++; } }
    if (locFilled) saveLocations(projectId, loc, { source: 'asset-slots', job_id: jobId });
  } catch { /* 地点表写不进去不影响建槽 */ }
  return { doc: out, created, reused, skipped, parent_rows: parentRows, location_variants_filled: locFilled };
}

/** 渲染给人看 / 派 am 的完整缺图单 md。 */
export function renderGapListMd(doc, { title = '', j009 = '', style = '' } = {}) {
  const items = doc.items || [];
  const active = items.filter((x) => x.status !== 'void');
  const need = active.filter((x) => x.need_image !== false);
  const noNeed = active.filter((x) => x.need_image === false);
  const voids = items.filter((x) => x.status === 'void');
  const row = (x, i) => '| ' + (i + 1) + ' | ' + x.kind + ' | ' + x.name + ' | ' + (x.asset_id || '') + ' | ' + (x.location_id || '') + ' | ' + (x.note_key || '') + ' | ' + (x.base_ref ? '【底图：' + (x.base_ref.name || x.base_ref.asset_id) + (x.base_ref.cell ? ' ' + x.base_ref.cell : '') + '（参考资产 ' + x.base_ref.asset_id + '）】' : '') + String(x.requirement || '').replace(/\n/g, ' ') + ' |';
  return [
    '# 当前缺图单' + (title ? '（' + title + '）' : ''), '', '更新：' + new Date(doc.updated_at || Date.now()).toISOString() + (doc.job_id ? '，资产分析任务 ' + String(doc.job_id).slice(0, 8) : ''), '',
    // 画风（派单照抄这一段，不抄项目风格名——风格名里的「动漫」会把图往二次元推，11-26 Andy 连退场景图）
    ...(style ? ['## 画风（派单照抄这一段，不要抄项目风格名）', '', '- 场景：' + styleWithAnchor(style, 'scene'), '- 人物 / 服装：' + styleWithAnchor(style, 'character'), '- 人物和人群（含场景里的人群）：' + PEOPLE_LOOK + '（Chinese people with East Asian faces, everyday clothing of ordinary present-day Chinese city residents）', '- 道具：' + styleWithAnchor(style, 'prop'), '- 窗外、门外是中国城市街景（不是日本或欧美街景）。', '- 画风样张（前作定稿，审图用 view_reference_asset 取来并排比）：场景 ' + STYLE_SAMPLES.scene.join('、') + '；人物 ' + STYLE_SAMPLES.character.join('、') + '。', ''] : []),
    '## 要出图（' + need.length + ' 项）', '', '| # | 类别 | 名称 | 资产 ID | 地点 ID | 戏份说明 | 要画什么 |', '|---|---|---|---|---|---|---|', ...need.map(row), '',
    ...(noNeed.length ? ['## 不出图（' + noNeed.length + ' 项，写了戏份说明但这次不出图）', '', '| # | 类别 | 名称 | 原因 |', '|---|---|---|---|', ...noNeed.map((x, i) => '| ' + (i + 1) + ' | ' + x.kind + ' | ' + x.name + ' | ' + (x.reason || '') + ' |'), ''] : []),
    ...(voids.length ? ['## 已作废（' + voids.length + ' 项，不要再按这些出图）', '', '| 类别 | 名称 | 作废原因 |', '|---|---|---|', ...voids.map((x) => '| ' + x.kind + ' | ' + x.name + ' | ' + (x.void_reason || '') + ' |'), ''] : []),
    '---', '', '## 出图与验收标准（adapt J-009 原文）', '', j009 || '（没读到 J-009 原文）',
  ].join('\n');
}
