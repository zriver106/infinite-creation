// 全局资产表 一期（总导 12-05，Andy：「哪个资产对应第几集，什么状态，详情信息」「要有资产管理页面」）。
// 规格 docs/资产管理规范.md：总表一行一个资产；出场章节、状态、版本、被引用清单、待更新、描述和图不一致。
// 一期「按集」由分镜绑定（被引用清单）推出；三期再并入原著全文检索（规范 2.8a）。只读汇总，不改数据。
import crypto from 'node:crypto';
import { getDb, Assets, Shots, Projects } from './db.js';
import { archivedIdSet, isArchivedAsset } from './asset-archive.js';
import { lastWriteOf } from './shot-provenance.js';

const BIND = ['character_ids', 'costume_ids', 'scene_ids', 'prop_ids', 'age_ids', 'audio_ids'];
export const ASSET_STATES = ['定稿', '待审', '待出图', '缺图', '作废'];
const chNum = (t) => { const m = /第\s*(\d+)\s*章/.exec(String(t || '')); return m ? Number(m[1]) : null; };
export const descHash = (a) => crypto.createHash('sha1').update(String((a && a.description) || '')).digest('hex').slice(0, 12);

/** 资产状态（规范 §2.3 cert/review/miss 对应）：作废 / 定稿 / 待审 / 缺图（有镜用到却没图）/ 待出图。 */
export function assetState(a, { archived, used }) {
  if (archived) return '作废';
  const img = String(a.image_path || a.audio_path || '').trim();
  if (img && a.status === 'done') return '定稿';
  if (img) return '待审';
  return used ? '缺图' : '待出图';
}

/**
 * @returns {{ project_id, chapters:number[], rows:[{ id, name, category, parent_id, parent_name, image_path, description, state, status,
 *   chapters:number[], shots:[{shot_id, chapter, ch, idx, status, stale}], version:{ changes, last_at }, stale:number,
 *   desc_check, issues:string[] }] }}
 */
export function buildAssetTable(projectId, { logsOf = null } = {}) {
  const project = Projects.get(projectId);
  const arch = archivedIdSet(projectId, project);
  const assets = Assets.list(projectId);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const shots = Shots.list(projectId).filter((s) => s.status !== 'obsolete');
  // 修改记录整项目一次查完、按资产/镜分组（逐条查要 30 秒）
  let logs = logsOf;
  if (!logs) {
    const g = new Map();
    for (const r of getDb().prepare("SELECT ts, source, action, before, after, meta, entity, entity_id FROM change_logs WHERE project_id = ? AND entity IN ('asset','shot') ORDER BY ts ASC").all(projectId)) {
      const k = r.entity + '|' + r.entity_id; if (!g.has(k)) g.set(k, []); g.get(k).push(r);
    }
    logs = (entity, id) => g.get(entity + '|' + id) || [];
  }
  // 被引用清单：资产 → 镜
  const uses = new Map();
  for (const s of shots) for (const k of BIND) for (const id of (s[k] || [])) { if (!uses.has(id)) uses.set(id, []); uses.get(id).push(s); }
  // 提示词最后写入时间（每镜只查一次）
  const promptAt = new Map();
  const promptTs = (s) => { if (!promptAt.has(s.id)) { const w = String(s.video_prompt || '').trim() ? lastWriteOf(logs('shot', s.id), 'video_prompt', String(s.video_prompt || '')) : null; promptAt.set(s.id, w ? w.ts : 0); } return promptAt.get(s.id); };
  const chSet = new Set();
  const rows = assets.map((a) => {
    const used = (uses.get(a.id) || []).slice().sort((x, y) => (chNum(x.chapter) || 0) - (chNum(y.chapter) || 0) || (Number(x.idx) || 0) - (Number(y.idx) || 0));
    const al = logs('asset', a.id);
    const dw = lastWriteOf(al, 'description', String(a.description || ''));
    const iw = lastWriteOf(al, 'image_path', String(a.image_path || ''));
    const changedAt = Math.max(dw ? dw.ts : 0, iw ? iw.ts : 0);
    const shotRows = used.map((s) => { const pt = promptTs(s); return { shot_id: s.id, chapter: s.chapter || '', ch: chNum(s.chapter), idx: s.idx, status: s.status || '', stale: !!(pt && changedAt && changedAt > pt) }; });
    const chs = [...new Set(shotRows.map((r) => r.ch).filter((x) => x != null))].sort((x, y) => x - y);
    chs.forEach((c) => chSet.add(c));
    const archived = isArchivedAsset(a, arch);
    const state = assetState(a, { archived, used: used.length > 0 });
    const parent = a.parent_id ? byId.get(a.parent_id) : null;
    const dc = (a.params && a.params.desc_check) || null;
    const issues = [];
    const stale = shotRows.filter((r) => r.stale).length;
    if (stale) issues.push('待更新：' + stale + ' 镜的提示词写在资产描述或主图改动之前');
    if (dc && dc.ok === false && dc.image === a.image_path && dc.desc_hash === descHash(a)) issues.push('描述和图不一致：' + (dc.diffs || []).map((d) => d.key + '（描述「' + d.desc + '」，图「' + d.image + '」）').join('；'));
    if (dc && (dc.image !== a.image_path || dc.desc_hash !== descHash(a)) && !archived) issues.push('描述或主图改过，一致性待复核');
    if (state === '缺图') issues.push('缺图：有 ' + used.length + ' 镜用到，还没有图');
    if (parent && isArchivedAsset(parent, arch) && !archived) issues.push('挂在作废的「' + parent.name + '」下');
    if (archived && used.length) issues.push('已作废，仍有 ' + used.length + ' 镜绑着');
    return { id: a.id, name: a.name, aliases: ((a.params && a.params.aliases) || []).filter(Boolean), category: a.category, parent_id: a.parent_id || '', parent_name: parent ? parent.name : '', image_path: a.image_path || '', description: a.description || '',
      state, status: a.status || '', chapters: chs, shots: shotRows, version: { changes: al.length, last_at: al.length ? Number(al[al.length - 1].ts) : 0, desc_at: dw ? dw.ts : 0, image_at: iw ? iw.ts : 0 },
      stale, desc_check: dc, issues };
  });
  return { project_id: projectId, chapters: [...chSet].sort((x, y) => x - y), rows };
}

