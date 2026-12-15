// 资产出图工作台（总导 11-26：Andy「制作资产也是要走 ic 工作流」）——纯数据层：状态文件、排单、派单正文、拼板、写回资产。
// 状态存 <项目>/asset_gaps/image_work.json；每张图每一轮的回图原件存 <项目>/asset_gaps/rounds/<asset_id>/<格>_r<轮>_<原文件名>。
// 流程：缺图单行 → 派 am（一个资产一条单，按线程并行）→ 回图 → IC 审图 Agent 逐件对照 → 过：写回原 asset_id（旧版进 versions）/ 不过：原线程退回返修。
// _MV 分四格走：A → 审过后带 A 出 B → C → D（照布局表）→ IC 拼 2×2 写回。其他资产一张。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { projectDir } from './config.js';
import { Assets, Projects, Shots } from './db.js';
import { projectCast, offscreenOnlyRow } from './onscreen-cast.js';
import { getGapList } from './asset-gaps.js';
import { PROJECT_ASSET_SUBDIRS, styleWithAnchor } from '../shared/index.js';

const DIR = 'asset_gaps';
const FILE = 'image_work.json';
export const THREADS_KEY = 'asset_image_threads';
export const STALE_WARN_MIN = 10; // 10 分钟没回图：提示核查
export const STALE_STOP_MIN = 20; // 20 分钟仍没有：标「待对账」，不自动重派（结果不明的不重派）

export function workPath(projectId) { return path.join(projectDir(projectId), DIR, FILE); }
export function roundsDir(projectId, aid) { return path.join(projectDir(projectId), DIR, 'rounds', aid); }

export function loadWork(projectId) {
  try { const f = workPath(projectId); if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* 坏文件按空 */ }
  return { running: false, allow: [], items: {}, threads: {}, updated_at: 0 };
}
export function saveWork(projectId, w) {
  const f = workPath(projectId); fs.mkdirSync(path.dirname(f), { recursive: true });
  w.updated_at = Date.now();
  const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(w, null, 2)); fs.renameSync(tmp, f);
  return w;
}

/** 项目设置：am 线程表 [{ name, session, lane }]，lane = person | scene | prop。线程数 = 表长。 */
export function threadsOf(projectId) {
  const t = ((Projects.get(projectId) || {}).context || {})[THREADS_KEY];
  return Array.isArray(t) ? t.filter((x) => x && x.name && x.session) : [];
}

const isMv = (row) => /_MV/.test(String(row.name || ''));
const isUi = (row) => /光幕|UI|屏幕/.test(String(row.name || ''));
export function laneOf(row) {
  const k = String(row.kind || '');
  if (k === 'scene') return 'scene';
  if (k === 'prop' || isUi(row)) return 'prop';
  return 'person';
}
export function stepsOf(row) { return isMv(row) ? ['A', 'B', 'C', 'D'] : ['main']; }
// 排单顺序：_MV → 有人的阶段变体 → 人物服装 → 道具 / UI
export function priorityOf(row) {
  if (isMv(row)) return 0;
  if (row.kind === 'scene') return 1;
  if (laneOf(row) === 'person') return 2;
  return 3;
}

/** 界面用：缺图单里所有要出图的行 + 出图状态（没派的：在跑且在名单里 = 排队，否则 = 未派）。 */
export function rowsWithStatus(projectId, w = loadWork(projectId)) {
  let picks = null;
  const pick = () => picks || (picks = (() => { try { return new Set(candidateRows(projectId, w).map((r) => r.asset_id)); } catch { return new Set(); } })());
  const childRows = (x) => {
    const par = (w.items || {})[x.asset_id];
    if (!par || par.status !== 'parallel') return [];
    return (par.children || []).map((k) => [k, (w.items || {})[k]]).filter(([, c]) => c).map(([k, c]) => ({ asset_id: k, base_id: x.asset_id, child: true, name: '↳ ' + c.step + ' 格（' + x.name + '）', kind: x.kind, location_id: x.location_id || '', has_image: false, status: c.status, step: c.step, round: c.round, note: c.note || '', thread: c.thread || '', versions: [], last_verdict: ((c.history || []).filter((h) => h.action === 'review').slice(-1)[0] || {}).verdict || '', base_ref: null, imported: false, last_rereview: null }));
  };
  return (getGapList(projectId).items || []).filter((x) => x.status !== 'void' && x.need_image !== false && x.asset_id).map((x) => {
    const it = (w.items || {})[x.asset_id];
    const a = Assets.get(x.asset_id) || {};
    // 排队 = 真在派单候选里（12-12 工作台显示 18 行排队，大多早有图或不出图，实际只排 6 张）
    const status = it ? it.status : (w.running && pick().has(x.asset_id) ? 'queued' : 'idle');
    return { asset_id: x.asset_id, name: x.name, kind: x.kind, location_id: x.location_id || '', has_image: !!a.image_path, status, step: it ? it.step : '', round: it ? it.round : 0, note: it ? it.note || '' : '', thread: it ? it.thread || '' : '', versions: /_MV/.test(String(x.name || '')) ? [a.image_path, ...(a.versions || [])].filter(Boolean).slice(0, 6) : [], last_verdict: it ? ((it.history || []).filter((h) => h.action === 'review').slice(-1)[0] || {}).verdict || '' : '', base_ref: x.base_ref || null, imported: !!importedApprovedOf(projectId, x.asset_id), last_rereview: it && it.last_rereview ? it.last_rereview : null };
  }).sort((a, b) => priorityOf(a) - priorityOf(b)).flatMap((r) => [r, ...childRows(r)]);
}

