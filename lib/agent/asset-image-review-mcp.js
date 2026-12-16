// 资产图审图 Agent 的受限工具集（总导 11-26：资产出图收回 IC，审图按手册 12 逐件对照）。
// 只读：本轮回图、已审过的格、前作底图、缺图单这一行、戏份说明、地点表、画风样张、审图技能；唯一写入是 submit_review（结论落文件，由 IC 接着写回或退回）。
// 必核项写在 submit_review 的结构里（不只在技能正文）：同一空间逐件对照、画风对比样张、人种长相、对照底图、数量和朝向、不带文字。
import fs from 'node:fs';
import path from 'node:path';
import { Jobs, Projects, Assets, projectDir } from '../core/index.js';
import { noteKeyOf } from '../core/mv-note.js';
import { getGapList, STYLE_SAMPLES } from '../core/asset-gaps.js';
import { getLocations } from '../core/locations.js';
import { getSceneNote } from '../core/scene-notes.js';
import { viewReferenceAsset, imagePayload } from '../core/reference-assets.js';
import { roundsDir, baseRefAbs, resolveBaseRef, importedApprovedOf, cellImage, loadWork, outfitBase, OUTFIT_ITEMS, bodyFacts, negFacts, crowdOutfitFacts } from '../core/asset-image-work.js';
import { styleWithAnchor } from '../shared/index.js';
import { skillDir } from './skill-engine.js';
import { j2Hint } from './asset-analyze-mcp.js';

export const ASSET_IMAGE_REVIEW_TOOLSET = 'asset-image-review';
export const ASSET_IMAGE_SKILL = 'asset-image';
export const REVIEW_READ_TOOLS = new Set(['skill', 'skill_lines', 'skill_reference', 'report', 'report_rule_gap']);
export const REVIEW_CHECKS = {
  same_space: '同一空间逐件对照（_MV 的 B/C/D 和已审过的 A 是同一个空间：物件、位置、朝向、装潢、光线；非 _MV 填 na）',
  style_vs_sample: '画风对比样张（照片级写实；没有动漫、插画、描边、柔光雾化、塑料皮肤；窗外门外不是日本街景）',
  ethnicity: '人种长相（人物、人群一律中国人长相、当代中国城市普通市民穿着；画面里没有人填 na）',
  base_image: '对照底图（有 base_ref 的：长相 / 空间 / 款式照底图；没有底图填 na）',
  count_orientation: '数量和朝向（物件、人数、座位朝向、机位方向和缺图单 / 布局表一致；朝北看东在右手）',
  no_text: '不带文字（图上没有字幕、标注、水印、乱码；UI 母版的字逐字照缺图单）',
  color_temp: '色温一致（同地点、同层的几张图色温、光线方向一致：拿同地点已定稿的 _MV / 阶段变体并排比；非场景填 na）',
  appearance_vs_desc: '人物外形逐项核（人物、服装、年龄图）：年龄段、体型、发型和发际线、各件衣服的颜色，任一项对不上就不过。依据：描述已照图或照原著更新过的，按资产描述逐项核；挂了底图、图生图出来的人物，核图和原著明写项、和底图对不对得上，不拿旧描述卡（描述和图 / 原著冲突的，在 note 里写明描述要改）；不是人物、服装、年龄图填 na',
};
export const PERSON_KINDS = new Set(['character', 'costume', 'age']);

