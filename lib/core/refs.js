import path from 'node:path';
import { sceneMasterForAsset, sceneMasterArtViews, getSceneMaster } from './scene-master.js';
import { mvOverviewFor, mvShotImageFor, mvSceneOfShot, mvShotSceneOf, MV_KIND, loadAccepted } from './scene-mv.js';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { rigPython, masterFileFor } from './scene-render.js';
import { projectDir } from './config.js';
import { uploadTaskInput } from './backend.js';
import { extractFrame } from './ffmpeg.js';
import { logger } from './logger.js';
const liveLogger = logger; const noop = () => {}; const SILENT = { debug: noop, info: noop, warn: noop, error: noop };
import { toVideoReferenceImage, videoRefKind } from './videoref-crop.js';
import { dialogueVoiceSpeakers, MAX_AUDIO_REFS } from './prompts.js';
import { voiceSampleFor } from './offscreen-lines.js';
import { nameMatches } from '../shared/index.js';
import { pickCostumeForFacing, refFacingEnabled } from './ref-facing.js';
import { archivedIdSet, isArchivedAsset } from './asset-archive.js';
import { emptyPlateFor } from './empty-plate.js';
const PLATE_NAME_RE = /·空场(·|$)/;
/** 地点名：去掉「L02_MV·」前缀和「·多视角定义图 / ·空场·…」后缀（同 scene-plates.placeNameOf；那边引了本文件，这里不反引）。 */
export const placeOfScene = (n) => String(n || '').replace(/^L\d+[A-Za-z]*_MV·/, '').replace(/·(多视角(定义图|总图)|空场)(·.*)?$/, '').trim();

// 项目内相对路径 -> 绝对路径（asset.image_path / voice_ref 均相对项目目录存储）。
// 必须在这里做越界防护：rel 不全是可信的内部产物——asset.image_path / voice_ref 可由 HTTP PATCH、
// 以及 LLM 工具（update_asset.voice_ref、edit_asset_image.reference_image_path）写入，
// 而 novel 正文可经提示注入操纵这些工具参数。一旦 rel 是 '../..' 或绝对路径，
// path.resolve 会逃出项目目录，随后被 references 删除时 unlinkSync、被参考图提交时
// uploadTaskInput 上传到 ComfyUI/RunningHub、被 imageToDataUrl 读成 base64 —— 等于任意文件删/读。
// 越界一律返回 null，调用方按「文件不存在」处理（各调用点都已判 null）。
export function resolveProjectPath(projectId, rel) {
  if (!rel) return null;
  const base = projectDir(projectId);
  const abs = path.resolve(base, rel);
  const inside = path.relative(base, abs);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return null;
  return abs;
}

// 懒生成章节首帧预览图（存在即复用）：从章节第一个已完成分镜的视频抽首帧存为 jpg。
// 同一章节的抽取只允许一个在跑：GET /chapters 会被前端高频轮询（WS 每条进度都刷新 + 运行期每 2.5s 一次），
// 少了这道闸门，同一张 posters/<章节id>.jpg 会被多个请求并发抽取/写入，既同时起一堆 ffmpeg，
// 又可能写出半截文件——而「存在即复用」会让这张坏图被永久缓存下来。
// 放 globalThis：server.js 和 Next 路由各加载一份本模块，模块级状态各记各的会互相看不见（总导 12-13 排查，同类坑踩过两次）
const posterInflight = globalThis.__icPosterInflight || (globalThis.__icPosterInflight = new Set());
export async function ensureChapterPoster(projectId, chapterId, firstDoneShot) {
  const rel = 'posters/' + chapterId + '.jpg';
  const abs = resolveProjectPath(projectId, rel);
  if (!abs) return '';
  if (fs.existsSync(abs)) return rel;
  if (posterInflight.has(abs)) return '';
  posterInflight.add(abs);
  try {
    const videoAbs = resolveProjectPath(projectId, firstDoneShot.video_path);
    if (!videoAbs || !fs.existsSync(videoAbs)) return '';
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    await extractFrame(videoAbs, abs);
    return fs.existsSync(abs) ? rel : '';
  } catch { return ''; } finally { posterInflight.delete(abs); }
}

// 组装一个分镜的参考素材（MiniMax H3 全能参考范式：多图 + 多音视频）。
// 顺序：人物图 -> 场景图 -> 道具图 -> 人物语音。
// upload=false：只解析参考清单与标签，不向 ComfyUI 上传文件（「仅 LLM 改写提示词、不渲染」用，
// 该路径无需 ComfyUI，也就不应因 ComfyUI 未启动而失败）。
const DIRS = ['北', '东', '南', '西'];
const SIDE_KEY = { north: 0, east: 1, south: 2, west: 3 };
/** 罗盘角 → 朝向（0＝北、90＝东） */
export const yawDir = (yaw) => DIRS[((Math.round(Number(yaw) / 90) % 4) + 4) % 4];
/** 有锚点照片时去掉空场底图（emptyPlate），原地改 references，返回去掉的标签。 */
export function dropPlatesWithAnchors(references) {
  const out = [];
  if (!references.some((r) => r && r.sceneMv === 'anchor')) return out;
  for (let i = references.length - 1; i >= 0; i--) if (references[i] && references[i].emptyPlate) { out.push(references[i].label); references.splice(i, 1); }
  return out;
}
const YAW_OF = { north: 0, east: 90, south: 180, west: 270 };
/** 提示词第一句写机位朝向的（camera … looking / facing / toward 北东南西）→ 罗盘角；没写返回 null。 */
export function promptYaw(text) {
  const m = String(text || '').match(/\bcamera\b[^.;\n]{0,160}?\b(?:looking|facing|toward|towards)\s+(?:due\s+|straight\s+)?(north|south|east|west)\b/i);
  return m ? YAW_OF[m[1].toLowerCase()] : null;
}
/**
 * 本地点站位验收过的锚点，按和本镜机位朝向的角度差挑最多 max 张：{ id, abs, label }。
 * 标签写「朝X拍：正对X墙（墙上的门窗）；画面左边是…墙、右边是…墙」，让模型知道每张是从哪个方向看的同一个房间。
 */
export function anchorRefsFor(pid, sceneId, shot, { max = 4 } = {}) {
  const rec = loadAccepted(pid, sceneId);
  const sm = getSceneMaster(pid, sceneId); const M = (sm && sm.master) || {};
  const ops = Array.isArray(M.openings) ? M.openings : [];
  let want = null;
  try { const rig = typeof shot.camera_rig === 'string' ? JSON.parse(shot.camera_rig || '{}') : (shot.camera_rig || {}); const c = (rig.first || rig.cam || rig); if (Number.isFinite(Number(c.yaw))) want = Number(c.yaw); } catch { /* 没机位按原顺序 */ }
  const e = (rec.shots || {})[shot.id]; if (want == null && e && e.cam && Number.isFinite(Number(e.cam.yaw))) want = Number(e.cam.yaw);
  // 提示词写的机位朝向和机位表差得远：按提示词挑（12-15 第1章第38镜：机位表朝北、提示词朝西拍侧门那面墙，送了 4 张朝北的走廊照片，墙画成了端墙）
  const tw = promptYaw(shot.video_prompt);
  if (tw != null && (want == null || Math.abs(((tw - want) + 540) % 360 - 180) > 60)) {
    if (want != null) logger.warn('机位表朝向 ' + want + '° 和提示词写的朝向 ' + tw + '° 对不上，锚点照提示词挑：' + String(shot.id).slice(0, 8));
    want = tw;
  }
  const diff = (y) => (want == null ? 0 : Math.abs(((Number(y) - want) + 540) % 360 - 180));
  const list = Object.values(rec.anchors || {}).filter((a) => a && a.site_ok === true && a.file && a.cam && fs.existsSync(path.join(projectDir(pid), a.file)));
  return list.sort((a, b) => diff(a.cam.yaw) - diff(b.cam.yaw)).slice(0, max).map((a) => {
    const i = ((Math.round(Number(a.cam.yaw) / 90) % 4) + 4) % 4;
    const side = (k) => Object.keys(SIDE_KEY).find((x) => SIDE_KEY[x] === ((i + k) % 4));
    const on = (sd) => ops.filter((o) => o.side === sd).map((o) => o.name || o.kind).join('、');
    const front = side(0); const fo = on(front);
    return { id: a.id, abs: path.join(projectDir(pid), a.file),
      label: '本地点照片（朝' + DIRS[i] + '拍：正对' + DIRS[i] + '墙' + (fo ? '，墙上是' + fo : '') + '；画面左边是' + DIRS[(i + 3) % 4] + '墙、右边是' + DIRS[(i + 1) % 4] + '墙。同一个房间不同朝向的空场照片，只作空间、材质和门窗位置参考，不是首帧，视频里不出现这张图）' };
  });
}

