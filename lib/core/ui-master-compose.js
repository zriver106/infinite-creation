// 屏幕字 UI 母版本机合成（总导 12-06 起）：屏幕字插入镜（ui_insert）没绑对得上的 UI 母版时，系统用本机合成一张——
// 版式分 title（字卡）/ computer（电脑）/ app（手机 App 页）/ phone（手机通知）/ panel（光幕）（tools/ui_master/compose_ui.py），
// 写上必见原文，只画屏幕或光幕本体（背景透明，出片时垫本镜场景图）。
// 12-11：①数字、字以本镜必见为准：绑着的母版和必见对不上（数字不同、行数内容不同、旧版带背景的合成图）不复用，另合成一张；
// ②资产名带上显示的数字；③合成的母版标「待审」（资产 status=review，资产表显示待审），登记进资产出图工作台（needs_human），
//   人工看过用 asset-images 的 approve 判过后写回定稿（status=done）才出片。不联网、不占 GPU。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Assets, Shots, projectDir, withWriteContext, ROOT } from './index.js';
import { archivedIdSet } from './asset-archive.js';
import { isUiInsert, isUiMasterAsset, uiMasterOfShot } from './ui-insert.js';
import { linesOf, kindOf, numberTokensOf, numbersOf, uiMasterFit, UI_KIND_LABEL, UI_KINDS, isRejectedUiMaster } from './ui-master-fit.js';
import { loadWork, saveWork } from './asset-image-work.js';

export { linesOf, kindOf };
const arr = (x) => (Array.isArray(x) ? x : (() => { try { return JSON.parse(x || '[]'); } catch { return []; } })());
const paramsOf = (a) => { const p = a && a.params; if (!p) return {}; if (typeof p === 'string') { try { return JSON.parse(p) || {}; } catch { return {}; } } return p; };

/** 插入镜要写的字：packSegments 把屏幕字必见写成 visual 开头的「插入：<原文>。」。 */
export function mustSeeTextOf(shot) {
  // 取「插入：」到第一个不在【】「」里的句号（12-12：【交易冷却时间：23小时25分钟。】里的句号把屏幕字截断了）
  const v = String((shot && shot.visual) || '');
  if (!v.startsWith('插入：')) return '';
  let depth = 0;
  for (let i = 3; i < v.length; i++) {
    const c = v[i];
    if (c === '【' || c === '「') depth++;
    else if ((c === '】' || c === '」') && depth > 0) depth--;
    else if (c === '。' && depth === 0) return v.slice(3, i).trim();
  }
  return '';
}

// 屏幕上不该出现的占位写法（12-11 第12–14章余额「4,7xx,xxx.xx元（四百七十多万）」原样画上了屏幕）：
// 连续 x 占位、问号占位、括号里的口语换算（中文数字）。必见要写屏幕最终显示的值。
export const SCREEN_PLACEHOLDER_RE = /[0-9,.][xX]+|[xX]{2,}|[？?]{2,}|[（(][^）)]*[一二三四五六七八九十百千万亿][^）)]*[）)]/;
export function screenPlaceholderOf(text) { const m = SCREEN_PLACEHOLDER_RE.exec(String(text || '')); return m ? m[0] : ''; }

// 必见里混了叙述（12-12 13-3：「冒个泡！」「班长威武」……一排排熟悉的头像和昵称滚过去——叙述被原样画上屏幕）：
// 用两条以上「」分条列屏幕字时，引号外只能是标点、空白；引号外还有 4 个字以上就是叙述，返回那段字。
// 单条「」嵌在屏幕字里（群聊「同学聚会」）、【】是屏幕字本身的一部分，都不算。
export function mustSeeNarrationOf(text) {
  const t = String(text || '');
  // 资产名当成了屏幕字（「江澈的手机·屏幕·取书备忘」「…正视UI母版」）：整段都是说明，不是屏幕上的字
  if (/·屏幕·|·光幕·|正视UI母版|UI\s*母版/.test(t)) return t;
  if ((t.match(/「[^」]*」/g) || []).length < 2) return '';
  const rest = t.replace(/「[^」]*」/g, '').replace(/[\s，,、；;。.…—\-·：:！!？?\u3000]+/g, '');
  return rest.length >= 4 ? rest : '';
}

const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
export const UI_MASTER_REVIEW_STATUS = 'review';

/**
 * 系统合成母版的资产名：谁的设备·屏幕·内容·正视UI母版；内容取必见原文前 16 个字，数字没落在这 16 个字里的补在后面（名字带显示值）。
 * 字卡不画设备：字卡·内容·UI母版；光幕：系统·光幕·内容·正视UI母版。
 */
