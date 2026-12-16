// 手持道具没绑资产（12-12 审片类 7：第22章 15、17 画面写许曼宁摸出手机、拇指停在暗屏上，只绑了小包，
// 模型只认有参考图的小包，手机一次没画出来）。
// 画面行里有人「拿／握／摸出／递…」一件常见手持物，绑的道具（UI 母版不算）名字里却没有这件东西：
//   预检只报；写提示词前，本章剧本里写到了这件东西就进缺图单建道具槽并绑上，资产线出图、审图（不手工出图）。
import { Assets, Shots, Chapters, ShotVideos } from './db.js';
import { archivedIdSet, isArchivedAsset } from './asset-archive.js';
import { mergeGapList, createAssetSlots, getGapList } from './asset-gaps.js';
import { withWriteContext, changesOfEntityBySource } from './changelog.js';
import { CAR_RE, CAR_ACT, INTERIOR } from './prop-autobind.js';

const arr = (v) => (Array.isArray(v) ? v : (() => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } })());
const norm = (s) => String(s || '').replace(/[\s·・\-—_（）()【】\[\]]/g, '');

export const HELD_NOUNS = ['车钥匙', '钥匙', '手机', '文件夹', '合同', '银行卡', '钱包', '平板', '信封', '酒杯', '打火机', '房卡', '遥控器', '名片', '支票'];
const VERB = '(?:拿着|拿出|拿起|握着|握住|攥着|攥紧|捏着|举着|举起|掏出|摸出|递过|递给|接过|翻开|划开|按亮|攥|握|拿|捏|举|递)';
const isUi = (a) => /UI母版|UI 母版/.test(String((a && a.name) || ''));

const LOOK_WORD = '(?:[黑白灰金银红橙黄绿青蓝紫粉棕褐]色|彩色|旧|新款|新买的|破|裂了?|碎屏|磨花|老式|老人机|按键|折叠屏?|大屏|小巧|厚|薄|苹果|华为|小米|OPPO|vivo|三星|真皮|帆布|镀金|[^，。、；：！？\\s]{1,4}壳|[^，。、；：！？\\s]{1,4}套)';
/**
 * 原著、剧本里写这件东西外观的句子（12-12 跟进2：自动建的手机槽描述全是模板句，审图要原著依据的款式颜色，唐知夏的手机判了需人工）：
 * 同一分句里外观词紧挨着这件东西（「粉色壳的旧手机」「手机壳是蓝色的」），且有物主（或「他的 / 她的」）。清单行（道具：、在场：）不算。最多 3 句。
 */
