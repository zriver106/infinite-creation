// 首尾帧控制（总导 11-28 批，第一批 S1/S2/S3/S4 最小版/S5/S6）：一镜从「机位落位」到「首尾帧挂上槽位」的编排。
//   S1 planRig：LLM 读镜头说明 + 场景母本（门窗、工位/座位、站位点）→ camera_rig；validateRig 校验，不过带错误重写一次。
//   S2 renderRig（lib/core/scene-render.js）：首尾灰模 + 深度 + 线稿。
//   S3 generateKeyframe（lib/core/keyframe-gen.js）：结构控制 + 人物定妆参考出首/尾帧候选。
//   S4 reviewKeyframe（./keyframe-review.js）：五条审图，最小版只给结论。
//   S5 审过 → setUploadedFrame：首/尾帧挂到分镜槽位，出片时走现成的 MiniMaxH3AddGuide 锚定（参考图、音色照带）。
//   S6 承接上一镜 22 帧时：承接占第 0 帧，机位只出尾帧、只挂尾帧；首机位要接上上一镜尾机位（validateRig prevRig）。
import fs from 'node:fs';
import { Shots, Assets, Projects, resolveProjectPath } from '../core/index.js';
import { getSceneMaster, sceneMasterForAsset } from '../core/scene-master.js';
import { rigOf, keyframeReviewOf, validateRig, anchorsFor, hfovOf, yawDelta, bearing, angleOf, wallSlots } from '../core/camera-rig.js';
import { transitionOfShot } from '../core/shot-transition.js';
import { fixedActorChanges, blockingAtEndpoint } from '../core/actor-end-state.js';
import { withRigBackground } from '../core/rig-background.js';
import { renderRig } from '../core/scene-render.js';
import { generateKeyframe } from '../core/keyframe-gen.js';
import { generateH3Keyframe, h3ReferenceIntegrity } from '../core/keyframe-h3.js';
import { setUploadedFrame } from '../core/first-frame.js';
import { extractJson } from '../core/llm.js';
import { brainChat } from './brain.js';
import { reviewKeyframe } from './keyframe-review.js';
import { compileKeyframeBrief } from './keyframe-brief.js';
import { finishText, openingDetailNote, featureNote, spaceParagraph, personFacing, personOrientationFacing } from '../core/scene-mv.js';
import { keyframeMomentContext, keyframeTextRule } from '../core/keyframe-context.js';
import { acceptedKeyframeSceneBase } from '../core/keyframe-scene-base.js';
import { blockingForShot, blockingBrief, rigPeopleFromBlocking, completeFixedActorRig, rigBlockingErrorsBeforeCompletion, withBlockingValidation } from '../core/blocking.js';
import { leadInContext } from './lead-in-ctx.js';
import { imageFingerprint } from '../core/person-board-layout.js';
import { uiMasterOf } from '../core/ui-master.js';
import { uiCamera, uiShotSignature } from '../core/ui-projection.js';

const arr = (v) => (Array.isArray(v) ? v : []);

/** 这一镜属于哪个场景母本：绑定的场景资产里第一个挂了母本的。 */
export function sceneMasterOfShot(projectId, shot) {
  for (const aid of arr(shot.scene_ids)) {
    const m = sceneMasterForAsset(projectId, aid);
    if (m) return m;
  }
  return null;
}

/** 母本压缩成给 LLM 看的摘要（门窗、分区、工位/办公室、固定物、座位、站位点）。 */
export function masterBrief(M) {
  const b = { scene_id: M.scene_id, name: M.name, room: M.room, openings: arr(M.openings).map((o) => ({ id: o.id, name: o.name, side: o.side, kind: o.kind, from: o.from, to: o.to })), zones: arr(M.zones).map((z) => ({ id: z.id, name: z.name, x0: z.x0, y0: z.y0, x1: z.x1, y1: z.y1 })) };
  if (M.workstations) b.workstations = { desk: M.workstations.desk, rows: M.workstations.rows, cols: M.workstations.cols, seating_rule: M.workstations.seating_rule, id_rule: M.workstations.id_rule };
  if (M.office) b.office = { id: M.office.id, name: M.office.name, x0: M.office.x0, y0: M.office.y0, x1: M.office.x1, y1: M.office.y1, door: M.office.door, furniture: M.office.furniture };
  b.items = arr(M.items).slice(0, 40).map((it) => ({ id: it.id, name: it.name, center: it.center, box: it.box }));
  const seats = arr(M.seats);
  if (seats.length) b.seats = seats.slice(0, 120).map((s) => ({ id: s.id, at: s.at, yaw: s.yaw }));
  const sp = M.source_doc && (M.source_doc['站位点'] || M.source_doc['站位']);
  if (sp) b.standing_points = Array.isArray(sp) ? sp.slice(0, 60) : sp;
  return b;
}

/** 这一镜的剧中人物：名字 + 定妆图（有服装资产用服装图）+ 服装描述。 */
export function castOfShot(projectId, shot) {
  const assets = Assets.list(projectId);
  const out = [];
  for (const cid of arr(shot.character_ids)) {
    const ch = assets.find((a) => a.id === cid);
    if (!ch) continue;
    const cos = assets.find((a) => a.category === 'costume' && a.parent_id === ch.id && arr(shot.costume_ids).includes(a.id));
    const img = (cos && cos.image_path) || ch.image_path || '';
    out.push({ id: ch.id, name: ch.name, identity_description: ch.description || '', desc: (cos && (cos.description || cos.name)) || ch.description || '', refAbs: img ? resolveProjectPath(projectId, img) : '' });
  }
  return out;
}