export function autoMasterName({ kind, text, owner = '' }) {
  const flat = String(text || '').replace(/[【】「」\s]+/g, '');   // 「」也去掉（12-12 第10章镜3 名字里带了引号）；去空白和旧名一致，复用按名字认
  let content = flat.slice(0, 16);
  const miss = numberTokensOf(flat).filter((t) => !content.includes(t));
  if (miss.length) content += '·' + miss.slice(0, 3).join('/');
  if (kind === 'title') return '字卡·' + content + '·UI母版';
  if (kind === 'panel') return '系统·光幕·' + content + '·正视UI母版';
  if (kind === 'computer') return (owner || '电脑') + '·屏幕·' + content + '·正视UI母版';
  return (owner || '手机') + '·屏幕·' + content + '·正视UI母版';
}

/** 合成的母版登记进资产出图工作台：一行「需人工」，人工审过（asset-images approve）就写回定稿。 */
export function registerForReview(projectId, asset, abs, { kind, text }) {
  const w = loadWork(projectId);
  const prev = w.items[asset.id];
  w.items[asset.id] = {
    name: asset.name, lane: 'prop', steps: ['main'], stepIdx: 0, step: 'main', round: 1, approved: {}, returns: [], thread: '',
    history: [...((prev && prev.history) || []), { at: Date.now(), action: 'ui_master_composed', kind, file: abs }],
    status: 'needs_human', file: abs, ui_master_auto: true,
    note: '系统本机合成的 UI 母版（' + (UI_KIND_LABEL[kind] || kind) + '版式），待审：核屏幕字「' + String(text).slice(0, 60) + '」和版式，过了用 approve 写回定稿',
  };
  saveWork(projectId, w);
}

/** 退回过的、同一段字的系统合成母版，最近退回的在前：[{ asset, kind, reason, redo_kind, at }]。 */
/** 合成代码版本：改了合成画法（12-12：几条「」一条一行、引号不上屏、「」不折断）就加一。退回过的旧版本母版不挡新版本按同版式重合成。 */
export const COMPOSE_VER = 6;   // 6（12-12）：自己发出的聊天气泡、提醒事项、导航地图（含横屏）版式；空格可断行
// 旧注 5（12-12）：字高不低于画面高 4%、放不下分行放大；新增招牌、聊天对话、位置卡版式
// 旧注：   // 4（12-12）：折行改用 tools/textbreak_zh.py（不拆词、标点不落行首），合成时写 rows.json 给自动审

export function rejectedFor(assets, text) {
  return (assets || []).map((a) => ({ a, um: paramsOf(a).ui_master })).filter(({ a, um }) => um && um.auto && um.text === text && isRejectedUiMaster(a))
    .map(({ a, um }) => ({ asset: a, kind: um.kind, ver: Number(um.v || 1), reason: String((um.rejected && um.rejected.reason) || '已作废'), redo_kind: UI_KINDS.includes(um.rejected && um.rejected.redo_kind) ? um.rejected.redo_kind : '', at: Number((um.rejected && um.rejected.at) || 0) }))
    .sort((x, y) => y.at - x.at);
}

/**
 * 需要就合成并绑上，返回 { composed, asset, kind, text, reason }；已绑了对得上的母版返回 { composed:false, asset }。
 * 合成的母版状态是待审（status=review），出片前要审过。
 * 同字同版式的合成母版被退回过（出图工作台 reject）：不再合成，返回 { composed:false, blocked:true, reason }，本镜停在缺图。
 */
// 纯实物/动作描述误落进 ui_insert（如「金砖在掌心」「拿手机揣兜」「地上后槽牙」）：不是可读屏幕/纸面字，拒绝合成手机 UI 母版
const NON_UI_ACTION_RE = /(?:掌心|手掌|手里拿着|揣进兜|放进兜|掏出手机|拿起手机|后槽牙|血痰|指甲印|三副碗筷|举杯碰|眼神|表情|背影|脸颊|嘴角|衣领|瓷砖|小坑)/;
const HAS_READABLE_UI_TEXT_RE = /(?:\d|[¥￥$%]|【|】|「|」|来电|短信|转账|到账|付款|支付|余额|扣款|收款|已删除|交易|系统|冷却|调解|记录|通知|提醒|备忘|合同|价目|表头|分钟|小时|天后|次日)/;
export function isNonUiActionMust(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  return NON_UI_ACTION_RE.test(t) && !HAS_READABLE_UI_TEXT_RE.test(t);
}

