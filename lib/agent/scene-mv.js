// 场景多视角编排（手册 13 号第六、八节；总导 11-28）：一个地点从母本到「场景多视角总图」+「镜头机位场景图」入库。
//   ① 机位表：四角俯视总览 O1–O4（core/scene-mv overviewCams）+ 本地点各镜 camera_rig.first（没落机位的先 planRig）。
//   ② Blender 白模（tools/scene_render/run_whitebox.py，材质底色模式）：各机位单张 + 平面/正/左/右正交。CPU，不占 GPU。
//   ③ 白模对照母本：机位过 validateRig、白模图确实渲出来（不是空图）才往下走。
//   ④ H3-Image 美术加工：白模当编辑输入，不喂材质参考图，材质写在提示词（母本 finish）；逐面写墙和门窗（viewNote）。
//   ⑤ 逐张和白模比结构（视觉模型审）：不过按毛病修——实墙补窗 → 同模型二次编辑抹窗；取景被拉远 → 白模编码起步、只重画一部分；其余换种子。最多 4 次。
//   ⑥ 统一调色（以 O1 为准，只校色温）→ ⑦ 四角总览 + 平面图合成总图（3+2）。
//   ⑧ 入库：过审的写 _审过记录.json，资产库里建 / 更新「<地点>·多视角总图」「<地点>·第N章第M镜机位场景图」（params.kind 区分）。
// 出片时 refs.js 只认过审记录里登记过、文件大小对得上的图；没过审的不送，也不准绑（shot-write 硬检查）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Shots, Assets, Jobs, imageToDataUrl } from '../core/index.js';
import { getSceneMaster } from '../core/scene-master.js';
import { rigOf, validateRig, nearBlockRatio, NEAR_BLOCK_MAX, dirOf } from '../core/camera-rig.js';
import { rigPython, masterFileFor } from '../core/scene-render.js';
import { generateTask, uploadTaskInput, downloadTaskOutput } from '../core/backend.js';
import { getDefaultSpecById } from '../core/workflow-specs.js';
import { buildWorkflow } from '../core/workflow-runner.js';
import { buildVisionUserMessage, extractJson } from '../core/llm.js';
import { mvDir, mvRel, overviewCams, shotCam, artPrompt, layoutNote, featureNote, openingDetailNote, countHint, loadAccepted, saveAccepted, finishText, MV_KIND } from '../core/scene-mv.js';
import { brainChat } from './brain.js';
import { sceneMasterOfShot, planRig, viewNote } from './keyframe-rig.js';
import { fullMvCamera, snapshotMaterialLocalRepair } from '../core/scene-mv-repair.js';

export const SCENE_MV_JOB = 'scene-mv';
const TOOLS = path.join(process.cwd(), 'tools', 'scene_render');
const arr = (x) => (Array.isArray(x) ? x : []);

export function runPy(py, args, { timeoutMs = 1_800_000, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(py, ['-X', 'utf8', ...args], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', ...env } });
    let out = ''; let err = '';
    const t = setTimeout(() => { try { child.kill(); } catch {} reject(new Error('超时（' + Math.round(timeoutMs / 1000) + ' 秒）：' + path.basename(args[0]))); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(t); reject(new Error('启动 python 失败（' + py + '）：' + e.message)); });
    child.on('close', (code) => { clearTimeout(t); if (code !== 0) reject(new Error(path.basename(args[0]) + ' 失败（退出码 ' + code + '）：' + (err || out).slice(-1200))); else resolve(out); });
  });
}

/** 本地点的分镜（没作废的），可按 shotIds / chapters 收窄。 */
export function shotsOfScene(projectId, sceneId, { shotIds = null, chapters = null } = {}) {
  return Shots.listInNarrativeOrder(projectId).filter((s) => s.status !== 'obsolete'
    && (!shotIds || shotIds.includes(s.id))
    && (!chapters || chapters.includes(s.chapter))
    && (() => { const r = rigOf(s); if (r && r.scene_id) return r.scene_id === sceneId; const m = sceneMasterOfShot(projectId, s); return !!m && m.scene_id === sceneId; })());
}