export const REVIEW_EXTRA_TOOLS = [
  { type: 'function', function: { name: 'get_review_context', description: '本次要审的是哪个资产、哪一格、第几轮；缺图单这一行（出图要求、底图 base_ref）、戏份说明、地点表行、画风段、以前各轮的退回意见、必核项清单。先调它。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'view_candidate', description: '看本轮 am 交回的图。', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'view_approved', description: '看本资产已审过的格（_MV 审 B/C/D 时对照 A；step 填 A/B/C）。', parameters: { type: 'object', properties: { step: { type: 'string' } }, required: ['step'] } } },
  { type: 'function', function: { name: 'view_reference_asset', description: '只读看前作（登记过的参考项目，如 V2）的定稿底图：按 asset_id 或编号前缀。', parameters: { type: 'object', properties: { asset_id: { type: 'string' }, name: { type: 'string' } }, required: [] } } },
  { type: 'function', function: { name: 'view_style_sample', description: '看画风样张（asset-image 技能 resources/画风样张 下）；不传 name 列出全部。', parameters: { type: 'object', properties: { name: { type: 'string' } }, required: [] } } },
  { type: 'function', function: { name: 'submit_review', description: '交审图结论（只交一次）。checks 六项都要填：ok=true 过、false 不过、"na" 不适用（只能用在说明里允许 na 的项）。任一项 false 就只能 verdict=return，并写 return_note（给 am 的退回意见：哪一处、照什么改；左右先写清机位朝向）。_MV 和有多件陈设的图要填 checklist 逐件对照表（件、应为、图里、ok）。', parameters: { type: 'object', properties: {
    verdict: { type: 'string', enum: ['pass', 'return', 'needs_human'] },
    checks: { type: 'object', properties: Object.fromEntries(Object.entries(REVIEW_CHECKS).map(([k, d]) => [k, { type: 'object', description: d, properties: { ok: {}, note: { type: 'string' } }, required: ['ok', 'note'] }])), required: Object.keys(REVIEW_CHECKS) },
    checklist: { type: 'array', items: { type: 'object', properties: { item: { type: 'string' }, expected: { type: 'string' }, seen: { type: 'string' }, ok: { type: 'boolean' } }, required: ['item', 'expected', 'seen', 'ok'] } },
    return_note: { type: 'string' },
    grade: { type: 'string', enum: ['夜景路灯', '傍晚', '白天暖阳', '阴天冷灰', '室内暖光'], description: '只用在局部修改：几何、内容都对，只剩整体天色、明暗、色调不对时，verdict=return 并填这一档，IC 本机调色，不再重画' },
    redo_step: { type: 'string', enum: ['A', 'B', 'C', 'D', 'main'], description: '重审退回时填：要重出的那一格（_MV 填 A/B/C/D，单张填 main）' },
  }, required: ['verdict', 'checks'] } } },
  { type: 'function', function: { name: 'submit_description', description: '「按图写描述」任务专用：交 { match, description }（只交一次）。match=现有描述的外观和图对得上；description=按图重写的描述。', parameters: { type: 'object', properties: {
    match: { type: 'boolean' }, description: { type: 'string' },
  }, required: ['match', 'description'] } } },
];
const EXTRA = new Set(REVIEW_EXTRA_TOOLS.map((t) => t.function.name));
export const isReviewToolAllowed = (n) => REVIEW_READ_TOOLS.has(n) || EXTRA.has(n);
export const isReviewExtraTool = (n) => EXTRA.has(n);
export const reviewToolDefinitions = (allDefs) => [...(allDefs || []).filter((t) => REVIEW_READ_TOOLS.has(t.function.name)), ...REVIEW_EXTRA_TOOLS];

/** 审图任务的上下文：从任务 checkpoint 读（派单时写好：asset_id、step、round、file、approved）。 */
export function reviewCtxOf(jobId) {
  const j = Jobs.get(jobId); const cp = (j && j.checkpoint) || {};
  if (!cp.asset_id || !cp.file) throw new Error('审图任务缺上下文（asset_id / file）');
  return cp;
}

/** 校验结论：六项都填；有不过的不能 pass；_MV 非 A 格 same_space 不能 na；return 要写意见。返回错误文字（空 = 合格）。 */
export function validateReview(r, { step = 'main', isMv = false, isScene = false, hasBase = false, rereview = false, isPerson = false, outfit = false, body = null, negs = [], crowdNamed = 0, emptySet = false, edit = false, twoStage = false, crop = false, night = false } = {}) {
  if (!r || !['pass', 'return', 'needs_human'].includes(r.verdict)) return 'verdict 只能是 pass、return 或 needs_human';
  if (r.verdict === 'needs_human') return String(r.return_note || '').trim() ? '' : 'needs_human 要在 return_note 写清为什么要人看（例如取不到底图）';
  const c = r.checks || {};
  for (const k of Object.keys(REVIEW_CHECKS)) {
    if (!c[k] || !('ok' in c[k])) return 'checks.' + k + ' 没填（' + REVIEW_CHECKS[k] + '）';
    if (![true, false, 'na'].includes(c[k].ok)) return 'checks.' + k + '.ok 只能是 true / false / "na"';
    if (!String(c[k].note || '').trim()) return 'checks.' + k + '.note 要写看到了什么';
  }
  if (isMv && step !== 'A' && c.same_space.ok === 'na') return '_MV 的 ' + step + ' 格要和 A 逐件对照，same_space 不能填 na';
  // 总导 11-26：场景（阶段变体、_MV 非 A 格）要对同一空间、对底图，不能填 na；挂了底图的都要对底图。取不到底图就交 needs_human，别判过
  if (isScene && hasBase && !(isMv && step === 'A') && c.same_space.ok === 'na') return '场景图要和底图（同地点 _MV 的 A 格）逐件对同一空间，same_space 不能填 na；取不到底图交 needs_human';
  // 总导 11-26（韩志成·上班装：描述三十七八岁略发福后梳深灰裤，图上约三十偏瘦侧分藏青裤，出片像江澈同龄人）：人物、服装图外形逐项核，不能 na
  if (isPerson && c.appearance_vs_desc.ok === 'na') return '人物、服装、年龄图要逐项核年龄段、体型、发型和发际线、各件衣服颜色，appearance_vs_desc 不能填 na';
  if (isScene && c.color_temp.ok === 'na') return '场景图要和同地点、同层已定稿的图核色温一致，color_temp 不能填 na';
  // 总导 11-26 第 3 类：单格审 B/C/D 要拿已审过的兄弟格逐件比结构（墙、窗、幕墙、门、家具数量），写进对照表
  if (isMv && ['B', 'C', 'D'].includes(step) && r.verdict === 'pass' && (!Array.isArray(r.checklist) || r.checklist.length < 3)) return '_MV 的 ' + step + ' 格要和已审过的格逐件比结构，checklist 至少写 3 件（墙、窗 / 幕墙、门、家具数量这类）';
  if (isMv && step === 'compose' && (!Array.isArray(r.checklist) || r.checklist.length < 3)) return '拼板核对要逐件填 checklist（顶层字段，和 checks 并列，是 [{item, expected, seen, ok}] 数组，至少 3 件；现在收到 ' + (Array.isArray(r.checklist) ? r.checklist.length + ' 件' : '没有') + '。至少写 D 和 A/B/C 的关键物件：门、窗、饮水机这类方位，有没有幕墙，机位标注是不是本张的）';
  // 没登记参考项目、也没有本项目底图的新剧（Andy 11-26：借用 V2 只是加速，从零也要跑通）：没有底图时 base_image 可以 na；有底图就必须对
  if (hasBase && c.base_image.ok === 'na') return '这一行有底图要对，base_image 不能填 na；取不到底图交 needs_human';
  // 从另一身派生的服装（摘下 / 脱下某件、换状态，底图是原服装定稿）：判过要逐件对底图（12-12 口罩已摘下第 1 轮整身换了也判过）
  if (outfit && r.verdict === 'pass') {
    const cl = Array.isArray(r.checklist) ? r.checklist : [];
    const miss = OUTFIT_ITEMS.filter((k) => !cl.some((x) => x && String(x.item || '').includes(k)));
    if (miss.length) return '这一张从原服装定稿派生，判过要在 checklist 逐件对底图：' + OUTFIT_ITEMS.join('、') + '各一行 {item, expected:底图里的, seen:新图里的, ok}；除了要求里写明去掉 / 改的那一处，任何一件颜色或款式不同都判不过。缺：' + miss.join('、');
  }
  // 体型、年龄（总导 12-12 赤膊浴巾图腹肌男判过）：判过要在 checklist 写「体型」「年龄」两行，对设定写看到的；露身体的服装体型最要紧
  if (body && r.verdict === 'pass') {
    const cl = Array.isArray(r.checklist) ? r.checklist : [];
    const miss = ['体型', '年龄'].filter((k) => !cl.some((x) => x && String(x.item || '').includes(k) && String(x.seen || '').trim()));
    if (miss.length) return '人物、服装图判过要在 checklist 写「体型」「年龄」各一行 {item, expected:设定写的（' + [...(body.row || []), ...(body.owner_desc || [])].join('；').slice(0, 160) + '）, seen:图上看到的, ok}' + (body.exposed ? '；这一身露身体，胸、腹、手臂的肌肉和胖瘦按描述写的分寸逐项对：腹肌隐约可见算过（描述写偏瘦平坦的也一样），块状六块腹肌、胸肌鼓起、健美身材判不过' : '') + '。缺：' + miss.join('、');
  }
  // 带人场景图：路人不许穿同场有名人物的同色同款（总导 12-12 6-22、12-34）
  if (crowdNamed && r.verdict === 'pass') {
    const cl = Array.isArray(r.checklist) ? r.checklist : [];
    if (!cl.some((x) => x && String(x.item || '').includes('群演衣着') && String(x.seen || '').trim())) return '带人的场景图判过要在 checklist 写「群演衣着」一行 {item, expected:要避开的有名人物服装颜色款式（get_review_context 的 crowd_outfit_check）, seen:图里路人实际穿的, ok}；有路人和有名人物同色同款就退回';
  }
  // 描述里的禁项（不画 / 不要 / 不能）：判过要逐条对图（总导 12-12）
  if (negs && negs.length && r.verdict === 'pass') {
    const cl = Array.isArray(r.checklist) ? r.checklist : [];
    const miss = negs.filter((k) => !cl.some((x) => x && String(x.item || '').includes(k.slice(0, 6)) && String(x.seen || '').trim()));
    if (miss.length) return '描述里写明的禁项要逐条对图，checklist 每条一行 {item:「禁项：<原文>」, expected:原文, seen:图上看到的, ok}；还缺：' + miss.join('；');
  }
  // B/C 格两段走第一段（总导 12-15）：先判方向，写一行「方向」；方向不对只能退回
  if (twoStage && (r.verdict === 'pass' || r.verdict === 'return')) {
    const d = (Array.isArray(r.checklist) ? r.checklist : []).find((x) => x && String(x.item || '').includes('方向'));
    if (!d || !String(d.seen || '').trim() || typeof d.ok !== 'boolean') return 'B/C 格先判方向：checklist 第一行写 {item:「方向」, expected: 本格可见清单的机位站点和朝向、画面左右各是什么、画外不该入画的, seen: 图上看到的, ok: true/false}';
    if (d.ok !== true && r.verdict === 'pass') return '方向这一行不过，verdict 只能是 return';
  }
  // 局部修改判过要逐项对原图核几何（总导 12-15）
  if (edit && r.verdict === 'pass') {
    const g = (Array.isArray(r.checklist) ? r.checklist : []).find((x) => x && String(x.item || '').includes('几何'));
    if (!g || !String(g.seen || '').trim()) return '局部修改判过要在 checklist 写一行 {item:「几何对原图」, expected:「构图、机位、建筑边线、物件位置数量和原图一致，只有要改的地方变了」, seen:看叠图和差异图看到的, ok}';
    if (g.ok !== true) return '几何对原图这一行不过（构图或物件位置变了），verdict 只能是 return';
    // 改了个空也不能过（总导 12-15 广场 A）：意见点的每一处逐条写改成了什么样
    const c = (Array.isArray(r.checklist) ? r.checklist : []).find((x) => x && String(x.item || '').includes('逐条改动'));
    if (!c || String(c.seen || '').trim().length < 6) return '局部修改判过还要写一行 {item:「逐条改动」, expected: 意见点的每一处要改成什么, seen: 逐条写在 CMP 并排图里看到改成了什么样（哪一块、原图是什么、新图是什么）, ok}';
    if (c.ok !== true) return '逐条改动这一行不过（意见点的地方没改到），verdict 只能是 return';
    if (crop) {
      const sm = (Array.isArray(r.checklist) ? r.checklist : []).find((x) => x && String(x.item || '').includes('接缝'));
      if (!sm || String(sm.seen || '').trim().length < 6) return '裁块修图判过还要写一行 {item:「接缝」, expected:「贴回的那一块四周看不出边框、色差、断线」, seen: 在 CROP 并排图右边看到的, ok}';
      if (sm.ok !== true) return '接缝这一行不过（贴回的那一块看得出来），verdict 只能是 return';
    }
    // 调成夜景的图逐项核像不像夜里（总导 12-15）：天空、墙面亮度、灯晕三样都要写到
    if (night) {
      const nt = (Array.isArray(r.checklist) ? r.checklist : []).find((x) => x && String(x.item || '').includes('像夜里'));
      const seen = String((nt && nt.seen) || '');
      if (!nt || !/天/.test(seen) || !/墙/.test(seen) || !/灯/.test(seen)) return '调成夜景的图判过要写一行 {item:「像夜里吗」, expected:「天空是夜空、白墙压暗不发亮、灯周围有暖色光晕」, seen: 天空、墙面亮度、灯晕逐项写看到的, ok}';
      if (nt.ok !== true) return '像夜里吗这一行不过，verdict 只能是 return';
    }
  }
  if (r.grade != null && r.grade !== '') {
    if (!edit) return 'grade（本机调色）只用在局部修改的格';
    if (!['夜景路灯', '傍晚', '白天暖阳', '阴天冷灰', '室内暖光'].includes(r.grade)) return 'grade 只能填 夜景路灯、傍晚、白天暖阳、阴天冷灰、室内暖光 之一';
    if (r.verdict !== 'return') return '填了 grade 就是退回去调色，verdict 要写 return';
    const g = (Array.isArray(r.checklist) ? r.checklist : []).find((x) => x && String(x.item || '').includes('几何'));
    if (!g || g.ok !== true) return '只有几何对原图这一行过了（构图、物件都没动），才能填 grade 交本机调色；几何不对就照常写退回意见重画';
  }
  // 空场 _MV 硬判有没有人（总导 12-15 沿街人行道 B：画里有行人、远处人群、幕墙倒影里的人，审图只当「远处一小簇人影」交人工）
  if (emptySet && r.verdict === 'pass') {
    if (c.ethnicity.ok !== 'na') return '空场 _MV 画里不能有人：ethnicity 填了 ' + JSON.stringify(c.ethnicity.ok) + ' 说明看到了人，要退回（意见写清人在哪、全部去掉）';
    const row0 = (Array.isArray(r.checklist) ? r.checklist : []).find((x) => x && String(x.item || '').includes('空场'));
    if (!row0 || !String(row0.seen || '').trim()) return '空场 _MV 判过要在 checklist 写一行 {item:「空场」, expected:「画里没有人（含远景、马路边、窗外、玻璃和镜面倒影、车里）」, seen:逐处看到的, ok}';
    if (row0.ok !== true) return '空场这一行不过（画里有人），verdict 只能是 return';
  }
  if (c.no_text.ok === 'na' || c.style_vs_sample.ok === 'na' || c.count_orientation.ok === 'na') return 'style_vs_sample / count_orientation / no_text 每张都要核，不能填 na';
  const bad = Object.keys(REVIEW_CHECKS).filter((k) => c[k].ok === false).concat((Array.isArray(r.checklist) ? r.checklist : []).filter((x) => x && x.ok === false).map((x) => '对照表：' + x.item));
  if (r.verdict === 'pass' && bad.length) return '有不过的项（' + bad.join('、') + '），verdict 只能是 return';
  if (isMv && (!Array.isArray(r.checklist) || !r.checklist.length)) {
    const got = r.checklist == null ? '没有 checklist 这个字段' : Array.isArray(r.checklist) ? '空数组' : typeof r.checklist === 'string' ? '一段文字（不是 JSON 数组）：' + r.checklist.slice(0, 40) : '一个对象，键是 ' + Object.keys(r.checklist).slice(0, 5).join('、');
    return '_MV 要填 checklist 逐件对照表：顶层字段 checklist，值是数组，每行 {item, expected, seen, ok}。这次收到的是' + got;
  }
  if (r.verdict === 'return' && !String(r.return_note || '').trim()) return 'return 要写 return_note（退回意见）';
  if (rereview && isMv && r.verdict === 'return' && !['A', 'B', 'C', 'D'].includes(String(r.redo_step || '').toUpperCase())) return '重审 _MV 退回要填 redo_step（要重出哪一格：A/B/C/D）';
  return '';
}

// 重审（总导 11-26）的结论另存 review_rereview<N>_<格>.json，不覆盖原来那轮的审图记录
export const reviewResultPath = (projectId, cp) => path.join(roundsDir(projectId, cp.asset_id), cp.edit ? 'review_edit_' + cp.step + '_r' + cp.round + '.json' : cp.rereview ? 'review_rereview' + cp.rereview + '_' + cp.step + '.json' : 'review_' + cp.step + '_r' + cp.round + '.json');

function img(abs, meta) {
  if (!abs || !fs.existsSync(abs)) return JSON.stringify({ ...meta, note: '图文件不在：' + abs });
  const p = imagePayload(abs);
  return p ? { text: JSON.stringify(meta), images: [p] } : JSON.stringify({ ...meta, note: '图太大没附上' });
}

export async function runReviewExtraTool(ctx, name, args = {}) {
  const cp = reviewCtxOf(ctx.jobId);
  const pid = ctx.projectId;
  const row = (getGapList(pid).items || []).find((x) => x.asset_id === cp.asset_id) || { name: cp.name };
  const isMv = /_MV/.test(String(row.name || ''));
  if (name === 'get_review_context') {
    const loc = row.location_id ? (getLocations(pid).rows || []).find((r) => r.id === row.location_id) || null : null;
    const nk = noteKeyOf(row, getGapList(pid).items || []);   // _MV 行自己没 key 的用底图那一行的（12-12 梅园正门门前_MV）
    const note = nk ? (getSceneNote(pid, nk) || {}).text || '' : '';
    const style = (Projects.get(pid) || {}).style || '';
    return JSON.stringify({ asset_id: cp.asset_id, name: row.name, kind: row.kind, step: cp.step, round: cp.round, is_mv: isMv, rereview: cp.rereview || 0,
      requirement: row.requirement || '', base_ref: resolveBaseRef(pid, row), ...(crowdOutfitFacts(pid, row).length ? { crowd_outfit_check: { named: crowdOutfitFacts(pid, row), how: '图里每个路人的衣着都不能和这些有名人物服装同色同款（剧情上同店员工必须穿同款工装的，路人员工背对镜头或站远处）；checklist 写一行 {item:「群演衣着」, expected:避开哪些颜色款式, seen:图里路人穿的, ok}' } } : {}), ...(negFacts(pid, row).length ? { neg_check: { items: negFacts(pid, row), how: '描述里写明不画 / 不要 / 不能的，逐条看图：checklist 每条一行 {item:「禁项：<原文>」, expected:原文, seen:图上看到的, ok}' } } : {}), ...(bodyFacts(pid, row) ? { body_check: { ...bodyFacts(pid, row), how: '体型、年龄照这里逐项对，写进 checklist「体型」「年龄」两行；体型不符（偏瘦画成肌肉明显、发福画成偏瘦、年纪差一截）判 return' + (bodyFacts(pid, row).exposed ? '；这一身露身体，胸、腹、手臂看得清，尤其要核' : '') } } : {}), ...(outfitBase(pid, row) ? { outfit_check: '这一张从原服装定稿「' + outfitBase(pid, row).name + '」派生：用 view_reference_asset（不带参数）看底图，和新图逐件比 ' + OUTFIT_ITEMS.join('、') + '的颜色和款式；除了要求里写明去掉或改的那一处，其余任何一件不同都判不过。checklist 每件一行。' } : {}), asset_description: personDesc(cp.asset_id), cell_spec: cp.cell_spec || '', approved_steps: Object.keys(cp.approved || {}),
      previous_returns: cp.previous_returns || [], location: loc, scene_note: note.slice(0, 8000),
      style: { scene: styleWithAnchor(style, 'scene'), character: styleWithAnchor(style, 'character'), prop: styleWithAnchor(style, 'prop'), people: '中国人长相，当代中国城市普通市民穿着' },
      checks_required: REVIEW_CHECKS });
  }
  if (name === 'view_candidate') return img(cp.file, { asset: row.name, step: cp.step, round: cp.round, file: path.basename(cp.file) });
  if (name === 'view_approved') {
    const st = String(args.step || '').toUpperCase();
    let f = (cp.approved || {})[st];
    let src = 'IC 审图';
    if (!f) { const imp = importedApprovedOf(pid, cp.asset_id); if (imp) { f = cellImage(pid, cp.asset_id, imp.abs, st, row.name); src = imp.source; } }
    return f ? img(f, { asset: row.name, step: st, approved: true, source: src }) : JSON.stringify({ note: '没有已审过的 ' + st + ' 格' });
  }
  if (name === 'view_reference_asset') {
    const base = resolveBaseRef(pid, row);
    // 底图是本项目的（V3 定稿 _MV 的 A 格等）：直接看本项目的图，按格裁
    if (base && base.project_id === pid && (!args.asset_id || args.asset_id === base.asset_id) && !args.name) {
      const abs = baseRefAbs(pid, base);
      return abs ? img(abs, { base: base.name, cell: base.cell || '', own: true }) : JSON.stringify({ found: 0, note: '底图「' + base.name + '」在本项目里还没有图：取不到底图，交 needs_human' });
    }
    const r = viewReferenceAsset(pid, { asset_id: args.asset_id || (base || {}).asset_id, name: args.name });
    if (r && r.images) return r;
    // 底图优先级（总导 11-28）：本项目 V3 已审定稿 > V2 底图 > 没有底图。V2 查不到、本资产有 V3 已审定稿的，就拿 V3 定稿当底图，不交需人工、不要求改挂 V2 重做
    const own = ownApprovedAbs(pid, cp.asset_id);
    if (own) return img(own, { base: row.name + '（本项目 V3 已审定稿）', own: true, note: 'V2 底图查不到；按底图优先级用本项目 V3 已审定稿当底图' });
    return JSON.stringify(r);
  }
  if (name === 'view_style_sample') {
    let dir = ''; try { dir = path.join(skillDir(ASSET_IMAGE_SKILL), 'resources', '画风样张'); } catch { /* 没装技能 */ }
    const files = dir && fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)) : [];
    if (!args.name) return JSON.stringify({ samples: files, note: files.length ? '' : '还没有画风样张（asset-image 技能 resources/画风样张）' });
    const f = files.find((x) => x === args.name || x.startsWith(args.name));
    return f ? img(path.join(dir, f), { sample: f }) : JSON.stringify({ note: '没有样张 ' + args.name, samples: files });
  }
  if (name === 'submit_description') {
    if (!cp.describe) throw new Error('这不是「按图写描述」任务，用 submit_review');
    const d = String(args.description || '').trim();
    if (d.length < 20) throw new Error('description 太短：按图写款式、颜色、尺寸、材质、明显特征');
    const out = path.join(projectDir(pid), 'asset_gaps', 'rounds', cp.asset_id, 'describe_' + ctx.jobId + '.json');
    if (fs.existsSync(out)) throw new Error('已经交过了');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ match: args.match === true, description: d, asset_id: cp.asset_id, job_id: ctx.jobId, at: Date.now() }, null, 2));
    return JSON.stringify({ saved: true });
  }
  if (name === 'submit_review') {
    if (cp.describe) throw new Error('这是「按图写描述」任务，用 submit_description');
    // 站位 11-28：审图 Agent 把 checklist 放进了 checks 里，校验一直报「要填 checklist」，它看不出缺什么。放错位置 / 传成字符串的都挪回顶层
    args = normalizeReviewArgs(args);
    const err = validateReview(args, { step: cp.step, isMv, isScene: row.kind === 'scene', hasBase: !!resolveBaseRef(pid, row), rereview: !!cp.rereview, isPerson: PERSON_KINDS.has(row.kind), body: bodyFacts(pid, row), negs: negFacts(pid, row), crowdNamed: crowdOutfitFacts(pid, row).length, outfit: !!outfitBase(pid, row) , emptySet: !!cp.empty_set , edit: !!cp.edit , twoStage: !!cp.two_stage , crop: !!cp.crop , night: !!(cp.grade && cp.grade.preset === '夜景路灯') });
    if (err) throw new Error('结论不合格：' + err);
    const out = reviewResultPath(pid, cp);
    if (fs.existsSync(out)) throw new Error('本轮已经交过结论了');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ ...args, asset_id: cp.asset_id, step: cp.step, round: cp.round, job_id: ctx.jobId, at: Date.now() }, null, 2));
    return JSON.stringify({ saved: true, verdict: args.verdict });
  }
  throw new Error('未知工具 ' + name);
}

