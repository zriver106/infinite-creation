// _MV 每一格的「本格可见清单」（总导 11-26，站位出图失败归类第 1、2 类：纵深排数画多、朝向画反）。
// 派单前，从这一行的戏份说明（布局表、D 格机位）和站位表推算：这一格画面里从近到远应数出几排、每排几张，人坐哪侧、面朝哪，
// 看到屏幕正面还是背面、椅背还是椅面，左手 / 右手 / 远端是什么结构件。写进派单，审图照它逐排数。
// 纯文本推算（走 brainChat，不占 GPU）；按「戏份说明 + 出图要求 + 格」做缓存键，说明没改就不重算。算不出来不挡派单，派单里写明没算出。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getSceneNote, listSceneNotes } from '../core/scene-notes.js';
import { noteKeyOf } from '../core/mv-note.js';
import { getGapList } from '../core/asset-gaps.js';
import { getLocations } from '../core/locations.js';
import { roundsDir } from '../core/asset-image-work.js';
import { loadConfig } from '../core/config.js';
import { extractJson } from '../core/llm.js';
import { brainChat } from './brain.js';
import { Assets } from '../core/index.js';

const STEP_VIEW = { A: 'A 格（主视角）', B: 'B 格（反打）', C: 'C 格（侧面）', D: 'D 格（俯视平面图）' };

/** _MV 行名去掉 _MV 和地点前缀后的「这一处」：「龙津小区1301号别墅·一楼厨房餐厅·上午_MV」→「一楼厨房餐厅·上午」 */
export function mvPlaceOf(row) {
  const parts = String((row && row.name) || '').replace(/_MV$/, '').split('·');
  return parts.length > 1 ? parts.slice(1).join('·') : parts[0];
}
/** 地点总说明（L18）下有分区说明（L18·一楼客厅）且行名写的就是这一区：用分区说明 */
export function areaNoteKey(keys, nk, row) {
  if (!nk) return nk;
  const name = String((row && row.name) || '');
  const sub = (keys || []).filter((k) => k.startsWith(nk + '·') && name.includes(k.slice(nk.length + 1))).sort((a, b) => b.length - a.length)[0];
  return sub || nk;
}

/** 空场 _MV（J-009 第 6 条）：描述写了「空场」，行名（去掉第一段地点名）里没有人群阶段字样。带人阶段如「围观更多_MV」「零星路人_MV」不算。 */
const CROWD_STAGE_RE = /(人群|围观|行人|路人|满员|满座|营业|顾客|上班|带人|学生|乘客|宾客|客人|员工|群演)/;
export function mvEmptySet(name = '', desc = '') {
  const n = String(name || '');
  if (!/_MV/.test(n) || !/空场/.test(String(desc || ''))) return false;
  return !CROWD_STAGE_RE.test(n.split('·').slice(1).join('·'));
}

export function cellSpecPrompt(row, step, noteText, loc, desc = '') {
  return [
    '你是短剧场景资产的空间推算员。下面是一个地点的戏份说明（含布局表、D 格机位、站位表）和这一张多视角定义图（_MV）的出图要求。',
    '请推算 ' + (STEP_VIEW[step] || step) + ' 这一格画面里应该看到什么，只依据说明里写明的布局和机位，不自己加东西。',
    step === 'D'
      ? '这一格是俯视平面图：给出全部排数、每排左右各几张、总数，门窗和主要家具的方位，A/B/C 三个机位点和朝向。'
      : '先写清这一格的机位（站在哪、朝哪看），再从近到远逐排写：这一排是布局表的第几排、画面左边几张、右边几张、共几张、是否被画面边缘裁掉；最后给可见总数。',
    '再写：人坐在桌子哪一侧、面朝哪边；从这个机位看到的是屏幕正面还是背面、椅背还是椅面；画面左手、右手、远端分别是什么墙 / 窗 / 门 / 幕墙 / 家具。',
    '本张是「' + mvPlaceOf(row) + '」。说明里写了好几处地点或空场时，只用写这一处的那一段（机位、布局、门窗）；说明里没有这一处的机位，camera 写 unknown，不要借别的空场、别的房间或外观的机位（12-13：厨房餐厅借了外观的机位、楼道门口借了小屋的、大门门岗借了物业大厅的）。',
    step === 'B' ? 'B 格是 A 格的反打：说明里没写 B 格机位时，不写 unknown，默认站在 A 画面远处的主体前（大门、正立面、台阶、柜台那一侧），朝 A 的机位方向看。按布局把 A 机位身后实际看得到的东西写实（街、马路、对面的店、行道树、窗、门、墙上的东西，写清在画面左手 / 右手 / 远端），填进 left_side / right_side / far_end；A 画面里的主体（大楼正立面、大门、台阶、柜台正面等）在 B 的镜头身后、画面外，逐样写进 not_in_frame（12-15 门前广场 B 格连续 3 轮画成朝北：派单里只有「反打、朝南」这类方向词，模型照 A 格去画）。' : '',
    step === 'C' ? 'C 格是侧面：说明里没写 C 格机位时，默认站在 A 机位和主体连线的一侧、朝另一侧看，写清画面左手、右手各是 A 画面里的哪一端；A 画面正对的那面主体在 C 里是侧面。' : '',
    mvEmptySet(row && row.name, desc) ? '这一张是空场（J-009 第 6 条）：站位表、人物表里的人（司机、店员、江澈等）在这一格一律不画；seating 只写空座、空位的位置和朝向，不写「某人坐在哪」。' : '',
    '说明里没写清、推不出来的，写进 unknown，不要猜。',
    '只输出 JSON：{"camera":"…","rows":[{"order":"从近到远第1排","layout_row":"布局表第4排","left":2,"right":2,"total":4,"cut":"下沿裁掉半排或空"}],"total_visible":0,"seating":"…","screens":"正面|背面|侧面|看不到","chairs":"椅背|椅面|侧面|看不到","left_side":"…","right_side":"…","not_in_frame":"本格画面里不能出现的东西（在镜头身后）","far_end":"…","unknown":"…"}',
    '【出图要求】' + String(row.requirement || ''),
    desc ? '【资产描述（含各格机位，和戏份说明冲突时以这里为准）】' + String(desc).slice(0, 4000) : '',
    loc ? '【地点表】' + JSON.stringify(loc).slice(0, 1500) : '',
    '【戏份说明】\n' + String(noteText || '').slice(0, 14000),
  ].filter(Boolean).join('\n');
}