export function planPrompt(shot, brief, cast, { prevRig = null, leadIn = false, angle = '' } = {}) {
  const transition = transitionOfShot(shot);
  const isCut = transition.type === 'cut';
  const motionRule = isCut
    ? '本镜明确一次剪辑硬切：first 是切前开场机位，last 是切后最终机位且不得为 null；两端不代表连续运镜，不要求中间移动路径。各段按原分镜取景，不新增段内运镜。'
    : '只有分镜明确要求运镜时才设置首尾位移，幅度按原分镜，不超过允许范围；固定镜头没有人物起止状态变化时 last 设 null，有坐下、转身等明确末状态时 last 与 first 的全部相机参数相同，只改变人物末态和 desc，禁止为凑距离新增推拉、平移或转向。';
  return [
    '把下面这一镜落到场景母本的坐标里，给出首帧、尾帧两个机位和画面里每个剧中人物的位置。',
    transition.review_note || '',
    '坐标：米，X 东、Y 北；朝向一律用罗盘角：0＝北、90＝东、180＝南、270＝西（和母本 seats.yaw 一致）。',
    '可见性：人物在画内不代表脸可见；双人对话、共同反应要让所需人物的头部视线错开，避免从一人身后沿同一直线拍另一人。只调整机位、高度或焦段，不挪站位表人物。遮挡提示是代理几何风险，过肩等有意遮挡需结合分镜说明核对。',
    '规则：① 机位照镜头说明来，朝哪边拍、画左画右有什么都要对得上；把镜头说明里写到的方位关系写进 expect（例如经理室应在画左：{"at":[经理室中心x,y],"side":"left","in":"' + (isCut ? 'first' : 'both') + '","note":"经理室"}；镜头背后的窗写 side:"behind"）。② ' + motionRule + '③ 机位不能卡在桌子、隔断、人身上，离墙至少 0.25 米；坐着拍人眼高约 1.2–1.45，站着约 1.5–1.65；焦段 24–50。④ people 只列剧中人物（role 写人物名，pose sit/stand，yaw 是身体占位的粗基准朝向，不代替独立头转或眼神目标；本人左右手与接触动作按当前端点说明，不从中性方块臂推断），背景人物由站位表 crowd/empty 与母本处理，不在这里推测其人数、身份或着装。人在首尾两帧位置不同（走动）就列两条，分别加 only:"first" / only:"last"；列出来的人在那一帧必须拍得到（校验会核水平视场），真要不入画的加 offscreen:true。expect 的 side 只能是 left / right / center / behind。⑤ first.desc / last.desc 各写一句这一刻的画面（谁在哪、在干什么、道具在哪）。',
    leadIn ? '本镜承接上一镜末尾 22 帧：first 必须等于上一镜的尾机位：' + JSON.stringify(prevRig && prevRig.last) : '',
    '⑥ 机位高度、俯仰、焦段一律按分镜写的景别和角度来，禁止默认平视：俯拍 / 俯视 → 机位 2.0–2.6 米（不超过层高减 0.2）、pitch −20 到 −45；仰拍 / 仰视 → 机位 0.5–1.1 米、pitch +10 到 +25；平视 → pitch −3 到 +3；荷兰角写 roll（±5–15）。特写 → 焦段 50–85、离主体 0.8–1.5 米；近景 → 35–50；中景 → 28–35；全景 / 远景 → 18–24。推拉的镜头 first 是起点、last 是终点。画面要包含人物站位所在的那一块，不是只拍大全景。' + (angle ? '本镜分镜角度：' + ({ high: '俯拍', low: '仰拍', eye: '平视' }[angle]) + '，first/last 都写 "angle":"' + angle + '"。' : ''),
    '可选orientation是单镜端点的显式表演契约：{torso_yaw?,head_yaw?,gaze?:{role,part:"face"},basis}。yaw仍是身体/下身基准，上身和头角度分别是世界罗盘角；gaze只是目标，绝不从看向目标自动计算或覆盖body/head角。仅保留已有核定字段及依据，不能擅自编角度；{}明确清空，首尾分别记录。不宣称坐姿膝足自然性已由粗模验证。',
    '只输出 JSON：{"scene_id":"' + brief.scene_id + '","first":{"pos":[x,y],"eye":1.4,"yaw":0,"pitch":-5,"lens_mm":28,"desc":"…"},"last":{…}|null,"people":[{"x":0,"y":0,"yaw":0,"pose":"sit","role":"人物名","only":"last"}],"expect":[…],"note":"落位依据"}',
    '镜头：第' + shot.idx + '镜；机位：' + (shot.camera || '') + '；画面：' + (shot.visual || '') + (shot.sub_shots ? '；分镜：' + (typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots)).slice(0, 2000) : '') + (shot.dialogue ? '；台词：' + String(shot.dialogue).slice(0, 600) : ''),
    '剧中人物：' + (cast.map((c) => c.name).join('、') || '无'),
    '场景母本：' + JSON.stringify(brief),
  ].filter(Boolean).join('\n');
}

/** S6：本镜是否承接上一镜 22 帧（以及上一镜的机位）。 */
export function leadInOf(projectId, shot, cfg) {
  if (transitionOfShot(shot).type === 'cut') return { on: false, prev: null, prevRig: null };
  let lc = null;
  try { lc = leadInContext(projectId, shot); } catch { lc = null; }
  const dec = lc && lc.decision;
  let on = !!(dec && dec.on);
  if (on && dec.mode === 'auto' && cfg && cfg.generation && cfg.generation.leadInAuto === false) on = false;
  return { on, prev: lc && lc.prev, prevRig: on && lc && lc.prev ? rigOf(lc.prev) : null };
}