export function buildReviewAgentPrompt({ project, cp }) {
  if (cp.describe) return buildDescribePrompt({ project, cp });
  return [
    '【IC「资产审图」任务】项目「' + ((project && project.name) || '') + '」：' + (cp.rereview ? '重审已经写回资产的「' + (cp.name || '') + '」（第 ' + cp.rereview + ' 次重审）' : '审 am 交回的「' + (cp.name || '') + '」' + (cp.step !== 'main' ? cp.step + ' 格' : '') + ' 第 ' + cp.round + ' 轮') + '。只审不画，不改任何资产。',
    '【外部 Agent 运行时】领域工具由本地 MCP 服务 ic 提供，工具名可能带 mcp__ic__ / ic__ 前缀。禁止使用你自身的 shell / 文件读写 / 联网 / 子代理工具。',
    '步骤：',
    '1. 读审图规则：skill(name="' + ASSET_IMAGE_SKILL + '")（资产出图与审图：①画风与人 ②底图 ③_MV 三步法 ④逐件对照表 ⑤审图口径 ⑥常见错误）；规则依据读 adapt-rules 的 J2「资产制作」分卷：' + (j2Hint() || 'skill_lines 按地图读 J2') + '。',
    '2. get_review_context 看出图要求、底图、戏份说明、地点表、以前的退回意见和必核项。',
    '3. view_candidate 看本轮回图；有底图的 view_reference_asset 并排看；_MV 的 B/C/D 用 view_approved 对照 A；画风拿前作定稿样张比：view_reference_asset 取场景 ' + STYLE_SAMPLES.scene.join('、') + '，人物 ' + STYLE_SAMPLES.character.join('、') + '（取不到再用 view_style_sample）。窗外门外要是中国城市街景。',
    ...(cp.rereview ? ['【这一轮是重审】这张图已经写回资产（可能是手工线导入、IC 从没审过的）。照新图一样按必核项逐项核，不因为它已经定稿就放过。' + (cp.step === 'compose' ? '它是 _MV 的 2×2：view_candidate 看整张，view_approved 分别看 A、B、C、D 四格，逐格核 B/C/D 和 A 是不是同一空间、D 的物件方位和数量是否和 A/B/C 对得上、D 上的机位标注是不是本张的。' : '') + '不过就 verdict=return，return_note 写清哪一处、照什么改' + (cp.step === 'compose' ? '，redo_step 填要重出的那一格（A/B/C/D，挑错得最根本的那一格）' : '') + '；取不到底图才交 needs_human。过了图不动。'] : []),
    ...(cp.step === 'compose' && !cp.rereview && cp.reused_d ? ['【这一轮是拼板核对，D 是复用同地点已定稿 _MV 的】D 上的机位标注是那张 _MV 自己的，和本张 A/B/C 的机位对不上不算不一致，不因为它判不过、也不交需人工。只核空间布局：用 view_approved 分别看 A、B、C、D，核门窗的位置和数量、家具的数量和朝向、通道走向是否一致。布局对不上才退回或交需人工，写清哪一处。'] : []),
    ...(cp.step === 'compose' && !cp.rereview && !cp.reused_d ? ['【这一轮是拼板核对】' + '这张 2×2 是拿已审过的 A/B/C 和 D 拼的（D 可能是人工指定、从同地点别的 _MV 借来的）。用 view_approved 分别看 A、B、C、D，核 D 和 A/B/C 是不是同一个空间：门窗、饮水机这类物件的方位，有没有幕墙，D 上的机位标注是不是本张 A/B/C 的（借来的 D 上标的是别张的机位就不对）。对不上就交 needs_human，写清哪一处，不要判过。'] : []),
    ...(cp.cell_spec ? ['3b. 这一格有「本格可见清单」（get_review_context 的 cell_spec，派单里也写了）：从近到远逐排数，每排左右各几张、可见总数，多一排少一排都退；人坐哪侧面朝哪、屏幕正面还是背面、椅背还是椅面照清单核，反了就退。清单的排数写的是「?」或空（户外街道、广场、人行道这类没有成排座位、桌子的地点）：逐排数量这一条记「不适用」，count_orientation 按物件数量和机位方向核，不因为清单没数而交需人工。'] : []),
    ...(cp.two_stage ? ['3g. B/C 格两段走，这一张是从头画的，先只判方向：机位站点和朝向、画面左右各是什么、画内该有的主要物件、画外（镜头身后）不该入画的东西。checklist 第一行写 {item:「方向」, expected, seen, ok}。方向不对：ok:false，verdict 退回，退回意见只写方向（站在哪、朝哪、左右是什么、哪些不该入画），不写细节，IC 会从头重画。方向对了：ok:true，再往下判细节；细节不过就退回，IC 会把这一版锁成底图，下一轮只在它上面局部改，所以退回意见只写能在原图上改的细节（去人、座位数、招牌字、某件物件的样式），不写要重新构图的改动。'] : []),
    ...(cp.edit ? ['3f. 这一轮是以' + (cp.locked_base ? '方向审对、锁定的底图' : '定稿图') + '为底的局部修改，要改的是：' + String(cp.edit_note || '').slice(0, 300) + '。核两件事：①这一处改到了没有；②几何没变：view_approved 看 ORIG（原图）、OVERLAY（原图和新图半透明叠在一起，有位移就有重影）、DIFF（差异图，亮的地方是变了的）。差异只该出现在要改的那几处；建筑边线、门窗、物件轮廓有重影，或者亮块出现在别处，就是构图或物件位置变了，退回。checklist 写一行 {item:「几何对原图」, expected:「只有要改的地方变了」, seen:叠图和差异图看到的, ok}。' + (cp.grade ? '这一张是 IC 本机按「' + cp.grade.preset + '」档调的颜色和明暗（第 ' + cp.grade.level + ' 档），像素位置没动；判的是光色对不对' + (cp.grade.preset === '夜景路灯' ? '，checklist 加一行 {item:「像夜里吗」, expected:「天空是夜空、白墙压暗不发亮、灯周围有暖色光晕」, seen: 天空、墙面亮度、灯晕逐项写, ok}' : '') + '；还不够就再退回并填同一档 grade，IC 会加强一档。' : '只剩光色不对时：几何对原图这一行过了、要改的东西也都对，只是整体天色、明暗、色调不对（例：要夜景出来是白天），不要再写意见让模型重画，verdict=return 并填 grade（夜景路灯 / 傍晚 / 白天暖阳 / 阴天冷灰 / 室内暖光），IC 本机调色，像素位置一个不动。') + (typeof cp.edit_drift === 'number' ? '（IC 量的轮廓挪位块占 ' + Math.round(cp.edit_drift * 100) + '%，超过 25% IC 会直接退回；只改光线、色调时整张变暗变亮是正常的，叠图和差异图会大面积发亮，看的是轮廓有没有挪）' : '')] : []),
    ...(cp.empty_set ? ['3e. 这一张是空场（J-009 第 6 条），硬判有没有人：画里出现一个人就退回——近景、远景小人影、马路边行人、窗外和车里的人、玻璃幕墙和镜面倒影里的人、司机背影都算；退回意见写清每处在画面哪里、全部去掉，其余照这版保留。ethnicity 填 na；checklist 写一行 {item:「空场」, expected:「画里没有人」, seen:逐处看到的, ok}。不要交需人工。' + ((cp.approved || {}).Z1 ? '看完整图还要用 view_approved 逐个看 Z1、Z2、Z3、Z4（这一张切成四块放大两倍的图：左上、右上、左下、右下），远处几个像素高的小人影、坐着的人在整图里看不出来，放大图里一个一个找；checklist 的空场那一行 seen 写清四块各看到什么。' : '') + '' + ((cp.approved || {}).CMP1 ? '③没改也不能过：view_approved 逐个看 CMP1–CMP4（同一块左边原图、右边新图并排放大：左上、右上、左下、右下），意见点的每一处找到对应那一块，逐条写原图是什么、新图改成了什么；找不出区别就是没改，退回。checklist 写一行 {item:「逐条改动」, expected, seen, ok}。整图差异图在这里不可靠：H3 局部修改会把整张图重新渲染一遍，没动的地方也有差异。' : '') + ((cp.approved || {}).CROP ? '④这一轮是裁块修图：只把框里那一块放大送去改，再缩回贴回原图。view_approved 看 CROP（左原图、右贴回后的图，同一块放大并排）：意见点的东西改到没有；贴回那一块的四周看不出方框、色差、亮度跳变、线条断开或错位。checklist 另写一行 {item:「接缝」, expected, seen, ok}，看得出来就退回。' : '') + ''] : []),
    ...(/^[ABCD]$/.test(cp.step) ? ['3c0. 单格审交回的就是这一格（' + cp.step + ' 格）的一张单幅图：A 先单独出、审过再并行出 B/C/D，2×2 拼板由 IC 在四格都过了以后拼。不要求这一张拼格、不因为不是 2×2 或缺别的格退回，也不在退回意见里要求重出别的格。'] : []),
    ...(/^[BCD]$/.test(cp.step) ? ['3c. 单格审 ' + cp.step + ' 格：用 view_approved 把已审过的兄弟格（approved_steps 里列的每一格）都看一遍，并排比墙、窗、幕墙、门、家具数量；结构矛盾（比如 A 是玻璃幕墙这一格是实墙）就退，逐件写进 checklist。'] : []),
    '4. 人物、服装、年龄图：拿 get_review_context 的 asset_description（本资产和所属角色的描述）逐项核年龄段、体型、发型和发际线、每件衣服的颜色，看着图写「描述 X / 图里 Y」，一项对不上就退回。露出躯干的按描述写的分寸判肌肉：腹肌隐约可见算过，块状六块腹肌、胸肌鼓起、健美身材不过；偏瘦平坦的再看胖瘦和肩臂粗细。描述还没照图或照原著更新过、而这张是照底图图生图的：核图和原著明写项、和底图对不对得上，不拿旧描述卡，在 note 里写明描述哪句要改。\n' +
    '4e. 带人的场景图（满座、营业、人群）：有名人物出场的镜头送的是空场底图，这张主要定空间和氛围。人数按「大致满」看，差三成以内不退；人站的区域、留空的座位和动线对就行，不逐人数、不为补几个人退回。留空的座位被坐满、人站进该留空的地方才退。',
    '4d. 脸部状态（肿、淤、挨了耳光、压痕）只核形状：肿起的轮廓、压痕看得出就行，肤色要和另一侧一样正常。图上有红、粉色块就退回要求去掉颜色；不要在退回意见里要求「淡红」「泛红」「弥散的红」——视频会把这点红放大成色块。脸红、脏污、泪痕、汗、烟灰这类脸部状态（12-13）：要是真实质感的小范围细节（零星斑点、擦痕、细的水迹，看得见皮肤纹理）；画成一整块平涂的颜色、腮红或面具一样的色块就退回。',
    '4c. get_review_context 有 crowd_outfit_check 的（带人场景图）：逐个看图里的路人，和列出的有名人物服装比，同色同款就退回，退回意见写清改成什么颜色；剧情上同店员工必须穿同款工装的，让路人员工背对镜头或站远处。',
    '4a. get_review_context 有 neg_check 的：描述里写明「不画 / 不要 / 不能」的每一条都看图核，图上有就退回，checklist 每条一行「禁项：<原文>」。',
    '4b. 逐项核八个必核项，_MV 和多件陈设的逐件填对照表。一项不符就退回；左右先写清机位朝向（朝北看东在右手，朝南看东在左手），不要给错方向。人物设定板：正面视图里人物的左手在画面右侧；背面视图里人物的左手就在画面左侧（不要再镜像一次）；侧面看是哪一侧照脸朝向判断。',
    '底图优先级：本项目 V3 已审定稿 > V2 底图 > 没有底图。已有本项目 V3 已审定稿的资产，不要求改挂 V2 底图重做，也不因为查不到 V2 底图交需人工（view_reference_asset 查不到 V2 时会给 V3 定稿）。',
    '5. submit_review 交结论（只交一次）。过了 IC 会写回原资产；退回会把 return_note 原样发给 am 返修。场景图的 same_space、base_image 和挂了底图的 base_image 不能填 na；底图取不到就交 verdict=needs_human（return_note 写原因），不要判过。',
  ].join('\n');
}