/** 候选行：缺图单里有效、要出图、有 asset_id 的。allow 非空时只排 allow 里的（总导确认过的单子）。 */
// 「只出选中的」名单只管点选那一刻已有的行：之后缺图单新建的槽照样下一拍就派（12-12 总导：跟进2 点选一张后，自动建的「口罩已摘下」、
// 「许曼宁的手机」都被名单挡住没派）。名单记了点选时刻 allow_at；老状态没记的，按名单里最早派单的时刻算，都没派过的按名单照旧全挡。
export function allowAtOf(w) {
  if (Number(w && w.allow_at)) return Number(w.allow_at);
  const at = (w && w.allow || []).map((k) => ((w.items || {})[k] || {}).sent_at || (((w.items || {})[k] || {}).history || []).map((h) => h.at)[0]).filter(Boolean);
  return at.length ? Math.min(...at) : Infinity;
}
export function allowedRow(w, assetId, createdAt = 0) {
  const allow = (w && w.allow) || [];
  return !allow.length || allow.includes(String(assetId)) || Number(createdAt || 0) > allowAtOf(w);
}
/** 有镜停在缺图 / 待审图、点名等它的资产名（12-12 滨海大学·综合楼挡着 30-26、30-28，排在两个没人等的 _MV 后面 5 个多小时）。 */
export function blockingNames(shots) {
  const out = new Set();
  for (const s of shots || []) {
    if (!s || s.status === 'obsolete' || !/^(缺图|待审图)/.test(String(s.error || ''))) continue;
    for (const m of String(s.error).matchAll(/「([^」]+)」/g)) out.add(m[1]);
  }
  return out;
}
/**
 * 工作台不该挑的行（总导 / 跟进2 12-12：名单一清空就会把 285 张已有图的重派，只好一直靠名单挡，名单建之前的老缺图槽被挡在外面；
 * 14 张屏幕 UI 母版进了名单，会被交给 H3 去画）：
 * 屏幕 UI 母版（出片时本机合成、自动审，不派图）；资产已作废；资产已有图、工作台也没派过它的（图是别处来的，不重画；要重画走人工退回）。
 */
export function skipPick(row, w, asset = null) {
  const a = asset || Assets.get(row.asset_id) || null;
  if (/UI\s*母版/.test(String(row.name || '')) || (a && /UI\s*母版/.test(String(a.name || '')))) return 'UI 母版出片时本机合成';
  if (a && a.status === 'archived') return '资产已作废';
  if (a && a.image_path && (!a.status || a.status === 'done') && !((w && w.items) || {})[row.asset_id]) return '资产已有图';
  return '';
}
/** 派单顺序：有镜在等的先派，其次 _MV → 场景 → 人物 → 道具。 */
export function candidateRows(projectId, w = loadWork(projectId), cast = castOf(projectId), blocking = null) {
  let wait = blocking;
  if (!wait) { try { wait = blockingNames(Shots.list(projectId)); } catch { wait = new Set(); } }
  const rank = (r) => (wait.has(r.name) ? 0 : 10) + priorityOf(r);
  return (getGapList(projectId).items || [])
    .filter((x) => x.status !== 'void' && !noImageReason(x, cast) && x.asset_id && !skipPick(x, w) && allowedRow(w, x.asset_id, (Assets.get(x.asset_id) || {}).created_at))
    .sort((a, b) => rank(a) - rank(b));
}
/** 没派出去的这一行卡在哪：不在可派名单（缺图单里没有 / 判不出图 / 名单外），或排在同车道第几个、前面是谁、线程正在出什么。 */
export function queueReason(projectId, assetId, w = loadWork(projectId)) {
  const rows = candidateRows(projectId, w).filter((r) => !(w.items || {})[r.asset_id] || ['idle', 'next_step'].includes((w.items[r.asset_id] || {}).status));
  const me = rows.find((r) => r.asset_id === assetId);
  if (!me) {
    const g = (getGapList(projectId).items || []).find((x) => x.asset_id === assetId);
    if (!g) return '不在缺图单里';
    if (g.status === 'void') return '缺图单里这一行已作废';
    const sk = skipPick(g, w); if (sk) return '工作台不派：' + sk;
    const why = noImageReason(g, castOf(projectId));
    return why ? '缺图单判不出图：' + why : '不在可派名单';
  }
  const lane = laneOf(me);
  const ahead = rows.filter((r) => laneOf(r) === lane).slice(0, rows.filter((r) => laneOf(r) === lane).indexOf(me));
  const busy = Object.entries(w.threads || {}).filter(([, v]) => v && v.current).map(([k, v]) => k + ' 在出「' + (((w.items || {})[v.current] || {}).name || v.current) + '」');
  if (!baseReady(projectId, me)) return '底图还没图，等底图出完再派';
  return '在「' + lane + '」车道排第 ' + (ahead.length + 1) + ' 个' + (ahead.length ? '，前面：' + ahead.slice(0, 3).map((r) => r.name).join('、') : '') + (busy.length ? '；' + busy.join('；') : '');
}

/** 全项目入画名单（见 onscreen-cast.js）。读不到分镜时按空名单（不挡）。 */
export function castOf(projectId) {
  try {
    const names = new Map(Assets.list(projectId).map((a) => [a.id, a.name]));
    return projectCast(projectId, { shots: Shots.list(projectId), nameOf: (id) => names.get(id) || '' });
  } catch { return { onscreen: new Set(), offscreen: new Set() }; }
}

/** 这一行不派图的原因（空串＝要派）：缺图单写了不出图 / 只建音色槽；或分镜里这个人只在画外出现、从没入画（总导 12-10）。 */
export function noImageReason(row, cast = { onscreen: new Set(), offscreen: new Set() }) {
  if (!row || row.status === 'void') return '缺图单行已作废';
  if (row.need_image === false || row.image_requirement === 'none') return '缺图单写了不出图（只建人物槽挂音色）';
  if (offscreenOnlyRow(row, cast)) return '分镜里只在画外出声、没有入画过（只挂音色，不出图）';
  return '';
}

/** 行改过要求、图还是旧的（行的 updated_at 晚于图）——要重出的行。纯读，列给总导确认。 */
export function staleRows(projectId) {
  return (getGapList(projectId).items || []).filter((x) => x.status !== 'void' && x.need_image !== false && x.asset_id).map((x) => {
    const a = Assets.get(x.asset_id) || {};
    const imgAt = a.image_path ? Number(a.updated_at || 0) : 0;
    return { asset_id: x.asset_id, name: x.name, kind: x.kind, has_image: !!a.image_path, row_updated_at: x.updated_at || 0, image_updated_at: imgAt };
  }).filter((r) => !r.has_image || r.row_updated_at > r.image_updated_at);
}

export const outPrefix = (aid, step, round) => String(aid).slice(0, 8) + '_' + step + '_r' + round;

