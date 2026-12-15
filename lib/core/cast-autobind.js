// 写提示词前自动补绑画面写到的有名人物（总导 12-14 ③④：第1章男同事、女同事在画面里写了、座位在画里，却没绑，
// 提示词只好用文字描述长相，每镜长得不一样；4-30 插入转人物镜写了江澈没绑）。和道具自动补绑（prop-autobind）同一时机。
// 判法和出片预检 ②（blocking-precheck）一致：画面句里写到名字、附近没写画外/声音/电话/回忆，且资产有图；
// 服装、年龄取同场最近一镜给这个人绑的那套。补不上的（没有出过图的资产）照旧由预检报出来。
import { Shots, Assets, withWriteContext } from './index.js';
import { rigOf } from './camera-rig.js';
import { sameScene } from './insert-convert.js';

const arr = (x) => (Array.isArray(x) ? x : []);

// 自动补绑只认「这个人在画里做事」：名字是句子主语、紧跟着在场动作（坐、站、对着、转头……）。
// 空跑（12-14，第1–30章）：只按「写到名字」会把「和程晓棠的聊天框」「考勤表江澈那一栏」「护士站」「看着江澈」也算进去，误判过半。
const ACT = /^(?:正|还|也|就|又|已经?|仍|都|一直|慢慢|悄悄|赶紧|连忙)?(?:坐|站在|站着|站到|站起|蹲|躺|靠|趴|对着|盯着|看着|看见|望着|瞄|抬|低头|垂|转|侧|伸手|把|拿|端|攥|握|推|拉|走|跑|起身|笑|点头|摇头|皱|张嘴|开口|说|嚷|喊|叫|捂|往|朝|冲|凑|被|一愣|愣|手|脸|眼|身子|肩)/;
const OFF_CLAUSE = /画外|画面外|画框外|不在画|不入画|离场|已离开|声音|电话|心声|回忆|视频里|照片|聊天|屏幕上|发来|那一栏|三个字|空着|像跟|像和|好像/;
export function inFrame(visual, name) {
  for (const cl of String(visual || '').split(/[。；;！？\n]/)) {
    let i = cl.indexOf(name);
    while (i >= 0) {
      const before = cl.slice(Math.max(0, i - 2), i);
      const subject = i === 0 || /[，,、：:\s和与跟边侧旁后前里道]$/.test(before) || /(?:切|续|头)[。.]?\s*$/.test(before);
      if (subject && ACT.test(cl.slice(i + name.length)) && !OFF_CLAUSE.test(cl)) return true;
      i = cl.indexOf(name, i + name.length);
    }
  }
  return false;
}

/** 本镜要补绑的人：[{ id, name, costume_ids, age_ids }]。纯函数。 */
export function castToBind(shot, chapterShots = [], assets = []) {
  if (!shot || shot.status === 'obsolete') return [];
  const chars = assets.filter((a) => a && a.category === 'character' && a.status !== 'archived' && a.name && String(a.name).length >= 2 && !String(a.name).includes('·'));
  const byId = new Map(assets.map((a) => [a.id, a]));
  const bound = new Set(arr(shot.character_ids));
  const boundNames = new Set(chars.filter((c) => bound.has(c.id)).map((c) => c.name));
  const visual = String(shot.visual || '').replace(/【[^】]*】[^【]*/g, (m) => (/^【表现】/.test(m) ? m : ''));
  const bg = new Set(arr((rigOf(shot) || {}).people).map((p) => p && p.bg_name).filter(Boolean));
  const near = chapterShots.filter((s) => s && s.id !== shot.id && s.status !== 'obsolete' && sameScene(s, shot))
    .sort((a, b) => Math.abs(Number(a.idx) - Number(shot.idx)) - Math.abs(Number(b.idx) - Number(shot.idx)));
  const out = []; const seen = new Set();
  for (const c of chars) {
    if (boundNames.has(c.name) || seen.has(c.name) || bg.has(c.name) || c.name === '系统') continue;
    if (!inFrame(visual, c.name)) continue;
    // 同名资产可能有好几个（有图的、没图的）：先用同场近镜绑过的那个，否则用有图的
    const same = chars.filter((x) => x.name === c.name && String(x.image_path || '').trim());
    if (!same.length) continue;
    let hit = null;
    for (const s of near) { const id = arr(s.character_ids).find((x) => same.some((y) => y.id === x)); if (id) { hit = { id, s }; break; } }
    const id = hit ? hit.id : same[0].id;
    seen.add(c.name);
    out.push({
      id, name: c.name,
      costume_ids: hit ? arr(hit.s.costume_ids).filter((x) => (byId.get(x) || {}).parent_id === id) : [],
      age_ids: hit ? arr(hit.s.age_ids).filter((x) => (byId.get(x) || {}).parent_id === id) : [],
    });
  }
  return out;
}

export function applyCastAutobind(projectId, shot) {
  if (!shot || shot.status === 'obsolete') return [];
  const add = castToBind(shot, Shots.list(projectId).filter((s) => s.chapter === shot.chapter), Assets.list(projectId));
  if (!add.length) return [];
  const u = (a, b) => [...new Set([...arr(a), ...b])];
  withWriteContext('prompt-write:cast-autobind', () => Shots.update(shot.id, {
    character_ids: u(shot.character_ids, add.map((x) => x.id)),
    costume_ids: u(shot.costume_ids, add.flatMap((x) => x.costume_ids)),
    age_ids: u(shot.age_ids, add.flatMap((x) => x.age_ids)),
  }));
  return add;
}