/** 「按图写描述」（总导 12-12）：定稿图已审过，描述还是模板句或和图对不上——按图写，写提示词时模型照描述画才不会画错。 */
export function buildDescribePrompt({ project, cp }) {
  const a = Assets.get(cp.asset_id) || {};
  return [
    '【IC「按图写描述」任务】项目「' + ((project && project.name) || '') + '」：资产「' + (cp.name || a.name || '') + '」已有审过的定稿图，按图写它的描述。',
    '【外部 Agent 运行时】领域工具由本地 MCP 服务 ic 提供，工具名可能带 mcp__ic__ / ic__ 前缀。禁止使用你自身的 shell / 文件读写 / 联网 / 子代理工具。',
    '现有描述：「' + String(a.description || '').slice(0, 800) + '」',
    '1. view_candidate 看定稿图。',
    '2. 判断现有描述写的外观（款式、颜色、尺寸、材质、特征）和图对不对得上；只写了「按剧本和原著写外观」这类模板句、没写具体外观的，算对不上。',
    '3. 按图重写描述（中文，60–160 字）：开头保留现有描述的「类别「名字」：」；外观只写图上看得到的款式、颜色、尺寸（相对手掌或常见物）、材质、明显特征；原描述里不是外观的话（物主是谁、什么时候用、屏幕内容另有 UI 母版不画在这张里、定稿后全剧沿用）照留。不写屏幕里的字和内容，不写品牌名，不写图里没有的东西。',
    '4. submit_description 交 { match, description }（只交一次），然后结束。',
  ].join('\n');
}