/** 派单正文。模板来自技能参考文件（asset-image/references/派单模板.md），占位符 {名称}{格}{轮}{文件名}{画风}{要画什么}{底图}{附图}{格说明}；没有模板时用内置的。 */
// 要求里「见「X」」「照「X」」引用的别的资产：把它的描述展开写进来（站位 12-04：夏宁主图要求只写「穿店里销售工装（见「夏宁·销售工装」）」，
// 改写模型看不到工装长什么样，出成了浅蓝短袖衬衫）。描述开头「…设定板…。」这类出图版式说明去掉。
export function expandRequirement(row) {
  let req = String((row && row.requirement) || '');
  const self = row && row.asset_id ? Assets.get(row.asset_id) : null;
  const pid = self ? (self.project_id || '') : '';
  if (!pid) return req;
  // 资产描述为准（站位 12-05：改了资产描述再退回，第 4 轮照旧——派图只读缺图单那一行）：
  // 本资产有描述、且和缺图单行不同，就以描述为主、缺图单行作补充（冲突以描述为准）。一个资产只有一处说了算
  const d0 = String((self && self.description) || '').replace(/\s+/g, ' ').trim();
  if (d0 && !req.replace(/\s+/g, ' ').includes(d0.slice(0, 60))) req = '【以资产现行描述为准】' + d0.slice(0, 1500) + '\n【缺图单原要求（和上面冲突的以上面为准，构图、画幅、屏幕字照这里）】' + req;
  const names = [...new Set([...req.matchAll(/[见照参照]\s*「([^」]+)」/g)].map((m) => m[1].trim()))];
  const lines = [];
  for (const n of names) {
    const a = Assets.list(pid).find((x) => x.name === n && !/〔\s*作废/.test(x.name));
    if (!a || !a.description) continue;
    const d = String(a.description).replace(/^[^。]*设定板[^。]*。/, '').replace(/\s+/g, ' ').trim().slice(0, 400);
    if (d) lines.push('「' + n + '」：' + d);
  }
  return lines.length ? req + '\n（引用的资产照下面写）\n' + lines.join('\n') : req;
}
// UI 母版（光幕、手机界面）：画面上的字就是要画的内容，【】里的文字逐字写（站位 12-04：光幕E版被「图上不写任何文字」压成了只有图标的面板）
// 只认名字（光幕、界面）或要求里明写「UI 母版」；要求里顺带提到光幕的人物、场景不算
// 「屏幕内容另有 UI 母版，不画在这张里」是道具本体的说明，不是 UI 母版（12-13 小孟的合同、江澈的名片被当成母版，派单就停在「描述里没有屏幕字」）
export const isUiRow = (row) => /光幕|界面|UI\s*母版/.test(String((row && row.name) || '')) || /(?<!另有\s*)UI\s*母版/.test(String((row && row.requirement) || ''));
// 手机、App 屏幕这类界面：画面一律横版 16:9（Andy 12-04「我基础定的是横版」）。手机特写竖放、高度占满画面，背景真实场景；
// 站位 12-04 审图连退三轮「要竖屏 9:16、铺满」的根因是资产分析写了竖屏要求，不是画布
export const isPhoneUiRow = (row) => isUiRow(row) && /手机|屏幕|App|APP|短信|余额|付款|微信|支付/.test(String((row && row.name) || '')) && !/光幕/.test(String((row && row.name) || ''));
const PHONE_CANVAS_LINE = '画布横版 16:9：手机特写，手握或放在桌上，手机竖放、高度占满画面（至少画面高度的三分之二），屏幕内容清楚；背景是真实场景，不做模糊垫底，不出竖版。';
// J-015 第 3 条（站位 12-05：发信人、地点、正文三行字塞进一个小气泡，连出 3 轮残字）：必读字每行一个界面元素、一行大字，其余小字画成模糊色块
const UI_ELEMENT_LINE = '屏幕上每一行必须读清的字，各放进一个单独的界面元素（顶部标题栏、卡片标题、聊天气泡、按钮），一个元素只放一行、字要大；不要把几行必读字塞进同一个气泡。其余小字一律画成模糊色块，头像画成看不清五官的小色块。附图里手机的背面只是外观参考：画面里只出一部手机、只看正面屏幕，不画背面、不画第二部。';
const UI_TEXT_LINE = '这是 UI 母版：屏幕字逐字照写在面板上（简体中文，一字不改、不增不减）；「」【】只是标出屏幕字的记号，引号、括号本身不画进图（原著里的短信本身带【】的，要求里会写明「连【】一起写」）；面板以外不写字。';
/** UI 母版要求里「」括起来的屏幕字拎出来单写一行（站位 12-05：余额、付款成功两张连出 4 轮把「」画上屏幕）。 */
/** 屏幕字两行以上、要求里又没写各自放在哪个界面元素 → 提示（只提示）。 */
const screenWithoutText = (req) => /屏幕(?:上|内|中|里)?\s*(?:不写|不显示|不得出现|禁止出现)(?:任何)?\s*(?:可读字|可读文字|文字)/.test(String(req || ''));
// 引号也用于引用资产，不意味着屏幕正文。先识别引用关系，不能把参考图名补成标题。
function screenTextFragments(req) {
  const text = String(req || '');
  if (screenWithoutText(text)) return [];
  return [...text.matchAll(/「([^」]{1,40})」/g)].filter((m) => {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 16);
    return !/(?:参照|参考|见|照|沿用|复用|以|底图|附图|资产|已审|定稿)(?:的|过|图|资产|名称|：|:|\s)*$/.test(before)
      && !/^\s*(?:为底|作底|做底|作为参考|作为底图)/.test(after);
  }).map((m) => m[1].trim()).filter(Boolean);
}
export function uiElementHint(req) {
  const q = screenTextFragments(req);
  return q.length >= 2 && !/标题栏|卡片|气泡|按钮|标题/.test(String(req || '')) ? '屏幕字有 ' + q.length + ' 行，没写各自放在哪个界面元素（标题栏、卡片标题、气泡）：按 J-015 第 3 条每行一个元素' : '';
}
export function screenTextLine(req) {
  const q = screenTextFragments(req);
  return q.length ? '屏幕字（不带引号）：' + q.join(' / ') : '';
}