const CHECK_KEYS = ['发型发色', '眼镜', '体型', '服装', '年龄感'];
/**
 * 描述和主图一致性（规范 2.3c；支架青年：描述写中分短发、主图是卷发眼镜）：视觉模型按发型、眼镜、体型、服装、年龄感逐项比。
 * 只对人物、服装、年龄变体做。返回 { ok, diffs:[{key, desc, image}], at, image, desc_hash }，调用方存进 params.desc_check。
 */
export const SCENE_CHECK_KEYS = ['门窗位置', '主要陈设', '材质颜色', '光线时段'];
/** UI 母版里有实景的（手机握在手里、放在桌上，画面里有环境）按场景结构核；纯屏幕截图不核 */
export const isRealUi = (a) => !!a && a.category === 'prop' && /UI ?母版/.test(String(a.name || '') + String(a.description || '')) && /手握|握在|放在桌|桌面|环境|实景/.test(String(a.description || ''));

export async function checkDescImage(cfg, a, { chat, imageDataUrl, buildVisionUserMessage, extractJson }) {
  const img = imageDataUrl(a.image_path);
  if (!img) return null;
  // 场景和有实景的 UI 母版（总导 12-05）：核结构要素，不核人物外貌
  const isScene = a.category === 'scene' || isRealUi(a);
  const keys = isScene ? SCENE_CHECK_KEYS : CHECK_KEYS;
  const ask = (isScene
    ? '下面是一张场景资产主图和它的文字描述。逐项比对描述和图是否一致：' + keys.join('、') + '。描述没提到的项算一致；只报明显矛盾（例如描述写门在南墙、图里门的位置对不上；描述写白天、图是夜景；描述写木纹地板、图是瓷砖）。图里的人不用核。'
    : '下面是一张人物资产主图和它的文字描述。逐项比对描述和图是否一致：' + keys.join('、') + '。描述没提到的项算一致；只报明显矛盾（例如描述写中分黑短发、图是棕色卷发；描述没写眼镜、图戴眼镜也算矛盾）。')
    + '只输出 JSON：{"items":[{"key":"' + keys[0] + '","ok":true,"desc":"描述里怎么写","image":"图里是什么"}]}\n描述：' + String(a.description || '').slice(0, 1500);
  const r = await chat(cfg, [buildVisionUserMessage(ask, [img])], { temperature: 0.1, maxTokens: 800, json: true });
  let j = null; try { j = extractJson(r.content || ''); } catch { j = null; }
  const items = (j && Array.isArray(j.items) ? j.items : []).filter((x) => x && x.key);
  const diffs = items.filter((x) => x.ok === false).map((x) => ({ key: String(x.key), desc: String(x.desc || '').slice(0, 80), image: String(x.image || '').slice(0, 80) }));
  return { ok: !diffs.length, diffs, at: Date.now(), image: a.image_path, desc_hash: descHash(a) };
}

/**
 * 影响报告（需求环节 8；改描述、换主图之前先看）：这个资产被哪些集哪些镜用到，其中已写提示词、已出片（有选用片）、已交付的各是哪些。
 * 已交付＝交付日志里这一集有成功交付记录。返回 { asset_id, name, chapters:[{ch, chapter, shots:[{idx, shot_id, prompt, video, selected}], delivered}], totals }。
 */
export function impactReport(projectId, assetId, { deliveredEps = null, listVideos = null } = {}) {
  const a = Assets.get(assetId);
  if (!a || a.project_id !== projectId) return null;
  const shots = Shots.list(projectId).filter((s) => s.status !== 'obsolete' && BIND.some((k) => (s[k] || []).includes(assetId)));
  const eps = deliveredEps || new Set();
  const byCh = new Map();
  for (const s of shots) {
    const ch = chNum(s.chapter);
    if (!byCh.has(s.chapter)) byCh.set(s.chapter, { ch, chapter: s.chapter, shots: [], delivered: ch != null && eps.has(ch) });
    const vids = listVideos ? listVideos(s.id) : [];
    byCh.get(s.chapter).shots.push({ idx: s.idx, shot_id: s.id, prompt: !!String(s.video_prompt || '').trim(), video: s.status === 'done' && !!String(s.video_path || '').trim(), selected: vids.some((v) => v.selected) });
  }
  const chapters = [...byCh.values()].sort((x, y) => (x.ch || 0) - (y.ch || 0));
  for (const c of chapters) c.shots.sort((x, y) => (Number(x.idx) || 0) - (Number(y.idx) || 0));
  const all = chapters.flatMap((c) => c.shots);
  return { asset_id: assetId, name: a.name, chapters,
    totals: { chapters: chapters.length, shots: all.length, with_prompt: all.filter((x) => x.prompt).length, with_video: all.filter((x) => x.video).length, delivered_eps: chapters.filter((c) => c.delivered).map((c) => c.ch) } };
}