/** 结构化结果 → 派单 / 审图里的一段话。 */
export function renderCellSpec(step, d) {
  if (!d) return '';
  const rows = (Array.isArray(d.rows) ? d.rows : []).map((r) => '  - ' + (r.order || '') + (r.layout_row ? '（' + r.layout_row + '）' : '') + '：左 ' + (r.left ?? '?') + '、右 ' + (r.right ?? '?') + '，共 ' + (r.total ?? '?') + ' 张' + (r.cut ? '；' + r.cut : ''));
  return [
    '【本格可见清单（' + step + ' 格，IC 从布局表和站位表推算；画面里照这个数，审图逐排数）】',
    d.camera ? '机位：' + d.camera : '',
    rows.length ? '从近到远：\n' + rows.join('\n') : '',
    d.total_visible != null ? '可见总数：' + d.total_visible + ' 张（多一排、少一排都退）' : '',
    d.seating ? '人坐哪侧、面朝哪：' + d.seating : '',
    d.screens ? '屏幕：看到' + d.screens : '',
    d.chairs ? '椅子：看到' + d.chairs : '',
    d.left_side ? '画面左手：' + d.left_side : '',
    d.right_side ? '画面右手：' + d.right_side : '',
    d.far_end ? '远端：' + d.far_end : '',
    d.not_in_frame && !/^unknown$/i.test(String(d.not_in_frame)) ? '画面里不出现（在镜头身后、画外）：' + d.not_in_frame : '',
    d.unknown ? '说明里没写清的（按说明原文，不自己加）：' + d.unknown : '',
  ].filter(Boolean).join('\n');
}

const keyOf = (...parts) => crypto.createHash('sha1').update(parts.join('\u0001')).digest('hex').slice(0, 16);

/** 推算某一格的可见清单（有缓存）。返回 { text, data, cached } 或 { text: '', error }。只对 _MV 行。 */
export async function cellSpec(projectId, row, step, { chat = null } = {}) {
  if (!row || !/_MV/.test(String(row.name || '')) || !['A', 'B', 'C', 'D'].includes(step)) return { text: '' };
  const nk = areaNoteKey(listSceneNotes(projectId).map((n) => n.key), noteKeyOf(row, getGapList(projectId).items || []), row);
  const noteText = nk ? (getSceneNote(projectId, nk) || {}).text || '' : '';
  let desc = ''; try { const a = Assets.get(String(row.asset_id || '').split('#')[0]); desc = (a && a.description) || ''; } catch { desc = ''; }
  const loc = row.location_id ? (getLocations(projectId).rows || []).find((r) => r.id === row.location_id) || null : null;
  if (!noteText && !String(row.requirement || '').trim()) return { text: '', error: '没有戏份说明和出图要求，推不出来' };
  const key = keyOf(noteText, String(row.requirement || ''), JSON.stringify(loc || {}), step, desc, 'v3');
  const f = path.join(roundsDir(projectId, row.asset_id), 'cellspec_' + step + '.json');
  try { const c = JSON.parse(fs.readFileSync(f, 'utf8')); if (c.key === key && c.data) return { text: renderCellSpec(step, c.data), data: c.data, cached: true }; } catch { /* 没缓存 */ }
  const ask = chat || ((messages, opts) => brainChat(loadConfig(), messages, opts));
  try {
    const r = await ask([{ role: 'user', content: cellSpecPrompt(row, step, noteText, loc, desc) }], { json: true, temperature: 0.2, maxTokens: 2000, timeoutMs: 120000 });
    const data = extractJson(String((r && r.content) || ''));
    if (!data || typeof data !== 'object') return { text: '', error: '推算结果不是 JSON' };
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ key, step, at: Date.now(), data }, null, 2));
    return { text: renderCellSpec(step, data), data, cached: false };
  } catch (e) { return { text: '', error: String((e && e.message) || e).slice(0, 200) }; }
}