function uiDispatchRules(row) {
  const noText = screenWithoutText(row.requirement);
  return [screenTextLine(row.requirement), noText
    ? '这是无字 UI 母版：屏幕上不写任何可读字，不添加标题、字幕、标签；引号里的参考资产名称不画进屏幕。'
    : UI_TEXT_LINE, isPhoneUiRow(row) ? PHONE_CANVAS_LINE + (noText ? '' : UI_ELEMENT_LINE) : ''].filter(Boolean).join('\n');
}

export const OUTFIT_ITEMS = ['帽子', '上衣', '下装', '鞋', '发型', '配饰'];

// 体型和年龄（总导 12-12：「江澈·赤膊围白浴巾」描述偏瘦、图是腹肌男，赤膊照样放过，出片两轮都是肌肉）：
// 人物、服装、年龄图要对人物设定里的体型、年龄逐项核；赤膊、泳装这类露身体的服装尤其要核
export const BODY_RE = /体型|身材|体格|偏瘦|瘦削|消瘦|清瘦|瘦高|瘦小|微胖|偏胖|肥胖|发福|啤酒肚|结实|健壮|魁梧|壮实|肌肉|腹肌|胸肌|身高|高个|矮个|\d+\s*岁|岁出头|多岁|年纪|年龄|中年|老年|青年|少年|老人|老太|小孩|孩子/;
export const EXPOSED_RE = /赤膊|光膀|光着上身|裸上身|上身赤裸|泳装|泳衣|泳裤|比基尼|浴巾|浴袍|背心短裤/;
const bodyLines = (t) => String(t || '').split(/[。；;\n]/).map((x) => x.trim()).filter((x) => x && BODY_RE.test(x));
/**
 * 人物、服装、年龄行审图要核的体型和年龄：本行描述里的 + 物主人物定稿描述里的（服装名「人物·…」取「·」前面那段）。
 * 返回 { owner, row: [...], owner_desc: [...], exposed } 或 null（不是人物类，或两处都没写体型年龄、也不露身体）。
 */
export function bodyFacts(projectId, row, deps = {}) {
  const kind = String((row && row.kind) || '');
  if (!['character', 'costume', 'age'].includes(kind)) return null;
  const all = (deps.assets || (() => Assets.list(projectId)))();
  const self = row.asset_id ? all.find((a) => a.id === row.asset_id) : null;
  const name = String(row.name || (self && self.name) || '');
  const desc = [row.requirement, self && self.description].filter(Boolean).join('。');
  const owner = kind === 'character' ? name : name.split('·')[0];
  const ch = kind === 'character' ? null : all.filter((a) => a && a.category === 'character' && a.status !== 'archived' && a.name === owner).sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))[0];
  const out = { owner, row: [...new Set(bodyLines(desc))].slice(0, 6), owner_desc: ch ? bodyLines(ch.description).slice(0, 4) : [], exposed: EXPOSED_RE.test(name + '。' + desc) };
  return out.row.length || out.owner_desc.length || out.exposed ? out : null;
}
// 带人场景图（满员、营业这类）里的路人衣着不能和同场有名人物撞（总导 12-12 6-22 浅蓝衬衫、12-34 酒红工装）：
// 返回本地点各镜绑的有名人物服装 [{ name, desc }]（服装名 + 描述头一句）；不是带人场景图返回 []。
const CROWD_SCENE_RE = /人群|围观|食客|乘客|路人|同事|顾客|客人|满员|满客|营业|上班|[0-9０-９一二三四五六七八九十两]+\s*[–\-~～到至]?\s*[0-9０-９一二三四五六七八九十两]*\s*[名人位]/;
export function crowdOutfitFacts(projectId, row, deps = {}) {
  if (!row || row.kind !== 'scene' || /_MV|多视角|空场/.test(String(row.name || ''))) return [];
  const all = (deps.assets || (() => Assets.list(projectId)))();
  const self = row.asset_id ? all.find((a) => a.id === row.asset_id) : null;
  if (!CROWD_SCENE_RE.test(String(row.name || '') + ' ' + String(row.requirement || '') + ' ' + String((self && self.description) || '').slice(0, 300))) return [];
  const prefix = String(row.name || '').split('·').slice(0, -1).join('·') || String(row.name || '');
  const byId = new Map(all.map((a) => [a.id, a]));
  const arr = (v) => (Array.isArray(v) ? v : (() => { try { return JSON.parse(v || '[]'); } catch { return []; } })());
  const shots = (deps.shots || (() => Shots.list(projectId)))().filter((s) => s && s.status !== 'obsolete' && arr(s.scene_ids).some((id) => { const a = byId.get(id); return a && (a.id === row.asset_id || String(a.name || '').startsWith(prefix)); }));
  const out = new Map();
  for (const s of shots) for (const id of arr(s.costume_ids)) {
    const c = byId.get(id); if (!c || out.has(c.id) || /光幕|UI|母版|界面/.test(String(c.name || ''))) continue;
    const parts = String(c.description || '').split(/[。；;\n]/);
    const d = (parts.find((x) => !/发|眉|眼|脸|身材|个子|岁/.test(x.slice(0, 12)) && /(?:[红橙黄绿青蓝紫黑白灰棕褐驼米粉]色|衬衫|T ?恤|西装|POLO|夹克|外套|卫衣|毛衣|针织|连衣裙|工装|制服|马甲)/.test(x)) || parts[0] || '').replace(/^[^：:]{0,30}[：:]/, '').trim().slice(0, 80);
    out.set(c.id, { name: c.name, desc: d });
  }
  return [...out.values()].slice(0, 8);
}