/**
 * 本镜白模站位图（CPU 渲染，几秒）：有机位（camera_rig.first）且画里有有名人物才出；按机位＋人物算指纹缓存在 mv/站位图/<镜 id>.png，
 * 站位表或机位改了就重渲。渲染失败返回 ''（不挡出片）。
 */
export function blockingCardFor(cfg, pid, sceneId, shot) {
  try {
    const rig = typeof shot.camera_rig === 'string' ? JSON.parse(shot.camera_rig || '{}') : (shot.camera_rig || {});
    if (!rig || !rig.first || !(rig.people || []).some((p) => p && p.role && p.role !== 'bg')) return '';
    const master = masterFileFor(pid, sceneId); if (!master) return '';
    const dir = path.join(projectDir(pid), 'scene_master', String(sceneId), 'mv', '站位图'); fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, shot.id + '.png'); const sig = path.join(dir, shot.id + '.json');
    const want = JSON.stringify({ first: rig.first, people: rig.people, m: fs.statSync(master).mtimeMs });
    if (fs.existsSync(out) && fs.existsSync(sig) && fs.readFileSync(sig, 'utf8') === want) return out;
    const job = path.join(dir, shot.id + '_rig.json');
    fs.writeFileSync(job, JSON.stringify({ first: rig.first, people: rig.people, W: 1280, H: 720 }));
    execFileSync(rigPython(cfg), [path.join(process.cwd(), 'tools', 'scene_render', 'blocking_card.py'), master, job, out], { stdio: 'ignore', timeout: 60000 });
    if (!fs.existsSync(out)) return '';
    fs.writeFileSync(sig, want);
    return out;
  } catch (e) { logger.warn('白模站位图没渲出来，本镜不送：' + e.message); return ''; }
}

/** 送出去的参考里有没有场景图（总图、锚点、机位图、四视图、场景背景都算）。 */
export function hasSceneImage(references) { return references.some((r) => r.type === 'image' && (r.sceneMv || r.sceneView || /场景/.test(String(r.label || '')))); }

// preview：只看会送哪些图（点出片时的提醒用）——不渲白模站位图、不写日志，和 upload:false 一起用
/** 参考图超过 9 张时删图的先后（总导 12-15）：只供上游推理的平面/结构图 → 家具参考 → 本镜道具 → 道具母版 → 场景多视角总图
 * → 本地点照片（离本镜朝向最远的先删，至少留 1 张）→ 分镜里点了名的道具。人物、本镜场景图 / 机位场景图、站位图、UI 母版、最后一张本地点照片不删。 */
export const IMAGE_DROP_ORDER = [
  ['场景平面图', (r) => r.sceneView === 'plan'],
  ['场景结构图', (r) => !!r.sceneView],
  ['家具参考', (r) => r.sceneMv === 'furniture'],
  ['本镜没点名的道具', (r) => r.refKind === 'prop' && !r.named],
  ['道具母版', (r) => r.refKind === 'prop_master'],
  ['场景多视角总图', (r) => r.sceneMv === 'overview'],
  ['本地点照片', (r, all) => r.sceneMv === 'anchor' && all.filter((x) => x.sceneMv === 'anchor').length > 1],
  // 还超就删场景定义图、同类配角（12-16 第3章第28镜：7 个人物＋2 张本地点照片＋_MV 定义图＋站位图 = 11 张，删到 10 张就删不动，写手三次拿不到 brief，这镜没写成）
  ['场景多视角定义图（已有本地点照片）', (r, all) => !r.sceneMv && /多视角(?:空间)?定义图/.test(String(r.label || '')) && all.some((x) => x.sceneMv === 'anchor')],
  ['同一类配角的第二张起（名字只差甲乙丙丁，留第一张）', (r, all) => { const m = isCharRef(r) && /^(.+?)[甲乙丙丁戊己庚辛]（/.exec(String(r.label || '')); return !!m && all.some((x) => x !== r && isCharRef(x) && all.indexOf(x) < all.indexOf(r) && String(x.label || '').startsWith(m[1])); }],
  ['本镜点了名的道具', (r) => r.refKind === 'prop'],
];
const isCharRef = (r) => r.type === 'image' && !r.sceneMv && !r.sceneView && !r.refKind && /（[^）]*(?:人物形象|人物三视图)/.test(String(r.label || ''));
const escRe = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const IN_FRAME_ACT_RE = /^(?:正|还|也|就|又|已经?|仍|都|一直|慢慢|悄悄|赶紧|连忙)?(?:坐|挽着|挎着|剥|站在|站着|站到|站起|蹲|躺|靠|趴|盯着|看着|看见|望着|瞄|抬|低头|垂|转|侧|伸手|把|拿|端|攥|握|推|拉|走|跑|起身|笑|点头|摇头|皱|张嘴|开口|说|嚷|喊|叫|捂|拍|指着|摆手|挥手|仰头|撇|抿|掰|一愣|愣|按|戳|写|打字|埋低|举|放)/;
const OFF_CLAUSE_RE = /画外|画面外|画框外|裁在画外|裁出画|不入画|不入镜|不在画面|在机位(?:两旁|旁|身后|后)|在镜头后|这一侧|离场|已离开|声音|电话|心声|回忆|视频里|照片|聊天|屏幕上|发来/;
const NEIGHBOR_NAME_RE = /^(?:男同事|女同事|邻座|同事[甲乙丙丁]?)$/;
const stripPlateBg = (s) => String(s || '').replace(/后排同事固定不变：[^\n｜]*?（固定名单完）/g, '');

/**
 * 判断某已绑角色在本镜是否明确处于画外 / 被裁出画（Batch 3：避免把画外角色人脸图送给 H3 导致强行画入画面或 180° 翻轴）。
 * 仅用于决定是否跳过**图片参考**；画外说话人的音色参考（voice_ref）仍照常挂载。
 * 保守原则：只要任一句明确写该角色在画内表演/同框，或本镜只有 1 个角色，一律返回 false（绝不误杀画内人物）。
 */