// —— H3-Image 编辑一张（走 backend.generateTask：GPU 闸门 + 端点池，和出片同一套排队）——
export async function h3Edit(cfg, inAbs, outAbs, prompt, { seed = 7, denoise = 1, megapixels = 1.0, jobId, isAborted, deps = {} } = {}) {
  const gen = deps.generateTask || generateTask; const up = deps.uploadTaskInput || uploadTaskInput; const dl = deps.downloadTaskOutput || downloadTaskOutput;
  const spec = getDefaultSpecById('minimax_h3_image_edit');
  const tag = 'ic_mv_' + crypto.randomBytes(4).toString('hex');
  const image = await up(cfg, inAbs, tag + path.extname(inAbs).toLowerCase());
  const wf = buildWorkflow(spec, { positive_prompt: prompt, image, seed, filename_prefix: 'ic_scene_mv/' + tag });
  if (wf['56'] && wf['56'].inputs) wf['56'].inputs['resize_type.megapixels'] = megapixels;   // 原工作流 4MP 太慢；白模 1280×720 ≈ 0.9MP
  if (denoise < 1 && wf['38'] && wf['48']) {   // 取景被拉远时：白模编码当起点，只重画一部分，保住机位
    wf['90'] = { class_type: 'VAEEncode', inputs: { pixels: ['48', 0], vae: ['31', 0] } };
    wf['38'].inputs.latent_image = ['90', 0]; wf['38'].inputs.denoise = denoise;
  }
  const r = await gen(cfg, wf, { jobId, isAborted });
  const img = (r.outputs || []).find((o) => /\.(png|jpe?g|webp)$/i.test(o.filename || ''));
  if (!img) throw new Error('H3-Image 没有产出图片');
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, await dl(cfg, img));
  return outAbs;
}

// —— 审图：美术图 vs 同机位白模 ——
export const MV_REVIEW_KEYS = Object.freeze(['framing', 'structure', 'openings', 'clean', 'material']);
export function mvReviewPrompt(M, cam, walls, { hasRef = false, siteNote = '' } = {}) {
  return [
    '你是场景美术审图员，只看图、按下面五条判，任何一条不过就整张不过。图 1 是待审的美术图，图 2 是同一机位从空间母本渲出的白模（结构、取景以它为准）。场景：' + (M.name || '') + '。',
    '1. 取景（framing）：机位、朝向、取景范围、透视和白模一致；拉远成全景、换了角度、裁掉白模里的主体，都不过。',
    '2. 结构（structure）：墙、门、窗、桌椅、柜台、柱子、吊灯这些大件的数量、位置、朝向和白模一致；多出或少掉大件、桌椅转了方向，都不过。还要逐项核给出的固定地标说明：画作题材、柜位、门型不能用相似装饰替换；例如指定花卉画却画成山水画、把柜子移到另一面墙，均不过。白模只露局部的地标只核该可见部分，不能要求画出画外全貌或为了看全地标改变机位。小摆设不算。',
    '3. 门窗（openings）：画面里每面墙是什么照下面这段为准：' + (walls || '（室外场景：只核门和大件）') + ' 实墙上凭空补窗，或通向室内走廊的玻璃门外画成室外景，都不过；母本指定的外窗允许对应室外景，应按母本核对外景、时段与窗帘状态，不能因外窗看见室外就判错。',
    '4. 干净（clean）：画面里没有人，没有可读文字、招牌字、logo。',
    '5. 材质（material）：材质和档次符合：' + finishText(M) + '。明显不符（例如写字楼画成酒店、档次明显不对）才不过。' + (hasRef ? '图 3 是同一地点已经审过的一张：地面、墙面、家具的材质和颜色要和它一致（例如它是红底花纹地毯，这张却是米色地面，就不过）；母本里写圆形的件画成方的，算结构不过。' : ''),
    siteNote ? '本轮站位退回意见须逐项目视复核：' + siteNote + '。在对应类别的 note 中说明是否已修复；不能只因整体档次接近而忽略具体材质差异。意见若与白模或母本冲突，以白模和母本为准并指出，不凭意见捏造缺陷。' : '',
    '只输出 JSON：{"verdict":"pass|fail","items":[{"key":"framing|structure|openings|clean|material","ok":true|false,"note":"一句话，写在画面哪里、错成什么"}]}',
  ].join('\n');
}
export function normalizeMvReview(raw) {
  const items = arr(raw && raw.items);
  const byKey = new Map(items.filter((x) => x && MV_REVIEW_KEYS.includes(x.key)).map((x) => [x.key, { key: x.key, ok: x.ok === true, note: String(x.note || '') }]));
  const out = MV_REVIEW_KEYS.map((k) => byKey.get(k) || { key: k, ok: false, note: '审图没给这一项的结论' });
  return { verdict: out.every((x) => x.ok) ? 'pass' : 'fail', items: out, failed: out.filter((x) => !x.ok).map((x) => x.key) };
}
const dataUrl = (abs) => { const im = abs && fs.existsSync(abs) ? imageToDataUrl(abs) : null; return im ? 'data:' + im.mimeType + ';base64,' + im.data : ''; };
export async function reviewMvImage(cfg, M, cam, walls, artAbs, whiteAbs, deps = {}, refAbs = '', siteNote = '') {
  const chat = deps.brainChat || brainChat;
  const r = await chat(cfg, [
    { role: 'system', content: '你是场景美术审图员。严格按给出的五条判，只输出 JSON。' },
    buildVisionUserMessage(mvReviewPrompt(M, cam, walls, { hasRef: !!refAbs, siteNote }), [dataUrl(artAbs), dataUrl(whiteAbs), refAbs ? dataUrl(refAbs) : ''].filter(Boolean)),
  ], { json: true, temperature: 0.1, maxTokens: 1200 });
  let parsed = null;
  try { parsed = extractJson(r.content || ''); } catch { parsed = null; }
  if (!parsed) return { verdict: 'fail', items: [], failed: ['unreadable'], raw: String(r.content || '').slice(0, 300) };
  return normalizeMvReview(parsed);
}

