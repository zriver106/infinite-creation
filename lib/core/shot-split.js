// too_dense 自动拆段（总导 12-06）：写提示词时某一段要读的规则超预算，系统在这一段内部、时刻之间找切点拆成两段
// （后一段是新 shot，衔接首帧），然后接着写，不再报回去等人。只动这一段：同一场别的段不作废、不改。
// 这一段的时刻按 sub_shots 一行一个时刻拆（segment-pack 写的「a-bs：画面｜机位｜台词」格式）。
import { Shots, Assets } from './index.js';

// 冒号可省、秒数可带小数；一行里用「；」连写的多刻也拆开（12-12 5-24：「0-3s…；3-5s…」整镜拆不了）
const LINE_RE = /^\s*(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*s\s*[：:]?\s*(.*)$/;
const lines = (v) => String(v || '').split(/\r?\n|[；;]\s*(?=\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*s)/).map((x) => x.trim().replace(/[；;。]$/, '')).filter(Boolean);

/** sub_shots → 时刻 [{ a, b, seconds, visual, camera, text }]；格式不对返回 null。 */
/** 机位键：去掉末尾的运镜词（固定、缓推……），只留景别、机位、朝向。 */
export const camKey = (c) => String(c || '').replace(/[，,]\s*(固定|小幅缓推|缓推|慢推|微推|推近|缓拉|慢拉|微拉|拉远|微摇|跟拍|手持|不动|机位不动)[^｜]*$/, '').replace(/\s+/g, '').trim();
/** 「同上」「同一机位」：机位跟前一刻一样（12-13 1-15：「中景，同上」被当成换机位，同一机位拆成了两镜） */
export const sameCamAsPrev = (c) => /同上|同一机位|同前|机位不变/.test(String(c || ''));
/** 两刻之间是不是切：后一刻写了直接切 / 视线切 / 切到 / 切回，或机位不同（12-13 30-17：视线切到特写，却按「连续」拿上一镜尾帧当首帧，首帧带着上一机位的中景）。 */
export function isCutBetween(prev, next) {
  if (!next) return false;
  if (/^\s*(直接切|视线切|切到|切回|硬切|反打)/.test(next.visual || '')) return true;
  if (/^\s*(?:同一镜头|同一机位|连续)(?:[。，,、\s]|继续|小幅缓推|缓推|慢推|微推|推近|缓拉|慢拉|微拉|拉远|摇|跟|不动)/.test(next.visual || '')) return false;
  if (sameCamAsPrev(next.camera)) return false;
  return !!(prev && camKey(prev.camera) && camKey(next.camera) && camKey(prev.camera) !== camKey(next.camera));
}
export function momentsOfShot(shot) {
  const ls = lines(shot.sub_shots);
  if (ls.length < 2) return null;
  const out = [];
  for (const l of ls) {
    const m = LINE_RE.exec(l);
    if (!m) return null;
    const parts = m[3].split('｜');
    out.push({ a: Number(m[1]), b: Number(m[2]), seconds: Number(m[2]) - Number(m[1]), visual: parts[0] || '', camera: parts[1] || '', text: m[3] });
  }
  return out;
}

const rebuild = (ms) => {
  let t = 0;
  return ms.map((m) => { const a = t; t += m.seconds; return a + '-' + t + 's：' + m.text; }).join('\n');
};

/** 一半时刻 + 这一段的绑定 → 给规则书算条件用的近似分镜。 */
function halfShot(shot, ms, dialogueLines) {
  return {
    ...shot,
    visual: ms.map((m) => m.visual).join(' '),
    camera: ms.map((m) => m.camera).filter(Boolean).join('；'),
    sub_shots: rebuild(ms),
    dialogue: dialogueLines.join('\n'),
    duration: ms.reduce((n, m) => n + m.seconds, 0),
  };
}

/** 台词行分到时刻：哪一刻的文字里有这句的正文，就归那一刻所在的半段。 */
// 比对时去掉空白和标点（12-15：台词行尾的「。」在时刻里被去掉了，「保安，先把人疏开。」对不上）
const normText = (s) => String(s || '').replace(/[\s。！？!?，,、；;：:…“”"'「」『』—\-~～]/g, '');
const lineBody = (l) => normText(String(l).replace(/^[^：:]{1,24}[：:]/, '')).slice(0, 12);
/** 这句台词落在哪一刻（找不到返回 -1）。 */
export const momentOfLine = (ms, l) => { const b = lineBody(l); return b ? ms.findIndex((m) => normText(m.text).includes(b)) : -1; };
function splitDialogue(shot, msA) {
  const inA = (l) => momentOfLine(msA, l) >= 0;
  const all = lines(shot.dialogue);
  return { a: all.filter(inA), b: all.filter((l) => !inA(l)) };
}

/** 找切点：两半都不超预算；两半时长尽量平均；不在两刻都有台词的地方切。返回 { k, A, B } 或 null。 */
export function planSplit(shot, ruleCost) {
  const ms = momentsOfShot(shot);
  if (!ms) return null;
  let best = null;
  for (let k = 1; k < ms.length; k++) {
    const msA = ms.slice(0, k); const msB = ms.slice(k);
    const dl = splitDialogue(shot, msA);
    const A = halfShot(shot, msA, dl.a); const B = halfShot(shot, msB, dl.b);
    if (ruleCost(A) || ruleCost(B)) continue;
    const both = /｜.*｜/.test(ms[k - 1].text) && /｜.*｜/.test(ms[k].text);
    const cost = Math.abs(A.duration - B.duration) + (both ? 3 : 0);
    if (!best || cost < best.cost) best = { k, A, B, cost, dl };
  }
  return best;
}

/** 落库：原段改成前一半，后一半插成新段（镜号 +1，后面的顺延），衔接首帧。返回 { first, second } 或 null。 */
// 12-12 审片：自动拆段把整段的人物绑定原样抄给两半，后一半多送了不入画的人（座位上成了别人）；和手动拆镜一样按半段文字收窄。
export function splitTooDenseShot(projectId, shot, ruleCost, { nameOf = (id) => (Assets.get(id) || {}).name || '' } = {}) {
  if (shot.video_path || String(shot.status) === 'done') return null;
  const plan = planSplit(shot, ruleCost);
  if (!plan) return null;
  const { A, B, dl } = plan;
  const binds = {};
  for (const k of ['scene_ids', 'prop_ids', 'audio_ids']) binds[k] = shot[k] || [];
  Object.assign(binds, narrowBindings(shot, { ...B, dialogue: dl.b.join('\n') }, nameOf));
  Shots.update(shot.id, { visual: A.visual, camera: A.camera, sub_shots: A.sub_shots, dialogue: dl.a.join('\n'), duration: A.duration, video_prompt: '', ...narrowBindings(shot, { ...A, dialogue: dl.a.join('\n') }, nameOf) });
  const second = Shots.insertAt(projectId, shot.chapter, Number(shot.idx) + 1, {
    scene_name: shot.scene_name, visual: B.visual, camera: B.camera, sub_shots: B.sub_shots, dialogue: dl.b.join('\n'), narration: '',
    duration: B.duration, resolution: shot.resolution, aspect_ratio: shot.aspect_ratio, mode: '', ...binds,
  });
  Shots.setPlanFields(second.id, { segment_no: Number(shot.segment_no) || 0, blocking: shot.blocking || '', pending_names: shot.pending_names || '' });
  Shots.setCutIn(second.id, { state: 'head', reason: '规则超预算自动拆段，和上一段是同一段连续', auto: true, at: Date.now() });
  return { first: Shots.get(shot.id), second: Shots.get(second.id) };
}

// ── 手动拆镜（总导 12-11：18-17 一条里四人轮流出镜，按规则拆成两镜；走 IC 自己的拆镜入口，不手改库）──
// 和上面的自动拆段不同：这里的镜可能已经出过片。做法是原镜作废（不删，候选视频和文件都留着，可恢复），
// 原镜号挪到 10000 以上让位；前一半落在原镜号，后一半插在原镜号 +1，本章后面的镜号顺延。
// 两镜提示词都清空，交 IC 重新写（写稿任务或单镜「从零写」），本功能不写提示词。
// 人物 / 服装 / 年龄绑定按半段文字里出现的人名收窄（一个都对不上就全留）；场景、道具、音频全留。
// 后一半第一刻写了「直接切」就记直接切，否则记同一分镜内连续（衔接首帧）。
// 原来接原镜尾帧的下一镜（首帧来源＝上一镜）会自动判「首帧已过期」，出片前按新的上一镜重抽，要跟着重出。

/** 可切的位置（秒）：相邻两刻的交界。 */
export function splitPointsOf(shot) {
  const ms = momentsOfShot(shot);
  if (!ms) return [];
  const out = []; let t = 0;
  for (let k = 0; k < ms.length - 1; k++) { t += ms[k].seconds; out.push(t); }
  return out;
}

/** 纯函数：在 at 秒处切成两半（at 省略取最接近一半的交界）。返回 { at, points, A, B, dl, hardCut }。 */
export function planManualSplit(shot, at) {
  const ms = momentsOfShot(shot);
  if (!ms) throw Object.assign(new Error('这一镜没有两刻以上、格式规范的子分镜时间轴（a-bs：画面｜镜头｜台词），不能按刻拆'), { code: 'NO_MOMENTS' });
  const points = splitPointsOf(shot);
  const total = ms.reduce((n, m) => n + m.seconds, 0);
  const cut = at == null || at === '' ? points.reduce((b, p) => (Math.abs(p - total / 2) < Math.abs(b - total / 2) ? p : b), points[0]) : Number(at);
  const k = points.indexOf(cut) + 1;
  if (k < 1) throw Object.assign(new Error('只能在两刻的交界处拆：可选 ' + points.join(' / ') + ' 秒'), { code: 'BAD_POINT' });
  const msA = ms.slice(0, k); const msB = ms.slice(k);
  const dl = splitDialogue(shot, msA);
  return { at: cut, points, A: halfShot(shot, msA, dl.a), B: halfShot(shot, msB, dl.b), dl, hardCut: isCutBetween(msA[msA.length - 1], msB[0]) };
}

/** 半段绑定：人名（服装 / 年龄取「·」前）出现在这半段文字里才留；人物一个都对不上就全留。 */
export function narrowBindings(shot, half, nameOf) {
  const text = [half.visual, half.camera, half.dialogue, half.sub_shots].join('\n');
  const who = (id) => String(nameOf(id) || '').split('·')[0].trim();
  const hit = (shot.character_ids || []).filter((id) => who(id) && text.includes(who(id)));
  const character_ids = hit.length ? hit : [...(shot.character_ids || [])];
  const names = new Set(character_ids.map(who));
  const keepOwned = (ids) => (ids || []).filter((id) => !who(id) || names.has(who(id)));
  return { character_ids, costume_ids: keepOwned(shot.costume_ids), age_ids: keepOwned(shot.age_ids) };
}

/** 落库：作废原镜、建前后两镜。返回 { original, first, second, at, points }。调用方负责事务和站位表顺延。 */
export function splitShotManually(projectId, shotId, { at, nameOf = () => '' } = {}) {
  const shot = Shots.get(shotId);
  if (!shot || shot.project_id !== projectId) throw Object.assign(new Error('分镜不存在'), { code: 'NOT_FOUND' });
  if (shot.status === 'obsolete') throw Object.assign(new Error('这一镜已作废'), { code: 'OBSOLETE' });
  if (shot.status === 'generating' || shot.status === 'queued') throw Object.assign(new Error('第' + shot.idx + '镜正在生成中，不能拆'), { code: 'SHOT_BUSY' });
  const plan = planManualSplit(shot, at);
  const idx = Number(shot.idx);
  const taken = new Set(Shots.list(projectId, { includeObsolete: true }).filter((s) => s.chapter === shot.chapter).map((s) => Number(s.idx)));
  let park = 10000 + idx; while (taken.has(park)) park += 1000;
  const why = '第' + idx + '镜在 ' + plan.at + ' 秒处拆成两镜';
  Shots.update(shot.id, { idx: park });
  const original = Shots.retire(shot.id, { reason: why });
  const base = {
    chapter: shot.chapter, scene_name: shot.scene_name, scene_ids: shot.scene_ids || [], prop_ids: shot.prop_ids || [], audio_ids: shot.audio_ids || [],
    resolution: shot.resolution, aspect_ratio: shot.aspect_ratio, mode: shot.mode || '', video_prompt: '', status: 'pending', parent_shot_id: shot.id,
  };
  const pick = (H, lines) => ({ visual: H.visual, camera: H.camera, sub_shots: H.sub_shots, dialogue: lines.join('\n'), duration: H.duration });
  const second = Shots.insertAt(projectId, shot.chapter, idx + 1, { ...base, ...pick(plan.B, plan.dl.b), narration: '', ...narrowBindings(shot, { ...plan.B, dialogue: plan.dl.b.join('\n') }, nameOf) });
  const first = Shots.create(projectId, { ...base, ...pick(plan.A, plan.dl.a), narration: shot.narration || '', ...narrowBindings(shot, { ...plan.A, dialogue: plan.dl.a.join('\n') }, nameOf), idx });
  const planFields = { segment_no: Number(shot.segment_no) || 0, blocking: shot.blocking || '', pending_names: shot.pending_names || '' };
  Shots.setPlanFields(first.id, planFields);
  Shots.setPlanFields(second.id, planFields);
  let cut = null; try { cut = shot.cut_in ? JSON.parse(shot.cut_in) : null; } catch { cut = null; }
  if (cut) Shots.setCutIn(first.id, cut);
  Shots.setCutIn(second.id, plan.hardCut
    ? { state: 'none', reason: '手动拆镜：后一半是切过去的（写了切或换了机位），不拿上一镜尾帧当首帧', at: Date.now() }
    : { state: 'head', reason: '手动拆镜：和上一镜是同一分镜连续', at: Date.now() });
  if (shot.first_frame_source) {
    Shots.setFrameAnchor(first.id, {
      first_frame_source: shot.first_frame_source, first_frame_path: shot.first_frame_path || '',
      first_frame_from_shot_id: shot.first_frame_from_shot_id || '', first_frame_from_video_id: shot.first_frame_from_video_id || '',
    });
  }
  return { original, first: Shots.get(first.id), second: Shots.get(second.id), at: plan.at, points: plan.points };
}

// 撤销拆镜（总导 12-13 1-15：按「同上」错拆的那版要还原再重拆）：母镜恢复成原镜号，拆出来的现役镜全部作废（行、候选、视频都留），
// 后面的镜号往回挪。拆出来的镜又被拆过的，顺着 parent_shot_id 一起收。本章有任务在跑由路由拦。
export function unsplitShot(projectId, originalId) {
  const orig = Shots.get(originalId);
  if (!orig || orig.project_id !== projectId) throw Object.assign(new Error('分镜不存在'), { code: 'NOT_FOUND' });
  if (orig.status !== 'obsolete') throw Object.assign(new Error('第' + orig.idx + '镜没有被拆（不是作废状态）'), { code: 'NOT_SPLIT' });
  const all = Shots.list(projectId, { includeObsolete: true }).filter((s) => s.chapter === orig.chapter);
  const kids = new Map(); for (const s of all) if (s.parent_shot_id) { if (!kids.has(s.parent_shot_id)) kids.set(s.parent_shot_id, []); kids.get(s.parent_shot_id).push(s); }
  const desc = []; const stack = [...(kids.get(orig.id) || [])];
  while (stack.length) { const s = stack.pop(); desc.push(s); stack.push(...(kids.get(s.id) || [])); }
  const live = desc.filter((s) => s.status !== 'obsolete').sort((a, b) => Number(a.idx) - Number(b.idx));
  if (!live.length) throw Object.assign(new Error('第' + orig.idx + '镜没有拆出来的现役镜'), { code: 'NOT_SPLIT' });
  const busy = live.find((s) => s.status === 'generating' || s.status === 'queued');
  if (busy) throw Object.assign(new Error('第' + busy.idx + '镜正在生成中，先停'), { code: 'SHOT_BUSY' });
  const first = Number(live[0].idx); const last = Number(live[live.length - 1].idx);
  const taken = new Set(all.map((s) => Number(s.idx)));
  const park = (base) => { let k = 10000 + base; while (taken.has(k)) k += 1000; taken.add(k); return k; };
  for (const s of live) { Shots.retire(s.id, { reason: '撤销拆镜，还原第' + first + '镜' }); Shots.update(s.id, { idx: park(Number(s.idx)) }); }
  const gap = live.length - 1;
  if (gap > 0) {
    const after = Shots.list(projectId, { includeObsolete: true }).filter((s) => s.chapter === orig.chapter && Number(s.idx) > last && Number(s.idx) < 10000).sort((a, b) => Number(a.idx) - Number(b.idx));
    for (const s of after) Shots.update(s.id, { idx: Number(s.idx) - gap });
  }
  Shots.update(orig.id, { idx: first });
  const restored = Shots.restore(orig.id);
  return { restored, retired: live.map((s) => s.id), idx: first };
}

// ── 屏幕插入拆出来（总导 12-12 5-24）：必见落在屏幕上要拆成屏幕插入镜（mode ui_insert，本机用 UI 母版合成字，adapt-rules S 必见第 5 条），
// 分镜却把「插入手机……」写成了普通镜的一个子段，模型画不出字。
/**
 * 同机位相邻两镜合成一镜（Andy 12-17「一会一个样」：同机位连续的戏合成长镜，少切一次就少一次重画）。
 * 时间轴首尾相接，台词、画面按顺序拼，绑定取并集；原两镜作废（可恢复），后面镜号往前挪；提示词清空待重写。超过 15 秒不合。
 */
export function mergeAdjacentShots(projectId, ids) {
  const [a, b] = (ids || []).map((x) => Shots.get(x));
  const bad = (m, code) => { throw Object.assign(new Error(m), { code }); };
  if ((ids || []).length !== 2 || !a || !b || a.project_id !== projectId || b.project_id !== projectId) bad('要给两镜', 'NOT_FOUND');
  if (a.chapter !== b.chapter || a.scene_name !== b.scene_name || Number(b.idx) !== Number(a.idx) + 1) bad('只能合同一场、镜号相邻的两镜', 'NOT_ADJACENT');
  for (const s of [a, b]) if (/obsolete|generating|queued/.test(s.status)) bad('第' + s.idx + '镜已作废或正在出片', 'SHOT_BUSY');
  const parse = (s) => momentsOfShot(s) || (() => { const m = LINE_RE.exec(lines(s.sub_shots)[0] || ''); const v = m ? m[3] : [s.visual, s.camera, s.dialogue].filter(Boolean).join('｜'); const p = v.split('｜'); return [{ seconds: Number(s.duration), visual: p[0] || '', camera: p[1] || '', text: v }]; })();
  const mb = parse(b);
  if (/^\s*(直接切|视线切|切到|切回|硬切|反打)/.test(mb[0].visual || '')) bad('第' + b.idx + '镜开头写了切镜，不是同机位连续，不合', 'IS_CUT');
  const ma = parse(a); const keep = ma[ma.length - 1].camera;   // 后一镜是接着拍的，机位照前一镜写，免得同一机位两种写法又被当成切
  if (keep) mb[0] = { ...mb[0], camera: keep, text: mb[0].text.split('｜').map((x, i) => (i === 1 ? keep : x)).join('｜') };
  const ms = [...ma, ...mb]; const total = ms.reduce((n, m) => n + m.seconds, 0);
  if (total > 15) bad('合起来 ' + total + ' 秒，超过 15 秒', 'TOO_LONG');
  const idx = Number(a.idx); const uni = (k) => [...new Set([...(a[k] || []), ...(b[k] || [])])];
  const all = Shots.list(projectId, { includeObsolete: true }).filter((s) => s.chapter === a.chapter); const taken = new Set(all.map((s) => Number(s.idx)));
  for (const s of [a, b]) { let k = 10000 + Number(s.idx); while (taken.has(k)) k += 1000; taken.add(k); Shots.update(s.id, { idx: k }); Shots.retire(s.id, { reason: '第' + idx + '、' + (idx + 1) + '镜合成一镜' }); }
  for (const s of all.filter((x) => Number(x.idx) > idx + 1 && Number(x.idx) < 10000).sort((x, y) => Number(x.idx) - Number(y.idx))) Shots.update(s.id, { idx: Number(s.idx) - 1 });
  const merged = Shots.create(projectId, {
    chapter: a.chapter, scene_name: a.scene_name, idx, visual: ms.map((m) => m.visual).join(' '), camera: ms.map((m) => m.camera).filter(Boolean).join('；'), sub_shots: rebuild(ms),
    dialogue: [a.dialogue, b.dialogue].filter(Boolean).join('\n'), narration: [a.narration, b.narration].filter(Boolean).join('\n'), duration: total,
    character_ids: uni('character_ids'), scene_ids: uni('scene_ids'), prop_ids: uni('prop_ids'), costume_ids: uni('costume_ids'), age_ids: uni('age_ids'), audio_ids: uni('audio_ids'),
    resolution: a.resolution, aspect_ratio: a.aspect_ratio, mode: a.mode || '', video_prompt: '', status: 'pending', parent_shot_id: a.id,
  });
  Shots.setPlanFields(merged.id, { segment_no: Number(a.segment_no) || 0, blocking: a.blocking || '', pending_names: a.pending_names || '' });
  let cut = null; try { cut = a.cut_in ? JSON.parse(a.cut_in) : null; } catch { cut = null; }
  if (cut) Shots.setCutIn(merged.id, cut);
  return { merged: Shots.get(merged.id), retired: [a.id, b.id] };
}

export const SCREEN_INSERT_RE = /插入[^；;。｜]{0,12}(?:手机|屏幕|屏|短信|App|APP|界面|光幕|相册|消息|来电|计算器)/;
// 纸面上剧情要看清的字（「表头印着「备用核验表」」）：模型直接画是乱码，同样拆成插入镜、本机按纸面母版合成（12-12 25-35）
export const PRINT_INSERT_RE = /(?:印着|写着|印有|写有|标着)\s*「([^」]{2,24})」/;
// 子段第三栏带【必见：…】、这一刻是纸面或屏幕的特写 / 插入：也是要看清的字（12-12 21-8、21-23：分镜写了必见，拆插入没认出来）
export const MUST_TAG_RE = /【必见[：:]\s*([^】]{1,40})】/;
export const READABLE_SURFACE_RE = /彩页|账单|单据|收据|发票|小票|纸|表格|表头|合同|协议|通知|告示|海报|招牌|牌子|标牌|标签|包装|名片|信封|证件|工牌|屏幕|手机|短信|界面|光幕|车标|标志|标识|logo|LOGO|徽章|钥匙|胸牌|车牌/;
// 必见写的是手、动作（「攥着手机的手」「手指压在那一行」）或时间字幕（「二十多天后」），不是要读的字：不算
const NOT_TEXT_RE = /手|指|攥|握|压|捏|拿|天后|年后|月后|小时后|之后$/;
const mustMoment = (t) => { const s = String(t || ''); const m = s.match(MUST_TAG_RE); return !!m && !NOT_TEXT_RE.test(m[1]) && READABLE_SURFACE_RE.test(s) && /特写|插入/.test(s); };
const isInsertMoment = (t) => SCREEN_INSERT_RE.test(String(t || '')) || PRINT_INSERT_RE.test(String(t || '')) || mustMoment(t);

/** 普通镜里写成子段的屏幕插入：[{ shot_id, idx, chapter, text, parsed }]（parsed=false：时间轴格式不对，拆不了，要先改分镜）。 */
export function mergedScreenInserts(shots) {
  const out = [];
  for (const s of shots || []) {
    if (!s || s.status === 'obsolete' || s.mode === 'ui_insert') continue;
    const t = String(s.sub_shots || '') + '\n' + String(s.visual || '');
    const ms = momentsOfShot(s);
    const mm = ms && ms.find((x) => mustMoment(x.text));
    const m = SCREEN_INSERT_RE.exec(t) || PRINT_INSERT_RE.exec(t) || (mm ? { index: t.indexOf(mm.visual.slice(0, 10)) } : null);
    if (!m) continue;
    out.push({ shot_id: s.id, idx: s.idx, chapter: s.chapter, text: t.slice(Math.max(0, m.index - 8), m.index + 40).replace(/\s+/g, ' '), parsed: !!(ms && ms.some((x) => isInsertMoment(x.text))) });
  }
  return out;
}

/**
 * 把普通镜里的屏幕插入子段拆成单独一镜：插入前、插入、插入后最多三镜（用 splitShotManually，原镜作废可恢复）。
 * 插入那一镜改 mode ui_insert、只留屏幕 / UI 母版道具、不带人和台词，visual 写「插入：……」交 IC 按现行规则重写。返回 { insert, others }。
 */
export function splitOutScreenInsert(projectId, shotId, { nameOf = (id) => (Assets.get(id) || {}).name || '' } = {}) {
  const shot = Shots.get(shotId);
  if (!shot || shot.project_id !== projectId) throw Object.assign(new Error('分镜不存在'), { code: 'NOT_FOUND' });
  if (shot.mode === 'ui_insert') throw Object.assign(new Error('这一镜已经是屏幕插入镜'), { code: 'ALREADY' });
  const ms = momentsOfShot(shot);
  const k = ms ? ms.findIndex((m) => isInsertMoment(m.text)) : -1;
  if (k < 0) throw Object.assign(new Error('子分镜时间轴里找不到「插入手机 / 屏幕……」那一刻（或时间轴格式不对）'), { code: 'NO_INSERT' });
  let t = 0; const starts = ms.map((m) => { const a = t; t += m.seconds; return a; });
  let insertId = shotId; const others = [];
  if (k > 0) { const r = splitShotManually(projectId, insertId, { at: starts[k], nameOf }); others.push(r.first.id); insertId = r.second.id; }
  if (k < ms.length - 1) { const r = splitShotManually(projectId, insertId, { at: ms[k].seconds, nameOf }); insertId = r.first.id; others.push(r.second.id); }
  const ins = Shots.get(insertId);
  const screen = (ins.prop_ids || []).filter((id) => /UI母版|屏幕/.test(String(nameOf(id) || '')));
  const body = String(ms[k].visual || ms[k].text).replace(/^[^插]*插入[：:]?/, '').replace(/（UI母版[^）]*）|\(UI母版[^)]*\)/g, '').replace(/[。；;]+$/, '').trim();
  // visual 第一句写屏幕上逐字显示的字（adapt-rules：「插入：<屏幕字>。」），取原镜的必见；没有就用这一刻的画面
  // 先取这一刻自己的必见（一镜两处必见时各拆各的），再取原镜 visual 的必见、纸面印的字
  const must = (String(ms[k].text).match(MUST_TAG_RE) || [])[1] || (String(shot.visual || '').match(/必见[：:]\s*([^。】\n]{1,40})/) || [])[1] || (String(ms[k].visual || ms[k].text).match(PRINT_INSERT_RE) || [])[1];
  Shots.update(insertId, { mode: 'ui_insert', visual: '插入：' + (must ? must.trim() + '。' + body : body) + '。', dialogue: '', narration: '', video_prompt: '', character_ids: [], costume_ids: [], age_ids: [], prop_ids: screen.length ? screen : (ins.prop_ids || []) });
  // 插入镜和插入后的一镜都是硬切，不接上一镜尾帧
  Shots.setCutIn(insertId, { state: 'none', reason: '屏幕插入镜：硬切', at: Date.now() });
  if (k < ms.length - 1) Shots.setCutIn(others[others.length - 1], { state: 'none', reason: '屏幕插入镜之后：硬切回人物', at: Date.now() });
  return { insert: Shots.get(insertId), others: others.map((id) => Shots.get(id)) };
}

// ── 按切点拆镜（总导 12-15：一条片只用一种景别；要切就拆成两镜）──
// 只给本来就要重出的镜用（review-fix 有意见的镜），已过审的选用片不动。切点＝相邻两刻之间是切（isCutBetween）；
// 后一刻写了「同一镜头 / 同一景别 / 同一机位 / 连续 / 接着」的不算切（12-15 空跑两处误判：推近后又写一个景别）。
// 拆出来短于 minSec 秒的一段不单拆，并回相邻一段（前一段优先），那一刻在重写要求里写成推拉。
const SAME_SHOT_RE = /^\s*(同一镜头|同一景别|同一机位|同一机位接着|连续|镜头继续|接着)/;
export function isHardCutMoment(prev, next) {
  if (!next || SAME_SHOT_RE.test(String(next.visual || ''))) return false;
  return isCutBetween(prev, next);
}
/** 纯函数：返回 { cuts:[k…]（在第 k 刻前切）, pieces:[{ from, to, seconds }], merged:[k…]（并回的切点）} 或 null（不用拆）。 */
export function planCutSplit(shot, { minSec = 2 } = {}) {
  const ms = momentsOfShot(shot);
  if (!ms) return null;
  const all = []; for (let k = 1; k < ms.length; k++) if (isHardCutMoment(ms[k - 1], ms[k])) all.push(k);
  let cuts = [...all];
  const piecesOf = (cs) => { const b = [0, ...cs, ms.length]; return b.slice(0, -1).map((from, i) => ({ from, to: b[i + 1], seconds: ms.slice(from, b[i + 1]).reduce((n, m) => n + m.seconds, 0) })); };
  for (;;) {
    const ps = piecesOf(cuts);
    const i = ps.findIndex((p) => p.seconds < minSec);
    if (i < 0 || !cuts.length) break;
    // 短段并回前一段（第一段就并回后一段）：去掉它开头（或结尾）的切点
    cuts = cuts.filter((k) => k !== (i > 0 ? ps[i].from : ps[i].to));
  }
  if (!cuts.length) return null;
  // 台词归属不能丢：有一句台词对不上任何一刻，就不自动拆（交给写稿按规则改成一种景别）
  const lost = lines(shot.dialogue).filter((l) => momentOfLine(ms, l) < 0);
  if (lost.length) return null;
  return { cuts, pieces: piecesOf(cuts), merged: all.filter((k) => !cuts.includes(k)), moments: ms };
}

/**
 * 落库：按切点依次拆（每次用 splitShotManually，原镜作废可恢复、parent_shot_id 串起来）。
 * 返回 { pieces:[shot…]（按镜号）, plan } 或 null。afterEach(splitShot) 给调用方顺延站位表。
 */
export function splitShotAtCuts(projectId, shotId, { nameOf = (id) => (Assets.get(id) || {}).name || '', minSec = 2, afterEach = () => {} } = {}) {
  const shot = Shots.get(shotId);
  if (!shot) return null;
  const plan = planCutSplit(shot, { minSec });
  if (!plan) return null;
  const out = []; let cur = shot;
  for (let i = 0; i < plan.pieces.length - 1; i++) {
    const r = splitShotManually(projectId, cur.id, { at: plan.pieces[i].seconds, nameOf });
    afterEach(cur);
    out.push(r.first); cur = r.second;
  }
  out.push(cur);
  return { pieces: out.map((s) => Shots.get(s.id)), plan };
}

/** 被拆掉的镜 → 现役后代（按镜号），带各自在原镜里的起止秒。没拆过返回 []。 */
export function liveDescendants(projectId, shotId, { shots } = {}) {
  const all = shots || Shots.list(projectId, { includeObsolete: true });
  const kids = new Map(); for (const s of all) if (s.parent_shot_id) { if (!kids.has(s.parent_shot_id)) kids.set(s.parent_shot_id, []); kids.get(s.parent_shot_id).push(s); }
  const live = []; const stack = [...(kids.get(shotId) || [])];
  while (stack.length) { const s = stack.pop(); if (s.status !== 'obsolete') live.push(s); stack.push(...(kids.get(s.id) || [])); }
  live.sort((a, b) => Number(a.idx) - Number(b.idx));
  let t = 0;
  return live.map((s) => { const a = t; t += Number(s.duration) || 0; return { shot: s, start: a, end: t }; });
}