export function propBasis(noun, owner, texts = []) {
  const near = new RegExp(LOOK_WORD + '[^，。、；：！？\\s]{0,4}' + noun + '|' + noun + '[^，。、；：！？]{0,3}(?:是|为)?' + LOOK_WORD);
  const out = [];
  for (const t of texts) {
    for (const sent of String(t || '').split(/[。！？\n]/)) {
      const x = sent.trim().replace(/^\[?画面[:：]/, '');
      if (!x || /^(?:道具|在场|服装|场景)[:：]/.test(x) || !x.includes(noun)) continue;
      if (!x.split(/[，、；：]/).some((c) => c.includes(noun) && near.test(c))) continue;
      if (owner && !x.includes(owner) && !/[他她]的/.test(x)) continue;
      if (!out.includes(x)) out.push(x.slice(0, 80));
      if (out.length >= 3) return out;
    }
  }
  return out;
}
// 原著没写外观时的默认款（总导 12-12：描述不能留模板句，要写实际的款式、颜色、尺寸，缺依据就按身份写默认值并注明）
export const PROP_DEFAULTS = {
  手机: '黑色直板智能手机，约 6.5 英寸、手掌大小，普通透明软壳，背面无品牌标志',
  车钥匙: '黑色塑料遥控车钥匙，带金属钥匙环，约拇指长',
  钥匙: '两三把银色金属钥匙串在一个圆钥匙圈上',
  文件夹: '蓝色半透明塑料文件夹，A4 大小，里面夹着几页白纸',
  合同: '一叠白色 A4 打印纸，左上角订书钉装订，几页厚',
  银行卡: '蓝色卡面的普通银行卡，标准卡片大小，卡面不写字',
  钱包: '黑色皮质对折短款钱包，手掌大小',
  平板: '深灰色平板电脑，约 11 英寸，黑色边框',
  信封: '牛皮纸色信封，普通信封大小，封口折好',
  酒杯: '透明玻璃高脚红酒杯',
  打火机: '银色金属翻盖打火机，手指长',
  房卡: '白色塑料酒店房卡，标准卡片大小，卡面不写字',
  遥控器: '黑色塑料电视遥控器，约 20 厘米长',
  名片: '白色卡纸名片，标准名片大小，字看不清',
  支票: '浅蓝底纹长条支票纸，约 18 厘米长',
};
const ID_RE = /\d+\s*岁|[二三四五六七]十多?岁|学生|大学生|上班族|白领|职员|老板|老总|总裁|经理|专员|销售|司机|服务员|保安|医生|护士|老师|主播|富二代|退休|老人|中年|青年|少女/;
/** 物主身份特征：人物定稿描述里写年龄、职业的那一小句（没有就空）。 */
export function ownerIdentity(owner, assets = []) {
  const ch = (assets || []).find((a) => a && a.category === 'character' && a.status !== 'archived' && a.name === owner);
  if (!ch) return '';
  const hit = String(ch.description || '').split(/[。；;\n，,]/).map((x) => x.trim()).find((x) => x && ID_RE.test(x) && x.length <= 30);
  return hit || '';
}
/** 模板句描述（自动建槽留下的，没有实际外观）。 */
export const isTemplateReq = (t) => /按剧本和原著写外观|都没写它的外观：按/.test(String(t || ''));
/**
 * 自动建道具槽的描述：外观写实际的款式、颜色、尺寸、物主特征。原著 / 剧本写了照抄；没写就用默认款并注明「原著没写，按身份默认」。
 */
export function propRequirement(r, basis = [], identity = '') {
  const def = PROP_DEFAULTS[r.noun] || '普通常见款，颜色、大小写清楚';
  const who = r.owner + (identity ? '（' + identity + '）' : '');
  const look = basis.length
    ? '外观照原著 / 剧本：' + basis.map((x) => '「' + x + '」').join('') + '；没写到的照默认：' + def + '。'
    : '外观（原著和剧本没写，按' + who + '的身份默认）：' + def + '。';
  // 只有带屏幕的东西才写「屏幕内容另有 UI 母版」：合同、名片、酒杯没有屏幕（12-13）
  const screen = /手机|平板|电脑|手表|屏幕|显示器|iPad|pad/i.test(String(r.name || '') + String(r.noun || ''));
  return '道具「' + r.name + '」：' + look + '物主' + who + '，手里拿着时用；定稿后全剧沿用这一款' + (screen ? '；屏幕内容另有 UI 母版，不画在这张里。' : '。');
}
/**
 * 补齐模板句描述（总导 12-12 第3条）：缺图单里道具行的描述还是模板句、资产还没定稿图的，用同一个生成功能重写描述（缺图单行和资产描述一起）。
 * 已有定稿图的不动（描述要对上图，别让默认款和已审过的图打架）。返回补了的名字。
 */
export function fillPropTemplates(projectId, { jobId = 'prop-fill' } = {}) {
  const assets = Assets.list(projectId);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const rows = (getGapList(projectId).items || []).filter((x) => x.status !== 'void' && x.kind === 'prop' && isTemplateReq(x.requirement) && x.asset_id);
  const todo = rows.filter((x) => { const a = byId.get(x.asset_id); return a && !(a.image_path && (!a.status || a.status === 'done')); });
  if (!todo.length) return [];
  const texts = Chapters.list(projectId).flatMap((c) => [c.novel, c.script]);
  const items = todo.map((x) => {
    const noun = HELD_NOUNS.find((n) => x.name.endsWith(n)) || HELD_NOUNS.find((n) => x.name.includes(n)) || '';
    const owner = noun ? x.name.slice(0, x.name.lastIndexOf(noun)).replace(/的$/, '') : x.name;
    return { ...x, requirement: propRequirement({ name: x.name, owner, noun }, propBasis(noun, owner, texts), ownerIdentity(owner, assets)) };
  });
  withWriteContext('job:' + jobId, () => {
    mergeGapList(projectId, { items }, { job_id: jobId });
    for (const x of items) { const a = byId.get(x.asset_id); if (a && (!a.description || isTemplateReq(a.description))) Assets.update(a.id, { description: x.requirement }); }
  });
  return items.map((x) => x.name);
}

/** 画面里有人拿着的常见手持物：[{ owner, noun, name }]；owner 取同一句里离动作最近的、本镜在画人物的名字。 */
export function heldPropsOf(visual, names = []) {
  const out = new Map();
  const nouns = HELD_NOUNS.join('|');
  for (const sent of String(visual || '').split(/[。！？\n]/)) {
    const re = new RegExp(VERB + '[^。，；！？]{0,10}?(' + nouns + ')', 'g');
    let m;
    while ((m = re.exec(sent))) {
      const noun = m[1];
      const before = sent.slice(0, m.index);
      let owner = names.find((n) => sent.includes(n + '的' + noun)) || '';
      if (!owner) { let best = -1; for (const n of names) { const i = before.lastIndexOf(n); if (i > best) { best = i; owner = n; } } }
      if (!owner) continue;
      out.set(owner + '的' + noun, { owner, noun, name: owner + '的' + noun });
    }
  }
  return [...out.values()];
}

/** 本镜手持道具缺口：画面点名、绑的道具里没有这件（UI 母版不算）。 */
export function heldPropGaps(shot, byId) {
  if (!shot || shot.mode === 'ui_insert') return [];
  const names = arr(shot.character_ids).map((id) => byId.get(id)).filter(Boolean).map((a) => String(a.name).split('·')[0]);
  const props = arr(shot.prop_ids).map((id) => byId.get(id)).filter((a) => a && !isUi(a)).map((a) => norm(a.name));
  return heldPropsOf(shot.visual, names).filter((h) => !props.some((n) => n.includes(norm(h.noun))));
}

// ── 有名字的车辆（总导 12-12 第22章：韩子骁的白色奥迪A4 在 18、23 镜出现，没有车辆资产，自动补槽只管手持物）。
// 「有名字」= 剧本或绑定的场景名里写成「<人物>的<颜色><品牌><型号>」的车；本章两镜以上写到它（型号或全名）就立道具槽。
// 绑到哪些镜和已有车辆资产的自动补绑（prop-autobind ②）同一套判断：车内场景的镜不绑外观；本镜已绑了车的不再加。
const CAR_MOVE = /开进|开来|开过来|停在|停到|驶出|驶入|驶进|开出|拐出|倒车/;
const CAR_NAME_RE = /([一-龥]{2,4})的((?:白色|黑色|银色|灰色|红色|蓝色|香槟色)?(?:奥迪|宝马|奔驰|大众|丰田|本田|特斯拉|比亚迪|保时捷)?\s*([A-Z]\d{1,2}L?|宝马|奔驰|大众|丰田|本田|特斯拉|比亚迪|保时捷))/g;

/** 本章有名字的车：[{ owner, car, model, name }]，owner 必须是本项目的人物资产。 */
export function namedVehiclesOf(texts, people) {
  const out = new Map();
  for (const t of texts) for (const m of String(t || '').matchAll(CAR_NAME_RE)) {
    const owner = people.find((p) => m[1].endsWith(p));
    if (!owner) continue;
    const car = m[2].replace(/\s+/g, '');
    const prev = [...out.values()].find((v) => v.owner === owner && v.model === m[3]);
    if (prev) { if (car.length > prev.car.length) { out.delete(prev.name); } else continue; }   // 同一辆取写得最全的（白色奥迪A4 > A4）
    out.set(owner + '的' + car, { owner, car, model: m[3], name: owner + '的' + car });
  }
  return [...out.values()];
}

/** 本章有名字的车辆缺口：[{ owner, noun:'车', car, model, name, seen:[idx], shots:[要绑的镜], asset }]（两镜以上写到才算）。 */
export function vehicleGaps(shots, assets, { script = '' } = {}) {
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  const people = (assets || []).filter((a) => a && a.category === 'character').map((a) => String(a.name).split('·')[0]).filter(Boolean);
  const scenesOf = (s) => arr(s.scene_ids).map((id) => (byId.get(id) || {}).name || '');
  const cars = namedVehiclesOf([script, ...shots.flatMap(scenesOf)], people);
  const out = [];
  for (const v of cars) {
    const models = new Set();
    for (const c of cars) if (c !== v && c.model === v.model) models.add(c.owner);   // 两人同型号：只认写了物主的
    const seen = shots.filter((s) => s.mode !== 'ui_insert' && (String(s.visual || '').includes(v.name) || (!models.size && String(s.visual || '').includes(v.model) && CAR_RE.test(String(s.visual || '') + v.car))));
    if (seen.length < 2) continue;
    // 已有的车：名字（去掉「<物主>的」）和这辆车的全称或物主全名对上（「白色奥迪A6」就是江澈的白色奥迪A6；「奥迪A4展车」是另一辆）
    const base = (a) => norm(String(a.name).split('·')[0]).replace(new RegExp('^' + norm(v.owner) + '的'), '');
    const have = (assets || []).find((a) => a && a.category === 'prop' && !isUi(a) && !isArchivedAsset(a) && base(a) === norm(v.car)) || null;
    const bindTo = seen.filter((s) => {
      if (INTERIOR.test(scenesOf(s).join(' '))) return false;
      if (!CAR_ACT.test(String(s.visual || '')) && !CAR_MOVE.test(String(s.visual || ''))) return false;   // 车要真在画里：车身部位、上下车或开进开出（库存表上一行字不算）
      const cars0 = arr(s.prop_ids).map((id) => byId.get(id)).filter((a) => a && CAR_RE.test(String(a.name || '')));
      return !cars0.length && !(have && arr(s.prop_ids).includes(have.id));
    });
    out.push({ ...v, noun: '车', seen: seen.map((s) => s.idx), shots: bindTo, asset: have });
  }
  return out;
}

export function vehicleRequirement(v, basis = []) {
  const look = basis.length ? '外观照原著 / 剧本：' + basis.map((x) => '「' + x + '」').join('') + '；' : '';
  return '道具「' + v.name + '」：车辆外观，' + v.car + '轿车整车，' + look + '车身颜色、车型、轮毂按真实车型写实；主图为整车前侧 45 度，车牌位置留空或按剧情写的临牌 / 车牌；物主' + v.owner + '；车内另有场景资产，这张只画车外观；定稿后全剧沿用这一辆。';
}

/**
 * 写提示词前跑：本章在用镜的手持道具缺口，剧本里写到这件东西的，进缺图单建道具槽并绑上（只加不改）。
 * 返回 { bound:[{shot_id,idx,name}], slots:[name], skipped:[{idx,name,why}] }。dryRun 只算不写。
 */
/**
 * 在分镜页（PATCH 分镜）把道具从这一镜解绑、之后没再绑回的道具 id（12-16 第9章24镜：江澈的合同解绑后，写稿前又被自动绑回，重出第三次停在缺图）。
 */
export function unboundByHand(projectId, shotId) {
  const off = new Set();
  for (const l of changesOfEntityBySource(projectId, shotId, 'PATCH /api/projects/:id/shots/:sid')) {
    const a = arr(l.before && l.before.prop_ids), b = arr(l.after && l.after.prop_ids);
    for (const id of a) if (!b.includes(id)) off.add(id);
    for (const id of b) off.delete(id);
  }
  return off;
}

export function autoPropSlots(projectId, { chapter, jobId = '', dryRun = false } = {}) {
  const assets = Assets.list(projectId).filter((a) => !isArchivedAsset(a));
  const byId = new Map(assets.map((a) => [a.id, a]));
  const ch = Chapters.list(projectId).find((c) => c.title === chapter);
  const script = String((ch && ch.script) || '');
  const shots = Shots.list(projectId).filter((s) => s.chapter === chapter && !['deleted', 'obsolete'].includes(s.status));
  // 关过单的道具（作废、无现役镜引用关单）：画面还写着也不再建槽、不再绑（12-13 小孟的合同关单后，写稿时又被自动绑回、出片挂在缺资产）
  const arch = archivedIdSet(projectId);
  const closed = new Set(Assets.list(projectId).filter((a) => a.category === 'prop' && isArchivedAsset(a, arch)).map((a) => norm(a.name)));
  const want = new Map(); const skipped = [];
  // 不绑的两种（12-16 第9章24镜）：人在分镜页解绑过；道具还没图而本镜已有选用片（绑上就挂在缺图，出过的片反而重出不了）
  const offs = new Map();
  const whyNot = (s, asset) => {
    if (asset) {
      if (!offs.has(s.id)) offs.set(s.id, unboundByHand(projectId, s.id));
      if (offs.get(s.id).has(asset.id)) return '人工解绑过';
    }
    return !(asset && asset.image_path) && (ShotVideos.selectedForShot(s.id) || {}).selected ? '道具还没图，本镜已有选用片' : '';
  };
  for (const s of shots) {
    for (const g of heldPropGaps(s, byId)) {
      if (closed.has(norm(g.name))) { skipped.push({ idx: s.idx, name: g.name, why: '道具已关单' }); continue; }
      if (!script.includes(g.noun)) { skipped.push({ idx: s.idx, name: g.name, why: '剧本没写到' }); continue; }
      const have = assets.find((a) => !isUi(a) && norm(a.name) === norm(g.name));
      const no = whyNot(s, have);
      if (no) { skipped.push({ idx: s.idx, name: g.name, why: no }); continue; }
      const row = want.get(g.name) || { ...g, asset: have || null, shots: [] };
      row.shots.push(s); want.set(g.name, row);
    }
  }
  // 有名字的车辆：和手持物一起进缺图单、绑上（12-12）
  for (const v of vehicleGaps(shots, assets, { script })) {
    const vs = v.shots.filter((s) => { const no = whyNot(s, v.asset); if (no) skipped.push({ idx: s.idx, name: v.name, why: no }); return !no; });
    if (!vs.length) continue;   // 写到它的镜都在车内、已绑了车或上面两种：不用补
    const row = { ...v, shots: vs, vehicle: true, reqBasis: String(script).split(/[。！？\n]/).filter((x) => x.includes(v.model) && /色|款|新|旧|车牌|临牌/.test(x)).slice(0, 2).map((x) => x.trim().slice(0, 60)) };
    want.set(v.name, row);
  }
  const res = { bound: [], slots: [], skipped };
  if (!want.size || dryRun) { for (const r of want.values()) for (const s of r.shots) res.bound.push({ shot_id: s.id, idx: s.idx, name: r.name, dry: true }); return res; }
  withWriteContext('job:prop-autoslot', () => {
    const missing = [...want.values()].filter((r) => !r.asset);
    if (missing.length) {
      mergeGapList(projectId, {
        items: missing.map((r) => ({
          kind: 'prop', name: r.name,
          requirement: r.vehicle ? vehicleRequirement(r, r.reqBasis) : propRequirement(r, propBasis(r.noun, r.owner, [ch && ch.novel, script]), ownerIdentity(r.owner, assets)),
          reason: r.vehicle ? '有名字的车辆（第' + r.seen.join('、') + '镜写到），没有车辆资产' : '画面写了' + r.owner + '拿着' + r.noun + '，没绑道具（' + r.shots.map((s) => '第' + s.idx + '镜').join('、') + '）',
        })),
      }, { job_id: jobId || 'prop-autoslot' });
      const made = createAssetSlots(projectId, { archivedIds: [...archivedIdSet(projectId)], jobId: jobId || 'prop-autoslot' });
      const rows = new Map((made.doc.items || []).filter((x) => x.asset_id && x.status !== 'void').map((x) => [norm(x.name), x.asset_id]));
      for (const r of missing) { const aid = rows.get(norm(r.name)); if (aid) { r.asset = { id: aid }; res.slots.push(r.name); } }
    }
    for (const r of want.values()) {
      if (!r.asset) continue;
      for (const s of r.shots) {
        const cur = Shots.get(s.id); if (!cur) continue;
        const ids = arr(cur.prop_ids); if (ids.includes(r.asset.id)) continue;
        Shots.update(s.id, { prop_ids: [...ids, r.asset.id] });
        res.bound.push({ shot_id: s.id, idx: s.idx, name: r.name });
      }
    }
  });
  return res;
}