export function ensureUiMaster(projectId, shot, { python = process.env.IC_RIG_PYTHON || 'python', script = path.join(ROOT, 'tools', 'ui_master', 'compose_ui.py'), run = execFileSync, register = registerForReview } = {}) {
  if (!isUiInsert(shot)) return { composed: false };
  const text = mustSeeTextOf(shot);
  if (!text) throw new Error('第' + shot.idx + '镜是屏幕插入镜，但画面里没有必见原文，合成不了 UI 母版');
  if (isNonUiActionMust(text)) throw new Error('第' + shot.idx + '镜必见「' + text.slice(0, 30) + '」是实物/动作描写而非屏幕或纸面可读字，拒绝误建手机 UI 母版');
  const ph = screenPlaceholderOf(text);
  if (ph) throw new Error('第' + shot.idx + '镜屏幕字里有占位写法「' + ph + '」，不合成 UI 母版：必见要写屏幕上最终显示的值（具体数字），口语换算不写进必见');
  const narr = mustSeeNarrationOf(text);
  if (narr) throw new Error('第' + shot.idx + '镜必见里混了叙述「' + narr.slice(0, 30) + '」，不合成 UI 母版：必见只写屏幕上逐字显示的字（每条一对「」），动作和说明写在画面里');
  const assets = Assets.list(projectId);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const bound = ['costume_ids', 'prop_ids', 'scene_ids'].flatMap((k) => arr(shot[k])).map((id) => byId.get(id)).filter((a) => isUiMasterAsset(a) && !isRejectedUiMaster(a));
  let cur = uiMasterOfShot(shot, assets, { mustText: text });
  // 还在待审的旧版合成母版（合成代码升级前画的，或按现行判法版式变了）：作废，按现行代码重合成。
  // 旧版没有折行记录、版式也是旧判法，自动审只会判不过、一直卡在待审（12-12 1-16、1-18、1-26、4-30）
  { const um = cur ? paramsOf(cur).ui_master : null;
    if (cur && um && um.auto && cur.status === UI_MASTER_REVIEW_STATUS) {
      const rj = rejectedFor(assets, text); const kNow = (rj[0] && rj[0].redo_kind) || kindOf(shot, assets, text);
      if (Number(um.v || 1) < COMPOSE_VER || (um.kind && um.kind !== kNow)) {
        withWriteContext('ui-master-compose', () => Assets.update(cur.id, { status: 'archived', params: { ...paramsOf(cur), ui_master: { ...um, superseded: { at: Date.now(), why: Number(um.v || 1) < COMPOSE_VER ? '旧版合成（v' + (um.v || 1) + '），按现行代码重合成' : '版式改判为 ' + kNow } } } }));
        assets.splice(assets.findIndex((a) => a.id === cur.id), 1, Assets.get(cur.id));
        cur = null;
      }
    } }
  if (cur && cur.image_path && bound.length === 1) return { composed: false, asset: cur };
  const reasons = bound.map((a) => { const why = uiMasterFit(shot, a, { mustText: text, insert: true }).why.join('；') || (a.image_path ? '' : '没有图'); return why ? '「' + a.name + '」' + why : ''; });
  // 出图工作台退回过同一段字的合成母版：退回时指定了新版式就按新版式合成；同字同版式退回过的不再自动合成（合出来还是同一张），停在缺图
  const rej = rejectedFor(assets, text);
  const kind = (rej[0] && rej[0].redo_kind) || kindOf(shot, assets, text);
  if (!(cur && cur.image_path)) {
    const same = rej.find((r) => r.kind === kind && r.ver >= COMPOSE_VER);   // 旧版合成代码画的退回了，新代码照同版式重画
    if (same) return { composed: false, blocked: true, asset: null, kind, text, rejected: same.asset, reason: '缺图：同字同版式（' + (UI_KIND_LABEL[kind] || kind) + '）的合成母版「' + same.asset.name + '」已退回（' + same.reason + '），不再自动合成；到出图工作台换版式重新合成，或上传母版绑上' };
  }
  // 同一段字、同一版式已经合成过的（别的镜合的）直接绑那张，不重画；退回作废的不用
  let asset = cur && cur.image_path ? cur : assets.find((a) => { const um = paramsOf(a).ui_master; return um && um.auto && um.kind === kind && um.text === text && a.image_path && !isRejectedUiMaster(a) && (a.status !== UI_MASTER_REVIEW_STATUS || Number(um.v || 1) >= COMPOSE_VER); });
  let composed = false;
  if (!asset) {
    const devProp = arr(shot.prop_ids).map((id) => byId.get(id)).find((a) => a && !isUiMasterAsset(a) && (kind === 'computer' ? /电脑|笔记本|显示器/ : /手机|平板/).test(a.name));
    const owner = devProp ? devProp.name.split('·')[0] : '';
    let name = autoMasterName({ kind, text, owner });
    if (assets.some((a) => a.name === name)) name = name.replace(/(·正视)?UI母版$/, '·' + crypto.createHash('sha1').update(text + kind).digest('hex').slice(0, 4) + '$&');
    const rel = 'assets/props/' + safe(name) + '_ui' + Date.now().toString(36) + '.png';
    const abs = path.join(projectDir(projectId), rel);
    run(python, ['-X', 'utf8', script, kind, abs, ...linesOf(text)], { stdio: 'ignore', timeout: 60000, windowsHide: true });
    if (!fs.existsSync(abs)) throw new Error('UI 母版合成失败：' + name);
    const tokens = numberTokensOf(text);
    const description = '屏幕字插入镜的 UI 母版（系统本机合成，' + (UI_KIND_LABEL[kind] || kind) + '版式，只画屏幕本体、背景透明，出片时垫本镜场景图）。\n屏幕字：' + linesOf(text).join(' / ') + (tokens.length ? '\n显示值：' + tokens.join('、') : '');
    withWriteContext('ui-master-compose', () => {
      const created = Assets.create(projectId, { category: 'prop', name, description });
      const params = { ui_master: { auto: true, v: COMPOSE_VER, kind, text, numbers: [...numbersOf(text)], composed_at: Date.now() } };
      asset = Assets.update(created.id, { image_path: rel, status: UI_MASTER_REVIEW_STATUS, source: 'composed', params });
    });
    register(projectId, asset, abs, { kind, text });
    composed = true;
  }
  // 换掉原来绑的 UI 母版（没图的、和本镜对不上的），只绑这一张
  if (!(bound.length === 1 && bound[0].id === asset.id)) {
    withWriteContext('ui-master-compose', () => {
      const drop = (ids) => arr(ids).filter((id) => !isUiMasterAsset(byId.get(id)));
      Shots.update(shot.id, { costume_ids: drop(shot.costume_ids), scene_ids: drop(shot.scene_ids), prop_ids: [...new Set([...drop(shot.prop_ids), asset.id])] });
    });
  }
  return { composed, asset: Assets.get(asset.id), kind, text, reason: reasons.filter(Boolean).join('；') };
}