// 描述里写明「不画 / 不要 / 不能 / 不露 / 别」的禁项（总导 12-12：赤膊浴巾图描述写「不画大块肌肉」，图上八块腹肌也判过）：判过要逐条对图
const NEG_RE = /(?:不画|不要|不能|不得|不露|不许|别画|禁止)[^，。；;、\n]{1,24}/g;
export function negFacts(projectId, row, deps = {}) {
  const all = (deps.assets || (() => Assets.list(projectId)))();
  const self = row && row.asset_id ? all.find((a) => a.id === row.asset_id) : null;
  const desc = [row && row.requirement, self && self.description].filter(Boolean).join('。');
  return [...new Set((desc.match(NEG_RE) || []).map((x) => x.trim()).filter((x) => x.length >= 3))].slice(0, 8);
}
export const FACE_HURT_RE = /肿|淤|擦伤|挨了?耳光|巴掌印|红印|压痕/;
export const FACE_STATE_RE = /肿|淤|擦伤|挨了?耳光|巴掌印|红印|压痕|脸红|涨红|红晕|泪痕|满脸泪|灰头土脸|醉红|(?:脸|面颊|额头?|颧骨|鼻尖|下巴)[^。；，,]{0,8}(?:红|脏|污|泥|灰|汗|泪|血|油彩)|(?:红|脏|污|泥|灰|汗|泪|血)[^。；，,]{0,4}(?:脸|额头|面颊)/;
/** 伤肿类要画什么里的颜色词去掉（12-13 韩子骁右脸微肿 4 轮连退：要求里写「微微泛红」，派单同时说泛红又说不画颜色，图上就一直是红块）：红肿→肿，泛红、发红、红晕、涨红删掉 */
export function stripFaceColour(t) {
  return String(t || '').replace(/红肿/g, '肿').replace(/[，、]?\s*(?:微微|略微|略|稍稍|稍|有点|有些|一点)?(?:泛红|发红|红晕|涨红|透红|带红)/g, '').replace(/，，/g, '，');
}
/** 人物 / 服装图里带脸部状态（肿、淤、挨了耳光）：只画形状不画颜色（12-13 韩子骁右脸微肿 r3 还是腮红色块；描述里写了「微微泛红」，模型画成色块，视频再照着放大） */
export function faceStateLine(row, personKind) {
  if (!personKind) return '';
  const t = String((row && row.name) || '') + '。' + String((row && row.requirement) || '');
  if (!FACE_STATE_RE.test(t)) return '';
  if (FACE_HURT_RE.test(t)) return '\n脸部状态只画形状：肿起的轮廓、压痕的起伏；两颊、额头是同一种自然肤色，和没受伤的一侧完全一样。';
  // 12-13 总导：脸红、脏污、泪痕、汗这类也不许画成大块平涂色块（视频会照着放大）
  return '\n脸部状态画成真实质感的小范围细节：脏污是零星的斑点和擦痕、看得见皮肤纹理，泪痕、汗是细的反光水迹；脸红只在颧骨很淡一点、和整张脸肤色连贯。不画成一整块平涂的颜色、腮红或面具一样的色块。';
}
export function buildDispatchText(row, { step, round, style = '', template = '', outFile = '', refRemote = '', attachRemote = [], kind = '', reuseD = '', cellSpec = '', outfit = false } = {}) {
  const stepNote = step === 'main' ? '' : step === 'D' && reuseD
    ? '这一单是 D 格，但不重画：附图「' + reuseD + '」是本地点已定稿的 D 平面图，原样用它，只在上面加本张 A/B/C 三个机位的标注（机位点 + 朝向箭头 + 字母），平面图其余一笔不改。'
    : step === 'A'
    ? '这一单只出 A 格（主视角）一张；B、C、D 等 A 审过后再派。'
    : step === 'D'
      ? '这一单只出 D 格：照布局表画俯视平面图，作核对基准；要和已审过的 A/B/C 是同一个空间。'
      : '这一单只出 ' + step + ' 格，一张单幅图（2×2 由 IC 拼）：按下面本格机位重新构图，不是在 A 上改——站点、朝向和 A 不同，画面里前后左右的东西也不同；空间、装潢、材质、颜色、光线和 A 一致。';
  const styleLine = styleWithAnchor(style, kind === 'scene' ? 'scene' : kind === 'prop' ? 'prop' : 'character') + '；人物和人群：中国人长相，当代中国城市普通市民穿着。不要动漫、插画、描边、二次元。';
  // 人物类（人物、服装、年龄）：底图是这个人的已审主图，脸、发型、发色、眼镜、体型一律照底图，文字只换衣服和姿势（站位 12-04：要画什么里的旧描述「短发中分」盖过了主图的卷发眼镜，支架青年换了脸）
  const personKind = row && ['character', 'costume', 'age'].includes(String(row.kind || ''));
  const refLine = refRemote && outfit
    ? '拿 ' + refRemote + ' 做图生图：底图就是原来那一身的定稿。同一个人、同一身衣服——' + OUTFIT_ITEMS.join('、') + '的颜色和款式一律照底图原样，只改下面要求里写明的那一处（比如去掉口罩、脱下外套），其余一样不动；交图时附逐件对照表（' + OUTFIT_ITEMS.join('｜') + '：底图里的｜新图里的）。'
    : refRemote ? '拿 ' + refRemote + ' 做图生图（前作定稿底图），内容照底图；' + (personKind ? '这是同一个人的已审主图：脸、发型、发色一律照底图，底图上戴着的眼镜、饰物照画、底图没有的不加；' + (/赤膊|光膀子|裸露上身|上身赤裸|露出上身|浴巾|泳裤|泳装/.test(String((row && (row.requirement || row.description || row.name)) || '')) ? '底图穿着衣服、看不到躯干，露出的躯干照下面描述写的身材画；' : '体型照底图；') + '下面文字里写的长相和底图不一样时以底图为准，文字只决定衣服、配饰和姿势；' : '') + '本单要求和底图不一致处，交图时列差异表（项目｜本单写的｜底图里的）。' : '';
  const attach = attachRemote.length ? '附图（已审过，照它保持一致）：' + attachRemote.join('、') : '';
  // 伤肿类去颜色词，模板分支和无模板分支同用（12-13 对账：原来只加在无模板分支，实际派单都走模板，没生效）
  const req = personKind && FACE_HURT_RE.test(String(row.name || '') + String(row.requirement || '')) ? stripFaceColour(expandRequirement(row)) : expandRequirement(row);
  const fill = { '{名称}': row.name, '{格}': step === 'main' ? '' : '（' + step + ' 格）', '{轮}': round > 1 ? '返修 r' + round : 'r1', '{文件名}': outFile, '{画风}': styleLine, '{要画什么}': req + faceStateLine(row, personKind) + exposedBodyLine(row, personKind) + (isUiRow(row) ? '\n' + uiDispatchRules(row) : ''), '{底图}': refLine, '{附图}': attach, '{格说明}': stepNote, '{本格可见}': cellSpec };
  if (template && template.includes('{名称}')) { const t = Object.entries(fill).reduce((s, [k, v]) => s.split(k).join(v), template).trim(); return cellSpec && !template.includes('{本格可见}') ? t + '\n' + cellSpec : t; }
  return [
    '【IC 单张资产 ' + (round > 1 ? '返修 r' + round : 'r1') + '】只做这一张：「' + row.name + '」' + (step !== 'main' ? '（' + step + ' 格）' : '') + '。',
    '存 ' + outFile + '，交图时在消息里报文件名并附图、附逐件对照表；交了等审，审完再给下一张。',
    stepNote, cellSpec, '【要画什么】' + req + faceStateLine(row, personKind) + exposedBodyLine(row, personKind), refLine, attach, '画风：' + styleLine, isUiRow(row) ? uiDispatchRules(row) : '图上不写任何文字。',
  ].filter(Boolean).join('\n');
}