export async function planRig(ctx, shotId, deps = {}) {
  const chat = deps.brainChat || brainChat;
  const shot = Shots.get(shotId);
  if (!shot) throw new Error('分镜不存在');
  const transition = transitionOfShot(shot);
  const sm = sceneMasterOfShot(ctx.projectId, shot);
  if (!sm) throw new Error('第' + shot.idx + '镜绑的场景没有空间母本，不能落机位（先补母本，或照原来的参考图流程出）');
  const M = sm; const brief = masterBrief(M); const cast = castOfShot(ctx.projectId, shot);
  const li = leadInOf(ctx.projectId, shot, ctx.cfg);
  const angle = transition.type === 'cut' ? '' : angleOf((shot.camera || '') + ' ' + (shot.visual || ''));
  // 站位表（总导 11-28：人物位置唯一数据来源）：有表就把表给 LLM，落完机位后人物一律按表重填，LLM 只管机位
  const bk = blockingForShot(ctx.projectId, shot);
  const bkText = (bk ? '\n' + blockingBrief(bk) + '\npeople 照站位表填（系统会按表重填，你只要保证机位把本镜有戏的人拍进来）。' : '')
    + (fixedActorChanges(shot, bk?.people).length ? '\n本镜是固定相机的人物状态变化：first 与 last 的 pos/eye/yaw/pitch/roll/lens_mm 完全一致；分别描述起始和动作完成后的末态，人物用 only:first/last，不用新增运镜或切镜来表现坐下/转身。' : '')
    + (transition.type === 'cut' ? '\n本分镜已明确声明一次剪辑硬切，切点为 ' + transition.at_seconds + ' 秒。first 只描述切前开场机位，last 只描述切后最终机位且不得为空；两端不是连续运镜，不套用首尾位移/转角规则，仍须分别符合场景、人物和景别。不要挪动演员来连接两个机位；不要增加切点。expect 必须明确 in:first 或 in:last，只要求对应段应出现的人与物，不强迫绑定角色两段都入画。系统按所属分镜固定 transition。' : '');
  let msgs = [{ role: 'system', content: '你是短剧摄影指导，负责把文字机位落到场景坐标。只输出 JSON。' }, { role: 'user', content: planPrompt(shot, brief, cast, { prevRig: li.prevRig, leadIn: li.on && !!li.prevRig, angle }) + bkText }];
  let rig = null; let v = null; let planningFeedback = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await chat(ctx.cfg, msgs, { json: true, temperature: 0.2, maxTokens: 2500 });
    try { rig = extractJson(r.content || ''); } catch (e) { rig = null; v = { ok: false, errors: [e.message], warnings: [] }; }
    if (rig) {
      rig.transition = transition.type === 'cut' ? transition : { type: 'continuous' };
      rig.scene_id = rig.scene_id || M.scene_id; if (angle) rig.angle = angle;
      if (bk && rig.first) { rig.people = rigPeopleFromBlocking(bk, rig); rig.blocking = { chapter: shot.chapter, scene: bk.scene, shots: bk.shots }; }
      rig = completeFixedActorRig(shot, rig, bk);
      v = withBlockingValidation(validateRig(M, rig, { prevRig: li.on ? li.prevRig : null, shot }), bk, rig);
      // 本镜绑定的人物在站位表里有位置、却不在画里：让 LLM 改机位（人物位置不动）
      if (bk && v) {
        const inPeople = new Set((rig.people || []).filter((p) => !p.edge).map((p) => p.role));
        const miss = cast.map((c) => c.name).filter((n) => bk.people.some((p) => p.role === n) && !inPeople.has(n));
        if (miss.length) v = { ...v, ok: false, errors: [...(v.errors || []), '本镜有戏的人不在画里：' + miss.join('、') + '（他们的位置按站位表不能动，请转机位、退远或换焦段把人拍进来）'] };
      }
    }
    const hiddenCast = (v?.occlusions || []).filter((o) => cast.some((c) => c.name === o.role));
    planningFeedback = [...hiddenCast.map((o) => (o.frame === 'first' ? '首帧' : '尾帧') + '：' + o.role + '的头中心被' + o.by.join('、') + '遮挡；调整机位让必要人物可见，不改人物站位'), ...(v?.expect_visibility || []).map((e) => (e.frame === 'first' ? '首帧' : '尾帧') + '：明确要求入画的' + e.note + '未安全入画；按逐帧要求调整机位，不能以另一帧已入画代替')];
    if (v && v.ok && !planningFeedback.length) break;
    const feedback = [...(v?.errors || []), ...planningFeedback];
    msgs = msgs.concat([{ role: 'assistant', content: JSON.stringify(rig) }, { role: 'user', content: '机位检查有以下问题，修改后输出完整 JSON（遮挡是代理几何风险，不代表已做图像验收）：\n' + (feedback.length ? feedback.join('\n') : '读不出 JSON') }]);
  }
  if (transition.review_needed) planningFeedback.push(transition.review_note);
  rig = { ...(rig || {}), planned_at: Date.now(), validation: v, planning_review_needed: !v?.ok || planningFeedback.length > 0, planning_feedback: planningFeedback };
  Shots.setRigFields(shotId, { camera_rig: rig });
  return { rig, validation: v, lead_in: li.on };
}

/** 母本门窗 → 「窗只在哪面墙」一句（试点：模型爱在实墙上补落地窗）。 */
export function wallsNote(M) {
  const sides = { north: '北', south: '南', east: '东', west: '西' };
  const win = new Set(); const doors = new Set();
  for (const o of arr(M.openings)) {
    const side = o.side || ''; if (!sides[side]) continue;
    if (o.kind === 'window' || /窗|幕墙/.test(o.name || '')) win.add(side); else doors.add(side);
  }
  const solid = Object.keys(sides).filter((k) => !win.has(k));
  const en = { north: 'north', south: 'south', east: 'east', west: 'west' };
  // 门按墙列出来，玻璃门写明「通走廊、看不到室外」（试点：灰模里玻璃门和窗同色，模型把玻璃门画成了看得见城市的窗）
  const doorTxt = arr(M.openings).filter((o) => sides[o.side] && !(o.kind === 'window' || /窗|幕墙/.test(o.name || '')))
    .map((o) => (/玻璃|glass/i.test((o.name || '') + (o.detail || '')) ? 'a black-framed glass door' : 'a solid door') + ' on the ' + en[o.side] + ' wall');
  return (win.size ? 'Windows exist only on the ' + [...win].map((k) => en[k]).join(' and ') + ' wall' + (win.size > 1 ? 's' : '') + '. ' : 'This room has no windows at all. ')
    + (solid.length ? 'The ' + solid.map((k) => en[k]).join(', ') + ' wall' + (solid.length > 1 ? 's are' : ' is') + ' solid painted wall with no window and no glass to the outside. ' : '')
    + (doorTxt.length ? 'Doors: ' + doorTxt.join('; ') + '; a glass door opens onto an indoor corridor, never onto an outdoor view. Doors only where the control lines draw a door.' : '');
}

