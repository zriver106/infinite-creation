// 带人场景图里的路人会被模型照抄（总导 12-12 第6章镜22：「江澈公司办公室·上班满员」里 3 个群演穿浅蓝衬衫，
// 提示词写了群演暖土色、只有韩志成穿浅蓝，三轮还是撞衫；12-34 收银区「傍晚营业」收银员和程晓棠同款工装）。
// 同行做法：参考图只给需要的部分，背景用空场底图，群演只靠文字写。
// 本镜有名人物、绑的场景图是带人的变体（满员、营业这类）时，背景改送它的空场底图：
//   ① 出图要求「以「X」为底」/ 缺图单登记的底图（_MV 取 A 格）；② 同地点名字带「空场」的定稿图。都没有就照旧送原图。
import fs from 'node:fs';
import path from 'node:path';
import { Assets } from './db.js';
import { projectDir } from './config.js';
import { getGapList } from './asset-gaps.js';
import { resolveBaseRef, baseRefAbs, loadWork } from './asset-image-work.js';

// 人数 3 起才算人群（「两位」「一位」是两三个人的对话，不是群戏：12-12 23-2 误报）
const CROWD_RE = /人群|围观|食客|乘客|路人|同事|顾客|客人|满员|满客|营业|上班|(?<![0-9０-９一二三四五六七八九十两几])(?:[0-9０-９]{2,}|[3-9３-９]|[三四五六七八九十][0-9０-９一二三四五六七八九十几]*|[一二两][–\-~～到至]?[三四五六七八九十3-9３-９][0-9０-９一二三四五六七八九十几]*)\s*[名人位]/;
const EMPTY_RE = /空场|不带人|无人/;

/** 这张场景图里画了人（带人的阶段变体）。_MV、空场的不算。 */
export function isCrowdScene(a) {
  if (!a || a.category !== 'scene') return false;
  const name = String(a.name || '');
  if (/_MV|多视角/.test(name) || EMPTY_RE.test(name)) return false;
  return CROWD_RE.test(name + ' ' + String(a.description || '').slice(0, 300));
}

/** 带人场景图的空场底图：{ abs, name } 或 null。deps 可注入（测试）。 */
export function emptyPlateFor(projectId, a, deps = {}) {
  if (!isCrowdScene(a)) return null;
  const items = (deps.items || (() => getGapList(projectId).items || []))();
  const row = items.find((x) => x && x.asset_id === a.id && x.status !== 'void') || { asset_id: a.id, name: a.name, kind: 'scene', requirement: String(a.description || '') };
  try {
    const base = (deps.resolveBaseRef || resolveBaseRef)(projectId, { ...row, requirement: row.requirement || String(a.description || '') });
    // _MV 只有走过 A/B/C/D 四格出图的才是 2×2 拼图，取 A 格；V3 导入的定稿 _MV 是单张主视角，整张就是空场（12-12 L01 裁出来只剩天花板）
    const baseAsset = base ? ((deps.assets || (() => Assets.list(projectId)))().find((x) => x && x.id === base.asset_id) || null) : null;
    // 底图自己也带人：不当空场，往下找同地点空场图
    let b0 = baseAsset && isCrowdScene(baseAsset) ? null : base;
    if (b0 && b0.cell) {
      const w = (deps.work || (() => loadWork(projectId)))();
      const it = (w.items || {})[b0.asset_id];
      const grid = !!(it && Array.isArray(it.steps) && it.steps.includes('D'));
      if (!grid) b0 = { ...b0, cell: '' };
    }
    const abs = b0 ? (deps.baseRefAbs || baseRefAbs)(projectId, b0) : '';
    if (abs && fs.existsSync(abs)) return { abs, name: (b0.name || '') + (b0.cell ? ' ' + b0.cell + ' 格' : '') };
  } catch { /* 底图解析不了就看同地点空场图 */ }
  const prefix = String(a.name || '').split('·').slice(0, -1).join('·');
  if (!prefix) return null;
  const all = (deps.assets || (() => Assets.list(projectId)))();
  const sib = all.find((x) => x && x.id !== a.id && x.category === 'scene' && x.status === 'done' && x.image_path && String(x.name).startsWith(prefix + '·') && EMPTY_RE.test(String(x.name)));
  if (!sib) return null;
  const abs = path.join(projectDir(projectId), sib.image_path);
  return fs.existsSync(abs) ? { abs, name: sib.name } : null;
}