// ---- 出图工作台：待审的合成母版（12-11）----
const BIND_KEYS = ['costume_ids', 'prop_ids', 'scene_ids', 'character_ids'];
/** 用到这张资产的镜（作废镜不算），按章、镜号排。 */
export function shotsUsing(projectId, aid, shots = Shots.list(projectId)) {
  const chNo = (t) => { const m = /第\s*(\d+)\s*章/.exec(String(t || '')); return m ? Number(m[1]) : 0; };
  return shots.filter((s) => BIND_KEYS.some((k) => arr(s[k]).includes(aid)))
    .sort((x, y) => chNo(x.chapter) - chNo(y.chapter) || (Number(x.idx) || 0) - (Number(y.idx) || 0));
}
/**
 * 出图工作台列的待审合成母版：系统合成（params.ui_master.auto）、有图、没审过（status≠done）、没退回 / 没归档的。
 * 返回 [{ asset_id, name, image_path, kind, kind_label, text, lines, numbers, composed_at, status, work_status, note, can_approve, shots:[{shot_id, chapter, idx, status}] }]，新合成的在前。
 */
export function pendingUiMasters(projectId) {
  const arch = archivedIdSet(projectId);
  const w = loadWork(projectId);
  const shots = Shots.list(projectId);
  return Assets.list(projectId)
    .filter((a) => { const um = paramsOf(a).ui_master; return um && um.auto && a.image_path && a.status !== 'done' && !isRejectedUiMaster(a) && !arch.has(a.id); })
    .map((a) => {
      const um = paramsOf(a).ui_master; const it = (w.items || {})[a.id];
      const text = String(um.text || '');
      return {
        asset_id: a.id, name: a.name, image_path: a.image_path, kind: um.kind || '', kind_label: UI_KIND_LABEL[um.kind] || um.kind || '',
        text, lines: linesOf(text), numbers: numberTokensOf(text), composed_at: Number(um.composed_at || 0), status: a.status || '',
        work_status: it ? it.status || '' : '', note: it ? it.note || '' : '', auto_review: um.auto_review ? { ok: !!um.auto_review.ok, problems: um.auto_review.problems || [], ocr: um.auto_review.ocr || [] } : null,
        can_approve: !!(it && it.file && fs.existsSync(it.file) && !['sent', 'reviewing', 'rejected'].includes(it.status)),
        shots: shotsUsing(projectId, a.id, shots).map((s) => ({ shot_id: s.id, chapter: s.chapter || '', idx: s.idx, status: s.status || '' })),
      };
    })
    .sort((x, y) => y.composed_at - x.composed_at);
}