/**
 * 按机位算「这一张画面里每面墙在哪一侧、是什么墙」（多视角空镜实测：只写「窗只在北墙」不够，模型照样把画左的东墙画成落地窗；
 * 按画面方位逐面写清楚才压得住）。cam：{ pos:[x,y], yaw（罗盘角）, lens_mm }。
 */
export function viewNote(M, cam) {
  if (M.exterior) return '';   // 室外场景没有四面墙
  const R = M.room || {}; const hf = hfovOf(cam.lens_mm || 28) / 2;
  const mid = { north: [(R.x0 + R.x1) / 2, R.y1], south: [(R.x0 + R.x1) / 2, R.y0], east: [R.x1, (R.y0 + R.y1) / 2], west: [R.x0, (R.y0 + R.y1) / 2] };
  const isWin = (o) => o.kind === 'window' || /窗/.test(o.name || '');
  const txt = (o) => String(o.name || '') + ' ' + String(o.detail || '');
  // 沿墙的通高玻璃幕墙（母本里记成固定物）：box 贴着这面墙
  const near = (b, side) => {
    const m = 0.8;
    // 要「薄、沿着这面墙」才算这面墙的幕墙：南墙幕墙两头碰到东西墙，不能把东西墙也算成幕墙（大堂 O1/O2/O4 东西墙被画成整面玻璃）
    const thin = side === 'north' || side === 'south' ? Math.abs(b[4] - b[1]) < 1.0 : Math.abs(b[3] - b[0]) < 1.0;
    if (!thin) return false;
    return side === 'north' ? Math.max(b[1], b[4]) > R.y1 - m : side === 'south' ? Math.min(b[1], b[4]) < R.y0 + m : side === 'east' ? Math.max(b[0], b[3]) > R.x1 - m : Math.min(b[0], b[3]) < R.x0 + m;
  };
  const curtain = (side) => arr(M.items).some((it) => /幕墙/.test(it.name || '') && Array.isArray(it.box) && near(it.box, side));
  // 门在这面墙上的位置（「南墙正中」「东头」）：门画到别处时模型会挪（大堂 O1 把旋转门画到东侧玻璃边）
  const along = (o) => {
    const lo = o.side === 'north' || o.side === 'south' ? R.x0 : R.y0; const hi = o.side === 'north' || o.side === 'south' ? R.x1 : R.y1;
    const t = ((Number(o.from) + Number(o.to)) / 2 - lo) / ((hi - lo) || 1);
    const ends = o.side === 'north' || o.side === 'south' ? ['west', 'east'] : ['south', 'north'];
    return t < 0.33 ? ' near the ' + ends[0] + ' end of that wall' : t > 0.67 ? ' near the ' + ends[1] + ' end of that wall' : ' in the middle of that wall';
  };
  const doorDesc0 = (o) => {
    const t = txt(o);
    if (/旋转门|正门|主入口/.test(t) && arr(M.items).some((it) => /旋转门/.test(it.name || ''))) return 'the main entrance with a glass revolving door';
    if (/玻璃|glass/i.test(t)) return 'a dark-framed glass door' + (/走廊|电梯厅|通道|室内/.test(t) ? ' to an indoor corridor (no outdoor view through it)' : '');
    if (/木|软包/.test(t)) return 'a wooden door';
    return 'a door';
  };
  const doorDesc = (o) => doorDesc0(o) + (Number.isFinite(Number(o.from)) && Number.isFinite(Number(o.to)) ? along(o) : '');
  const desc = (side) => {
    const os = arr(M.openings).filter((o) => o.side === side);
    if (os.some(isWin)) return 'a wall of floor-to-ceiling windows with the city outside';
    const doors = os.filter((o) => !isWin(o)).map(doorDesc);
    if (curtain(side)) return 'a full-height glass curtain wall' + (doors.length ? ' with ' + doors.join(' and ') : '');
    return 'a solid wall with no window at all' + (doors.length ? ', only ' + doors.join(' and ') : '');
  };
  const pos = (d) => (d < -hf * 0.33 ? 'on the left of the frame' : d > hf * 0.33 ? 'on the right of the frame' : 'straight ahead in the background');
  const SLOT_EN = { left: 'on the left of the frame', right: 'on the right of the frame', back: 'straight ahead in the background' };
  const slots = wallSlots(M, cam);   // 沿墙取点判断（按中点判断时，角落机位会把背后的窗墙说成在画左）
  const parts = []; const unseen = [];
  for (const side of ['north', 'south', 'east', 'west']) {
    if (!SLOT_EN[slots[side]]) { unseen.push(side); continue; }
    parts.push('The ' + side + ' wall, ' + SLOT_EN[slots[side]] + ', is ' + desc(side) + '.');
  }
  if (unseen.length) parts.push('The ' + unseen.join(' and ') + ' wall' + (unseen.length > 1 ? 's are' : ' is') + ' out of view and never appear' + (unseen.length > 1 ? '' : 's') + ' in this picture.');
  const off = M.office;
  if (off) {
    const c = [(off.x0 + off.x1) / 2, (off.y0 + off.y1) / 2]; const d = yawDelta(cam.yaw, bearing(cam.pos, c));
    const inside = cam.pos[0] > off.x0 && cam.pos[0] < off.x1 && cam.pos[1] > off.y0 && cam.pos[1] < off.y1;
    if (!inside && Math.abs(d) <= hf + 8) parts.push("The black-framed glass manager's office is " + pos(d) + '; behind its glass there are only its own solid painted walls, never a window or an outdoor view.');
    else if (!inside) parts.push("The glass manager's office is out of view: there is no glass room anywhere in this picture.");
  }
  return parts.join(' ');
}

const where = (u) => (u == null ? '' : u < 0.36 ? 'on the left of the frame' : u > 0.64 ? 'on the right of the frame' : 'in the middle of the frame');

// Keep each visible person's assignment together. Character descriptions may
// mention an older outfit, so current costume evidence takes precedence.
const castAppearanceEvidence = (c) => c.name + ': ' + (c.pose === 'stand' ? 'standing' : 'seated') + ' ' + where(c.u)
  + '; identity/body/gender evidence (not an override of current wardrobe): ' + (c.identity_description || 'unspecified; do not guess')
  + '; current wardrobe for this same person: ' + (c.desc || 'unspecified; follow current endpoint evidence, do not invent') + '.';