/**
 * 一张：出图 → 审 → 按毛病修，最多 4 次。返回 { ok, file, tries:[{how, file, review}] }。
 */
export async function artOne(ctx, M, cam, whiteAbs, outBase, deps = {}, refAbs = '', { maxTries = 4, fallback = false, note = '', seed0 = 7, repair = null } = {}) {
  const walls = [viewNote(M, cam), openingDetailNote(M, cam)].filter(Boolean).join(' ');
  const layout = layoutNote(M, cam);
  const features = featureNote(M, cam);
  const edit = deps.h3Edit || h3Edit; const review = deps.review || reviewMvImage;
  // 站位验收退回的意见（重出时带上）
  const base = artPrompt(M, { walls, layout, features }) + (note ? ' Fix from the last review, must be corrected this time: ' + note : '');
  const localPrompt = repair ? [
    'Edit <Picture 1> locally: this is the same-shot candidate whose geometry was explicitly checked. Correct only the requested material defects. Preserve its camera, framing, perspective, all object counts, positions and facing. Do not redesign the room.',
    'Authoritative materials and finish: ' + finishText(M) + '. No people, readable text or logos.',
    walls, layout, features, 'Required site corrections: ' + note,
  ].filter(Boolean).join(' ') : '';
  const tries = [];
  const withFeedback = (prompt, rv) => {
    const failedItems = arr(rv && rv.items).filter((it) => it && it.ok === false && MV_REVIEW_KEYS.includes(it.key));
    const feedback = failedItems.map((it) => it.key + ': ' + String(it.note || '').replace(/[\x00-\x1f]/g, ' ').slice(0, 500));
    if (!feedback.length) feedback.push(...arr(rv && rv.failed).filter((key) => MV_REVIEW_KEYS.includes(key)).map((key) => key + ': re-check against the supplied white model and scene specification'));
    return feedback.length ? prompt + ' The previous candidate failed review. Correct these specific defects while preserving the authoritative geometry and all scene requirements: ' + feedback.join('; ') + '.' : prompt;
  };
  const run = async (how, inAbs, prompt, opt) => {
    const f = outBase + '_' + how + '.png';
    await edit(ctx.cfg, inAbs, f, prompt, { ...opt, jobId: ctx.jobId, isAborted: ctx.isAborted });
    const rv = await review(ctx.cfg, M, cam, [walls, layout, features, countHint(M)].filter(Boolean).join(' '), f, whiteAbs, {}, refAbs, note);
    tries.push({ how, file: f, review: rv });
    return rv;
  };
  let rv = await run((repair ? 'local_s' : 's') + seed0, repair ? repair.sourceAbs : whiteAbs, repair ? localPrompt : base, { seed: seed0 });
  for (let n = 1; n < maxTries && rv.verdict !== 'pass'; n++) {
    const last = tries[tries.length - 1];
    const failed = new Set(rv.failed);
    if (repair) {
      // A geometry regression returns to the verified source, never to a fresh white-model room.
      const input = failed.has('framing') || failed.has('structure') ? repair.sourceAbs : last.file;
      rv = await run('local_s' + (seed0 + 4 * n), input, withFeedback(localPrompt, rv), { seed: seed0 + 4 * n });
      continue;
    }
    const material = 'Authoritative materials and finish: ' + finishText(M) + '. No people, readable text or logos.';
    const fix = 'Edit <Picture 1>: correct only the listed door and window defects using the scene specification below. Openings invented on solid walls must not exist: replace them with matching solid wall. Keep all legitimate openings at their original positions. Correct the specified door-leaf count, handles, curtains and exterior-view state; do not preserve those defective details. Keep everything else exactly unchanged: camera, framing, fixed furniture and lights. ' + material;
    if (failed.size === 1 && failed.has('openings') && !last.how.includes('wallfix')) rv = await run(last.how + '_wallfix', last.file, withFeedback([fix, walls, features, note ? 'Fix from the site review: ' + note : ''].filter(Boolean).join(' '), rv), { seed: 7 });
    else if (failed.has('framing') && !tries.some((t) => t.how.startsWith('dn'))) rv = await run('dn08', whiteAbs, withFeedback(artPrompt(M, { walls, layout, features, closeUp: true }) + (note ? ' Fix from the site review: ' + note : ''), rv), { seed: 7, denoise: 0.8 });
    else if (!failed.has('framing') && failed.has('structure') && !tries.some((t) => t.how.includes('detailfix'))) {
      // Once composition is right, repair the concrete defects in that candidate
      // instead of throwing the good work away and asking for a new room.
      const repair = withFeedback('Edit <Picture 1> locally. Keep its camera, framing, perspective and every already-correct object unchanged.', rv);
      rv = await run(last.how + '_detailfix', last.file, [repair, material, features, walls, layout, note ? 'Site corrections: ' + note : '', 'Correct only the listed defects. Do not redesign or beautify the room.'].filter(Boolean).join(' '), { seed: seed0 + 4 * n });
    }
    else rv = await run('s' + (seed0 + 4 * n), whiteAbs, withFeedback(base, rv), { seed: seed0 + 4 * n });
  }
  let ok = rv.verdict === 'pass'; let file = ok ? tries[tries.length - 1].file : ''; let fb = false;
  // 补图兜底（总导 11-28「每镜都要有本机位空场图，缺了由流程自动补，不靠拦截」）：都没过审时取毛病最少、取景没错的一张，
  // 标 fallback，交站位验收时重点看；站位不认就退回重出。
  if (!ok && fallback && !repair && tries.length) {
    const score = (t) => (t.review.failed.includes('framing') ? 10 : 0) + (t.review.failed.includes('structure') ? 3 : 0) + t.review.failed.length;
    const best = [...tries].sort((a, b) => score(a) - score(b))[0];
    if (!best.review.failed.includes('framing')) { ok = true; fb = true; file = best.file; }
  }
  return { ok, fallback: fb, file, tries: tries.map((t) => ({ how: t.how, file: path.basename(t.file), verdict: t.review.verdict, failed: t.review.failed, notes: arr(t.review.items).filter((x) => !x.ok).map((x) => x.key + '：' + x.note) })) };
}

