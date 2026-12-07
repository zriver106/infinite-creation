// too_dense 自动拆段（总导 12-06）：写提示词时某一段要读的规则超预算，系统在这一段内部、时刻之间找切点拆成两段
// （后一段是新 shot，衔接首帧），然后接着写，不再报回去等人。只动这一段：同一场别的段不作废、不改。
// 这一段的时刻按 sub_shots 一行一个时刻拆（segment-pack 写的「a-bs：画面｜机位｜台词」格式）。
import { Shots } from './index.js';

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
export function splitTooDenseShot(projectId, shot, ruleCost) {
  if (shot.video_path || String(shot.status) === 'done') return null;
  const plan = planSplit(shot, ruleCost);
  if (!plan) return null;
  const { A, B, dl } = plan;
  const binds = {};
  for (const k of ['character_ids', 'scene_ids', 'prop_ids', 'costume_ids', 'age_ids', 'audio_ids']) binds[k] = shot[k] || [];
  Shots.update(shot.id, { visual: A.visual, camera: A.camera, sub_shots: A.sub_shots, dialogue: dl.a.join('\n'), duration: A.duration, video_prompt: '' });
  const second = Shots.insertAt(projectId, shot.chapter, Number(shot.idx) + 1, {
    scene_name: shot.scene_name, visual: B.visual, camera: B.camera, sub_shots: B.sub_shots, dialogue: dl.b.join('\n'), narration: '',
    duration: B.duration, resolution: shot.resolution, aspect_ratio: shot.aspect_ratio, mode: '', ...binds,
  });
  Shots.setPlanFields(second.id, { segment_no: Number(shot.segment_no) || 0, blocking: shot.blocking || '', pending_names: shot.pending_names || '' });
  Shots.setCutIn(second.id, { state: 'head', reason: '规则超预算自动拆段，和上一段是同一段连续', auto: true, at: Date.now() });
  return { first: Shots.get(shot.id), second: Shots.get(second.id) };
}