/** Full review always resolves every bound identity, including a partly visible
 * edge actor whose head-centre is absent from renderer metadata. */
export function reviewCastOfShot(projectId, shot) {
  const assets = Assets.list(projectId);
  const names = new Set();
  return [...new Set(arr(shot.character_ids))].map((id) => {
    const actor = assets.find((a) => a.id === id && a.category === 'character');
    if (!actor || names.has(actor.name)) throw new Error('本镜人物身份绑定缺失或同名歧义，不能猜审图参考');
    names.add(actor.name);
    const costumes = assets.filter((a) => a.category === 'costume' && a.parent_id === id && arr(shot.costume_ids).includes(a.id));
    if (costumes.length > 1) throw new Error('本镜当期服装绑定有歧义：' + actor.name);
    const ref = costumes.length ? costumes[0] : actor;
    const refAbs = ref.image_path ? resolveProjectPath(projectId, ref.image_path) : '';
    if (!refAbs || !fs.existsSync(refAbs) || !fs.statSync(refAbs).isFile()) throw new Error('本镜当期身份/服装参考缺失，不能回退基础人像：' + actor.name);
    return { id, name: actor.name, identity_description: actor.description || '', desc: ref.description || ref.name || '', refAbs };
  });
}

/** One authoritative endpoint context for generation reviews and review-only
 * local candidates. Reference coverage is not a demand to add offscreen people. */
export function buildKeyframeReviewContext({ projectId, shot, rig, master: M, blocking, rendered, which, cast = reviewCastOfShot(projectId, shot) }) {
  const meta = rendered.meta?.[which] || {};
  const seen = arr(meta.people_in_frame);
  const endpointPeople = arr(rig.people).filter((p) => p.role && p.role !== 'bg' && (!p.only || p.only === which));
  const castHere = cast.filter((c) => seen.some((p) => p.role === c.name)).map((c) => ({ ...c, u: seen.find((p) => p.role === c.name)?.u, pose: endpointPeople.find((p) => p.role === c.name)?.pose }));
  const props = [...new Set(arr(shot.prop_ids))].map((id) => Assets.get(id)).filter((a) => a && a.project_id === projectId).map((a) => a.name + (a.description ? '：' + a.description : ''));
  const view = [viewNote(M, rig[which]), openingDetailNote(M, rig[which]), featureNote(M, rig[which])].filter(Boolean).join(' ');
  const spatial = spaceParagraph(M, rig[which], { people: endpointPeople, blocking: blockingAtEndpoint(blocking, which), angle: rig[which]?.angle || '' }).zh;
  const sceneContext = keyframeMomentContext({ shot, which, moment: rig[which]?.desc || '', master: M, props, view, spatial, armContacts: arr(meta.arm_contacts), orientations: arr(meta.orientations) })
    + (castHere.length ? '\n本端画内具名人物映射（逐人绑定位置、姿态、身份体型性别依据与当期服装；身份描述中的旧服装不覆盖当期服装）：\n' + castHere.map(castAppearanceEvidence).join('\n') : '')
    + '\n全部绑定身份参考用于核对实际可见人物（含画边局部），不是要求所有绑定者入画；画外人物不得因有参考图被添入。'
    + (M.scene_notes ? '\n场景母本补充设计：' + (typeof M.scene_notes === 'string' ? M.scene_notes : JSON.stringify(M.scene_notes)) : '');
  return { which, grayAbs: resolveProjectPath(projectId, rendered[which].gray), openings: arr(M.openings).map((o) => (o.name || o.id) + '（' + (o.side || '') + (o.kind ? '，' + o.kind : '') + '）'), costumes: cast, props, sceneContext, people: seen.filter((p) => p.role !== 'bg'), sceneName: M.name };
}

/** 关键帧提示词：画风 + 场景 + 这一刻 + 每个剧中人物「在画面哪儿、长得像第几张参考、穿什么」+ 墙和窗 + 桌面 / 人数禁令。 */
export function keyframePrompt({ style = '', sceneName = '', desc = '', cast = [], walls = '', generic = false, sceneMaster = {}, sceneContext = '' }) {
  return [
    'Still frame from a high-end Chinese drama, ' + (style || 'realistic 3D CG render, realistic human proportions, real-world materials and lighting, subtle stylization') + '.',
    sceneName ? 'Location: ' + sceneName + '.' : '',
    desc ? 'This moment: ' + desc : '',
    ...(generic
      ? cast.map(castAppearanceEvidence)
      : cast.map((c, i) => c.name + ' is the ' + (c.pose === 'stand' ? 'standing' : 'seated') + ' person ' + where(c.u) + ' in that assigned layout slot; this person has exactly the face, hair and outfit of reference image ' + (i + 1) + (c.desc ? ': ' + c.desc : '') + '. Nobody else wears this outfit.')),
    !generic && cast.length > 1 ? 'Never swap outfits: each person keeps only their own reference outfit.' : '',
    generic ? 'These are specific named people, not interchangeable anonymous placeholders. Their identity likeness will be refined from references later, but their gender, body type, current outfit, pose and assigned frame position must already match now. Current wardrobe overrides any older clothing in identity descriptions; proxy colors do not define wardrobe. Keep each person and their own outfit together, never swap or duplicate people.' : '',
    'Every other figure follows the supplied scene and narrative evidence without an assumed occupation, gender, age or dress code. Preserve its floor/seat position, standing/seated state and rough proxy heading; detailed head, eye and hand actions follow this endpoint source. Keep the same world occupants and natural occlusion, including partial edge figures; never duplicate an occluded person to make a face visible. Do not invent a uniform or replace a specified outfit.',
    sceneContext || walls,
    !sceneContext && finishText(sceneMaster) ? 'Authoritative location materials and finish: ' + finishText(sceneMaster) + '.' : '',
    'Furniture and table surfaces contain only the props specified for this moment and location. Do not add props from an unrelated kind of room.',
    'Keep fixed walls, furniture, openings and every person\'s floor/seat anchor in the supplied layout; never mirror or re-seat the world to improve the composition. Detailed anatomy and authored limb actions are not cuboid outlines. ' + keyframeTextRule,
  ].filter(Boolean).join(' ');
}

