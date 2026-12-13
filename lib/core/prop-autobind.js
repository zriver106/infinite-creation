// 写提示词前自动绑库里已有的道具（总导 12-12 第22章：白色奥迪A6 只绑在第14镜，同一地点第9–13镜写到上车、车门、临牌却没绑；
// 韩子骁把手机扣在腿上，库里有「韩子骁的手机」没绑，写稿只好用文字描述，出片车型、手机对不上）。
//   ① 物主道具：库里叫「<人物>的<东西>」的道具，本镜有这个人物、画面里这个人物的那一句写到了这样东西 → 绑。
//   ② 同场车辆：本章同一场景里别的镜绑了某辆车，本镜画面写到车门、上车、临牌这类车身部位或动作 → 绑同一辆（车内场景的镜不绑外观）。
// 只增不减，不改别的绑定；UI 母版、屏幕、作废的资产不碰。
import { Assets, Shots } from './db.js';
import { isArchivedAsset } from './asset-archive.js';
import { withWriteContext } from './changelog.js';

const arr = (v) => (Array.isArray(v) ? v : (() => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } })());
const NOT_PROP = /UI母版|UI 母版|屏幕|〔\s*作废/;
export const CAR_RE = /奥迪|宝马|奔驰|大众|丰田|本田|特斯拉|比亚迪|轿车|SUV|面包车|出租车|网约车|(?:^|·)[A-Z]\d{1,2}(?:L)?(?:$|·)|汽车/;
export const CAR_ACT = /车门|车顶|车窗|车身|车头|车尾|后备箱|后座|副驾|驾驶座|上车|下车|坐进|钻进车|(?:盯着|看着?|那块|挂着)[^，。；]{0,4}(?:临牌|车牌)|开车门|拉开.{0,3}门|引擎盖|挂挡|发动/;
export const INTERIOR = /车内|车里|驾驶位|后排/;
const OTHER_CAR = /一辆|网约车|出租车|面包车|公交/;   // 画面里另有一辆车开进来：车门、上车说的可能是那辆
const KIN = /[父母妈爸哥姐弟妹叔姨舅婶奶爷家公司]/;
const HOLD = /把|拿|掏出|摸出|攥|握|举|捏|扣|揣|贴|拎|抱|递|接过|自己的|的$/;
export const MODEL_RE = /[A-Z]\d{1,2}L?|宝马|奔驰|大众|丰田|本田|特斯拉|比亚迪/g;

/** 画面按句、逗号切成小句。 */
const clauses = (t) => String(t || '').split(/[。；！？\n，,]/).map((x) => x.trim()).filter(Boolean);

/**
 * 本镜该补绑的道具：[{ id, name, why }]。纯函数。
 * shot：{ id, scene_ids, character_ids, prop_ids, visual }；chapterShots：本章各镜；assets：本项目资产。
 */
export function propsToBind(shot, chapterShots, assets) {
  if (!shot) return [];
  const byId = new Map((assets || []).map((a) => [a.id, a]));
  const have = new Set(arr(shot.prop_ids));
  const out = new Map();
  const visual = String(shot.visual || '');
  const people = arr(shot.character_ids).map((id) => byId.get(id)).filter((a) => a && a.name).map((a) => a.name);
  const ready = (a) => a && !isArchivedAsset(a) && a.status === 'done' && !!a.image_path && !NOT_PROP.test(String(a.name || ''));   // 只绑定稿、有图的；没图的绑上只会让本镜等图
  const props = (assets || []).filter((a) => a && a.category === 'prop' && ready(a));
  // ① 物主道具
  for (const a of props) {
    if (have.has(a.id)) continue;
    const m = String(a.name).match(/^(.+?)的(.+)$/);
    if (!m || !people.includes(m[1])) continue;
    const item = m[2].split('·')[0];
    const others = people.filter((p) => p !== m[1]);
    const hit = clauses(visual).some((c) => {
      for (let i = c.indexOf(m[1]); i >= 0; i = c.indexOf(m[1], i + 1)) {
        const rest = c.slice(i + m[1].length);
        if (KIN.test(rest[0] || '')) continue;                       // 「江澈母亲」「江澈家」不是江澈本人
        const k = rest.indexOf(item);                                 // 只认全名（「车钥匙」不拿「钥匙」去配，家门钥匙串不算）
        if (k < 0) continue;
        if (others.some((o) => { const j = rest.indexOf(o); return j >= 0 && j < k; })) continue;   // 中间夹了别人：「江澈看着许曼宁的手机」
        const before = rest.slice(Math.max(0, k - 6), k);
        if (/那|这/.test(rest.slice(Math.max(0, k - 2), k))) continue;   // 「桌边那部手机」：指的是别人的那部
        if (k === 0 || HOLD.test(before)) return true;                  // 「唐知夏手机贴在耳边」「韩子骁把手机扣在腿上」「把自己的手机」
      }
      return false;
    });
    if (hit) out.set(a.id, { id: a.id, name: a.name, why: '物主道具：画面写到' + m[1] + '的' + item });
  }
  // ② 同场车辆
  const base = (a) => String(a.name || '').split('·')[0];
  const bound = new Set(arr(shot.prop_ids).map((id) => byId.get(id)).filter((a) => a && CAR_RE.test(String(a.name || ''))).map(base));
  const scenes = arr(shot.scene_ids);
  const sceneNames = scenes.map((id) => (byId.get(id) || {}).name || '').join(' ');
  // 本镜已绑了车：写稿有意选的那辆，不再加别的（展厅里坐进 A4 展车的镜不该再挂 A6）
  if (scenes.length && CAR_ACT.test(visual) && !INTERIOR.test(sceneNames) && !OTHER_CAR.test(visual) && !bound.size) {
    const isCar = (a) => ready(a) && CAR_RE.test(String(a.name || ''));
    const models = String(visual).match(MODEL_RE) || [];
    // 离本镜最近的同场镜优先；同一辆车（名字·前那段）只绑一个状态版本
    const same = (chapterShots || []).filter((s) => s && s.id !== shot.id && s.status !== 'obsolete' && arr(s.scene_ids).some((x) => scenes.includes(x)))
      .sort((x, y) => Math.abs(x.idx - shot.idx) - Math.abs(y.idx - shot.idx));
    for (const s of same) for (const pid of arr(s.prop_ids)) {
      const a = byId.get(pid);
      if (!isCar(a) || have.has(a.id) || out.has(a.id) || bound.has(base(a))) continue;
      if (models.some((mm) => !String(a.name).includes(mm))) continue;   // 画面点名的是别的车型（「又一辆白色奥迪开进来，是A4」）
      bound.add(base(a));
      out.set(a.id, { id: a.id, name: a.name, why: '同场车辆：同一场景第' + s.idx + '镜绑了这辆车，本镜画面写到车身或上下车' });
    }
  }
  return [...out.values()];
}

/** 写提示词前跑：补绑并写库，返回补绑的 [{ id, name, why }]。 */
export function applyPropAutobind(projectId, shot) {
  if (!shot || shot.status === 'obsolete') return [];
  const add = propsToBind(shot, Shots.list(projectId).filter((s) => s.chapter === shot.chapter), Assets.list(projectId));
  if (!add.length) return [];
  withWriteContext('prompt-write:prop-autobind', () => Shots.update(shot.id, { prop_ids: [...new Set([...arr(shot.prop_ids), ...add.map((x) => x.id)])] }));
  return add;
}
