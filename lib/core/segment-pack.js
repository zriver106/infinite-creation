// 分镜 → 子镜头装段（需求定稿第三节「拆子镜头（技术）」，总导 12-06 定格式：set_storyboard({ segments:[{ no, scene_name, scene, link_state, moments:[...] }] })）。
// 写手只写分镜的时刻列表；这里按技术上限把时刻装成子镜头（shots 一行 = 一次 H3 生成），时刻按顺序变成子镜头的 sub_shots。
// 规则：段数 = 总秒数 ÷ 15 进一位，平均分配；只在时刻之间切；碰到上限多拆一段再平均；屏幕字必见（must_see_kind=screen）单独成插入镜。
// 纯函数，不碰数据库；名字到资产 id 的解析在 tools.js 里做。

import { cutsIn } from './cut-type.js';
import { screenInsertOn } from './screen-insert-switch.js';

export const PACK_LIMITS = { maxSec: 15, charsPerSec: 5.5, maxSpeakers: 2, maxVoices: 3, maxRefImages: 9 };

const arr = (v) => (Array.isArray(v) ? v.filter((x) => x != null && String(x).trim()).map((x) => String(x).trim()) : []);
const lines = (v) => (Array.isArray(v) ? v : String(v || '').split(/\r?\n/)).map((x) => String(x || '').trim()).filter(Boolean);
const speakerOf = (line) => { const m = String(line).match(/^([^：:（(]{1,16})(?:[（(][^）)]*[）)])?\s*[：:]/); return m ? m[1].trim() : ''; };
/** 统一语速字数口径：按行剥离「说话人（可选修饰）：」前缀及空白、换行、标点，只计真实发音字数。 */
export function spokenDialogueChars(dialogue) {
  return lines(dialogue).reduce(
    (n, l) => n + String(l).replace(/^[^：:]{1,24}[：:]/, '').replace(/[\s　，,。.！!？?…、；;：:「」『』“”"'‘’—\-]/g, '').length,
    0,
  );
}
const dialogueChars = (ls) => spokenDialogueChars(ls);

/** 校验分镜和时刻的格式；返回错误列表（空 = 通过）。 */
export function validateSegments(segments) {
  const errs = [];
  if (!Array.isArray(segments) || !segments.length) return ['segments 不能为空'];
  segments.forEach((sg, i) => {
    const at = '第' + (sg && sg.no != null ? sg.no : i + 1) + '个分镜';
    if (!sg || typeof sg !== 'object') { errs.push(at + '不是对象'); return; }
    if (!String(sg.scene_name || '').trim()) errs.push(at + '缺 scene_name');
    if (!String(sg.scene || '').trim()) errs.push(at + '缺 scene');
    if (!Array.isArray(sg.moments) || !sg.moments.length) { errs.push(at + '没有 moments'); return; }
    sg.moments.forEach((m, j) => {
      const mt = at + '第' + (j + 1) + '个时刻';
      if (!m || typeof m !== 'object') { errs.push(mt + '不是对象'); return; }
      const s = Number(m.seconds);
      if (!Number.isInteger(s) || s < 1 || s > 6) errs.push(mt + ' seconds 要是 1–6 的整数（当前 ' + m.seconds + '）');
      if (!String(m.visual || '').trim()) errs.push(mt + '缺 visual');
      const dl = lines(m.dialogue);
      if (dl.some((l) => !speakerOf(l))) errs.push(mt + ' dialogue 每行都要带说话人（「人物：台词」；长句拆到相邻时刻时，续段也必须带原说话人前缀，逐字照抄剧本片段即可通过核验）');
      if (Number.isInteger(s)) {
        const dc = dialogueChars(dl);
        if (dc > s * PACK_LIMITS.charsPerSec) {
          const splitTip = dc > Math.floor(6 * PACK_LIMITS.charsPerSec)
            ? '。若单句剧本台词超过 33 字，请按句内/句末标点拆到相邻两个时刻，且每个时刻都保留原说话人前缀（如「甲：前半句。」「甲：后半句？」），两段正文均原样出自剧本即可通过核验'
            : '（可调长本时刻 seconds 到 6 秒内，或按句内/句末标点拆到相邻两个时刻且每个时刻保留原说话人前缀）';
          errs.push(mt + '台词 ' + dc + ' 字，' + s + ' 秒最多 ' + Math.floor(s * PACK_LIMITS.charsPerSec) + ' 字' + splitTip);
        }
      }
      if (m.must_see && !['screen', 'object'].includes(String(m.must_see_kind || ''))) errs.push(mt + ' must_see_kind 要写 screen 或 object');
      // 屏幕字必见会单独装成 1–2 秒、不带台词的插入镜：这里就拦，报出是哪个分镜哪个时刻（不然装段后才按子镜头编号报超速，写手对不上号）
      // 只在插入镜开关打开时拦（12-13 对账：开关默认关后屏幕字叠在人物镜头上，G-005 让台词或系统声在同一时刻说出来，这里还拦就和规则书打架）
      if (screenInsertOn() && m.must_see && m.must_see_kind === 'screen' && dl.length) errs.push(mt + '是屏幕字必见（must_see_kind=screen），会单独装成 1–2 秒的插入镜、不带台词：把这几句台词挪到前后的人物时刻');
    });
  });
  return errs;
}

/** 给每个时刻补上「这时每人穿什么、什么年龄」（同一章内继承：没写的沿用上一次）。state 跨分镜传递。 */
function withState(moments, state) {
  return moments.map((m) => {
    for (const [who, c] of Object.entries((m && m.costumes) || {})) if (String(c || '').trim()) state.costume[who] = String(c).trim();
    for (const [who, a] of Object.entries((m && m.ages) || {})) if (String(a || '').trim()) state.age[who] = String(a).trim();
    const people = [...new Set([...arr(m.characters), ...arr(m.offscreen)])];
    return { ...m, _people: people, _costume: Object.fromEntries(people.filter((p) => state.costume[p]).map((p) => [p, state.costume[p]])), _age: Object.fromEntries(people.filter((p) => state.age[p]).map((p) => [p, state.age[p]])) };
  });
}

/** 一组时刻装成一段是否守得住上限；返回违反项（空 = 可以）。 */
export function chunkProblems(ms, scene, limits = PACK_LIMITS, opts = {}) {
  const out = [];
  const sec = ms.reduce((n, m) => n + Number(m.seconds || 0), 0);
  if (sec > limits.maxSec) out.push('超过 ' + limits.maxSec + ' 秒');
  const speakers = new Set(); for (const m of ms) for (const l of lines(m.dialogue)) { const s = speakerOf(l); if (s && s !== '旁白') speakers.add(s); }
  if (speakers.size > limits.maxSpeakers) out.push('说话人 ' + speakers.size + ' 个');
  const voices = speakers.size + (ms.some((m) => lines(m.narration).length || lines(m.dialogue).some((l) => speakerOf(l) === '旁白')) ? 1 : 0);
  if (voices > limits.maxVoices) out.push('音色 ' + voices + ' 段');
  const costume = {}; const age = {};
  for (const m of ms) {
    for (const [p, c] of Object.entries(m._costume || {})) { if (costume[p] && costume[p] !== c) out.push(p + ' 一段里换了服装'); costume[p] = c; }
    for (const [p, a] of Object.entries(m._age || {})) { if (age[p] && age[p] !== a) out.push(p + ' 一段里换了年龄'); age[p] = a; }
  }
  const people = new Set(); const props = new Set();
  for (const m of ms) { for (const p of arr(m.characters)) people.add(p); for (const p of arr(m.props)) props.add(p); }
  if (people.size + props.size + (scene ? 1 : 0) > limits.maxRefImages) out.push('参考图 ' + (people.size + props.size + (scene ? 1 : 0)) + ' 张');
  // 这一段写提示词要读的规则合计超预算（too_dense）→ 多切一段（验收 12-06：第 7 段 Q 版 + 系统声 + 心声装在一段，98,197 字 > 92,000）
  if (!out.length && typeof opts.ruleCost === 'function' && ms.length > 1) {
    try { if (opts.ruleCost(pseudoShot(ms, scene))) out.push('要读的规则超预算'); } catch { /* 算不出来不拦 */ }
  }
  return [...new Set(out)];
}

/** 一组时刻装成一段时、给规则书算条件用的近似分镜（名字当 id 用，只看有没有、有几个）。 */
export function pseudoShot(ms, scene) {
  const people = [...new Set(ms.flatMap((m) => [...arr(m.characters), ...arr(m.offscreen)]))];
  return {
    visual: ms.map((m) => String(m.visual || '')).join(' '),
    camera: ms.map((m) => String(m.camera || '')).join('；'),
    dialogue: ms.flatMap((m) => lines(m.dialogue)).join('\n'),
    narration: ms.flatMap((m) => lines(m.narration)).join('\n'),
    sub_shots: subShotsOf(ms),
    character_ids: people, prop_ids: [...new Set(ms.flatMap((m) => arr(m.props)))], scene_ids: scene ? [scene] : [],
    duration: ms.reduce((n, m) => n + Number(m.seconds || 0), 0),
  };
}

// 切点代价：越小越好。台词说完、动作做完（前一刻不连续、后一刻开头不接着说）、镜头平稳的地方好切。
function cutCost(prev, next) {
  let c = 0;
  if (prev && prev.continuous) c += 4;
  if (lines(prev && prev.dialogue).length && lines(next && next.dialogue).length) c += 2;
  if (/推|拉|摇|移|跟|升|降|环绕/.test(String((next && next.camera) || ''))) c += 1;
  return c;
}

/** 一串时刻（中间没有插入镜）分成若干段：先按 ÷15 进一定段数，动态规划找「每段时长接近平均 + 切点代价小 + 守得住上限」的切法，守不住就多一段。 */
export function splitRun(ms, scene, limits = PACK_LIMITS, opts = {}) {
  if (!ms.length) return [];
  const total = ms.reduce((n, m) => n + Number(m.seconds || 0), 0);
  for (let n = Math.max(1, Math.ceil(total / limits.maxSec)); n <= ms.length; n++) {
    const target = total / n;
    // dp[k][i] = 前 i 个时刻分成 k 段的最小代价
    const INF = 1e18;
    const dp = Array.from({ length: n + 1 }, () => new Array(ms.length + 1).fill(INF));
    const from = Array.from({ length: n + 1 }, () => new Array(ms.length + 1).fill(-1));
    dp[0][0] = 0;
    for (let k = 1; k <= n; k++) {
      for (let i = 1; i <= ms.length; i++) {
        for (let j = k - 1; j < i; j++) {
          if (dp[k - 1][j] >= INF) continue;
          const part = ms.slice(j, i);
          if (chunkProblems(part, scene, limits, opts).length) continue;
          const sec = part.reduce((s, m) => s + Number(m.seconds || 0), 0);
          const cost = dp[k - 1][j] + (sec - target) * (sec - target) + (j > 0 ? cutCost(ms[j - 1], ms[j]) : 0);
          if (cost < dp[k][i]) { dp[k][i] = cost; from[k][i] = j; }
        }
      }
    }
    if (dp[n][ms.length] < INF) {
      const out = []; let i = ms.length;
      for (let k = n; k >= 1; k--) { const j = from[k][i]; out.unshift(ms.slice(j, i)); i = j; }
      return out;
    }
  }
  // 单个时刻自己就守不住上限（比如一刻 3 个说话人）：按一刻一段兜底，问题交给存盘检查报出来
  return ms.map((m) => [m]);
}

function subShotsOf(ms) {
  let t = 0;
  return ms.map((m) => {
    const a = t; t += Number(m.seconds || 0);
    const dl = lines(m.dialogue).join(' ');
    return a + '-' + t + 's：' + String(m.visual || '').trim() + (m.camera ? '｜' + String(m.camera).trim() : '') + (dl ? '｜' + dl : '') + (m.must_see && m.must_see_kind === 'object' ? '｜【必见：' + m.must_see + '】特写' : '');
  }).join('\n');
}

function blockingOf(ms) {
  let t = 0; const moves = [];
  for (const m of ms) {
    for (const b of Array.isArray(m.blocking) ? m.blocking : []) if (b && b.move) moves.push({ t, who: String(b.who || ''), move: String(b.move) });
    t += Number(m.seconds || 0);
  }
  const start = (Array.isArray(ms[0] && ms[0].blocking) ? ms[0].blocking : []).filter((b) => b && b.who).map((b) => ({ who: String(b.who), at: String(b.at || ''), facing: String(b.facing || ''), pose: String(b.pose || '') }));
  return { start, moves };
}

/**
 * 把一章的分镜装成子镜头输入（旧 shots 格式 + 计划字段）。
 * @returns {{ shots: object[], plans: { segment_no:number, blocking:object, segment_link:boolean }[], errors: string[] }}
 */
export function packSegments({ chapter, segments }, limits = PACK_LIMITS, opts = {}) {
  const errors = validateSegments(segments);
  if (errors.length) return { shots: [], plans: [], errors };
  const state = { costume: {}, age: {} };
  const shots = []; const plans = [];
  for (const sg of segments) {
    const ms = withState(sg.moments, state);
    // 屏幕字必见单独成段（ui_insert），把时刻串切成几段
    const runs = []; let cur = [];
    for (const m of ms) {
      if (m.must_see && m.must_see_kind === 'screen') { if (cur.length) runs.push({ ms: cur }); cur = []; runs.push({ ms: [m], insert: true }); } else cur.push(m);
    }
    if (cur.length) runs.push({ ms: cur });
    let first = true;
    for (const r of runs) {
      const chunks = r.insert ? [r.ms] : splitRun(r.ms, sg.scene, limits, opts);
      for (const part of chunks) {
        const people = [...new Set(part.flatMap((m) => m._people))];
        const costume = {}; const age = {};
        for (const m of part) { Object.assign(costume, m._costume); Object.assign(age, m._age); }
        const sec = part.reduce((n, m) => n + Number(m.seconds || 0), 0);
        const dlText = part.flatMap((m) => lines(m.dialogue)).join('\n');
        const narText = part.flatMap((m) => lines(m.narration)).join('\n');
        if (r.insert && (dlText || narText)) {
          errors.push('第' + (sg.no != null ? sg.no : '?') + '个分镜屏幕字插入镜（ui_insert）无配音轨，不能带台词或旁白：请把台词/旁白移到相邻人物时刻（若要同画面边说边看，请去掉 must_see_kind=screen 或改用人物镜）');
          continue;
        }
        const shot = {
          chapter,
          scene_name: String(sg.scene_name || ''),
          scenes: [String(sg.scene || '')].filter(Boolean),
          characters: people,
          costumes: [...new Set(Object.values(costume))],
          ages: [...new Set(Object.values(age))],
          props: [...new Set(part.flatMap((m) => arr(m.props)))],
          dialogue: dlText,
          narration: narText,
          visual: r.insert ? '插入：' + String(part[0].must_see) + '。' + String(part[0].visual || '') : part.map((m) => String(m.visual || '').trim()).join(' '),
          camera: part.map((m) => String(m.camera || '').trim()).filter(Boolean).join('；'),
          sub_shots: r.insert ? subShotsOf(part.map((m) => ({ ...m, seconds: Math.min(Math.max(Number(m.seconds) || 1, 1), 2) }))) : subShotsOf(part),
          duration: r.insert ? Math.min(Math.max(sec, 1), 2) : sec,
          mode: r.insert ? 'ui_insert' : '',
          // 分镜第一段以写手标的 link_state 为准；没标的留空，存盘后按剧本【衔接】自动判（跨集看上一章【衔接→下一集】）
          link_state: first
            ? (sg.link_state && sg.link_state.state ? sg.link_state : undefined)
            : (r.insert ? { state: '无需衔接', reason: '屏幕字插入镜' } : (cutsIn(part[0]) ? { state: '无需衔接', reason: '本镜以切镜开头，不接上一镜尾帧' } : { state: '衔接首帧', reason: '同一分镜内连续（系统装段）' })),
        };
        shots.push(shot);
        plans.push({ segment_no: Number(sg.no) || 0, blocking: blockingOf(part), segment_link: !first });
        first = false;
      }
    }
  }
  if (errors.length) return { shots: [], plans: [], errors };
  return { shots, plans, errors: [] };
}