export function isCharacterOffscreenForImage(shot, charName, allCharNames = []) {
  const name = String(charName || '').split(/[·・（(]/)[0].trim();
  if (!shot || !name) return false;
  const others = (allCharNames || []).map((n) => String(n || '').split(/[·・（(]/)[0].trim()).filter((n) => n && n !== name && n !== '系统');
  if (!others.length) return false;
  const cam = String(shot.camera || '');
  const vis = stripPlateBg(shot.visual || '');
  const rawSub = stripPlateBg(typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots || ''));
  // sub_shots 每行格式「0-6s：画面｜镜头｜说话人：台词」，只取画面段避免台词里喊名字被误当画内出场
  const sub = rawSub.split(/\r?\n/).map((l) => l.split(/[｜|]/)[0]).join('\n');
  const body = vis + '\n' + sub;
  const en = escRe(name);
  const aliases = [name];
  if (name.length >= 4 && !/[甲乙丙丁戊己庚辛]$/.test(name)) {
    const suf = name.slice(-2);
    if (!others.some((o) => o.includes(suf))) aliases.push(suf);
  }
  const enAny = '(?:' + aliases.map(escRe).join('|') + ')';

  // ① 保守护栏：只要机位或画面明确把该角色摆在画内（同框/画面左中右/朝向或正对该角色/双人镜仅2人/画内动作），绝不跳过
  if (new RegExp('(?:画面[左右中][侧边后前]?[^，。；\\n]{0,8}' + enAny + '|' + enAny + '(?:居中|正前方|斜正面|在画面[左右中]|[^，。；\\n]{0,4}同框)|(?:对着|正对|对准|朝向?|面向|拍|取)[^，。；\\n]{0,10}' + enAny + ')').test(cam)) return false;
  if (others.length === 1 && /(?:双人|画里两人|两人同框|朝两人)/.test(cam)) return false;
  for (const cl of body.split(/[。；;！!？?\n｜]/)) {
    if (!cl.includes(name) || OFF_CLAUSE_RE.test(cl)) continue;
    let i = cl.indexOf(name);
    while (i >= 0) {
      const before = cl.slice(Math.max(0, i - 2), i);
      const after = cl.slice(i + name.length);
      const winBefore = cl.slice(Math.max(0, i - 14), i);
      const isGazeTarget = /(?:朝向?|面向|看向|望着|盯着|冲着?|转头看|目光落在)[^，。；\n]{0,8}$/.test(winBefore);
      const subj = i === 0 || /[，,、：:\s和与跟边侧旁后前里道）)]$/.test(before) || /(?:切|续|头)[。.]?\s*$/.test(before);
      const posIn = (!isGazeTarget && /(?:画面?[左右中](?:侧|边|后方?|前方?)?(?:的|是)?|(?:身边|旁边|身旁)的)$/.test(cl.slice(Math.max(0, i - 8), i)))
        || /^(?:居中|同框|坐在|站在|在画面[左右中])/.test(after);
      if ((subj && !isGazeTarget && IN_FRAME_ACT_RE.test(after)) || posIn) return false;
      i = cl.indexOf(name, i + name.length);
    }
  }

  const full = cam + '\n' + body;
  const camSegs = cam.split(/[；;→]+/).map((x) => x.trim()).filter((x) => x && !/^(?:同机位|同一[^，。；\n]{0,6}|固定|MOVE|CUT|黑场)/.test(x));
  const multiWideCam = camSegs.length > 1 && camSegs.some((seg) => /(?:全景|双人|两人|三人|同框|朝两人|朝三人)/.test(seg));
  // ② 显式写明该角色在画外 / 裁在画外 / 机位旁画外 / 不入画（且整镜无宽景/多人切回把该角色拍入）
  if (!multiWideCam && new RegExp(en + '[^，。；\\n]{0,14}(?:在(?:机位|镜头)?(?:两旁|旁|身后|后|后方)?画外|裁在画外|裁出画|不入画|不入镜|不在画面|画面外|在机位(?:两旁|旁|身后|后)|在镜头后)').test(full)) return true;
  // ③ 邻座被明确写「左右邻座裁在画外 / 在机位两旁画外」
  if (!multiWideCam && NEIGHBOR_NAME_RE.test(name) && /(?:左右邻座|邻座)[^，。；\n]{0,10}(?:画外|裁在画外|裁出画|在机位(?:两旁|旁|身后|后)|不入画|不入镜)/.test(full)) return true;
  // ④ 机位写明单人取景「只取<他人>胸口以上 / 只拍<他人> / 画里只有<他人> / <他人>(正面)单人」（非多机位切宽景）
  const soloTargets = multiWideCam ? [] : [
    ...[...cam.matchAll(/(?:只取|只拍|画里只有)([^，。；\n]{2,10}?)(?:胸口|上半身|半身|肩以上|脸|一人|，|；|$)/g)].map((m) => m[1].trim()),
    ...others.filter((o) => new RegExp(escRe(o) + '(?:正面|侧面|斜正面)?单人').test(cam)),
  ];
  if (soloTargets.length && !soloTargets.some((t) => aliases.some((a) => t.includes(a))) && !new RegExp('(?:对着|正对|朝向?)' + enAny).test(cam) && !new RegExp(enAny + '(?:正面|侧面|斜正面)?单人').test(cam)) return true;
  // ⑤ 机位放在「<本角色>这一侧」去拍别人（要求所有有效机位段都不拍本角色且无宽景/多人切回）
  if (!multiWideCam && new RegExp(en + '这一侧').test(cam) && !new RegExp('(?:对着|朝向?)' + en).test(cam)) {
    const allSegsTargetOther = camSegs.every((seg) => !/(?:全景|双人|两人|三人|同框)/.test(seg) && (seg.includes(name + '这一侧') || /画里(?:只有)?一人/.test(seg) || /特写/.test(seg)));
    if (allSegsTargetOther) return true;
  }
  // ⑥ 全部有效机位段都是「画里一人」且明确对着另一角色（不切回本角色、不切宽景）
  if (!multiWideCam && camSegs.length >= 1 && camSegs.every((seg) => /画里(?:只有)?一人/.test(seg)) && others.some((o) => new RegExp('(?:对着|朝向?)' + escRe(o)).test(cam)) && !new RegExp('(?:对着|朝向?)' + en).test(cam)) return true;
  // ⑦ 机位/画面点名「三人同框/三人都坐」并已列出三人（不含本角色）且本角色全文未出现在画面和机位中
  if (/(?:三人同框|三人都坐在|三人坐在原位)/.test(full) && !vis.includes(name) && !cam.includes(name)) return true;
  // ⑧ 单机位明确只拍/对着另一名角色（无宽景/多人同框字样），且本角色在画面正文仅作方位/被指对象或完全未出现（如机位底图「江澈工位前南侧朝北微仰拍韩志成」）
  if (camSegs.length === 1 && !/(?:全景|双人|两人|三人|多人|同框|合影)/.test(cam)
    && others.some((o) => new RegExp('(?:对着|正对|微仰拍|略俯拍|平视拍|仰拍|俯拍|单拍|拍)' + escRe(o)).test(cam))
    && !new RegExp('(?:对着|正对|微仰拍|略俯拍|平视拍|仰拍|俯拍|单拍|拍|朝向?)' + enAny).test(cam)) {
    const nonRefMentions = body.split(/[。；;！!？?\n｜]/).filter((cl) => {
      if (!cl.includes(name) || OFF_CLAUSE_RE.test(cl)) return false;
      // 去掉纯方位/被指/视线对象提及（如「江澈桌前」「江澈工位」「指着江澈」「朝江澈」），若仍残余名字则说明画内出场
      const stripped = cl.replace(new RegExp(en + '(?:的)?(?:工位|桌前|桌子|桌上|桌边|座位|这边|那边|一侧|方向|身后|身前|面前)', 'g'), '')
        .replace(new RegExp('(?:指着|看着|盯着|望着|冲着?|对着|朝向?|面向|问|训斥|打断|叫|喊|留给|递给)' + en, 'g'), '');
      return stripped.includes(name);
    });
    if (!nonRefMentions.length) return true;
  }
  return false;
}
/** 原地删到 9 张以内；返回 { dropped:[{ label, why }] }。删不到 9 张以内的留给调用方报错。 */
export function trimImageRefs(references, max = 9) {
  const dropped = [];
  const imgs = () => references.filter((r) => r.type === 'image').length;
  for (const [why, test] of IMAGE_DROP_ORDER) {
    while (imgs() > max) {
      // 同一类里删排在最后的（本地点照片按朝向排好，最后的离本镜朝向最远；道具按绑定顺序，后绑的先删）
      let i = -1; for (let k = references.length - 1; k >= 0; k--) if (references[k].type === 'image' && test(references[k], references)) { i = k; break; }
      if (i < 0) break;
      dropped.push({ label: references[i].label, why });
      references.splice(i, 1);
    }
  }
  return { dropped };
}