/** 分步第二步：在一个剧中人物的占位框里只画他自己（只给他一张参考，不可能和别人对调）。 */
export function personPrompt(c, style = '', sceneContext = '', { identityImage = 1, fullFrame = false } = {}) {
  return [
    'Still frame from a high-end Chinese drama, ' + (style || 'realistic 3D CG render, realistic human proportions, real-world materials and lighting, subtle stylization') + '.',
    'The only person to edit is ' + c.name + ', ' + (c.pose === 'stand' ? 'standing' : 'seated') + ', with exactly the face, hair and outfit of reference image ' + identityImage + (c.desc ? ' (' + c.desc + ')' : '') + '. Other people or limbs overlapping this ' + (fullFrame ? 'person' : 'rectangle') + ' remain unchanged.',
    'Keep the person\'s floor/seat anchor, occupancy and rough body heading; use natural anatomy from the appearance reference, not cuboid proportions. Resolve the authored head, eye, own-left/own-right limb and contact action for this endpoint. ' + (fullFrame ? 'This is full-frame editing with no hard rectangle mask. Preserve all foreground people, furniture and crossing hands; only the named person is authorized to change. ' : 'Preserve foreground people, furniture and crossing hands even if they overlap the edit rectangle; the rectangle is an edit scope, not proof that everything inside belongs to this person. ') + 'Keep the rest of the current image unchanged. ' + keyframeTextRule,
    sceneContext ? 'Preserve this person\'s current-moment prop ownership and state while applying their reference appearance. The following context does not authorize changing other people or the surrounding scene:\n' + sceneContext : '',
  ].join(' ');
}

const growBox = (b, k = 0.04) => (b ? [Math.max(0, b[0] - k), Math.max(0, b[1] - k), Math.min(1, b[2] + k), Math.min(1, b[3] + k)] : null);

/** Body-only projection for the current endpoint; never derive gaze or hand ownership. */
export function keyframeBodyFrameEvidence(cam, people = []) {
  return people.filter((p) => p.role && p.role !== 'bg').map((p) => {
    const known = Array.isArray(cam?.pos) && cam.pos.length === 2 && [p.x, p.y, p.yaw, cam.yaw, ...cam.pos, cam.roll ?? 0].every((v) => typeof v === 'number' && Number.isFinite(v));
    const facing = known ? personFacing(cam, p) : null;
    const orientation = known ? personOrientationFacing(cam, p) : null;
    return { role: p.role, zh: orientation?.zh || facing?.zh || '身体相对镜头的朝向尚未确定，不能猜测', placementUnknown: !facing || facing.placementUnknown === true, ...(orientation ? { orientationExplicit: true,
      orientationOwnership: { head: Object.hasOwn(p.orientation, 'head_yaw'), gaze: Object.hasOwn(p.orientation, 'gaze') } } : {}) };
  });
}

/**
 * S2–S5 跑一镜：渲灰模 → 出首/尾帧候选 → 审图 → 审过挂槽位。返回 { review, applied }。
 * @param opts.seeds   每张出几个种子（默认 [7, 11]；第一个审过的就用）
 * @param opts.apply   审过是否直接挂槽位（默认 true）
 */
