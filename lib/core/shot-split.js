// too_dense 自动拆段（总导 12-06）：写提示词时某一段要读的规则超预算，系统在这一段内部、时刻之间找切点拆成两段
// （后一段是新 shot，衔接首帧），然后接着写，不再报回去等人。只动这一段：同一场别的段不作废、不改。
// 这一段的时刻按 sub_shots 一行一个时刻拆（segment-pack 写的「a-bs：画面｜机位｜台词」格式）。
import { Shots, Assets } from './index.js';

const LINE_RE = /^\s*(\d+)\s*-\s*(\d+)\s*s\s*[：:]\s*(.*)$/;
const lines = (v) => String(v || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

/** sub_shots → 时刻 [{ a, b, seconds, visual, camera, text }]；格式不对返回 null。 */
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
function splitDialogue(shot, msA) {
  const body = (l) => l.replace(/^[^：:]{1,24}[：:]/, '').replace(/\s+/g, '');
  const inA = (l) => msA.some((m) => m.text.replace(/\s+/g, '').includes(body(l).slice(0, 12)));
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
  return { at: cut, points, A: halfShot(shot, msA, dl.a), B: halfShot(shot, msB, dl.b), dl, hardCut: /^\s*直接切/.test(msB[0].visual || '') };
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
    ? { state: 'none', reason: '手动拆镜：后一半第一刻写了直接切', at: Date.now() }
    : { state: 'head', reason: '手动拆镜：和上一镜是同一分镜连续', at: Date.now() });
  if (shot.first_frame_source) {
    Shots.setFrameAnchor(first.id, {
      first_frame_source: shot.first_frame_source, first_frame_path: shot.first_frame_path || '',
      first_frame_from_shot_id: shot.first_frame_from_shot_id || '', first_frame_from_video_id: shot.first_frame_from_video_id || '',
    });
  }
  return { original, first: Shots.get(first.id), second: Shots.get(second.id), at: plan.at, points: plan.points };
}