function upsertAsset(projectId, kind, key, name, rel, extra) {
  const hit = Assets.list(projectId, 'scene').find((a) => a.params && a.params.kind === kind && a.params.key === key);
  const a = hit || Assets.create(projectId, { category: 'scene', name, description: kind === MV_KIND.overview ? '场景多视角总图（四角俯视 + 平面图）：只作空间布局参考，出片时系统自动送' : '镜头机位场景图（本镜机位看到的空场景）：出片时系统自动送' });
  Assets.update(a.id, { name, image_path: rel, status: 'done', source: 'scene_mv', params: { ...(a.params || {}), kind, key, ...extra, review: extra?.fallback ? 'fallback' : 'pass', accepted_at: Date.now() } });
  return a.id;
}

function imageReceipt(file, abs) {
  const bytes = fs.readFileSync(abs);
  return { file, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

// A historical O1 is a reference only when its overview was site-approved and
// that approval still identifies these exact bytes. Legacy files are not proof.
function trustedOverviewColorReference(dir, sceneId, rec) {
  const ov = rec && rec.overview;
  const ref = ov && ov.color_reference;
  if (ov?.site_ok !== true || ov.fallback || !ref || ref.file !== mvRel(sceneId, '定稿', 'O1.png')) return '';
  if (ov.file !== mvRel(sceneId, '总图.png') || !Number.isFinite(ov.size) || !Number.isFinite(ref.size) || !/^[a-f0-9]{64}$/i.test(String(ref.sha256 || ''))) return '';
  try {
    if (fs.statSync(path.join(dir, '总图.png')).size !== ov.size) return '';
    const abs = path.join(dir, '定稿', 'O1.png');
    const actual = imageReceipt(ref.file, abs);
    return actual.size === ref.size && actual.sha256 === ref.sha256.toLowerCase() ? abs : '';
  } catch { return ''; }
}

/**
 * 跑一个地点。opts：{ shotIds?, chapters?, plan?: true（没落机位的先落）, skipOverview?: false, deps }
 * 返回 { scene_id, overview:{ok,file}, shots:[{shot_id, idx, ok, file, tries}], failed:[...] }。
 */
export async function runSceneMv(ctx, sceneId, opts = {}) {
  const deps = opts.deps || {};
  const say = (detail) => { try { ctx.report && ctx.report({ phase: '场景多视角', detail }); } catch {} };
  const sm = getSceneMaster(ctx.projectId, sceneId);
  if (!sm) throw new Error('场景母本不存在：' + sceneId);
  const M = sm.master;
  const dir = mvDir(ctx.projectId, sceneId); fs.mkdirSync(dir, { recursive: true });
  const masterFile = masterFileFor(ctx.projectId, sceneId);
  const py = rigPython(ctx.cfg);
  // ① 机位表
  const shots = shotsOfScene(ctx.projectId, sceneId, opts);
  const localRepairs = {};
  for (const [shotId, repair] of Object.entries(opts.repairs || {})) {
    if (!shots.some((s) => s.id === shotId)) throw new Error('material-local：返修分镜不在本次选定范围');
    localRepairs[shotId] = snapshotMaterialLocalRepair(ctx.projectId, sceneId, shotId, repair, opts.notes?.[shotId]);
  }
  const cams = opts.skipOverview ? [] : overviewCams(M);
  const failed = [];
  for (const s of shots) {
    let rig = rigOf(s);
    if (localRepairs[s.id]) {
      const v = validateRig(M, rig, { shot: s });
      if (!v.ok) throw new Error('material-local：当前机位无效：' + v.errors.join('；'));
      cams.push(shotCam(s, rig));
      continue; // Local repair must not move a verified camera or silently re-plan it.
    }
    if ((!rig || !rig.first) && opts.plan !== false) {
      say('第' + s.idx + '镜落机位');
      try { await (deps.planRig || planRig)(ctx, s.id); rig = rigOf(Shots.get(s.id)); } catch (e) { failed.push({ shot_id: s.id, idx: s.idx, step: '落机位', error: e.message }); continue; }
    }
    // 镜头前方被挡（贴着隔断、柜子拍）：沿镜头反方向每次退 0.3 米重落，最多退 2 米；重落的机位要过 validateRig 才写回
    if (rig && rig.first && nearBlockRatio(M, rig.first) > NEAR_BLOCK_MAX) {
      const [dx, dy] = dirOf(rig.first.yaw); let moved = null;
      for (let k = 1; k <= 7 && !moved; k++) {
        const cand = { ...rig, first: { ...rig.first, pos: [+(rig.first.pos[0] - dx * 0.3 * k).toFixed(2), +(rig.first.pos[1] - dy * 0.3 * k).toFixed(2)] } };
        if (nearBlockRatio(M, cand.first) <= NEAR_BLOCK_MAX && validateRig(M, cand, { shot: s }).ok) moved = cand;
      }
      if (moved) { say('第' + s.idx + '镜机位贴着东西拍，后退重落'); moved.note = String(rig.note || '') + '｜多视角：首机位前方被挡，沿反方向后退重落'; Shots.setRigFields(s.id, { camera_rig: moved }); rig = moved; }
      else { failed.push({ shot_id: s.id, idx: s.idx, step: '白模对照母本', error: '机位前方被挡（贴着隔断或家具），后退 2 米内找不到能拍的位置，要重新落机位' }); continue; }
    }
    const v = rig ? validateRig(M, rig, { shot: s }) : { ok: false, errors: ['没有机位'] };
    if (!v.ok) { failed.push({ shot_id: s.id, idx: s.idx, step: '白模对照母本', error: v.errors.join('；') }); continue; }
    const c = shotCam(s, rig); if (c) cams.push(c);
  }
  fs.writeFileSync(path.join(dir, '机位表.json'), JSON.stringify(cams, null, 1));
  // ② Blender 白模：只渲没渲过或机位变了的
  const whiteDir = path.join(dir, '白模');
  const todo = cams.filter((c) => { try { const old = JSON.parse(fs.readFileSync(path.join(whiteDir, c.id, '机位.json'), 'utf8')); return ['pos', 'eye', 'yaw', 'pitch', 'lens_mm', 'roll'].some((k) => JSON.stringify(old[k]) !== JSON.stringify(c[k] ?? (k === 'roll' ? 0 : undefined))) || !fs.existsSync(path.join(whiteDir, c.id, '白模.png')); } catch { return true; } });
  const needOrtho = cams.some((c) => !localRepairs[c.shot_id]) && !fs.existsSync(path.join(whiteDir, '平面图', '白模.png'));
  if (todo.length || needOrtho) {
    say('Blender 白模 ' + todo.length + ' 张' + (needOrtho ? ' + 正交四视图' : ''));
    const cf = path.join(dir, '_待渲机位.json'); fs.writeFileSync(cf, JSON.stringify(todo, null, 1));
    const args = [path.join(TOOLS, 'run_whitebox.py'), masterFile, cf, whiteDir, ...(needOrtho ? [] : ['--no-ortho'])];
    if (ctx.cfg && ctx.cfg.sceneMv && ctx.cfg.sceneMv.blender) args.push('--blender', ctx.cfg.sceneMv.blender);
    await (deps.runPy || runPy)(py, args, { env: { SM_MATERIAL: '1' } });
  }
  // ③ 白模对照母本：图确实渲出来了
  const ready = cams.filter((c) => { const f = path.join(whiteDir, c.id, '白模.png'); const ok = fs.existsSync(f) && fs.statSync(f).size > 8000; if (!ok) failed.push({ shot_id: c.shot_id || '', id: c.id, step: '白模', error: '白模没渲出来' }); return ok; });
  // ④⑤ 美术 + 审
  const artDir = path.join(dir, 'art'); fs.mkdirSync(artDir, { recursive: true });
  const results = {};
  for (const [i, c] of ready.entries()) {
    if (ctx.isAborted && ctx.isAborted()) throw new Error('已停止');
    say('美术加工 ' + c.id + '（' + (i + 1) + '/' + ready.length + '）');
    // 本轮只有真正审过的图可作材质基准；fallback 不能成为后续审图的“已审图3”。
    const ref = (ready.find((x) => results[x.id]?.ok && !results[x.id].fallback && !localRepairs[x.shot_id]) || null);
    const refAbs = ref ? results[ref.id].file : (c.id !== 'O1' ? trustedOverviewColorReference(dir, sceneId, loadAccepted(ctx.projectId, sceneId)) : '');
    // 单镜空场图每镜都要有：多试几次，都不过就取毛病最少的一张兜底（标 fallback，站位验收重点看）
    const repair = localRepairs[c.shot_id];
    try { results[c.id] = await artOne(ctx, M, c, repair?.whiteAbs || path.join(whiteDir, c.id, '白模.png'), repair ? path.join(repair.dir, 'candidate') : path.join(artDir, c.id), deps, refAbs, { ...(c.kind === 'shot' ? { maxTries: 6, fallback: true } : {}), note: (opts.notes || {})[c.kind === 'shot' ? c.shot_id : 'overview'] || '', seed0: Number(opts.seedBase) || 7, repair }); } catch (e) { results[c.id] = { ok: false, error: e.message, tries: [] }; }
    if (!results[c.id].ok) failed.push({ shot_id: c.shot_id || '', id: c.id, step: '美术审图', error: results[c.id].error || arr(results[c.id].tries).map((t) => t.how + '：' + t.notes.join('；')).join(' | ') });
  }
  // ⑥ 候选均保留，但只有真正审过的图或可核验的历史 O1 可作调色基准。
  // Local corrections keep their reviewed bytes and cannot seed cross-shot review/coloring.
  for (const c of ready.filter((c) => localRepairs[c.shot_id] && results[c.id]?.ok)) fs.copyFileSync(results[c.id].file, localRepairs[c.shot_id].resultAbs);
  const candidates = ready.filter((c) => results[c.id] && results[c.id].ok && !localRepairs[c.shot_id]);
  const passed = candidates.filter((c) => !results[c.id].fallback);
  const finalDir = path.join(dir, '定稿'); fs.mkdirSync(finalDir, { recursive: true });
  const rec = loadAccepted(ctx.projectId, sceneId); rec.shots = rec.shots || {}; rec.failed = {};
  for (const shotId of Object.keys(localRepairs)) {
    if (rec.shots[shotId]) { rec.shots[shotId].site_ok = false; rec.shots[shotId].site_note = localRepairs[shotId].note; }
  }
  for (const f of failed) rec.failed[f.id || f.shot_id] = f.step + '：' + String(f.error).slice(0, 300);
  let colorReference = null;
  if (candidates.length) {
    const named = path.join(dir, '_调色输入'); fs.rmSync(named, { recursive: true, force: true }); fs.mkdirSync(named, { recursive: true });
    for (const c of candidates) fs.copyFileSync(results[c.id].file, path.join(named, c.id + '.png'));
    const refC = passed.find((c) => c.id === 'O1') || null;
    // Recheck the historical bytes before use; generation may take a long time.
    const oldO1 = !refC ? trustedOverviewColorReference(dir, sceneId, rec) : '';
    if (oldO1) fs.copyFileSync(oldO1, path.join(named, 'O1.png'));
    const refPath = refC ? path.join(named, 'O1.png') : oldO1 ? path.join(named, 'O1.png') : passed.length ? path.join(named, passed[0].id + '.png') : '';
    if (refPath) {
      colorReference = imageReceipt(mvRel(sceneId, '_调色输入', path.basename(refPath)), refPath);
      say('统一调色 ' + candidates.length + ' 张（以可信基准 ' + path.basename(refPath, '.png') + ' 为准）');
      await (deps.runPy || runPy)(py, [path.join(TOOLS, 'color_match.py'), refPath, finalDir, ...candidates.map((c) => path.join(named, c.id + '.png')).filter((f) => f !== refPath)]);
    } else {
      say('没有可信调色基准，保留 ' + candidates.length + ' 张候选的原色，等待验收');
      for (const c of candidates) fs.copyFileSync(path.join(named, c.id + '.png'), path.join(finalDir, c.id + '.png'));
    }
  }
  // ⑦ 总图：四张总览都过才合成
  const sname = M.name || sceneId;
  const ovOk = ['O1', 'O2', 'O3', 'O4'].every((k) => results[k] && results[k].ok);
  let overview = { ok: false };
  if (ovOk) {
    const out = path.join(dir, '总图.png');
    const planMarked = path.join(dir, '平面图_门窗.png');   // 平面图标门窗（窗、幕墙蓝线，门棕线，小字名）
    await (deps.runPy || runPy)(py, [path.join(TOOLS, 'plan_marks.py'), masterFile, path.join(whiteDir, '平面图', '白模.png'), planMarked]);
    await (deps.runPy || runPy)(py, [path.join(TOOLS, 'compose_overview.py'), out, planMarked, ...['O1', 'O2', 'O3', 'O4'].map((k) => path.join(finalDir, k + '.png'))]);
    const rel = mvRel(sceneId, '总图.png');
    rec.overview = { file: rel, size: fs.statSync(out).size, at: Date.now(), site_ok: false,
      color_reference: imageReceipt(mvRel(sceneId, '定稿', 'O1.png'), path.join(finalDir, 'O1.png')) };   // 新图要等站位验收（site_check）才送出片
    overview = { ok: true, file: rel, asset_id: upsertAsset(ctx.projectId, MV_KIND.overview, sceneId, sname + '·多视角总图', rel, { scene_id: sceneId }) };
  }
  // ⑧ 入库
  const shotOut = [];
  for (const c of cams.filter((x) => x.kind === 'shot')) {
    const r = results[c.id] || { ok: false, tries: [] };
    let file = '';
    if (r.ok) {
      const repair = localRepairs[c.shot_id];
      file = repair?.resultRel || mvRel(sceneId, '定稿', c.id + '.png');
      const abs = repair?.resultAbs || path.join(finalDir, c.id + '.png');
      const repairMeta = repair ? { repair: { mode: 'material-local', receipt: repair.receipt } } : {};
      rec.shots[c.shot_id] = { id: c.id, ...imageReceipt(file, abs), cam: fullMvCamera(c), at: Date.now(), site_ok: false, ...(r.fallback ? { fallback: true } : {}), ...repairMeta };
      upsertAsset(ctx.projectId, MV_KIND.shot, c.shot_id, sname + '·' + (c.chapter || '') + '第' + c.idx + '镜机位场景图', file, { scene_id: sceneId, shot_id: c.shot_id, fallback: !!r.fallback, ...repairMeta });
    }
    shotOut.push({ shot_id: c.shot_id, idx: c.idx, chapter: c.chapter, ok: r.ok, fallback: !!r.fallback, file, tries: r.tries, ...(localRepairs[c.shot_id] ? { repair: { mode: 'material-local', receipt: localRepairs[c.shot_id].receipt } } : {}) });
  }
  saveAccepted(ctx.projectId, sceneId, rec);
  const report = { scene_id: sceneId, at: Date.now(), overview, shots: shotOut, overviews: ['O1', 'O2', 'O3', 'O4'].map((k) => ({ id: k, ok: !!(results[k] && results[k].ok), tries: (results[k] || {}).tries })), failed, color_reference: colorReference };
  fs.writeFileSync(path.join(dir, '运行记录_' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'), JSON.stringify(report, null, 1));
  say('完成：' + sceneMvSummary(report));
  return report;
}

export function sceneMvSummary(report) {
  const shots = arr(report.shots);
  const passed = shots.filter((s) => s.ok && !s.fallback).length;
  const fallback = shots.filter((s) => s.ok && s.fallback).length;
  return '总图' + (report.overview?.ok ? '过' : '未过')
    + '；机位场景图审图通过 ' + passed + '/' + shots.length
    + (fallback ? '；待验收备用 ' + fallback : '')
    + (arr(report.failed).length ? '；未过 ' + report.failed.length + ' 项（见 mv/运行记录）' : '');
}

/** 后台任务包一层（接口用）：Jobs 里能看到进度和结果。 */
export function startSceneMvJob(projectId, sceneId, cfg, opts = {}) {
  const job = Jobs.create({ projectId, type: SCENE_MV_JOB, checkpoint: { scene_id: sceneId, ...opts, deps: undefined } });
  Jobs.update(job.id, { status: 'running', phase: '场景多视角', detail: sceneId });
  const ctx = { projectId, cfg, jobId: job.id, isAborted: () => { const j = Jobs.get(job.id); return !!(j && j.status === 'cancelled'); }, report: (r) => Jobs.update(job.id, { phase: r.phase, detail: r.detail }) };
  const done = runSceneMv(ctx, sceneId, opts)
    .then((rep) => { Jobs.update(job.id, { status: 'done', phase: '完成', detail: sceneMvSummary(rep), finishedAt: Date.now() }); return rep; })
    .catch((e) => { Jobs.update(job.id, { status: 'failed', phase: '失败', error: e.message, finishedAt: Date.now() }); throw e; });
  return { job_id: job.id, done };
}