export async function runKeyframeRig(ctx, shotId, { seeds = [7, 11], apply = true, engine = 'qwen', deps = {} } = {}) {
  if (!['qwen', 'h3', 'h3-scene'].includes(engine)) throw new Error('关键帧 engine 只能是 qwen / h3 / h3-scene');
  const sceneEngine = engine === 'qwen' ? 'qwen' : 'h3';
  const personEngine = engine === 'h3' ? 'h3' : 'qwen';
  const shot = Shots.get(shotId);
  if (!shot) throw new Error('分镜不存在');
  let rig = rigOf(shot);
  if (!rig || !rig.first) throw new Error('第' + shot.idx + '镜还没落机位（先 plan）');
  const sm = getSceneMaster(ctx.projectId, rig.scene_id);
  if (!sm) throw new Error('场景母本不存在：' + rig.scene_id);
  const M = sm.master;
  const blocking = blockingForShot(ctx.projectId, shot);
  const existingErrors = rigBlockingErrorsBeforeCompletion(blocking, rig, shot);
  if (existingErrors.length) throw new Error('机位校验没过：' + existingErrors.join('；'));
  const completed = completeFixedActorRig(shot, rig, blocking);
  const stateCompleted = JSON.stringify(completed) !== JSON.stringify(rig);
  rig = completed;
  const li = leadInOf(ctx.projectId, shot, ctx.cfg);
  const v = withBlockingValidation(validateRig(M, rig, { prevRig: li.on ? li.prevRig : null, shot }), blocking, rig);
  if (!v.ok) throw new Error('机位校验没过：' + v.errors.join('；'));
  if (stateCompleted) Shots.setRigFields(shotId, { camera_rig: { ...rig, validation: v } });
  // Stamp the inputs actually used by this run, never a later DB revision after await.
  const sourceContextSha = uiShotSignature({ ...shot, camera_rig: rig }, { master: M, blocking });
  const want = anchorsFor(rig, li.on);
  const say = (detail) => { try { ctx.report && ctx.report({ phase: '首尾帧控制', detail: '第' + shot.idx + '镜 ' + detail }); } catch {} };
  const cast = reviewCastOfShot(ctx.projectId, shot);
  const boundProps = [...new Set(arr(shot.prop_ids))].map((id) => Assets.get(id)).filter((a) => a && a.project_id === ctx.projectId)
    .map((a) => a.name + (a.description ? '：' + a.description : ''));
  const refByName = new Map(cast.map((c) => [c.name, c.refAbs]));
  const rigR = withRigBackground(M, { ...rig, people: arr(rig.people).map((p) => (refByName.get(p.role) ? { ...p, ref: refByName.get(p.role) } : p)) }, blocking);
  if (rigR.background_resolution?.issues.length) say('背景站位待核：' + JSON.stringify(rigR.background_resolution.issues));
  const rendered = await (deps.renderRig || renderRig)(ctx.projectId, shotId, rigR, { cfg: ctx.cfg });
  say('灰模已渲：' + rendered.dir);
  const project = Projects.get(ctx.projectId) || {};
  const openings = arr(M.openings).map((o) => (o.name || o.id) + '（' + (o.side || '') + (o.kind ? '，' + o.kind : '') + '）');
  const review = { engine, lead_in: li.on, want, first: null, last: null, at: Date.now() };
  const cancelled = (stage) => {
    if (!review.cancelled && ctx.isAborted?.()) Object.assign(review, { cancelled: true, cancelled_at: Date.now(), cancelled_stage: stage, cancel_note: '流程已取消，保留候选与审查证据，不挂正式帧。' });
    return !!review.cancelled;
  };
  const checkH3References = (trace) => {
    const roles = trace.filter((g) => g.engine === 'h3').flatMap((g) => (g.reference_roles || []).filter((r) => r.snapshot));
    const integrity = h3ReferenceIntegrity(roles);
    if (!integrity.ok) review.stale_references = integrity;
    return integrity.ok;
  };
  endpoints: for (const which of ['first', 'last']) {
    if (!want[which]) continue;
    if (cancelled('before-endpoint')) break;
    const views = rendered[which];
    const meta = (rendered.meta && rendered.meta[which]) || {};
    const inFrame = new Set(arr(meta.people_in_frame).map((p) => p.role));
    const seen = arr(meta.people_in_frame);
    const castHere = cast.filter((c) => inFrame.has(c.name)).map((c) => {
      const m = seen.find((p) => p.role === c.name) || {};
      const rp = arr(rig.people).find((p) => p.role === c.name && (!p.only || p.only === which)) || {};
      return { ...c, u: m.u, pose: rp.pose };
    });
    // 分步出图（试点：一次塞两张人物参考会对调服装）：① 场景 + 背景人，剧中人物只当普通人占位，不给人物参考；
    // ② 每个剧中人物在自己的占位框里局部重画，每次只给他自己的一张参考。
    const moment = rig[which]?.desc || '';
    const endpointPeople = rigR.people.filter((p) => p.role && p.role !== 'bg' && (!p.only || p.only === which));
    const bodyFrameEvidence = keyframeBodyFrameEvidence(rig[which], endpointPeople.filter((p) => inFrame.has(p.role)));
    const reviewInput = buildKeyframeReviewContext({ projectId: ctx.projectId, shot, rig: rigR, master: M, blocking, rendered, which, cast });
    const sceneContext = reviewInput.sceneContext;
    const scenePrompt = keyframePrompt({ style: project.style, sceneName: M.name, sceneMaster: M, desc: moment, cast: castHere, sceneContext, generic: true });
    const size = (rendered.meta && rendered.meta[which] && rendered.meta[which].size) || [1280, 720];
    const sceneGen = sceneEngine === 'h3' ? (deps.generateH3Keyframe || generateH3Keyframe) : (deps.generateKeyframe || generateKeyframe);
    const personGen = personEngine === 'h3' ? (deps.generateH3Keyframe || generateH3Keyframe) : (deps.generateKeyframe || generateKeyframe);
    const cands = [];
    // Legacy non-UI rigs may rely on renderer defaults. Do not add a new
    // generation gate; such candidates simply cannot support calibrated UI.
    let candidateCamera = null;
    try { candidateCamera = uiCamera(rig[which]); } catch { /* UI preview requires an explicit complete camera. */ }
    const endpointUi = arr(shot.prop_ids).map((id) => Assets.get(id)).filter((a) => uiMasterOf(a)?.targets.some((t) => t.shot_id === shotId && t.which === which));
    const pendingUi = endpointUi.map((a) => a.id);
    const visibleLiterals = [...new Set(endpointUi.flatMap((a) => uiMasterOf(a).literals))];
    const compile = deps.compileKeyframeBrief || compileKeyframeBrief;
    const mvBase = acceptedKeyframeSceneBase(ctx.projectId, rig.scene_id, shot, rig, which);
    const sceneBrief = await compile(ctx, { stage: 'scene', which, sourceContext: sceneContext, sourcePrompt: scenePrompt, visibleLiterals, bodyFrameEvidence, layoutAbs: resolveProjectPath(ctx.projectId, views.gray),
      imageRoles: mvBase ? { image1: 'layout', image2: 'current' } : { image1: 'layout' } });
    for (const seed of seeds) {
      // 有过审的本镜机位场景图（手册 13 号第八节）：首帧拿它当结构底子（编码起步、只重画一部分加人），材质和空间跟场景图一致
      const generationTrace = [];
      const noteGeneration = (pass, generated, brief) => generationTrace.push({ pass, engine: pass === 'scene' ? sceneEngine : personEngine, edit_scope: generated.edit_scope, workflow_id: generated.workflow_id, workflow: generated.workflow, reference_integrity: generated.reference_integrity, receipt: generated.receipt, prompt_id: generated.prompt_id || '', rel: generated.rel, sha256: generated.sha256, size: generated.size, W: generated.W, H: generated.H, prompt: generated.prompt || '', reference_roles: generated.reference_roles || [], controls: generated.controls || null, brief });
      let g = await sceneGen(ctx.cfg, ctx.projectId, shotId, which, views, { prompt: sceneBrief.prompt, refAbs: [], spatialReferences: true, seed, size, visibleLiterals, tag: 'scene', jobId: ctx.jobId, isAborted: ctx.isAborted, ...(mvBase ? { init: mvBase.abs, ...(sceneEngine === 'qwen' ? { denoise: 0.65 } : {}) } : {}) });
      noteGeneration('scene', g, sceneBrief);
      const sceneRv = await (deps.reviewSceneKeyframe || reviewKeyframe)(ctx, { ...reviewInput, stage: 'scene', imageAbs: resolveProjectPath(ctx.projectId, g.rel), costumes: [] });
      generationTrace[0].review = sceneRv;
      const sceneCancelled = cancelled('scene-review');
      const staleSceneReferences = g.reference_integrity?.ok === false || !checkH3References(generationTrace);
      if (g.reference_integrity?.ok === false) review.stale_references = g.reference_integrity;
      if (sceneCancelled || staleSceneReferences || sceneRv.verdict !== 'pass') {
        cands.push({ stage: 'scene', rel: g.rel, seed, review: sceneRv, generation_trace: generationTrace,
          source: { file: g.rel, ...imageFingerprint(resolveProjectPath(ctx.projectId, g.rel)) },
          camera: candidateCamera, source_context_sha256: sourceContextSha,
          review_context: { stage: 'scene', which, gray: views.gray, openings, costumes: [], props: boundProps, sceneContext, people: seen.filter((p) => p.role !== 'bg'), sceneName: M.name } });
        review[which] = { candidates: cands, chosen: '', stopped_at: 'scene', note: sceneCancelled ? review.cancel_note : staleSceneReferences ? '生成期间参考源变化，候选保留，不继续人物编辑或采用。' : '场景底图未过，不继续人物替换或另一端点；按审图证据修正后再提交。' };
        say(review[which].note + (sceneRv.failed || []).join('；'));
        break endpoints;
      }
      for (const [ci, c] of castHere.entries()) {
        const m = seen.find((p) => p.role === c.name);
        if (!c.refAbs || !m || !m.box) continue;
        const brief = await compile(ctx, { stage: 'person', which, subject: c.name, sourceContext: sceneContext, visibleLiterals, bodyFrameEvidence, layoutAbs: resolveProjectPath(ctx.projectId, views.gray),
          sourcePrompt: personPrompt(c, project.style, sceneContext, { identityImage: personEngine === 'h3' ? 2 : 1, fullFrame: personEngine === 'h3' }), imageRoles: personEngine === 'h3' ? { image1: 'current', image2: 'identity', image3: 'layout' } : { image1: 'identity', image2: 'layout', image3: 'current' } });
        g = await personGen(ctx.cfg, ctx.projectId, shotId, which, views, { prompt: brief.prompt, refAbs: [c.refAbs], spatialReferences: true, seed: seed + ci + 1, size, visibleLiterals, init: g.rel, ...(personEngine === 'qwen' ? { mask: growBox(m.box), denoise: 1.0 } : {}), tag: 'p' + (ci + 1), jobId: ctx.jobId, isAborted: ctx.isAborted });
        noteGeneration('person:' + c.name, g, brief);
        if (g.reference_integrity?.ok === false) { review.stale_references = g.reference_integrity; break; }
      }
      say((which === 'first' ? '首' : '尾') + '帧候选 s' + seed + '：' + g.rel);
      const rv = await (deps.reviewKeyframe || reviewKeyframe)(ctx, { ...reviewInput, imageAbs: resolveProjectPath(ctx.projectId, g.rel) });
      cands.push({ rel: g.rel, seed, review: rv, generation_trace: generationTrace,
        source: { file: g.rel, ...imageFingerprint(resolveProjectPath(ctx.projectId, g.rel)) },
        camera: candidateCamera, source_context_sha256: sourceContextSha,
        review_context: { which, gray: views.gray, openings, costumes: cast, props: boundProps, sceneContext, people: arr(meta.people_in_frame).filter((p) => p.role !== 'bg'), sceneName: M.name } });
      say((which === 'first' ? '首' : '尾') + '帧 s' + seed + ' 审图' + (rv.verdict === 'pass' ? '过' : '不过：' + rv.failed.join('；')));
      checkH3References(generationTrace);
      if (cancelled('final-review') || review.stale_references) {
        review[which] = { candidates: cands, chosen: '', stopped_at: 'final-review', note: review.cancelled ? review.cancel_note : '生成期间参考源变化，候选与整帧审查保留，不采用。' };
        break endpoints;
      }
      if (rv.verdict === 'pass') break;
    }
    const chosen = pendingUi.length ? null : (cands.find((c) => c.review.verdict === 'pass') || null);
    review[which] = { candidates: cands, chosen: chosen ? chosen.rel : '', ...(pendingUi.length ? { ui_pending: pendingUi, note: '待本镜真实屏幕四角/遮挡标定及UI投影整帧复审' } : {}) };
  }
  const currentShot = Shots.get(shotId);
  const currentMaster = getSceneMaster(ctx.projectId, rig.scene_id);
  const currentSourceSha = currentShot && currentMaster ? uiShotSignature(currentShot, { master: currentMaster.master, blocking: blockingForShot(ctx.projectId, currentShot) }) : '';
  const stale = currentSourceSha !== sourceContextSha;
  if (stale) review.stale_source = '生成期间分镜、机位、绑定或空间母本变化；候选保留，不采用。';
  checkH3References(['first', 'last'].flatMap((k) => review[k]?.candidates || []).flatMap((c) => c.generation_trace || []));
  const wasCancelled = cancelled('before-apply');
  const okAll = !wasCancelled && !review.stale_references && !stale && ['first', 'last'].every((k) => !want[k] || (review[k] && review[k].chosen));
  review.verdict = okAll ? 'pass' : 'fail';
  let applied = false;
  if (okAll && apply) {
    if (want.first) setUploadedFrame(ctx.projectId, shotId, 'first', review.first.chosen);
    if (want.last) setUploadedFrame(ctx.projectId, shotId, 'last', review.last.chosen);
    applied = true;
    say('首尾帧已挂到槽位' + (li.on ? '（承接上一镜 22 帧占第 0 帧，只挂尾帧）' : ''));
  }
  review.applied = applied;
  const receiptAbs = resolveProjectPath(ctx.projectId, rendered.dir + '/review.json');
  if (receiptAbs) { fs.mkdirSync(resolveProjectPath(ctx.projectId, rendered.dir), { recursive: true }); fs.writeFileSync(receiptAbs, JSON.stringify(review, null, 2)); }
  Shots.setRigFields(shotId, { keyframe_review: review });
  return { review, applied, rendered };
}

export { keyframeReviewOf };