/** 本资产和所属角色的描述（服装 / 年龄挂在角色下，外形以角色描述为准、服装以本资产描述为准）。 */
function personDesc(aid) {
  const a = Assets.get(aid);
  if (!a) return null;
  const p = a.parent_id ? Assets.get(a.parent_id) : null;
  return { self: String(a.description || '').slice(0, 2000), parent: p ? { name: p.name, description: String(p.description || '').slice(0, 2000) } : null };
}

/** submit_review 参数整理：checklist 放进 checks 里的挪到顶层；字符串形式的 JSON 解析出来。 */
export function normalizeReviewArgs(args) {
  const a = { ...(args || {}) };
  const parse = (v) => { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return v; } };
  a.checks = parse(a.checks);
  a.checklist = parse(a.checklist);
  if (!Array.isArray(a.checklist) && a.checks && typeof a.checks === 'object' && a.checks.checklist != null) {
    a.checklist = parse(a.checks.checklist);
    a.checks = { ...a.checks }; delete a.checks.checklist;
  }
  // 12-15 龙津小区 C 格：审图连交 6 次都被拒「要填 checklist」，看不出自己交的是什么形状。常见的几种包法挪成数组
  if (a.checklist == null) for (const k of ['check_list', 'checkList', 'checklist_table', 'table', 'rows', 'items']) if (a[k] != null) { a.checklist = parse(a[k]); delete a[k]; break; }
  if (a.checklist && !Array.isArray(a.checklist) && typeof a.checklist === 'object') {
    const inner = ['rows', 'items', 'list', 'checklist'].map((k) => a.checklist[k]).find((v) => Array.isArray(v));
    if (inner) a.checklist = inner;
    else if (Object.values(a.checklist).every((v) => v && typeof v === 'object' && !Array.isArray(v))) a.checklist = Object.entries(a.checklist).map(([item, v]) => ({ item, ...v }));
  }
  return a;
}

/** 本资产在本项目里的已审定稿（手工线补登的 imported_approved，或 IC 审图过了写回的现挂图）。 */
function ownApprovedAbs(pid, aid) {
  const imp = importedApprovedOf(pid, aid);
  if (imp) return imp.abs;
  try {
    const it = (loadWork(pid).items || {})[aid];
    const a = Assets.get(aid);
    if (it && it.status === 'passed' && a && a.image_path) { const abs = path.join(projectDir(pid), a.image_path); if (fs.existsSync(abs)) return abs; }
  } catch { /* 没有出图记录 */ }
  return '';
}