export function buildReviseText(row, { step, round, note = '', outFile = '', cellSpec = '' }) {
  return '【退回 r' + round + '·「' + row.name + '」' + (step !== 'main' ? step + ' 格' : '') + '】' + String(note || '').trim() + (cellSpec ? '\n' + cellSpec : '') + '\n改好存 ' + outFile + '，报文件名并附图、附对照表。';
}

/** 2×2 拼板（A 左上、B 右上、C 左下、D 右下），用 ffmpeg；四格先统一缩到同一尺寸。 */
export function composeMv(files, outAbs) {
  const [a, b, c, d] = files;
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  const sc = 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=white';
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', a, '-i', b, '-i', c, '-i', d, '-filter_complex',
    `[0:v]${sc}[a];[1:v]${sc}[b];[2:v]${sc}[c];[3:v]${sc}[d];[a][b]hstack[t];[c][d]hstack[u];[t][u]vstack`, '-frames:v', '1', outAbs], { timeout: 120000 });
  return outAbs;
}

/** 审过的图写回原 asset_id：存进项目资产目录，旧图进 versions（可回滚）。 */
export function writeAssetImage(projectId, aid, srcAbs, { source = 'am' } = {}) {
  const a = Assets.get(aid);
  if (!a || a.project_id !== projectId) throw Object.assign(new Error('资产不在本项目：' + aid), { code: 'NO_ASSET' });
  const ext = (path.extname(srcAbs) || '.png').toLowerCase();
  const slug = String(a.name).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
  const rel = 'assets/' + (PROJECT_ASSET_SUBDIRS[a.category] || 'other') + '/' + slug + '_' + Date.now().toString(36) + ext;
  const abs = path.join(projectDir(projectId), rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.copyFileSync(srcAbs, abs);
  Assets.update(aid, { image_path: rel, source, status: 'done', error: '', versions: [...(a.versions || []), a.image_path].filter(Boolean) });
  return rel;
}

// —— 手工线定稿补登 + 阶段变体底图（总导 11-26：审图 Agent 不认手工线导入的定稿，_MV 的 A 格对不上）——
// 手工线（站位审过、按 asset_id 上传）的定稿，补登成 rounds/<asset_id>/imported_approved.json（只增不改，不碰 image_work.json）。
export const IMPORTED_SOURCE = '手工线·站位审';
export function importedApprovedOf(projectId, aid) {
  try {
    const f = path.join(roundsDir(projectId, aid), 'imported_approved.json');
    if (!fs.existsSync(f)) return null;
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const abs = path.join(projectDir(projectId), j.image_path || '');
    return j.image_path && fs.existsSync(abs) ? { ...j, abs } : null;
  } catch { return null; }
}

/** 2×2 拼板（_MV）取某一格：A 左上、B 右上、C 左下、D 右下；裁出来的图缓存在 rounds/<asset_id>/cells/。不是 _MV 或没给格，原图返回。 */
// _MV 图是不是真的 2×2：D 格（右下）是白底平面图，整格偏亮、几乎没颜色；单张实拍（只有 A 一个朝向）右下格是照片。
// 12-15 第 1 章：L01 工位区 _MV 实际只有一张朝北的 A，正面拍江澈的镜没有反打参考，背景、座位全靠模型编。
// 返回 true＝只有一张（缺 B/C/D 朝向）；读不出来返回 false（不误报）。
export function mvSingleView(abs) {
  try {
    const W = 160, H = 90;
    const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', abs, '-frames:v', '1', '-vf', 'scale=' + W + ':' + H + ',format=rgb24', '-f', 'rawvideo', '-'], { timeout: 60000, maxBuffer: W * H * 3 + 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    if (buf.length < W * H * 3) return false;
    let n = 0, lum = 0, sat = 0;
    for (let y = Math.floor(H / 2) + 2; y < H; y++) for (let x = Math.floor(W / 2) + 2; x < W; x++) {
      const i = 3 * (y * W + x); const r = buf[i], g = buf[i + 1], b = buf[i + 2];
      lum += 0.299 * r + 0.587 * g + 0.114 * b; sat += Math.max(r, g, b) - Math.min(r, g, b); n++;
    }
    // 整张几乎一个颜色（占位图、纯色）判不了，不报
    let m = 0, m2 = 0; const N = W * H;
    for (let k = 0; k < N; k++) { const v = 0.299 * buf[3 * k] + 0.587 * buf[3 * k + 1] + 0.114 * buf[3 * k + 2]; m += v; m2 += v * v; }
    if (Math.sqrt(Math.max(0, m2 / N - (m / N) ** 2)) < 4) return false;
    return !(lum / n > 200 && sat / n < 30);
  } catch { return false; }
}

export function cellImage(projectId, aid, abs, cell, name = '') {
  const c = String(cell || '').toUpperCase();
  if (!abs || !['A', 'B', 'C', 'D'].includes(c) || !/_MV/.test(String(name || ''))) return abs;
  // 单张的 _MV：整张就是 A 格，没有 B/C/D 可裁（裁左上四分之一会把 A 裁坏）
  if (mvSingleView(abs)) return c === 'A' ? abs : null;
  const out = path.join(roundsDir(projectId, aid), 'cells', c + '_' + fs.statSync(abs).mtimeMs.toFixed(0) + '.png');
  if (fs.existsSync(out)) return out;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const xy = { A: '0:0', B: 'iw/2:0', C: '0:ih/2', D: 'iw/2:ih/2' }[c];
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', abs, '-vf', 'crop=iw/2:ih/2:' + xy, '-frames:v', '1', out], { timeout: 60000 });
  return out;
}

/** 阶段变体（场景、非 _MV、有地点）该挂的底图：本项目同地点 _MV 的 A 格（V3 定稿优先：_MV 资产已有图才用）；按区域名挑同区域的 _MV。没有就返回 null（保留原来的 V2 底图）。 */
export function stageBaseRefOf(projectId, row, items = (getGapList(projectId).items || [])) {
  if (!row || row.kind !== 'scene' || /_MV/.test(String(row.name || '')) || !row.location_id) return null;
  const mvs = items.filter((x) => x.status !== 'void' && x.kind === 'scene' && /_MV/.test(String(x.name || '')) && x.location_id === row.location_id && x.asset_id)
    .filter((x) => { const a = Assets.get(x.asset_id); return a && a.image_path; });
  if (!mvs.length) return null;
  const zones = String(row.name).split('·').slice(1, -1);
  const mv = mvs.find((x) => zones.some((z) => z && String(x.name).includes(z))) || mvs[0];
  return { project_id: projectId, asset_id: mv.asset_id, name: mv.name, cell: 'A', own: true };
}

/** 给缺图单里的阶段变体行挂上本项目 _MV 的 A 格（只改这些行的 base_ref；有变化才写盘）。返回改了几行。 */
/** 服装单的人物主图（本项目、有图）→ { asset_id, role:'face' }；不是服装单、人物没图返回 null。 */
export function costumeFaceRefOf(projectId, row) {
  if (!row || row.kind !== 'costume' || !row.asset_id) return null;
  const c = Assets.get(row.asset_id);
  const ch = c && c.parent_id ? Assets.get(c.parent_id) : null;
  if (!ch || ch.project_id !== projectId || !ch.image_path) return null;
  if (!fs.existsSync(path.join(projectDir(projectId), ch.image_path))) return null;
  return { asset_id: ch.id, role: 'face', name: ch.name };
}

/** 底图是一身服装定稿（服装、年龄图从另一身派生：摘下 / 脱下某件、换状态）：返回那张底图资产，否则 null。出图要照它同一身，审图要逐件比。 */
export function outfitBase(projectId, row) {
  if (!row || !['costume', 'age'].includes(String(row.kind || ''))) return null;
  const b = resolveBaseRef(projectId, row);
  const a = b && b.asset_id ? Assets.get(b.asset_id) : null;
  return a && a.project_id === projectId && ['costume', 'age'].includes(a.category) ? a : null;
}

export function applyStageBaseRefs(projectId) {
  const doc = getGapList(projectId);
  let n = 0;
  for (const x of doc.items || []) {
    if (x.status === 'void') continue;
    const b = stageBaseRefOf(projectId, x, doc.items);
    if (b && (!x.base_ref || x.base_ref.asset_id !== b.asset_id || x.base_ref.cell !== 'A')) { x.base_ref = b; n++; }
    // 服装单（站位 11-28）：人物在本项目已有主图时，底图用本项目这张（同一张脸），不再用前作的旧图；审图也就拿它比脸
    // 从另一身派生的服装（底图本来就是一身定稿）不换成脸：换了出图只照脸重画衣服、审图也比不了衣服（12-12 口罩已摘下整身画错）
    const f = outfitBase(projectId, x) ? null : costumeFaceRefOf(projectId, x);
    if (f && (!x.base_ref || x.base_ref.asset_id !== f.asset_id)) { x.base_ref = f; n++; }
  }
  if (n) fs.writeFileSync(path.join(projectDir(projectId), DIR, 'gaps.json'), JSON.stringify({ ...doc, updated_at: Date.now() }, null, 2));
  return n;
}

/** 底图的本机文件（本项目 _MV 取对应格；参考项目原图）。 */
export function baseRefAbs(projectId, base) {
  if (!base || !base.asset_id) return '';
  const a = Assets.get(base.asset_id);
  if (!a || !a.image_path) return '';
  const abs = path.join(projectDir(a.project_id), a.image_path);
  if (!fs.existsSync(abs)) return '';
  return a.project_id === projectId ? (cellImage(projectId, a.id, abs, base.cell, a.name) || '') : abs;
}


/** 同地点已定稿 _MV 的 D 格（缺口第 17 条：同一地点第二张 _MV 的 D 不让 am 重画，取已定稿的 D，只加本张 A/B/C 机位标注）。
 *  fromAid 给了就用它（界面「人工指定 D」）；否则挑同地点、不是本资产、已有图的 _MV。返回 { asset_id, name, abs } 或 null。 */
export function locationDOf(projectId, row, fromAid = '') {
  const items = getGapList(projectId).items || [];
  const cands = items.filter((x) => x.status !== 'void' && x.kind === 'scene' && /_MV/.test(String(x.name || '')) && x.asset_id && x.asset_id !== row.asset_id && (fromAid ? x.asset_id === fromAid : x.location_id === row.location_id));
  for (const x of cands) {
    const a = Assets.get(x.asset_id);
    if (!a || !a.image_path) continue;
    const abs = path.join(projectDir(projectId), a.image_path);
    if (!fs.existsSync(abs)) continue;
    const d = cellImage(projectId, x.asset_id, abs, 'D', x.name);
    if (!d) continue;   // 单张 _MV 没有 D 格可复用
    return { asset_id: x.asset_id, name: x.name, abs: d };
  }
  return null;
}

/**
 * 交回来的图是不是完整的（站位 11-28：am 交回的 PNG 截断了，审图端解码失败白耗一轮）。
 * PNG 要有 IEND 结束块；JPEG 要以 FFD9 结尾（允许后面跟零字节）；WEBP 的 RIFF 长度要和文件大小对得上。其他格式不判。
 */
export function imageComplete(file) {
  try {
    const b = fs.readFileSync(file);
    if (b.length < 32) return false;
    if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return b.slice(-16).includes(Buffer.from('IEND'));
    if (b[0] === 0xff && b[1] === 0xd8) { let e = b.length; while (e > 2 && b[e - 1] === 0) e--; return b[e - 2] === 0xff && b[e - 1] === 0xd9; }
    if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return b.readUInt32LE(4) + 8 <= b.length;
    return true;
  } catch { return false; }
}

/**
 * 缺图单行的底图，出图和审图共用一份认定（站位 12-04：「以审过的「白色奥迪A6」为底」只写在要求文字里，base_ref 为空，出图审图都没用上底图；
 * 光幕E版的 base_ref 是「系统」人物的脸（role=face），要求写的却是「外观照 A 版」；base_ref 缺 project_id 时审图当成外部参考项目去找，取不到）。
 * 优先级：要求里写明的「以「X」为底」→ 要求里的「照 X 版」（同一父资产下名字带「X版」的兄弟）→ 行上登记的 base_ref。project_id 缺省 = 本项目。
 */
const PLATE_NAME_RE = /·空场(·|$)/;
const placeOfPlate = (n) => String(n || '').replace(/^L\d+[A-Za-z]*_MV·/, '').replace(/·(多视角(定义图|总图)|空场)(·.*)?$/, '').trim();
/** 空场图行的兄弟底图：同地点已审过（有图、done）的另一张空场图优先，其次同一家（地点名第一段相同）的；都取最近改过的。 */
export function plateSiblingOf(assets, row) {
  if (!row || !PLATE_NAME_RE.test(String(row.name || ''))) return null;
  const place = placeOfPlate(row.name); const top = place.split('·')[0];
  const ok = (assets || []).filter((a) => a && a.id !== row.asset_id && a.category === 'scene' && a.image_path && (!a.status || a.status === 'done') && PLATE_NAME_RE.test(String(a.name || '')) && !/〔\s*作废/.test(String(a.name || '')));
  const newest = (xs) => xs.sort((x, y) => (Number(y.updated_at) || 0) - (Number(x.updated_at) || 0))[0] || null;
  return newest(ok.filter((a) => placeOfPlate(a.name) === place)) || newest(ok.filter((a) => placeOfPlate(a.name).split('·')[0] === top));
}

export function resolveBaseRef(projectId, row) {
  if (!row) return null;
  const req = String(row.requirement || '');
  const live = () => Assets.list(projectId).filter((a) => !/〔\s*作废/.test(String(a.name || '')) && a.status !== 'archived');
  const ref = (a, cell = '') => ({ project_id: projectId, asset_id: a.id, name: a.name, cell });
  // 同名的有好几条（旧版、没图的空槽、现役）：先认登记的 base_ref，再认有图定稿的，最后取最近改过的
  const byName = (n) => { const c = live().filter((x) => x.name === n && x.id !== row.asset_id); const bid = row.base_ref && row.base_ref.asset_id; return c.find((x) => x.id === bid) || c.filter((x) => x.image_path && x.status === 'done').sort((x, y) => (y.updated_at || 0) - (x.updated_at || 0))[0] || c[0] || null; };
  let m = req.match(/以(?:审过的|已审的|已审过的|定稿的)?「([^」]+)」(?:的定稿)?为底/);
  if (m) { const a = byName(m[1].trim()); if (a) return ref(a); }
  // 派生状态槽「同「X」那一身，只是…已摘下」：底图就是 X 这身定稿（12-12 口罩已摘下：base_ref 被换成人物的脸，出图、审图都没见到原服装）
  m = req.match(/同「([^」]+)」那一身/);
  if (m) { const a = byName(m[1].trim()); if (a && a.image_path) return ref(a); }
  m = req.match(/照\s*([A-Z])\s*版/);
  if (m && row.asset_id) {
    const self = Assets.get(row.asset_id);
    const sib = self && self.parent_id ? live().find((x) => x.parent_id === self.parent_id && x.id !== self.id && new RegExp(m[1] + '版').test(String(x.name || ''))) : null;
    if (sib) return ref(sib);
  }
  const b = row.base_ref;
  // 空场图没登记底图：拿同地点已审过的另一张空场图作底，没有就取同一家（名字第一段相同）别处的（12-15 金店客人侧单独审过，墙脏、柜台方向和老板侧对不上；店门外和店里门不一样）
  if (!b || !b.asset_id) { const sib = plateSiblingOf(live(), row); return sib ? ref(sib) : null; }
  return { ...b, project_id: b.project_id || (Assets.get(b.asset_id) ? Assets.get(b.asset_id).project_id : '') };
}

/** 这一行的底图准备好了没：没有底图、或底图是别的项目的（参考项目定稿）→ 算好；底图是本项目资产却还没有图 → 没好，先别派。 */
export function baseReady(projectId, row) {
  const b = resolveBaseRef(projectId, row);
  if (!b) return true;
  const a = Assets.get(b.asset_id);
  if (!a || a.project_id !== projectId) return true;
  return !!a.image_path;
}

/** 露身体的人物图（赤膊、浴巾…）：正面写普通体型（12-13 赤膊浴巾三轮都是六块腹肌、油亮皮肤；描述里只写了「不画大块肌肉」，否定句挡不住） */
export function exposedBodyLine(row, personKind) {
  if (!personKind) return '';
  if (!EXPOSED_RE.test(String((row && row.name) || '') + '。' + String((row && row.requirement) || ''))) return '';
  return '\n露出的身体画普通人：腹部平坦柔软、看不出腹肌分块，胸口平、不鼓，手臂普通粗细；皮肤哑光、有自然的毛孔和肤色变化，不油亮、不反光。';
}

const PLACEHOLDER_RE = /按剧本和原著写|按原著写外观|待补|待定|待写|TODO|（略）/;
/**
 * 这一行出图模型画不了、派出去只会连退的原因（12-13：描述是占位句的道具、没写屏幕字原文的 UI 母版，都退满 3 轮）。能画返回 ''。
 * desc＝资产描述。系统本机合成的 UI 母版不走模型，不在这里拦。
 */
export function drawBlocker(row, desc = '') {
  const t = String((row && row.requirement) || '') + '。' + String(desc || '');
  if (PLACEHOLDER_RE.test(t)) return '资产描述还是占位句（' + (t.match(PLACEHOLDER_RE) || [''])[0] + '），先由资产分析按剧本和原著写定款式、颜色、大小再派';
  if (isUiRow(row) && !/系统本机合成/.test(t) && !/屏幕字\s*[:：]/.test(t)) return 'UI 母版的描述里没有「屏幕字：…」原文，出图模型画不出可读的字；先把分镜里屏幕上要读清的每一句逐行写进描述（或改走本机合成）再派';
  return '';
}