export async function assembleShotReferences({ cfg, project, shot, assets, upload = true, preview = false, noTrim = false, skipOffscreenImages = false }) {
  const logger = preview ? SILENT : liveLogger;
  const pid = project.id;
  // 同一张素材在一个镜头里只出一次：character_ids / scene_ids / prop_ids 可能因历史数据或
  // 外部写入出现重复 id，重复上传不仅白占「最多 9 张参考图」的名额，还会让同一个人物在
  // 参考素材里出现两次。
  // 已归档／作废的资产还绑在镜头上时不送（总导 12-16 第2集：「空场·老板侧」归档后没解绑，照送，第27镜照它画出带显示器的桌子）
  let archivedSet = null; try { archivedSet = archivedIdSet(pid, project); } catch { archivedSet = null; }
  const archivedSkipped = [];
  const uniqAssets = (ids) => {
    const seen = new Set();
    const out = [];
    for (const id of (ids || [])) {
      const key = String(id || '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const a = assets.find((x) => x.id === key);
      if (a && isArchivedAsset(a, archivedSet)) { archivedSkipped.push(a.name); continue; }
      if (a) out.push(a);
    }
    return out;
  };
  const charIds = (shot.character_ids && shot.character_ids.length) ? shot.character_ids : [];
  const sceneIds = (shot.scene_ids && shot.scene_ids.length) ? shot.scene_ids : [];
  const chars = uniqAssets(charIds);
  const scenes = uniqAssets(sceneIds);
  const props = uniqAssets(shot.prop_ids);
  const costumeIds = (shot.costume_ids || []).filter(Boolean).filter((id) => { const c = assets.find((x) => x.id === id); if (c && isArchivedAsset(c, archivedSet)) { archivedSkipped.push(c.name); return false; } return true; });
  if (archivedSkipped.length) logger.warn('参考组装：本镜还绑着已归档／作废的资产，不送：' + archivedSkipped.join('、'));
  // 服装替换：把 costume 资产按 parent_id 归属到角色；有服装时角色参考图改用服装图
  const costumeByChar = {};
  const costumeBound = {};
  // 服装归谁（12-05 一致性抽检 8-7/8-14）：服装挂在同名的另一个角色资产下（重复建档）时，parent_id 对不上本镜的人，
  // 服装被当成「主人不在本镜」单独送、本人照送底图（第一天的衣服），衣服跳回去。按 parent 的名字（没有就取服装名「·」前面）对回本镜同名角色
  const ownerOf = (c) => {
    if (!c || !c.parent_id || chars.some((x) => x.id === c.parent_id)) return c && c.parent_id;
    const p = assets.find((a) => a.id === c.parent_id);
    // 只在 parent 是作废/归档的重复槽（asset-archive 认定），或没图的空槽时改归属；在用、有图的另一个同名人不动
    let arch = null; try { arch = archivedIdSet(pid, project); } catch { arch = null; }
    if (p && !(isArchivedAsset(p, arch) || !p.image_path)) return c.parent_id;
    const nm = String((p && p.category === 'character' && p.name) || String(c.name || '').split(/[·・_]/)[0] || '').trim();
    const hit = nm ? chars.filter((x) => nameMatches(x.name, nm) && nameMatches(nm, x.name)) : [];
    if (hit.length === 1) { logger.warn('参考组装：服装「' + c.name + '」挂在另一个同名角色资产下（' + String(c.parent_id).slice(0, 8) + '），按名字归给本镜的「' + hit[0].name + '」'); return hit[0].id; }
    return c.parent_id;
  };
  for (const cid of costumeIds) {
    const c = assets.find((a) => a.id === cid && a.category === 'costume');
    const o = ownerOf(c);
    if (o) { costumeByChar[o] = c; (costumeBound[o] ||= []).push(c); }
  }
  // 服装图按朝向选（2026-11-18）：每个角色只送一张服装图，同一件衣服有 正面/侧面/背面 图时，
  // 本镜该角色是背面（背影/背对镜头/从背后拍，读 camera、visual、sub_shots）→ 背面图；正面、侧面或看不出 → 正面图。
  // 没有朝向标记时照旧；背面镜缺背面图退回正面图并告警；只换图、不拦截。关闭：generation.refFacing='off'。
  const facingNotes = [];
  if (refFacingEnabled(cfg)) {
    for (const ch of chars) {
      if (!costumeBound[ch.id]) continue;
      const r = pickCostumeForFacing({ shot, character: ch, bound: costumeBound[ch.id], assets, otherNames: chars.map((x) => x.name) });
      if (r.asset) costumeByChar[ch.id] = r.asset;
      if (r.note) { facingNotes.push(r.note); (r.level === 'warn' ? logger.warn : logger.info)('参考图朝向：' + r.note); }
    }
  }
  // 年龄变体：把 age 资产按 parent_id 归属到角色；有时间跳跃时角色参考图改用对应时期变体
  const ageIds = (shot.age_ids || []).filter(Boolean);
  const ageByChar = {};
  for (const aid of ageIds) {
    const a = assets.find((x) => x.id === aid && x.category === 'age');
    if (a?.parent_id) ageByChar[a.parent_id] = a;
  }
  // 至少需要一张参考图（人物或场景）；无图的人物会被自然跳过
  const hasImage = [...chars, ...scenes, ...props].some((a) => a?.image_path);
  if (!hasImage) throw new Error('请先为该分镜生成至少一张参考图（人物或场景）');

  const uploadImageRef = async (asset, role, prefer = '') => {
    if (!asset?.image_path) return null;
    const abs = resolveProjectPath(pid, asset.image_path);
    if (!abs || !fs.existsSync(abs)) return null;
    const ext = path.extname(abs) || '.png';
    const name = 'ic_' + pid.slice(0, 8) + '_' + role + '_' + asset.id.slice(0, 8) + ext;
    // 人物/服装/道具参考图送 H3 前先裁成「单人正面/左侧特写」（道具只裁白底多角度板），整张设定板不再送进去，
    // 从源头减少 H3 把三视图/设定板整张画进镜头。只裁不重绘；原图不动，裁切图另存 assets/_videorefs/（记源图 sha 与裁切框）。
    // 裁不准/出错一律回退原图并记 warn。关闭：config.generation.videoRefCrop = false。场景图不裁。
    // 人物 / 服装图：系统设置「人物参考图」缺省 sheet（整张三视图送进去，不裁）；设成 crop 才按旧做法裁单面。道具照旧裁。
    const cropThis = role === 'prop' || (role === 'char' && cfg?.generation?.characterRefSheet === 'crop');
    if (upload && cropThis && cfg?.generation?.videoRefCrop !== false) {
      const vr = await toVideoReferenceImage({
        projectDirAbs: projectDir(pid), asset, abs, kind: videoRefKind(asset), prefer,
        log: (lv, msg) => (lv === 'warn' ? logger.warn : logger.info)(msg),
      });
      if (vr?.path) return await uploadTaskInput(cfg, vr.path, 'ic_' + pid.slice(0, 8) + '_' + role + '_' + asset.id.slice(0, 8) + '_vr' + (prefer ? '_' + prefer : '') + '.png');
    }
    // 走渲染后端分派层（backend.uploadTaskInput）：原生通道返回本地文件名；RunningHub 通道必须
    // 把文件传到平台并返回平台的 fileName，云端工作流里的 LoadImage 才找得到它。
    // 原先固定调 comfyui.uploadToInput（写死 127.0.0.1:8188）：RunningHub 模式下参考图传到本机，
    // 云端任务因缺输入失败、本机没开 ComfyUI 时直接 ECONNREFUSED——「参考图 → 视频」整条不可用。
    return upload ? await uploadTaskInput(cfg, abs, name) : name;
  };

  const references = [];
  // 光幕（系统外观、光幕版式、UI 母版）不送给视频模型（Andy 12-13：空面板、全屏界面看着难受）：模型照图会画出空框或乱码，面板和字由后期合成；插入镜照旧送
  const noPanel = shot.mode !== 'ui_insert';
  const panelLike = (a) => !!a && (/光幕|面板|系统界面|UI ?母版/.test(String(a.name || '')) || /^系统(·|$)/.test(String(a.name || '')));
  // Batch 3：画外 / 裁出画角色跳过图片参考（保留 chars 供下方挂载画外音色参考）；
  // 对未写提示词、hBrief/hSave（skipOffscreenImages=true）以及按新编号写的提示词（maxPromptRef <= 跳过后总数）均跳过；
  // 仅当存量旧提示词的最高 REF 编号超过跳过后总数时回退补回，兼容未重写旧章。
  const charNames = chars.filter((c) => !(noPanel && panelLike(c))).map((c) => c.name);
  const offscreenImgIds = new Set();
  const rawPrompt = String((shot && shot.video_prompt) || '').trim();
  const maxPromptRef = rawPrompt ? Math.max(0, ...[...rawPrompt.matchAll(/__MINIMAX_H3_REF_(\d+)__/g)].map((m) => Number(m[1]))) : 0;
  if (noPanel && charNames.length >= 2) {
    const cands = chars.filter((c) => !(noPanel && panelLike(c)) && isCharacterOffscreenForImage(shot, c.name, charNames));
    // 保底：绝不把整镜所有人物图都删光
    if (cands.length < charNames.length) {
      for (const c of cands) offscreenImgIds.add(c.id);
    }
  }
  const skippedOffscreenChars = [];
  const buildCharRef = async (c) => {
    const costume = costumeByChar[c.id];
    const age = ageByChar[c.id];
    // 优先级：服装 > 年龄变体 > 角色原图（年龄与服装为两个独立维度，不做叠加）
    const imgAsset = (costume && costume.image_path) ? costume : ((age && age.image_path) ? age : c);
    const img = await uploadImageRef(imgAsset, 'char');
    if (!img) return null;
    // 不再向视频模型注入「三视图/设定板/多格」字样（EP15 #29 诱发模型反向画出设定板），仅声明作外观与服装参考
    const sheetNote = cfg?.generation?.characterRefSheet === 'crop' ? '' : '；仅作外观与服装参考，自然融入剧情实景';
    return { type: 'image', filename: img, label: c.name + (costume ? '（' + costume.name + sheetNote + '）' : (age ? '（' + age.name + sheetNote + '）' : '（人物形象' + sheetNote + '）')) };
  };
  const charRefSlots = [];
  let keptCharRefCount = 0;
  for (const c of chars) {
    if (noPanel && panelLike(c)) { facingNotes.push('「' + c.name + '」是光幕，不送给视频模型（后期合成）'); continue; }
    if (offscreenImgIds.has(c.id)) {
      skippedOffscreenChars.push(c.name);
      charRefSlots.push({ c, ref: null });
      facingNotes.push('「' + c.name + '」在本镜画外/裁出画，跳过人物图片参考（防 H3 强行画入画面或翻轴；若画外说话仍照常挂音色）');
      continue;
    }
    const r = await buildCharRef(c);
    charRefSlots.push({ c, ref: r });
    if (r) { references.push(r); keptCharRefCount++; }
  }
  // 场景结构资产（手册 13 号；总导 11-28 A/B 测试定 D 组）：绑定的场景资产属于某个场景母本、且母本四视图美术图审过了，
  // 就送「人物 → 平面 → 正 → 左 → 右」：_MV 旧图换成四视图；阶段变体（有人群）照旧送它自己，后面跟四视图。超 9 张先去平面图。
  // 关闭：config.generation.sceneMasterRefs = false。
  // 场景多视角（手册 13 号第八节；总导 11-28）：本镜地点的「多视角总图」过审了，就只送它 + 本镜「机位场景图」，
  // 同一地点的 _MV、四视图、阶段变体都不再送（一个地点只认一套空间图）。有首帧时机位场景图已经是首帧的结构底子，不再重复送。
  // 两张都只认 _审过记录.json 里登记过、大小对得上的；没过审一律不送。关闭：config.generation.sceneMvRefs = false。
  // 送出片的图还要站位验收过（总导 11-28）；关掉：config.sceneMv.siteCheck = false
  const site = cfg?.sceneMv?.siteCheck !== false;
  // 总图和本镜机位场景图分开认（总导 12-04）：总图没过审/没验收只是不送总图，本镜机位场景图验收过照送
  // 章节重拆后本镜还没有机位场景图：先按机位朝向把同地点作废旧镜的验收图（或同朝向锚点）迁过来（总导 12-15，第1章 29 张孤儿图）
  if (cfg?.generation?.sceneMvRefs !== false && !preview && !mvSceneOfShot(pid, shot) && !mvShotSceneOf(pid, shot, { site })) {
    try {
      const { Shots, Assets } = await import('./index.js'); const { migrateOrphansAll } = await import('./mv-migrate.js');
      const r = migrateOrphansAll(pid, Shots.list(pid, { includeObsolete: true }), { shotIds: [shot.id], getAsset: (x) => Assets.get(x) }).flatMap((x) => x.migrated);
      if (r.length) logger.info('机位场景图自动迁移：' + (shot.name || shot.id) + ' ← ' + r.map((x) => x.from.slice(0, 8)).join('、'));
    } catch (e) { logger.warn('机位场景图自动迁移失败：' + (e && e.message)); }
  }
  const mvSceneId = cfg?.generation?.sceneMvRefs === false ? '' : (mvSceneOfShot(pid, shot) || mvShotSceneOf(pid, shot, { site }));
  let anchorPlaces = null;   // 走锚点时本地点的地名（同地点别的场景图不再送，见下）
  const mvOverview = mvSceneId ? mvOverviewFor(pid, mvSceneId, { site }) : null;
  if (mvSceneId) {
    const tag = String(mvSceneId).replace(/[^\w-]/g, '').slice(0, 12);
    const up = async (abs, k) => (upload ? await uploadTaskInput(cfg, abs, 'ic_' + pid.slice(0, 8) + '_mv_' + tag + '_' + k + path.extname(abs)) : 'ic_' + pid.slice(0, 8) + '_mv_' + tag + '_' + k + path.extname(abs));
    if (mvOverview) references.push({ type: 'image', filename: await up(mvOverview.abs, 'ov'), sceneMv: 'overview', label: '场景多视角总图（同一地点的四角俯视 + 平面图拼成一张；只用来确定空间布局，视频里不出现拼图、分格或文字）' });
    // 机位落位出的首帧已经以机位场景图为结构底子，不再重复送；承接上一镜尾帧的首帧（prev_shot）照样送机位场景图
    const hasFirst = !!String(shot.first_frame_path || '').trim() && shot.first_frame_source !== 'prev_shot';
    // 场景参考默认走「锚点＋角度标签＋白模站位图」（总导 12-05 A/B/C 定 C，逐镜机位图退役）：本地点有站位验收过的锚点就送锚点
    // （按和本镜机位朝向的远近挑最多 4 张，每张标朝向、正对的墙和门窗）、家具参考，和按本镜站位表现渲的白模彩色假人站位图；
    // 没有已验收锚点的地点照旧送本镜机位场景图（含 reuse_from 借来的图）
    const anchors = hasFirst ? [] : anchorRefsFor(pid, mvSceneId, shot, { max: 4 });
    const anchorMode = anchors.length > 0;
    if (anchorMode) {
      const sm = getSceneMaster(pid, mvSceneId); const rec = (sm && sm.master) || sm || {};
      anchorPlaces = new Set([rec.name, ...(Array.isArray(rec.asset_ids) ? rec.asset_ids : []).map((id) => (assets.find((a) => a.id === id) || {}).name)].filter(Boolean).map(placeOfScene));
    }
    if (anchorMode) {
      // 走锚点时不再送多视角总图（和 C 组测过的配置一致，省名额）
      { const oi = references.findIndex((r) => r.sceneMv === 'overview'); if (oi >= 0) references.splice(oi, 1); }
      for (const a of anchors) references.push({ type: 'image', filename: await up(a.abs, 'anc_' + a.id), sceneMv: 'anchor', label: a.label });
      const fr = loadAccepted(pid, mvSceneId).furniture_ref; const frAbs = fr && fr.file && fr.site_ok !== false ? path.join(projectDir(pid), fr.file) : '';
      if (frAbs && fs.existsSync(frAbs)) references.push({ type: 'image', filename: await up(frAbs, 'furn'), sceneMv: 'furniture', label: '本地点家具参考（已验收的家具款式和材质；家具位置照提示词的站位）' });
      const card = preview ? '' : blockingCardFor(cfg, pid, mvSceneId, shot);
      if (card) references.push({ type: 'image', filename: await up(card, 'blk'), sceneMv: 'blocking', label: '本镜人物站位图（白模里每个有名人物一个彩色假人，头顶标了名字；只用来定每个人站在哪、朝哪，颜色只区分人，不是服装；视频里不出现假人、名字标签和白模）' });
    }
    const shotImg = hasFirst || anchorMode ? null : mvShotImageFor(pid, mvSceneId, shot.id, { site });
    if (shotImg) references.push({ type: 'image', filename: await up(shotImg.abs, String(shot.id).slice(0, 8)), sceneMv: 'shot', label: '本镜机位场景图（本镜机位看到的空场景，取景和空间以它为准）' });
    // 投影法机位图只画中远景家具（12-05 总导：近景家具交给出片时的视频模型）：附上本地点站位验收过的家具参考图，近景家具照它和提示词画
    if (shotImg) {
      const rec = loadAccepted(pid, mvSceneId); const e = (rec.shots || {})[shot.id]; const fr = rec.furniture_ref;
      const frAbs = fr && fr.file && fr.site_ok !== false ? path.join(projectDir(pid), fr.file) : '';
      if (e && e.method === 'proj' && frAbs && fs.existsSync(frAbs)) references.push({ type: 'image', filename: await up(frAbs, 'furn'), sceneMv: 'furniture', label: '本地点家具参考（已验收的家具款式和材质；机位场景图里离镜头近的家具没画，近景的桌、隔板、显示器、椅子照它画，位置照提示词）' });
    }
  }
  const useMaster = cfg?.generation?.sceneMasterRefs !== false;
  const masterDone = new Set();
  const uploadFileRef = async (abs, tag) => (upload ? await uploadTaskInput(cfg, abs, 'ic_' + pid.slice(0, 8) + '_sm_' + tag + path.extname(abs)) : 'ic_' + pid.slice(0, 8) + '_sm_' + tag + path.extname(abs));
  // 本镜有名人物 + 场景图是带人变体 → 背景送空场底图，群演只靠提示词文字（总导 12-12 6-22 / 12-34 撞衫）
  const plateRef = async (s) => {
    if (!chars.length || cfg?.generation?.emptyPlateForNamed === false) return null;
    let ep = null; try { ep = emptyPlateFor(pid, s); } catch { ep = null; }
    if (!ep) return null;
    const name = 'ic_' + pid.slice(0, 8) + '_plate_' + s.id.slice(0, 8) + (path.extname(ep.abs) || '.png');
    const fn = upload ? await uploadTaskInput(cfg, ep.abs, name) : name;
    logger.info('带人场景图换空场底图：' + s.name + ' → ' + ep.name);
    return { type: 'image', filename: fn, emptyPlate: true, label: s.name + '（场景背景，空场底图：图里没有人；本镜的同事、顾客等群演照提示词写的人数、位置和衣着画，不照任何参考图里的人）' };
  };
  // 本镜绑了同地点审过的空场图：旧 _MV 不再送（12-15 金店店门外：新空场图是铝框门、店里空，旧 _MV 是木框门、满墙金饰，两张一起送对不上）
  const platePlaces = new Set(scenes.filter((x) => PLATE_NAME_RE.test(String(x.name || '')) && x.image_path && (!x.status || x.status === 'done')).map((x) => placeOfScene(x.name)));
  for (const s of scenes) {
    if (s.params && (s.params.kind === MV_KIND.overview || s.params.kind === MV_KIND.shot)) continue;   // 多视角两种图只按上面的规则送
    if (platePlaces.size && /_MV|多视角定义图/i.test(String(s.name || '')) && platePlaces.has(placeOfScene(s.name))) { logger.info('本镜绑了同地点空场图，旧 _MV 不送：' + s.name); continue; }
    if (mvOverview && (sceneMasterForAsset(pid, s.id) || {}).scene_id === mvSceneId) continue;
    // 本地点走已验收锚点时，同地点另外绑的空场图、场景背景图不送（总导 12-16 第1章第26镜：绑的「空场·朝南看江澈工位」是旧底子生成的另一间办公室——
    // 矮隔板、白抽屉柜、左后方玻璃隔断，和锚点照片、家具参考两套样子一起送，模型这一镜照它画成白色单桌；朝北的镜也照样送这张朝南的图）
    if (anchorPlaces && !/_MV|多视角定义图/i.test(String(s.name || '')) && (anchorPlaces.has(placeOfScene(s.name)) || (sceneMasterForAsset(pid, s.id) || {}).scene_id === mvSceneId)) { logger.info('本地点走锚点照片，同地点场景图不送：' + s.name); continue; }
    const m = useMaster ? sceneMasterForAsset(pid, s.id) : null;
    const views = m ? sceneMasterArtViews(pid, m.scene_id) : null;
    // 母本标了不送场景图（总导 11-28：旧 _MV 哪一格都不可靠的地点，比如 L02 店内）：这张 _MV 不送，只靠写稿 brief 里的空间约束文字
    if (m && m.send_scene_image === false && !views && /_MV|多视角定义图/i.test(String(s.name || ''))) {
      logger.info('场景母本标了不送场景图，跳过 ' + s.name + '（' + m.scene_id + '）');
      continue;
    }
    if (views) {
      const isMvAsset = /_MV|多视角定义图/i.test(String(s.name || ''));
      if (!isMvAsset) { const pr = await plateRef(s); if (pr) { references.push(pr); } else { const img = await uploadImageRef(s, 'scene'); if (img) references.push({ type: 'image', filename: img, label: s.name + '（场景背景：本镜的人群和状态参考，空间结构以后面的场景结构图为准）' }); } }
      if (!masterDone.has(m.scene_id)) {
        masterDone.add(m.scene_id);
        for (const v of views) {
          const img = await uploadFileRef(v.abs, String(m.scene_id).replace(/[^\w-]/g, '').slice(0, 12) + '_' + v.key + '_' + s.id.slice(0, 6));
          references.push({ type: 'image', filename: img, sceneView: v.key, label: '「' + (m.name || m.scene_id) + '」场景结构图·' + v.name + '（' + v.how + '；同一个房间的正交视图，只作空间布局和材质参考，不是首帧，视频里不出现这张图、不出现网格和标注）' });
        }
      }
      continue;
    }
    { const pr = await plateRef(s); if (pr) { references.push(pr); continue; } }
    const img = await uploadImageRef(s, 'scene');
    // 多视角定义图（场景号_MV，2×2：A 正打 / B 反打 / C 侧面 / D 俯视平面），2026-11-22 临时规则：
    // 标签写明不是首帧、不是故事板，避免模型把拼图当画面。
    // 名字或文件名里带 _MV / 多视角定义图 都算（库里实际命名是「S400_MV·海鲜自助餐厅·多视角定义图」「五缘金店·店内柜台·多视角定义图」，旧正则只认结尾 _MV，一张都认不出）。
    const isMV = /_MV|多视角定义图/i.test(String(s.name || '')) || /_MV[_.]|多视角定义图/i.test(String(s.image_path || ''));
    if (img) references.push({ type: 'image', filename: img, label: s.name + (isMV ? '（场景多视角空间定义图：A正打/B反打/C侧面/D俯视平面图；不是首帧，不是故事板）' : '（场景背景）') });
  }
  // 屏幕道具（手机、平板）在没有屏幕必见、不是屏幕插入镜的镜头：只送背面那一格，标签写明屏幕朝持机人（12-05 Andy 第1章镜6「这是什么逻辑」：照正面参考把屏幕亮给了镜头）
  const shotTxt = String(shot.visual || '') + ' ' + (typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots || ''));
  const screenSeen = shot.mode === 'ui_insert' || /【\s*必见[^】]*】/.test(shotTxt) && /屏|手机|界面|短信|App|APP|消息/.test(shotTxt) || /屏幕(朝|对)(向)?镜头|看(得)?到屏幕|屏幕上(显示|写着)/.test(shotTxt);
  // 分镜正文里点了名的道具（「金砖」「手机」）超 9 张时最后才删（12-15 空跑：52 镜超 9 张，40 张是道具）
  const propNamed = (pr) => { const n = String(pr.name || '').split(/[·（(]/)[0].trim(); return !!n && (shotTxt + ' ' + String(shot.dialogue || '')).includes(n); };
  for (const pr of props) {
    const back = !screenSeen && /手机|平板|iPad/i.test(String(pr.name || '')) && !/UI ?母版|屏幕/.test(String(pr.name || ''));
    const img = await uploadImageRef(pr, 'prop', back ? 'back' : '');
    if (img) references.push({ type: 'image', filename: img, refKind: 'prop', named: propNamed(pr), label: pr.name + (back ? '（道具外观参考；本镜屏幕朝向持机人，镜头只看到手机背面）' : '（道具）') });
  }
  // 主人不在本镜的服装（例：「系统·光幕A版」挂在角色「系统」下，本镜只绑了光幕没绑系统）：单独送，不再丢
  //（总导 12-04：第1章镜11 光幕母版绑了却没送，提示词自己编了配色和两行字）
  const charIdSet = new Set(chars.map((c) => c.id));
  for (const cid of costumeIds) {
    const c = assets.find((a) => a.id === cid && a.category === 'costume');
    if (!c || !c.parent_id || charIdSet.has(ownerOf(c))) continue;
    const img = await uploadImageRef(c, 'prop');
    if (!img) continue;
    const ui = /光幕|界面|UI/.test(String(c.name || ''));
    if (ui && noPanel) { facingNotes.push('「' + c.name + '」是光幕，不送给视频模型（后期合成）'); continue; }
    references.push({ type: 'image', filename: img, orphanCostume: true, refKind: ui ? 'ui' : 'prop_master', label: c.name + (ui ? '（UI 母版：面板的样式、配色、边框和文字照它画，不另编）' : '（道具母版）') });
    facingNotes.push('「' + c.name + '」的主人没绑进本镜，按母版单独送了');
  }
  // 绑了场景、却一张场景图都没送（12-04：第16、17章 45 镜只绑了多视角总图，总图没验收，结果什么场景图都没送）
  if (scenes.length && !hasSceneImage(references)) {
    const msg = '本镜绑了场景「' + scenes.map((s) => s.name).join('、') + '」，但没有一张场景图能送（多视角总图/机位场景图没过审，或场景图缺文件），空间只能靠文字';
    facingNotes.push(msg); logger.warn(msg);
  }
  // 音频参考统一走 MAX_AUDIO_REFS 上限（MiniMax H3 节点 maxAudioVideo 上限）。
  // 顺序：①② 本镜 character_ids 顺序里凡是说话的角色（入画，或心声/OS、电话那头等角色画外）依次取音色
  //（多人同场仅说话角色才引用音色；2026-11-22 起全部台词由 H3 直出，心声/电话声也要本人音色参考）
  // → ③ 不在本镜角色里的画外说话人（电话那头等，按台词出现顺序，按名字从资产库找，见 voiceSampleFor）
  // → ④ 分镜显式绑定的独立音频素材（voice/music/sfx，含旁白/系统音音色）。同一人只送一次。
  // 旁白/广播/系统音不是角色，不配角色音色，只走 ④。
  const voiceSpeakers = dialogueVoiceSpeakers(shot.dialogue);
  const speakers = voiceSpeakers.filter((s) => !s.kind).map((s) => s.name);
  const offSpeakers = voiceSpeakers.filter((s) => s.kind);
  // 规范化后精确相等（lib/shared 的 nameMatches）：用 includes 双向包含匹配时，
  // 同场的「明」会因为对白里「小明」说话而被误判为说话人 —— 它的音色被一起提交，
  // 音色错乱，还会挤掉 MAX_AUDIO_REFS 名额把后面真正的参考音频截断。
  // 别名也算（资产 params.aliases：剧本说话人叫「艳丽女销售」，绑的是「郑莉」）
  const nameOrAlias = (s, c) => nameMatches(s, c.name) || ((c.params && c.params.aliases) || []).some((al) => nameMatches(s, al));
  const speaks = (c) => speakers.some((s) => nameOrAlias(s, c));
  // 可观测性：对白里的说话人没匹配到本镜任何角色时，其音色会被静默跳过（不报错，用户只看到「这一镜没有声音」）。
  // 典型来源是「李雷，韩梅梅：台词」这类一行多说话人标签——dialogueSpeakerNames 会把整串逗号名当成一个名字，
  // 而 nameMatches 是规范化后精确相等，于是两人谁都匹配不上（顺带也让「单镜 ≤2 说话人」的校验失效）。
  // 这里只提示、不改判定：拆逗号会误伤台词正文（「小明，别走」），说话人归属属于内容层问题。
  const unmatchedSpeakers = speakers.filter((s) => !chars.some((c) => nameOrAlias(s, c)));
  if (unmatchedSpeakers.length) {
    logger.warn('分镜对白里的说话人未匹配到本镜角色，其音色不会被引用：' + unmatchedSpeakers.join('、')
      + '（每行台词只写一个说话人，如「李雷：你好」；多个说话人请拆成多行/多镜）');
  }
  const droppedAudio = [];
  const usedAudio = new Set();
  const pushAudio = async (rel, label, prefix) => {
    if (!rel) return;
    // 同一个文件只送一次（例：画外说话人按名字找到的 voice 资产又被分镜 audio_ids 绑了一次）
    const key = String(rel).replace(/\\/g, '/').trim();
    if (usedAudio.has(key)) return;
    if (references.filter((r) => r.type === 'audio').length >= MAX_AUDIO_REFS) { droppedAudio.push(label); return; }
    const abs = resolveProjectPath(pid, rel);
    if (!abs || !fs.existsSync(abs)) {
      // 本地不存在该音频文件：不引用，避免 ComfyUI LoadAudio 报 Invalid audio file 而整图被拒
      logger.warn('跳过不存在的参考音频：' + rel);
      return;
    }
    const ext = path.extname(rel) || '.flac';
    const cName = 'ic_' + pid.slice(0, 8) + '_' + prefix + ext;
    // 同 uploadImageRef：音频也必须走分派层（RunningHub 下需平台 fileName）
    const useName = upload ? await uploadTaskInput(cfg, abs, cName) : cName;
    usedAudio.add(key);
    references.push({ type: 'audio', filename: useName, label });
  };
  // ①② 本镜角色按 character_ids 顺序：凡是说话的（入画或角色画外）依次取音色。线上第1–10集提示词里的
  //「__MINIMAX_H3_REF_n__ is X's voice」都按这个顺序写（2026-11-22 主会话比对 67 镜），不能改成「入画在前、画外在后」。
  const voicedAssetIds = new Set();
  const offTag = { os: '（心声）', phone: '（电话那头）' };
  for (const c of chars) {
    if (!String(c.voice_ref || '').trim()) continue;
    const onscreen = speaks(c);
    const off = onscreen ? null : offSpeakers.find((sp) => nameMatches(sp.name, c.name));
    if (!onscreen && !off) continue;
    voicedAssetIds.add(c.id);
    const voices = String(c.voice_ref).split(/[\n,;，；]+/).map((s) => s.trim()).filter(Boolean);
    for (let vi = 0; vi < voices.length; vi++) {
      await pushAudio(voices[vi], c.name + '的声音' + (off ? (offTag[off.kind] || '') : ''), 'voice_' + c.id.slice(0, 8) + '_' + vi);
    }
  }
  // ③ 不在本镜角色里（或本镜角色没挂音色）的画外说话人（电话那头等），按台词出现顺序到整个资产库找
  // 同名角色 voice_ref / 同名 voice 资产。找不到只告警（不拦）：返回 offscreenVoiceMissing 供上层上报。
  const offscreenVoiceMissing = [];
  for (const sp of offSpeakers) {
    if (chars.some((c) => voicedAssetIds.has(c.id) && nameMatches(sp.name, c.name))) continue;
    const vs = voiceSampleFor(sp.name, assets);
    if (!vs || !vs.voice_ref) { offscreenVoiceMissing.push(sp.name); continue; }
    if (voicedAssetIds.has(vs.asset_id)) continue;
    voicedAssetIds.add(vs.asset_id);
    // voice 资产与下面 audio_ids 同口径取 audio_path 优先，同一资产再被 audio_ids 绑到时能去重
    const rel = vs.asset?.category === 'voice' ? (vs.asset.audio_path || vs.asset.voice_ref) : vs.voice_ref;
    await pushAudio(rel, sp.name + '的声音' + (offTag[sp.kind] || ''), 'voice_' + String(vs.asset_id).slice(0, 8) + '_0');
  }
  // 旁白（12-06 改 H3 直出）：本镜有旁白、库里有「旁白」voice 资产，就送它的声线，全剧同一个旁白声
  if (String(shot.narration || '').trim()) {
    const vs = voiceSampleFor('旁白', assets);
    if (vs && vs.voice_ref && !voicedAssetIds.has(vs.asset_id)) {
      voicedAssetIds.add(vs.asset_id);
      await pushAudio(vs.asset?.category === 'voice' ? (vs.asset.audio_path || vs.asset.voice_ref) : vs.voice_ref, '旁白的声音（画外旁白，不属于画面里任何人）', 'voice_' + String(vs.asset_id).slice(0, 8) + '_0');
    } else if (!vs) logger.warn('本镜有旁白，但库里没有「旁白」voice 资产，H3 会自己编旁白声');
  }
  if (offscreenVoiceMissing.length) {
    logger.warn('画外说话人（心声/电话那头）没找到本人音色，H3 会自己编声音：' + offscreenVoiceMissing.join('、')
      + '（给同名角色挂 voice_ref，或建同名 voice 资产）');
  }
  // 独立音频素材：优先 audio_path，其次 voice_ref（voice 资产两者都写、music/sfx 只有 audio_path）
  const audioLabel = { voice: '语音', music: '音乐', sfx: '音效' };
  for (const aid of (shot.audio_ids || []).filter(Boolean)) {
    const a = assets.find((x) => x.id === aid);
    if (!a || voicedAssetIds.has(a.id)) continue; // 已作为画外说话人本人音色送过
    await pushAudio(a.audio_path || a.voice_ref, a.name + '（' + (audioLabel[a.category] || '音频') + '）', 'audio_' + a.id.slice(0, 8));
  }
  if (droppedAudio.length) {
    logger.warn('参考音频超过 ' + MAX_AUDIO_REFS + ' 段，已截断（仅保留前 ' + MAX_AUDIO_REFS + ' 段；顺序：本镜说话角色（按 character_ids）→ 本镜外的画外说话人 → 分镜绑定音频）。'
      + '保留：' + references.filter((r) => r.type === 'audio').map((r) => r.label).join('、') + '；丢弃：' + droppedAudio.join('、'));
  }
  if (!references.length) throw new Error('没有可用的参考素材（人物图/场景图/道具图/语音）');

  // 有锚点照片（按本镜机位朝向挑的空房间）时不再送群演场景的空场底图：底图取的是 _MV 的 A 格，朝向固定，
  // 反打镜也送它，模型照它摆陈设和坐向（12-15 第1章工位区朝南镜画出北窗、同事背对镜头）
  for (const l of dropPlatesWithAnchors(references)) logger.info('有锚点照片，不送空场底图：' + String(l).slice(0, 30));
  // 存量旧提示词兼容：若非显式 skipOffscreenImages 且已存提示词引用的最高 REF 编号超过跳过画外人后的总数，按旧顺序补回画外人物图
  if (!skipOffscreenImages && offscreenImgIds.size && maxPromptRef > references.length) {
    logger.warn('参考组装：存量提示词引用了 __MINIMAX_H3_REF_' + maxPromptRef + '__（超过跳过画外人后的 ' + references.length + ' 条），兼容旧稿保留画外人物参考图：' + skippedOffscreenChars.join('、'));
    const fullCharRefs = [];
    for (const slot of charRefSlots) {
      const r = slot.ref || await buildCharRef(slot.c);
      if (r) fullCharRefs.push(r);
    }
    references.splice(0, keptCharRefCount, ...fullCharRefs);
    offscreenImgIds.clear();
    skippedOffscreenChars.length = 0;
  }
  // 超 9 张按 IMAGE_DROP_ORDER 删（总导 12-15：本镜在场人物和本地点的场景图最后才删，道具、家具参考先删）
  if (!noTrim) for (const d of trimImageRefs(references).dropped) logger.warn('参考图超过 9 张，去掉：' + String(d.label).slice(0, 40));
  const imgCount = references.filter((r) => r.type === 'image').length;
  const avCount = references.filter((r) => r.type === 'audio' || r.type === 'video').length;
  if (imgCount > 9 && !noTrim) throw new Error('参考图片过多（最多 9 张），当前 ' + imgCount + ' 张');
  if (avCount > MAX_AUDIO_REFS) throw new Error('参考音视频过多（最多 ' + MAX_AUDIO_REFS + ' 段），当前 ' + avCount + ' 段');

  const characterName = chars[0]?.name || '';
  // 服装规则（Andy 2026-11-24 02:23）：角色描述按本镜绑定的服装写——绑了服装图就用该服装资产的描述（与送去的参考图同一张），
  // 没绑服装才用年龄变体或人物主图描述。资产描述开头的登记字段（我方资产ID、审核、挂在角色）不进描述。
  const stripAdmin = (t) => String(t || '').replace(/^(?:\s*(?:我方资产ID|审核|挂在角色)[^；;]*[；;])+\s*/, '').trim();
  // Batch 2（EP10 同工装撞脸根因）：绑服装时保留角色本体「脸型/发型/刘海/年龄/体型」纯外貌子句，剔除旧衣物描写，避免覆盖丢脸发又不串旧衣服
  const FACE_CUE_RE = /(?:岁|年纪|年龄|脸|五官|眉|眼|鼻|唇|嘴|下巴|皮肤|肤色|发|刘海|马尾|短发|长发|卷发|直发|寸头|背头|中分|偏分|圆脸|瓜子脸|鹅蛋脸|国字脸|眼镜|胡须|胡茬|身高|高挑|瘦|纤细|微胖|壮|气质|神态)/;
  const CLOTHES_CLAUSE_RE = /(?:西装|西服|T恤|衬衫|衬衣|长裤|短裤|牛仔裤|裤子|裙子|连衣裙|外套|夹克|大衣|风衣|卫衣|毛衣|针织衫|帆布鞋|皮鞋|运动鞋|高跟鞋|球鞋|工装|制服|领带|着装|身穿|穿着)/;
  const summarizeFace = (desc) => {
    const clean = stripAdmin(desc);
    if (!clean) return '';
    const clauses = clean.split(/[。；;，,\n]+/).map((x) => x.trim()).filter(Boolean);
    const face = clauses.filter((cl) => FACE_CUE_RE.test(cl) && !CLOTHES_CLAUSE_RE.test(cl));
    if (!face.length) return '';
    const picked = face.join('，');
    return picked.length > 140 ? picked.slice(0, 140) + '…' : picked;
  };
  const characterDesc = chars.filter((c) => !offscreenImgIds.has(c.id)).map((c) => {
    const costume = costumeByChar[c.id];
    if (costume) {
      const d = stripAdmin(costume.description) || costume.name || '';
      const face = summarizeFace(c.description);
      return c.name + '（本镜绑定服装：' + (costume.name || '') + '）：' + d + (face ? '（人物脸发外貌：' + face + '）' : '');
    }
    const age = ageByChar[c.id];
    if (age && age.description) return c.name + '（' + (age.name || '') + '）：' + stripAdmin(age.description);
    return c.description || c.name;
  }).filter(Boolean).join('；');
  const sceneDesc = scenes.map((s) => s.description || s.name).filter(Boolean).join('；');
  return { references, chars, scenes, characterName, characterDesc, sceneDesc, unmatchedSpeakers, facingNotes, offscreenVoiceMissing, droppedAudio, skippedOffscreenChars };
}

