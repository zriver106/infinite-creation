import crypto from 'node:crypto';
// 出片后抽帧验收（总导 11-28 ⑥：加上站位这一项）：每条候选从 0.3 秒起每 2 秒抽一帧（含结尾），视觉模型按本镜空间段核
//   ① 站位：有名人物是否在应在的位置（画左 / 中 / 右、前后景、坐在哪张桌）、朝向；同一个人有没有出现两次、有没有撞衫的陌生人。
//   ② 地标：墙、门窗、背景墙、柜这些在画面哪边，镜头背后的墙有没有冒出来。
//   ③ 人数：画面里大致几桌、背景人数，空座有没有被人坐了。
//   ④ 服装（12-04 加，V2 EP16/17 一致性复盘）：每个绑定人物的衣服颜色、款式和服装资产（文字＋参考图）是否一致，有没有多出胸牌、领带、外套。
//   ⑤ 切回同一地点（12-04 加）：本章前面在同一地点的上一镜，抽它的中帧一起看——墙面、背景墙、桌上的菜和道具、灯是否一致，
//      剧情没交代的变化就报（菜按剧情才上桌，道具按剧情才出现或拿走）。
//   没有空间段的镜（没走多视角流程、没有站位表）也验：按分镜画面描述和绑定核①–⑤，不再静默跳过（V2 重出时整章没验）。
// 只报不拦：结论存 <项目>/frames/qa/<候选id>.json，任务进度里报一行；不改选片、不删候选。后台跑，不挡出片流程。
import { isUiInsert } from '../core/ui-insert.js';
import { checkLeadInSeam } from '../core/lead-in.js';
import { cutsIn } from '../core/cut-type.js';
import { detectStaticHeadFlash } from '../core/ref-leak.js';
import fs from 'node:fs';
import path from 'node:path';
import { projectDir, resolveProjectPath, imageToDataUrl, logger, Assets, Shots, ShotVideos, withWriteContext } from '../core/index.js';
import { staleAfterSelect } from './lead-in-ctx.js';
import { extractFrame, probeVideoInfo, runFfmpegCapture } from '../core/ffmpeg.js';
import { buildVisionUserMessage, extractJson } from '../core/llm.js';
import { brainChat } from './brain.js';
import { spaceOfShot } from './prompt-write-mcp.js';
import { claudeRouteView, localLoginExpired } from '../core/claude-route.js';
import { openReviewTextsOfShot, addReviewNotes, neighborReviewTextsOfShot } from '../core/review-notes.js';
import { identityHardOn } from '../core/screen-insert-switch.js';
/** 邻镜同场意见（总导 12-15）；测试可注入 deps.neighborReviewTexts，读不到不挡验收 */
function neighborNotesOf(projectId, shot, deps = {}) {
  try { return deps.neighborReviewTexts ? deps.neighborReviewTexts(projectId, shot) : (deps.reviewTexts ? [] : neighborReviewTextsOfShot(projectId, shot, Shots.list(projectId).filter((s) => s.chapter === shot.chapter))); } catch { return []; }
}
import { mentions, inFrameText } from './presence-autobind.js';

export const QA_KEYS = Object.freeze(['blocking', 'landmarks', 'crowd', 'duplicates', 'costume', 'cutback', 'screen', 'review', 'identity', 'text', 'skin', 'hazard', 'speaker', 'lipsync', 'eyeline_camera_stare', 'still', 'panel', 'audio']);
const NAME_ZH = { blocking: '站位', landmarks: '地标', crowd: '人数', duplicates: '重复', costume: '服装', cutback: '切回同地点', screen: '屏幕朝向', review: '审片意见', identity: '认人', text: '画面字', hazard: '硬伤', skin: '肤色', speaker: '说话人', lipsync: '心声嘴动', eyeline_camera_stare: '看镜头／视线脱靶', still: '静止', panel: '空面板／全屏界面', audio: '声音（听写核对）' };
/** 模型随机出的问题（12-12 审片 15 类里的类 1、2、4、8、10、9、13）：验收没过就记成审片意见（来源「成片验收」）标红，按意见重出能接着修 */
export const AUTO_NOTE_KEYS = Object.freeze(['duplicates', 'identity', 'text', 'skin', 'hazard', 'crowd', 'lipsync', 'eyeline_camera_stare', 'cutback', 'still', 'panel']);
const LIPSYNC_LINE_RE = /[（(]\s*(?:心声|OS|内心|内心独白|电话|画外|旁白)\s*[）)]/i;
const LIPSYNC_BURST_TEXT_RE = /心声|OS|内心|内心独白|电话|画外|旁白/i;
// 说话人（2 秒一帧看嘴不准）先只报不记，校准后再加；cutback（Rule 26E 双对照：首镜锚点 + 上一镜）已纳入自动红牌

/**
 * 验收提示。spec = { space?: 本镜空间段（中文）, visual?: 分镜画面描述, costumes?: ['名字：服装资产描述'], costumeImages?: n, cutback?: '上一镜第N镜' }
 * 图片顺序：本条按时间抽的帧 → 服装参考图 costumeImages 张 → 切回对照帧 1 张（有 cutback 时）。
 */
/** 出片提示词里写画面左右（screen-left / screen-right）的句子，最多 4 句，给站位一项判画面左右用 */
export function screenSidesOf(prompt) {
  const out = [];
  for (const m of String(prompt || '').matchAll(/[^.\n]*\bscreen-(?:left|right)\b[^.\n]*\./gi)) { const t = m[0].replace(/__MINIMAX_H3_REF_\d+__/g, '').replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').trim(); if (t && !out.includes(t)) out.push(t.slice(0, 240)); if (out.length >= 4) break; }
  return out;
}
export function qaPrompt(spec) {
  const sp = typeof spec === 'string' ? { space: spec } : (spec || {});
  const keys = qaKeysFor(sp);
  const n = (sp.frameTimes && sp.frameTimes.length) || 3;
  const lines = [
    '你是短剧成片验收员。' + (n > 3 ? '前 ' + n + ' 张是同一条成片按时间顺序抽的帧（' + sp.frameTimes.map((t) => Number(t).toFixed(1) + ' 秒').join('、') + '）' : '前三张是同一条成片的首、中、尾帧') + '，按「本镜应有的样子」逐项核，只看画面。',
    sp.space ? '本镜应有的样子（由机位和站位表算出）：' + sp.space : '本镜应有的样子（分镜画面描述，没有站位表）：' + String(sp.visual || '').slice(0, 800),
    // 12-14 抽查 82 镜误判率 70–100%（Andy「我需要的是没有明显问题的片」）：只判一眼看得出的、看不清判过、不拿别项判本项
    '判法（12-14）：只判普通观众正常看片一眼就会出戏的错。看不清、不确定、采样帧里没拍到的，这一项判过，note 写「看不清」或「没抽到」。每一项只判这一项自己的问题，别的项的问题不拿来判这一项。note 里写了没问题、符合、一致的，ok 必须是 true。机位和景别决定谁在画里：近景、单人镜、反打、身后略高机位、插入特写里别人不在画里是对的。',
    ...(sp.subShots ? ['分时段机位（谁在画里以这里为准）：' + String(sp.subShots).slice(0, 900) + '。某一段写「画里一人」「只拍某人」「只取某人」或某人在画外的，那一段别的人不在画里是对的，不算缺人、不算站位错；「画里一人」按「画里只有这一个人露脸」判（12-13 总导）：画边露出对面人的一截肩膀、袖子、手，和本场本来就有的背景人群（虚化、不抢戏、没有具名人物的脸）不算错；具名人物不该出现却露了脸、人数变多、本场不该有的人出现，照判不过；分镜写「背景无人」的那段，背景有人才算错。分镜里写的光幕、系统面板、界面由导出时后期叠加，视频里本来就没有：画里没有光幕是对的，不因缺光幕判站位不过，只看人物位置、朝向、视线（12-13 第1章 9 镜里 3 镜因此误判）。画面描述里写的开场状态、谁在哪，是剧情交代，不一定都在画里。'] : []),
    '1. 站位（blocking）：写到的每个人在不在应在的位置（画左 / 中 / 右、前后景、坐在哪张桌），朝向对不对（写了背对的不许正脸）；背景里的人有没有被拉到前景。只判明显出戏的：人站反了边、该在画里的具名人物整段不在、该一人的画面清楚多出具名人物的脸；时段早晚 1 秒以内、景别差一级（近景和中近景、中近景和中景）、机位角度和描述略有出入都不算（12-14）；但分镜这一段写近景、特写或「只取某某（胸口以上）」，成片那一段却是中景以上、拍到全身或多出具名人物的脸，算没过，不能当成「拉开的过渡」判过（12-15 第 1 章第 2 镜）；离这一段起止不到 1 秒的抽帧可能还是上一段，不拿它判景别，只看段中的帧。机位写成「X这侧，朝Y」是机位在 X 身边、拍的是 Y：「画里一人」时画里那个人是 Y，不是 X（12-13 11-10：机位在赵景程这侧拍江澈，验收当成该拍赵景程）。',
    ...(sp.screenSides && sp.screenSides.length ? ['画面左右以出片提示词为准（12-15 1-26 三轮误判）：分镜画面里写的「左边」「右边」「左手边」是人物自己的左右，机位正对人物拍时和画面左右是反的，不拿它判画面左右。提示词原句：' + sp.screenSides.join(' ')] : []),
    '2. 地标（landmarks）：写到的墙、门窗、背景墙、柜在画面哪边；写了「画面中不出现」的墙有没有冒出来。',
    '3. 人数（crowd）：看得到几桌、背景大约几人；写了空着的座位有没有被人坐；写到在场的人有没有缺。缺人只在分镜写明这一段他在画里、画里却没有时才算；按机位他本来在画外、被前景挡住的不算。背景群演人数大概对就过，只有满场变空场、空场突然冒出一大群、写了空着的座位被坐才不过（12-14）。',
    // 12-04（第17章第1镜两个何启航，旧口径判了通过）：把本镜具名名单传进来，按名单逐人数
    '4. 重复（duplicates）：' + (sp.cast && sp.cast.length ? '本镜具名人物共 ' + sp.cast.length + ' 人：' + sp.cast.join('；') + '。逐个在每一帧里数这几个人：每人最多出现一次；名单里某人的那身显眼衣着（同色同款上衣、同样体型发型）在一帧里出现两次就算重复，脸看不清也算。没有名字的群演彼此长得像、穿得像不算重复，除非穿的是名单里某人的衣服。分身（总导 12-14）：群演的上衣和下装都和名单里某人同款同色（灰和灰蓝算同色），体型发型也像，又不是远处虚成一小点，观众会当成这个人又出现一次，就是没过（如主角灰 T 配深色长裤，旁边站着一个灰 T 配深色长裤的人）。近景只露上半身、下装不在画里的，上衣同款同色、发型体型也像，也算。只有上衣撞色（满街的白 T）、下装不同、脸型体型明显不同、远处很小的，不算。同一家店、同一单位的统一工装：店员之间一样不算；工装和名单里某个没穿工装的人一样（主角灰 T 深裤，服务员也是灰 T 深裤），照样算分身。名单里两个具名人物穿得一样（上下装同款同色），观众分不清，也算没过。' + (sp.uniforms && sp.uniforms.length ? sp.uniforms.map((u) => u.names.join('、') + '穿的是同一套「' + u.label + '」（同单位统一着装），她们之间衣服一样不算重复，按脸、发型、体型分人；同单位的其他员工穿这套也不算撞衫。').join('') : '') + '' : '同一个人有没有出现两次（同脸或同一身衣服）。') + '还要看有没有穿着某人衣服的陌生人，画边有没有长得像主角的人。逐帧数，每一帧都要看到，中间只出现几秒的也算。不过时在这一项多给 "kind"：同一个人在一帧里出现两次（脸、发型、体型都像，或同桌、前后景各有一个）写 "person"；只是陌生人的衣服同款同色写 "clothes"。镜子、玻璃、后视镜里的倒影不算重复；包着膜、罩着布的树木和物件、雕塑、衣架上的衣服不是人，不算（要看得到脸、手脚才算一个人）。' + (sp.cast && sp.cast.length ? '这一项还要给 "counts"：每一帧、每个具名人物，数出画面里够得上分身的人一共几个（本人也算）：上衣和下装都和此人同款同色、看得清（不是远处虚成一小点），名单里另一个具名人物穿得和此人一样也算；只撞上衣而下装在画里却不同、远处很小的、店员之间一样的工装都不算进去。只写数到 2 个及以上的，如 [{"frame":2,"name":"人名","n":2}]；先数完再判过不过。' : ''),
  ];
  if (keys.includes('costume')) lines.push('5. 服装（costume）：每个人的衣服颜色、款式和下面的服装资产' + (sp.costumeImages ? '（第 ' + (n + 1) + ' 张起 ' + sp.costumeImages + ' 张是服装参考图，按顺序对应）' : '') + '是否一致；颜色偏了（比如深灰变灰绿）、多了胸牌 / 工牌 / 领带 / 外套都算错。只比看得见的部分：光线下的轻微偏色、画面裁掉看不见的（裁在大腿看不到裤长）、被挡住的不算；画里这个人其实是另一个角色，不归这一项（12-14）。服装资产：' + (sp.costumes || []).join('；')
    + (sp.wearNow && sp.wearNow.length ? '。本镜剧情里穿戴的变化以下面这几句为准（出片提示词原文，比如口罩已摘下、帽子已脱），资产图里有、这几句写明此刻不戴的，不算错：' + sp.wearNow.join(' | ') : ''));
  if (keys.includes('cutback')) lines.push('6. 同地点一致性／切回同一地点（cutback，Rule 26E）：' + (sp.cutbackCount >= 2 ? '最后 2 张是本章同一地点的双对照中帧——' + sp.cutback : '最后一张是本章前面同一地点的' + sp.cutback + '中帧') + '。请用「观众一眼能看出的宏观一致性」逐项核对（任一项明显不对即判不过 ok:false）：①同一朝向下**门窗/大落地窗/柜台/墙面是否左右镜像翻转**（若与参考帧是朝向相反的机位即正反打，背景墙不同不算换地方，只比地面、天花、灯、材质、桌台和在场的人 12-13 9-6）；②**同桌/同台面的盘子、碗筷、杯具、菜和道具、文件等关键陈设是否凭空蒸发或无故暴增**（剧本未交代收走/端上，Rule 25）；③**人物数量/站位/已离场角色是否凭空刷出或消失**（满厅变空厅、紧挨主角的人整个换了也算错，12-12 审片类 4）；以及人物脸上的伤或妆。换了机位、景别更紧、背景虚化，有的陈设和人出了画是正常的，不算；参考帧是手机屏、界面特写的不比（12-14）。');
  if (keys.includes('screen')) lines.push('7. 屏幕朝向（screen）：本镜剧本没有要看清手机屏幕的地方，手机屏幕应朝向拿手机的人；屏幕正面朝镜头、把屏幕亮给观众看就算不过（12-06 Andy：不摆手机给镜头）。两种不算错（12-13 第1章 1-19、1-27 误判）：①分镜那段机位在拿手机的人身后略高处，屏幕朝他也就朝镜头，这是对的，只要画面没把字拍清；②那段写了手机响、来电、来消息，桌上的手机亮着、屏幕朝上，是剧情，不算摆给镜头；③俯拍、侧拍、身后机位看得到屏幕，屏幕本来就朝着拿手机的人，不算。只有屏幕正对镜头、像举给观众看才不过；车里的中控屏、电脑屏不是手机，不归这一项（12-14）。');
  // 12-12：本镜有没解决的审片意见（review-notes）——之前成片被指出的现象，这条新片里还在就不过
  // 12-12 审片 15 类：认错人（类 2）、画面字（类 8）、脸上涂红（类 10）、说话人（类 9）
  if (keys.includes('identity')) lines.push('9. 认人（identity）：' + (sp.faceNames || []).join('、') + ' 的人物参考图在服装参考图之后（' + sp.faceImages + ' 张，按这个顺序）。逐人比脸型、五官、发型发际线、年龄段：画面里这个人是不是参考图上那个人；换了脸、像另一个角色、年龄明显不对都不过。服装参考图只用来比衣服，不拿它上面的脸认人。' + (sp.faceAltered && sp.faceAltered.length ? '本镜有人带改脸的状态（' + sp.faceAltered.join('、') + '）：泥膜、浓妆、污垢不算看不清，比骨相——脸型宽窄、眼距、鼻梁高低、下颌线、发际线、年龄段，和干净的人物参考图对不上就不过；不要因为状态遮了细节就放过。' : '') + '只有背对、远到看不出五官、完全挡住的帧才不算。');
  if (keys.includes('text') && sp.mustSight && sp.mustSight.length) lines.push('10b. 必见画面（text，查的是东西不是字）：' + sp.mustSight.map((t) => '「' + t + '」').join('') + ' 要在采样帧里清楚看得到、认得出（物件、车标、标志、伤口这一类）；看得清就过，不要求画面上有这几个汉字。整条片一帧也看不清这样东西（没拍到、太小太糊、被挡住）不过。');
  if (keys.includes('text') && ((sp.mustSee && sp.mustSee.length) || sp.textHint)) lines.push('10. 画面字（text）：画面里能读的字（屏幕、牌匾、纸面、字卡）' + (sp.mustSee && sp.mustSee.length ? '必须逐字是：' + sp.mustSee.map((t) => '「' + t + '」').join('') + '，缺字、错字、数字不对、多出占位符（xx、括号说明）或分镜说明都不过；采样帧里一帧也看不到这几个字（没拍到、屏幕背对、画成图标）也不过；' : '；') + '有断笔、镜像、伪汉字一类读不出的乱码不过；只是远处糊掉、本来就不用读的小字不算。只看在焦内、观众会去读的字；画面里少了某个物件、标志、表头，除非上面必见里写了，不归这一项（12-14）。');
  if (keys.includes('skin')) lines.push('11. 肤色（skin）：脸、耳朵、脖子有没有大块不自然的红色或其他颜色，像涂了一层色块（不是正常光照和腮红）；有就不过。');
  // 12-12 审片类 15：整部 720p 重生时出一次就是硬伤的几样
  if (keys.includes('hazard')) lines.push('13. 硬伤（hazard）：①裸露与过审走光风险：露出胸部、臀部、下体，或只穿内衣（写了赤膊的男性上身除外）；浴室/浴巾场景出现贴地/低角度仰拍两腿之间裆部阴影、浴巾掀起或明显擦边走光风险同样判不过；②行驶中的车（窗外景物在动、车在路上开），画里看得见驾驶座，驾驶座上却没有人或没人握方向盘（只拍挡风玻璃外路面、驾驶座不在画里的车内视角不算；从前排两座之间朝后拍，前排的人被椅背挡住看不见，也不算空座）；②b 国内左舵与左右（照 FX-014 第 8 条，严禁右舵）：车外拍车头朝画面右时拍到的是车身右侧副驾门，严禁在近侧出现方向盘（方向盘在远侧）；车外拍车头朝画面左才是主驾门、司机与方向盘在近侧；车内方向盘和司机按机位推——后座朝前拍在画左（中控档杆在驾驶员右侧）、挡风玻璃外朝里拍在画右、副驾朝司机拍在画中；凡右舵（右侧门近侧出现方向盘、或车内主驾在右/档杆在左）或拍反镜像一律不过，机位看不出不判；③同一件手持物同时出现在两处（一只手拿着手机、桌上又有同一部手机），或单人反应镜中角色盯着画外别人举着的道具、自己手里却莫名拿着/举着同一件道具（照 FX-038）；④多手、多指、肢体断开、浮空断头；⑤物理穿模：人物躯干、腰腿或四肢直接穿透或穿过办公桌、电脑显示器、工位隔板、柜台、餐桌椅等实心家具（含贴隔板向前直接穿桌而过、身体与桌面/显示器/隔板穿插重叠）；⑥参考图/设定板漏入正片（一票否决硬伤）：画面出现人物三视图/四视图/多格拼版定妆照、灰白纯色棚拍背景全身站姿、或画面带“身高/体重”等人物设定卡文字（不含剧情【表现】明确要求的搞笑效果字卡；但只要出现灰白纯色棚拍背景或多视图定妆拼版，一律判不过）；⑦同镜凭空瞬移刷人/消失：同一镜内（非切镜、非从画外走入）人物在画面中凭空瞬移出现或凭空消失同样判不过（Rule 26C）。先认清东西：车里中控屏、电脑屏不是手机，计算器按键不是刀；③要同一件东西（同款同色）在同一帧里两处才算（12-14）。有任一样就不过，note 写是哪一样、哪一帧。');
  // Andy 12-13「系统界面一个字没有 看着很奇怪」「类似的镜头都要不得」：光幕、界面由后期合成，视频里不该有模型画的
  if (keys.includes('panel')) lines.push('14. 空面板／全屏界面／空镜（panel）：①画里浮着光幕、全息面板、发光边框或空框（不论上面有没有字，都是视频模型自己画的，不该有）；②画面主体是一块屏幕或面板，上面空白、乱码或看不出是什么字；③整个画面是一张平贴的界面、手机图或纸面图，没有人、没有手、没有场景' + ((sp.faceNames || []).length ? '；④分镜写了' + sp.faceNames.slice(0, 4).join('、') + '在场，抽的帧里却一个人、一只手都没有（空房间、空墙、推向空处；总导 12-13 24-28）' : '') + '。有任何一样就不过。人物手里正常亮着的手机、远处看不清字的屏幕不算。');
  if (keys.includes('speaker')) lines.push('12. 说话人（speaker）：本镜台词：' + sp.lines.join('；') + '。说出声的台词，说话人要在画里、脸朝镜头或侧脸（不能背对、不能被挡）。心声、电话那头、画外音时嘴怎么样不归这一项（见心声嘴动）。帧里明显不符就不过。说话那几秒采样帧里没拍到的判过（note 写没抽到）；分镜写了画外音、心声、画外的台词不判；先认清说话人，别把背景路人当成说话人（12-14）。');
  // 心声嘴动单列、按硬伤算（总导 12-13 14-9）：只有嘴唇跟着字一张一合、像在说话才不过；嘴微张、在笑、表情带动嘴都不算
  if (keys.includes('lipsync')) lines.push('12b. 心声嘴动（lipsync）：本镜有心声／OS／电话那头／画外音／旁白（' + sp.lines.filter((l) => LIPSYNC_LINE_RE.test(String(l))).join('；') + '）。' + (sp.lipBurst && sp.lipBurst.length ? '时刻 ' + sp.lipBurst.join('、') + ' 秒那几帧是这几秒的连拍（相邻 0.2 秒）：' : '') + '逐帧检查画面中**所有看得见嘴的人物**（心声本人、同框对手、旁观者及背景露脸角色），不要只看某一人：按帧顺序给每帧记一个字（若任一人上下唇之间看得见缝记「开」，全部合上记「闭」，全看不清嘴记「？」），写进 mouth 字段（例如 "mouth":"闭开闭开闭闭"）。只要**任何一人**嘴唇随声音开合像在说话（交替两次以上），一律判不过（ok:false），并在 note 写清具体是谁替心声/画外音动了嘴；全部闭着、只开一次、在笑、表情带动嘴角算过。');
  if (keys.includes('eyeline_camera_stare')) lines.push('12c. 看镜头／视线脱靶（eyeline_camera_stare）：本镜有开口台词或独白（' + (sp.lines || []).filter(isAddressedSpokenLine).join('；') + '）。以下任一情况一律判不过（ok:false），note 写明哪一帧、谁、违规表现：①对画内或画外他人说话却双眼直视摄像机镜头（打破第四面墙），或身体/脸明显背离同框听话人；②独自自言自语/独白正脸 0° 死盯镜头像 Vlog 主播口播；③手持道具（手机/丹药/工具/单据等）正面 0° 怼向镜头且眼睛死盯镜头的「直播带货式展示」，或道具横遮说话人口鼻。仅对侧脸/看不清瞳孔且身体朝向听话人/道具正常的帧判过；视频通话/监控门铃/直播/自拍对镜头剧情不归本项。');
  if (keys.includes('review')) lines.push('8. 审片意见（review）：之前这一镜的成片被审片指出了问题。意见有两种写法：【现象】写的是旧片里错在哪，看这条新片里还在不在（换了个样子出现也算在）；【改法】写的是要改成什么样（「直接切到…」「不承接…」「画里只有…」「不许…」），看这条新片有没有做到，做到了就是解决了，不要把改法要的画面当成旧问题；没标的自己先判断是现象还是改法（写旧片哪一秒、什么错了的是现象；写应该是什么样、谁在哪、要不要的是改法）。逐条：' + sp.review.map((t, i) => (i + 1) + '）' + (reviewNoteIsFix(t) ? '【改法】' : '') + t).join('；') + '。现象是某个座位、位置空着或某人不见（如驾驶座没人）时，只看那个位置在画里的帧：这条新片按机位本来就拍不到那个位置（如贴着仪表台朝外拍路面、背对着那边的近景），看不到不算还在（12-14 23-2）；现象本身就是看不到脸、嘴的不在此列。现象全都没有了、改法全都做到了才算过；note 里逐条写解决没有。');
  lines.push('只输出 JSON：{"verdict":"pass|fail","items":[{"key":"' + keys.join('|') + '","ok":true|false,"note":"一句话：哪一帧、画面哪里、错成什么"}]}');
  return lines.join('\n');
}
/** 本镜绑了手机、平板，剧本又没有屏幕必见、不是屏幕插入镜：屏幕不该对着镜头 */
export function screenHiddenOf(shot, getAsset) {
  const txt = String(shot.visual || '') + ' ' + (typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots || ''));
  if (shot.mode === 'ui_insert' || (/【\s*必见[^】]*】/.test(txt) && /屏|手机|界面|短信|App|APP|消息/.test(txt)) || /屏幕(朝|对)(向)?镜头|看(得)?到屏幕|屏幕上(显示|写着)/.test(txt)) return false;
  return (shot.prop_ids || []).map(getAsset).some((a) => a && /手机|平板|iPad/i.test(String(a.name || '')) && !/UI ?母版|屏幕/.test(String(a.name || '')));
}
export const SOUND_NOTE_RE = /人声|声音|英文|英语|口音|杂音|噪音|配音|念了|念成|念错|重复念|读成|多出.{0,6}(一句|声|话)|台词.{0,6}(没|缺|多|错|重复)|音乐|BGM|音量|回声|电流声/;
export const EPISODE_TC_RE = /[（(]\s*\d{1,2}:\d{2}(?:[.:]\d+)?(?:\s*[–—\-~～至到]\s*\d{1,2}:\d{2}(?:[.:]\d+)?)?\s*[）)]\s*/g;
export const stripEpisodeTc = (t) => String(t || '').replace(EPISODE_TC_RE, '').trim();
export const isSoundNote = (t) => SOUND_NOTE_RE.test(String(t || ''));
async function mediaLen(abs) {
  try { const AQ = await import('../core/audio-qa.js'); return typeof AQ.mediaSeconds === 'function' ? Number(await AQ.mediaSeconds(abs)) || 0 : 0; } catch { return 0; }
}
/**
 * 单镜多念（12-14 29-33：8 秒片多念旧台词 2 句共 2.3 秒，没到整集口径的 3 秒就放过了）：单镜里多出 ≥2 句（每句 ≥4 字）、
 * 或多出的时长 ≥ 片长的 25%（最多按 3 秒算）就算硬伤。只在单镜核对用，整集口径不变。
 */
export const CLIP_EXTRA_LINES = 2;
export function clipExtraBlock(cmp, len = 0) {
  const AQn = (t) => String(t || '').replace(/[\s，。！？、：:,.!?…—\-「」"'0-9]/g, '');
  const ex = ((cmp && cmp.extra) || []).filter((x) => AQn(x.text).length >= 4);
  const sec = Number((cmp && cmp.extraSec) || 0);
  if (ex.length >= CLIP_EXTRA_LINES || (len > 0 && sec >= Math.min(3, 0.25 * len) && ex.length)) return '分镜外多念 ' + ex.length + ' 句、' + sec.toFixed(1) + ' 秒（' + ex.slice(0, 3).map((x) => x.start + 's「' + String(x.text).slice(0, 12) + '」').join('；') + '）';
  return '';
}
/** 听写提示词：本剧资产名里本镜台词念到的专有名词（同 audio-qa asrVocab）。 */
async function clipVocab(shot, deps = {}) {
  try { const AQ = await import('../core/audio-qa.js'); const assets = deps.assets || (await import('../core/index.js')).Assets.list(shot.project_id || shot.projectId); return AQ.asrVocab(assets, [[shot.dialogue, shot.narration].filter(Boolean).join('')]); } catch { return ''; }
}
/** 听写核对：本条候选的台词有没有缺、重复、多出来的人声（含英文）。听写不可用返回 null（不判，不挡） */
export async function audioItem(abs, shot, notes, deps = {}) {
  const AQ = await import('../core/audio-qa.js');
  // 先不带名词表听；有台词没听到再带名词表听一遍，取缺句少的那遍（12-14 回填：带名词表会把「江澈、系统。」当人声吐回来，见 dropVocabEcho）
  const vocab = deps.asr ? (deps.vocab || '') : await clipVocab(shot, deps);
  let listen;
  if (deps.asr) listen = (prompt) => deps.asr(abs, prompt);
  else {
    const { envStatus, modelStatus, resolveSubtitleConfig, subtitlePaths } = await import('../core/subtitle.js');
    const sc = resolveSubtitleConfig(); const ms = modelStatus(sc.model); const env = envStatus();
    if (!env || !env.pythonPath || !ms || !ms.path) return null;
    listen = (prompt) => AQ.rawAsr({ srcAbs: abs, python: env.pythonPath, script: path.join(path.dirname(subtitlePaths().scriptPath), 'raw_asr.py'), model: ms.path, language: sc.language, device: 'cpu', prompt, timeoutMs: 5 * 60 * 1000 });
  }
  let segs = await listen('');
  if (vocab) {
    const ls = AQ.expectedLines([shot]);
    const clean = (x) => AQ.dropVocabEcho((x || []).filter((y) => y && String(y.text || '').trim() && !AQ.WHISPER_HALLUCINATION.test(String(y.text))), vocab, ls);
    if (AQ.compareAsr(clean(segs), ls).missing.length) {
      const segsV = await listen(vocab);
      if (AQ.compareAsr(clean(segsV), ls).missing.length < AQ.compareAsr(clean(segs), ls).missing.length) segs = segsV;
    }
    segs = clean(segs);
  }
  // 片长以外的段是听写编出来的（12-13 9-6：7.3 秒的片报 15.9 秒、20.4 秒有人声）
  const len = Number(deps.duration) || (deps.asr ? 0 : await mediaLen(abs));
  segs = (segs || []).filter((x) => x && String(x.text || '').trim() && !AQ.WHISPER_HALLUCINATION.test(String(x.text)) && (!len || Number(x.start || 0) < len - 0.2));
  // 承接帧里说的话导出时跟着剪掉（12-14 10-17：「我得问他。」在 0–0.8 秒，承接 22 帧 0.92 秒，单镜听写过、整集缺句）：按剪完的样子核
  const lead = Number(deps.leadSec) || 0;
  let cutLines = [];
  if (lead > 0) { cutLines = segs.filter((x) => Number(x.end || 0) <= lead + 0.05); segs = segs.filter((x) => Number(x.end || 0) > lead + 0.05); }
  const lines = AQ.expectedLines([shot]);
  const cmp = AQ.compareAsr(segs, lines, { shot });
  const latinOk = lines.some((l) => /[A-Za-z]{2,}/.test(l.text));
  const latin = latinOk ? [] : segs.filter((x) => /[A-Za-z]{3,}/.test(String(x.text)));
  const bad = [];
  if (cmp.block) bad.push(...(cmp.reasons || ['台词核对没过']).map((r) => (cutLines.length && /听不到的台词/.test(r) ? r + '（开头 ' + lead.toFixed(2) + ' 秒是承接帧，导出会剪掉，这段里说了「' + cutLines.map((x) => String(x.text).trim()).join(' ') + '」）' : r)));
  else { const ex = clipExtraBlock(cmp, len); if (ex) bad.push(ex); }
  for (const x of latin) bad.push(Number(x.start || 0).toFixed(1) + ' 秒有英文人声「' + String(x.text).trim().slice(0, 30) + '」');
  return { key: 'audio', rule: AQ.AUDIO_RULE, ok: !bad.length, note: bad.length ? bad.join('；').slice(0, 300) : '听写核对：台词齐、没有多出来的人声（意见：' + notes.join('；').slice(0, 80) + '）' };
}

export const MISSING_NOTE = '验收没给这一项';
const recount = (items) => ({ verdict: items.every((x) => x.ok) ? 'pass' : 'fail', failed: items.filter((x) => !x.ok).map((x) => (NAME_ZH[x.key] || x.key) + '：' + x.note) });
/** 漏答项补问一次：只问漏掉的几项；答了的替换，还没答的记「看不清」放行、标 unanswered。纯流程（chat 可注入）。 */
export async function reaskMissing(ctx, res, qaText, urls, deps = {}) {
  const missing = (res.items || []).filter((x) => x && x.note === MISSING_NOTE).map((x) => x.key);
  if (!missing.length) return res;
  let got = [];
  try {
    const ask = qaText + '\n\n补问（上一次漏答了这几项）：只判 ' + missing.map((k) => (NAME_ZH[k] || k) + '（' + k + '）').join('、') + '，别的项不用再给；按同样的 JSON 格式输出 items。';
    const r = await (deps.chat || brainChat)(ctx.cfg, [{ role: 'system', content: '你是短剧成片验收员，只输出 JSON。' }, buildVisionUserMessage(ask, urls)], { json: true, temperature: 0.1, maxTokens: 1200 });
    const p = extractJson(r.content || '');
    if (p) got = normalizeQa(p, missing).items.filter((x) => x && x.note !== MISSING_NOTE);
  } catch { got = []; }
  const byKey = new Map(got.map((x) => [x.key, x]));
  const still = [];
  const items = res.items.map((x) => {
    if (!x || x.note !== MISSING_NOTE) return x;
    if (byKey.has(x.key)) return { ...byKey.get(x.key), reasked: true };
    still.push(x.key);
    return { key: x.key, ok: true, note: '看不清（验收两次都没答这一项，按看不清记，审片重点看）', unanswered: true };
  });
  return { ...res, items, ...recount(items), reasked: missing, ...(still.length ? { unanswered: still } : {}) };
}

const EYELINE_EXEMPT_RE = /视频通话|直播|自拍(?:视角|镜头|模式|视频)?|对着手机自拍|猫眼|门铃|监控|对着(?:手机)?镜头|对镜头说|直视镜头说话|采访镜头|\b(?:video\s+call|livestream|live\s+stream|doorbell(?:\s+camera)?|peephole|webcam|surveillance(?:\s+camera)?|security\s+camera|selfie\b(?!\s*[-\s]?\s*stick)|interview\s+to\s+(?:the\s+)?camera)\b/i;
export function eyelineCameraStareExempt({ visual = '', subShots = '', videoPrompt = '' } = {}) {
  const txt = [visual, typeof subShots === 'string' ? subShots : JSON.stringify(subShots || ''), videoPrompt].join('\n');
  return EYELINE_EXEMPT_RE.test(txt);
}
export function isAddressedSpokenLine(line) {
  const s = String(line || '').trim();
  if (!s) return false;
  const head = s.split(/[：:]/, 1)[0];
  if (/（(心声|OS|电话|画外|旁白|系统)）|\((?:心声|OS|电话|画外|旁白|系统)\)/i.test(head)) return false;
  if (/^(?:系统|旁白|广播|画外音)$/.test(head.trim())) return false;
  return true;
}
export function hasAddressedSpokenLine(lines) {
  return Array.isArray(lines) && lines.some(isAddressedSpokenLine);
}
export function qaKeysFor(spec) {
  const sp = typeof spec === 'string' ? { space: spec } : (spec || {});
  const ks = ['blocking', 'landmarks', 'crowd', 'duplicates'];
  if (sp.costumes && sp.costumes.length) ks.push('costume');
  if (sp.cutback) ks.push('cutback');
  if (sp.screenHidden) ks.push('screen');
  if (sp.review && sp.review.length) ks.push('review');
  if (sp.faceImages) ks.push('identity');
  if ((sp.mustSee && sp.mustSee.length) || (sp.mustSight && sp.mustSight.length) || sp.textHint) ks.push('text');
  ks.push('skin');
  ks.push('hazard');
  if (sp.lines && sp.lines.length) ks.push('speaker');
  if ((sp.lines || []).some((l) => LIPSYNC_LINE_RE.test(String(l)))) ks.push('lipsync');
  if (hasAddressedSpokenLine(sp.lines) && !sp.eyelineExempt) ks.push('eyeline_camera_stare');
  if (!sp.uiInsert) ks.push('panel');
  return ks;
}
/** 验收 note 自己说这一项没问题（「本项无问题」「未见异常」），且没有说哪里错。纯函数。 */
export function noteSaysFine(note) {
  const t = String(note || '');
  if (!/(本项无问题|本项没有问题|无问题|没有问题|未见(明显)?(问题|异常)|均符合|都符合)/.test(t)) return false;
  return !/(不符|不一致|不对|不过|多出|多了|缺|少了|错|重复|分身|变成|换成|但是|但|却)/.test(t);
}
export function normalizeQa(raw, keys = ['blocking', 'landmarks', 'crowd', 'duplicates']) {
  const items = (Array.isArray(raw && raw.items) ? raw.items : []).map((x) => {
    // 重复以逐帧数出来的人数为准：数到两个以上却判「过」的，改成没过
    const c = x && x.key === 'duplicates' && Array.isArray(x.counts) ? x.counts.filter((k) => k && Number(k.n) >= 2) : [];
    if (!c.length || x.ok !== true) return x;
    return { ...x, ok: false, kind: x.kind || 'clothes', note: c.slice(0, 4).map((k) => '第 ' + k.frame + ' 帧有 ' + k.n + ' 个人穿着和' + k.name + '同款同色的上衣和下装').join('；') + (x.note ? '（' + x.note + '）' : '') };
  });
  // 心声嘴动以逐帧开合记录为准（12-13 空跑：note 写「全闭、没开合」却判不过）：开闭交替两次以上不过，否则过；没给记录就按模型自己的判
  for (let i = 0; i < items.length; i++) {
    const x = items[i]; if (!x || x.key !== 'lipsync' || typeof x.mouth !== 'string') continue;
    const seq = [...x.mouth].filter((ch) => ch === '开' || ch === '闭');
    if (seq.length < 3) continue;
    let flips = 0; for (let k = 1; k < seq.length; k++) if (seq[k] !== seq[k - 1]) flips++;
    items[i] = { ...x, ok: flips < 2, note: '开合 ' + x.mouth + '（交替 ' + flips + ' 次）' + (x.note ? '：' + x.note : '') };
  }
  // note 自己写了没问题却判不过（12-14 抽查 8-15、15-25）：按过
  for (let i = 0; i < items.length; i++) { const x = items[i]; if (x && x.ok !== true && noteSaysFine(x.note)) items[i] = { ...x, ok: true, note: String(x.note || '') + '（note 写了没问题，按过）' }; }
  const byKey = new Map(items.filter((x) => x && keys.includes(x.key)).map((x) => [x.key, { key: x.key, ok: x.ok === true, note: String(x.note || ''), ...(x.key === 'duplicates' && x.ok !== true && ['person', 'clothes'].includes(x.kind) ? { kind: x.kind } : {}) }]));
  const out = keys.map((k) => byKey.get(k) || { key: k, ok: false, note: MISSING_NOTE });
  return { verdict: out.every((x) => x.ok) ? 'pass' : 'fail', items: out, failed: out.filter((x) => !x.ok).map((x) => (NAME_ZH[x.key] || x.key) + '：' + x.note) };
}

/** 某一项三取二：第一次的结论加上另外几次的同一项，多数定 ok，说明取多数那边的第一条，记票数；重复项没过时 kind 取多数（同票 person 优先）。纯函数。 */
export function voteItem(res, more, key = 'crowd') {
  const items = (res && res.items) || [];
  const i0 = items.findIndex((x) => x && x.key === key);
  if (i0 < 0 || !Array.isArray(more) || !more.length) return res;
  const all = [items[i0], ...more];
  const bad = all.filter((x) => x.ok !== true);
  const ok = bad.length * 2 < all.length;
  const pick = all.find((x) => (x.ok === true) === ok) || items[i0];
  let kind = pick.kind;
  if (!ok && key === 'duplicates') { const nP = bad.filter((x) => x.kind === 'person').length, nC = bad.filter((x) => x.kind === 'clothes').length; kind = nP >= nC && nP ? 'person' : nC ? 'clothes' : pick.kind; }
  const out = items.slice(); out[i0] = { ...pick, ok, ...(kind ? { kind } : {}), note: String(pick.note || '') + '（' + (NAME_ZH[key] || key) + ' ' + all.length + ' 次里 ' + (all.length - bad.length) + ' 次过）', votes: all.map((x) => x.ok === true) };
  return { ...res, items: out, verdict: out.every((x) => x.ok) ? 'pass' : 'fail', failed: out.filter((x) => !x.ok).map((x) => (NAME_ZH[x.key] || x.key) + '：' + x.note) };
}
export const voteCrowd = (res, more) => voteItem(res, more, 'crowd');

const sceneRoot = (id, get) => { const a = id ? get(id) : null; return a ? (a.parent_id || a.id) : ''; };
/** 本章前面同一地点（场景资产同根：「牡丹厅包厢」和「牡丹厅包厢·宴中满座」算同一地点）的最近一镜。纯函数，测试直接用。 */
export function prevSameLocationShot(shot, shots, getAsset) {
  const root = sceneRoot((shot.scene_ids || [])[0], getAsset);
  if (!root) return null;
  // 屏幕插入镜不当切回对照（12-12 12-14：对照帧是 12-13 的手机卡，验收把它当成本镜画面，「白底手机卡还在」判了两次不过）
  const cands = (shots || []).filter((s) => s && s.id !== shot.id && s.chapter === shot.chapter && s.status !== 'obsolete' && !isUiInsert(s) && Number(s.idx) < Number(shot.idx) && sceneRoot((s.scene_ids || [])[0], getAsset) === root);
  cands.sort((a, b) => Number(b.idx) - Number(a.idx));
  return cands[0] || null;
}
/** Rule 26E：本场同地点最早成立的首个锚点镜（跳过作废与插入镜；若传 hasVideo 则只选已有有效成片的镜）。 */
export function anchorSameLocationShot(shot, shots, getAsset, { hasVideo = null } = {}) {
  const root = sceneRoot((shot.scene_ids || [])[0], getAsset);
  if (!root) return null;
  const cands = (shots || []).filter((s) => s && s.id !== shot.id && s.chapter === shot.chapter && s.status !== 'obsolete' && !isUiInsert(s) && Number(s.idx) < Number(shot.idx) && sceneRoot((s.scene_ids || [])[0], getAsset) === root && (!hasVideo || hasVideo(s)));
  cands.sort((a, b) => Number(a.idx) - Number(b.idx));
  return cands[0] || null;
}
/**
 * 出片提示词里人物此刻穿戴的变化句（mask off、cap off、jacket off、in his pocket…）：服装资产是整场的样子，剧情里摘口罩、脱帽
 * 写在提示词里；验收只对资产会误判（12-12 12-28：提示词写口罩已摘下放兜里，资产是戴口罩那版，验收判「没戴口罩」不过）。
 */
export function wearNowOf(prompt) {
  const out = [];
  for (const m of String(prompt || '').matchAll(/[^.;\n]*\b(?:off|removed|taken off|in (?:his|her|their) (?:pocket|hand|lap)|no longer wears?|not wearing|hangs? (?:from|around))\b[^.;\n]*/gi)) {
    const t = m[0].trim();
    if (/\b(?:mask|cap|hat|glasses|jacket|coat|tie|scarf|helmet|apron|gloves?|shoes?|blazer|sweater|hoodie)\b/i.test(t)) out.push(t.slice(0, 160));
  }
  return [...new Set(out)].slice(0, 4);
}

/** 本镜绑定的服装：['名字：描述'] 和参考图绝对路径。 */
/**
 * 本镜绑了、但整镜都不在画里的人（总导 12-14：服装验收拿不在画里的人去比，11-10 赵景程只是机位那侧、画里一人，黑 T 被判成他的衣服不对）。
 * 分镜（visual、sub_shots）里写到他的每一句都是「不入画、画外、出画」（和 presence-autobind 同一判法），
 * 或只是「<他>这侧」机位、且那一段「画里一人」→ 算不在画里。没写到的不算（可能用代词写在画里）。返回人物 id 的 Set。
 */
export function absentCharacters(shot, getAsset = (id) => Assets.get(id)) {
  const out = new Set();
  const sub = typeof shot.sub_shots === 'string' ? shot.sub_shots : (shot.sub_shots ? JSON.stringify(shot.sub_shots) : '');
  const text = [shot.visual, sub].filter(Boolean).join('\n');
  for (const cid of shot.character_ids || []) {
    const c = getAsset(cid); const name = c && String(c.name || '').split('·')[0].trim();
    if (!name || !mentions(text, name)) continue;
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const camSide = new RegExp(esc + '这侧[^｜\\n]*画里一人|画里一人[^｜\\n]*' + esc + '这侧', 'g');
    const kept = inFrameText(text, name).replace(camSide, '');
    if (!mentions(kept, name)) out.add(String(cid));
  }
  return out;
}

export function costumeSpecOf(projectId, shot, getAsset = (id) => Assets.get(id)) {
  const texts = []; const images = []; const altered = [];
  const absent = absentCharacters(shot, getAsset);
  for (const id of shot.costume_ids || []) {
    const a = getAsset(id); if (!a) continue;
    if (a.parent_id && absent.has(String(a.parent_id))) continue;   // 不在画里的人的服装不拿来比
    texts.push(a.name + '：' + String(a.description || a.prompt || '').replace(/\s+/g, ' ').slice(0, 160));
    const abs = a.image_path ? resolveProjectPath(projectId, a.image_path) : '';
    if (abs && fs.existsSync(abs)) { images.push(abs); altered.push(faceAlteringCostume(a)); }
  }
  const owners = (shot.costume_ids || []).map(getAsset).filter((a) => a && faceAlteringCostume(a) && !(a.parent_id && absent.has(String(a.parent_id)))).map((a) => String(a.name || ''));
  return { texts, images: images.slice(0, 4), faceAltered: altered.slice(0, 4), alteredNames: owners };
}

// 人物带泥膜、浓妆、面具、伤妆这类改了脸的状态（总导 12-13 24-12、15、16：验收拿状态图上那张泥脸认人，判了同一人）。
// 这类服装图送验收时只给身体（裁掉左 1/3 面部特写），认人只比干净的人物定稿图。
/** 同一镜里几个人穿同一套制服（服装资产名「·」后半相同，如「罗倩·销售工装」「夏宁·销售工装」）：[{ label, names }]（12-13 11-15 误判撞衫） */
/** 审片意见写的是改法（要改成什么样）而不是现象（旧片错在哪）（12-13 7-19：意见「开头直接切到江澈中景」被验收当成旧问题） */
export const FIX_NOTE_RE = /^[「“\s]*(?:请|要|应该?|改成|改为|换成|重写|开头直接|直接切|直接从|画里只(?:有|留)|只留|只拍|全程|不承接|不要|不许|不能|别|去掉|删掉|加上|补上|按分镜)|(?:改成|改为|换成)[^，。；]{1,40}$/;
export function reviewNoteIsFix(t) { return FIX_NOTE_RE.test(String(t || '').trim()); }

export const UNIFORM_RE = /工装|制服|校服|员工服|工作服|警服|军装|保安服|护士服|厨师服|服务员装|前台装|空乘服/;
export function uniformGroups(shot, getAsset) {
  const by = new Map();
  for (const id of (shot && shot.costume_ids) || []) {
    const a = getAsset(id); if (!a || !a.parent_id) continue;
    const label = String(a.name || '').split('·').slice(1).join('·').trim(); if (!label) continue;
    // 只认真正的制服：名字后半是工装、制服这类，或描述写了统一着装。「同学聚会装」「海鲜自助那天」是日子，不是同一套衣服
    if (!UNIFORM_RE.test(label) && !/统一工装|统一着装|统一制服|同店统一/.test(String(a.description || '').slice(0, 200))) continue;
    const owner = getAsset(a.parent_id); if (!owner) continue;
    (by.get(label) || by.set(label, []).get(label)).push(String(owner.name || ''));
  }
  return [...by].filter(([, n]) => n.length >= 2).map(([label, names]) => ({ label, names }));
}

export const FACE_ALTER_RE = /(?<!水)泥(?!土色|色)|污垢|污物|浓妆|彩妆|戏妆|面具|面罩|蒙面|伤妆|血迹|淤青|烧伤|涂黑|涂白|面膜/;
export function faceAlteringCostume(a) {
  if (!a) return false;
  const name = String(a.name || ''); const d = String(a.description || '');
  return FACE_ALTER_RE.test(name) || (/状态设定板|状态板/.test(d) && FACE_ALTER_RE.test(d.slice(0, 300)));
}

/**
 * 心声嘴动连拍时刻（总导 12-13 空跑：2 秒一帧抽不到一张一合，14-9、7-18 两条真问题都漏了）：
 * sub_shots 里写到心声／电话／画外或这几句原文的那几段，取段中间连拍 8 帧、间隔 0.2 秒；对不上段就取全片中间那一段。最多两段。
 */
export function lipBurstTimes(subShots, dur, lines = []) {
  const D = Number(dur) || 0; if (D <= 0) return [];
  const sub = typeof subShots === 'string' ? subShots : JSON.stringify(subShots || '');
  const marks = [...sub.matchAll(/(\d+(?:\.\d+)?)\s*[-–~至到]\s*(\d+(?:\.\d+)?)\s*(?:s|秒)/g)];
  const snip = (lines || []).map((l) => String(l).split(/[：:]/).slice(1).join('').replace(/[，。！？、\s「」]/g, '').slice(0, 4)).filter((x) => x.length >= 2);
  const wins = [];
  marks.forEach((m, i) => {
    const text = sub.slice(m.index, i + 1 < marks.length ? marks[i + 1].index : sub.length).replace(/[，。！？、\s「」]/g, '');
    if (LIPSYNC_BURST_TEXT_RE.test(text) || snip.some((x) => text.includes(x))) wins.push([Number(m[1]), Number(m[2])]);
  });
  const out = [];
  // 4 秒以内的短镜整条连拍（12-13 14-9：3 秒镜只连拍到前半段，人背对，后半段嘴动没拍到）
  if (D <= 4) { for (let t = 0.3; t <= D - 0.15 + 1e-6; t += 0.2) out.push(Math.round(t * 100) / 100); return out; }
  if (!wins.length) wins.push([D * 0.25, D * 0.75]);
  for (const [a, b] of wins.slice(0, 2)) {
    const c = Math.min(Math.max((Math.min(a, D) + Math.min(b, D)) / 2, 0.9), Math.max(0.9, D - 0.9));
    for (let k = 0; k < 8; k++) { const t = Math.round((c - 0.7 + k * 0.2) * 100) / 100; if (t >= 0.05 && t <= D - 0.05 && !out.includes(t)) out.push(t); }
  }
  return out;
}
/** 抽帧时刻：0.3 秒起每 2 秒一帧，最后补结尾前 0.3 秒（离上一帧不到 0.7 秒就不重复补）。 */
export function qaFrameTimes(dur, step = 2) {
  const end = Math.max(0, Number(dur) - 0.3); const out = [];
  for (let t = 0.3; t <= end + 1e-6; t += step) out.push(Math.round(t * 100) / 100);
  if (!out.length) return [Math.max(0, Math.round((Number(dur) || 0) * 50) / 100)];
  if (end - out[out.length - 1] >= 0.7) out.push(Math.round(end * 100) / 100);
  // 短片至少三帧：头、中、尾（总导 12-13 4-23：3 秒片只抽 0.3、2.3 两帧，最后 0.7 秒没看）
  if (out.length < 3 && end > 0.3) return [0.3, Math.round(((0.3 + end) / 2) * 100) / 100, Math.round(end * 100) / 100];
  return out;
}

// 分镜页会反复取列表：按文件修改时间缓存，没变就不重读
const qaCache = new Map();
function readQa(file) {
  try {
    const m = fs.statSync(file).mtimeMs; const hit = qaCache.get(file);
    if (hit && hit.m === m) return hit.v;
    const v = JSON.parse(fs.readFileSync(file, 'utf8')); qaCache.set(file, { m, v }); return v;
  } catch { return null; }
}

/** 一章（或整个项目）选用片里「重复人」没过的镜：给分镜页、章节页显示，只提醒。kind：person 同一人两次 / clothes 同款衣服 / '' 旧验收没分。 */
export function duplicateFlags(projectId, deps = {}) {
  const shots = (deps.shots || Shots.list(projectId)).filter((s) => s.status !== 'obsolete');
  const selected = deps.selectedForShot || ((id) => ShotVideos.selectedForShot(id));
  const read = deps.read || ((cand) => readQa(path.join(projectDir(projectId), 'frames', 'qa', cand + '.json')));
  const out = [];
  for (const s of shots) {
    const v = selected(s.id); if (!v) continue;
    const d = (((read(v.id) || {}).items) || []).find((x) => x && x.key === 'duplicates');
    if (d && d.ok === false && d.note !== '验收没给这一项') out.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, video_id: v.id, kind: d.kind || '', note: String(d.note || '') });
  }
  return out.sort((a, b) => a.idx - b.idx);
}

/** 本镜要读清的字：【必见：…】里的「」各条（没有「」就整段），屏幕插入镜取「插入：」后的「」。 */
// 【必见】分两种（R-010：金额、短信、关键文字，也有物件出现或消失）：写着的字逐字比；物件、车标、伤口这类东西只要求画里看得清，
// 不要求画面上有这几个字（12-13 22-4：「必见：车钥匙上的四个圈」被当成要读的字，拍到四环车标也判没过）。
// 算「字」：带引号「」的、带数字的、或那一段写着屏幕、手机、短信、纸、牌匾、字卡、光幕一类写字的地方。
const WRITTEN_PLACE = /屏幕|相册|页|手机|短信|消息|来电|微信|纸|单据|合同|发票|收据|账单|牌匾|招牌|字卡|标语|光幕|面板|卡面|显示|写着|字样|余额|到账|转账|通知|弹窗|页面|海报|横幅|彩页/;
function mustSeeEntries(shot) {
  const txt = String(shot.visual || '') + '\n' + (typeof shot.sub_shots === 'string' ? shot.sub_shots : JSON.stringify(shot.sub_shots || ''));
  const out = [];
  // 必见所在那一段：从它前面最近的换行或时间段标记（「10-14s：」）到下一个换行或时间段标记
  const segOf = (at) => {
    const marks = [...txt.matchAll(/\n|\d+(?:\.\d+)?\s*[-–~]\s*\d+(?:\.\d+)?\s*s\s*[：:]/g)].map((m) => m.index);
    const a = Math.max(0, ...marks.filter((x) => x <= at)); const b = marks.find((x) => x > at);
    return txt.slice(a, b === undefined ? undefined : b);
  };
  const add = (body, at) => {
    const q = [...body.matchAll(/「([^」]{1,40})」/g)].map((x) => x[1]);
    if (q.length) { for (const t of q) out.push({ t, written: true }); return; }
    const t = body.trim().slice(0, 40); if (!t) return;
    out.push({ t, written: /\d|[〇零一二三四五六七八九十百千万亿]+(元|块|万|亿)/.test(t) || WRITTEN_PLACE.test(t) || WRITTEN_PLACE.test(segOf(at)) });
  };
  // 不带【】的「必见：……。」也算（12-12 5-24：分镜写「必见：刚录的视频 已删除。」没加括号，验收没拿它比，相册页没字也判过）
  for (const m of txt.matchAll(/(?<!【\s*)必见\s*[：:]\s*([^。】\n]{1,40})/g)) add(m[1], m.index);
  for (const m of txt.matchAll(/【\s*必见\s*[：:]\s*([^】]+)】/g)) add(m[1], m.index);
  if (shot.mode === 'ui_insert') { const ins = String(shot.visual || '').match(/插入[：:]([^。]*)/); if (ins) { const q = [...ins[1].matchAll(/「([^」]{1,40})」/g)].map((x) => x[1]); for (const t of (q.length ? q : [ins[1].trim().slice(0, 40)])) out.push({ t, written: true }); } }
  const seen = new Set(); return out.filter((e) => e.t && !seen.has(e.t) && seen.add(e.t)).slice(0, 8);
}
/** 必见里要逐字读的字。 */
export function mustSeeOfShot(shot) { return mustSeeEntries(shot).filter((e) => e.written).map((e) => e.t); }
/** 必见里的物件、标志、身体变化：画里看得清就算，不比字。 */
export function mustSightOfShot(shot) { return mustSeeEntries(shot).filter((e) => !e.written).map((e) => e.t); }
/** 本镜台词：['谁（出声/心声/电话/画外）：话']。 */
export function dialogueLinesOfShot(shot) {
  return String(shot.dialogue || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = l.match(/^([^：:（(]{1,12})(?:[（(]([^）)]{0,12})[）)])?\s*[：:]\s*(.+)$/); if (!m) return '';
    const tag = m[2] || ''; const nameClean = m[1].trim();
    const kind = /心声|OS|内心/i.test(tag) ? '心声' : /电话|语音/.test(tag) ? '电话' : /旁白/.test(tag) || (!tag && /^旁白$/.test(nameClean)) ? '旁白' : /画外|回忆|短信|消息|微信/.test(tag) ? '画外' : '出声';  // 短信、消息由发信人的声音画外念（S-030，12-13 22-19 误判）
    return nameClean + '（' + kind + '）：' + m[3].slice(0, 30);
  }).filter(Boolean).slice(0, 6);
}
/** 静止：画面基本不动超过 minSec 秒的段（ffmpeg freezedetect，本机算，不调模型）。 */
export async function freezeSpans(abs, { minSec = 6, run = runFfmpegCapture } = {}) {
  const out = await run(['-hide_banner', '-i', abs, '-vf', 'freezedetect=n=-50dB:d=' + minSec, '-an', '-f', 'null', '-'], { captureStderr: true, timeoutMs: 120000 });
  const spans = []; let st = null;
  for (const l of String(out || '').split(/\r?\n/)) {
    const a = l.match(/freeze_start:\s*([\d.]+)/); if (a) st = Number(a[1]);
    const b = l.match(/freeze_duration:\s*([\d.]+)/); if (b && st != null) { spans.push({ start: st, dur: Number(b[1]) }); st = null; }
  }
  if (st != null) spans.push({ start: st, dur: null });
  return spans;
}

/** 验收一条候选。没有空间段的镜按分镜画面描述验（12-04 起不再跳过）。返回结论或 null（视频不在）。 */
/** 验收输入指纹：验收提示词全文＋送去的每张图的内容＋看图模型。 */
export function qaInputHash(text, files = [], cfg = null) {
  const h = crypto.createHash('sha1');
  h.update(String(text || ''));
  for (const f of files) { try { h.update(fs.readFileSync(f)); } catch { h.update('missing:' + path.basename(String(f))); } }
  const m = cfg && (cfg.vision || cfg.llm || cfg.brain) ? JSON.stringify((cfg.vision && cfg.vision.model) || (cfg.llm && cfg.llm.model) || (cfg.brain && cfg.brain.model) || '') : '';
  h.update(m);
  return h.digest('hex').slice(0, 16);
}

export async function qaClip(ctx, shot, videoRel, candId, references, deps = {}) {
  const sp = spaceOfShot(ctx.projectId, shot, references || []);
  const abs = resolveProjectPath(ctx.projectId, videoRel); if (!abs || !fs.existsSync(abs)) return null;
  const dir = deps.outDir || path.join(projectDir(ctx.projectId), 'frames', 'qa'); fs.mkdirSync(dir, { recursive: true });   // outDir：回放空跑写到别处，不动现有验收
  const info = await (deps.probe || probeVideoInfo)(abs).catch(() => ({}));
  const dur = Number(info && info.duration) || Number(shot.duration) || 5;
  const extract = deps.extract || extractFrame;
  const frames = [];
  const times = [];
  const framesMissing = [];
  // 承接上一镜的候选：开头钉的 lead_in_frames 帧导出时剪掉，验收从剪点之后抽（12-13 第22章 6 镜只挂在 0.3 秒的承接帧）
  let leadSec = 0;
  let leadFrames = 0;
  let trimHeadFrames = 0;
  try { const v = (deps.getVideo || ((id) => ShotVideos.get(id)))(candId); const n = Number(v && v.lead_in_frames) || 0; trimHeadFrames = Number(v && v.trim_head_frames) || 0; if (n > 0) { leadFrames = n; leadSec = Math.min(dur - 1, n / (Number(info && info.fps) || 24)); } } catch { leadSec = 0; leadFrames = 0; trimHeadFrames = 0; }
  leadSec = Math.max(0, leadSec);
  for (const [k, t] of qaFrameTimes(dur - leadSec).map((x) => Math.round((x + leadSec) * 100) / 100).entries()) {
    const f = path.join(dir, candId + '_t' + String(k).padStart(2, '0') + '.jpg');
    // 抽不出的重抽一次；还抽不出记进 frames_missing、写日志，不悄悄少一张（总导 12-13：输入少帧会让验收抖）
    let got = false;
    for (let a = 0; a < 2 && !got; a++) { try { await extract(abs, f, { atSec: t }); got = fs.existsSync(f); } catch { got = false; } }
    if (got) { frames.push(f); times.push(Math.round((t - leadSec) * 100) / 100); } else framesMissing.push(Math.round((t - leadSec) * 100) / 100);
  }
  if (framesMissing.length) logger.warn('成片验收抽帧缺 ' + framesMissing.length + ' 张：' + framesMissing.join('、') + ' 秒', { shot: shot.id, cand: candId });
  // 心声／电话／画外的镜：那几秒加连拍，给心声嘴动判一张一合
  let lipBurst = [];
  const vLines = (dialogueLinesOfShot(shot) || []).filter((l) => LIPSYNC_LINE_RE.test(String(l)));
  if (vLines.length) {
    const bt = lipBurstTimes(shot.sub_shots, dur - leadSec, vLines);
    for (const [k, t0] of bt.entries()) {
      const t = Math.round((t0 + leadSec) * 100) / 100;
      const f = path.join(dir, candId + '_l' + String(k).padStart(2, '0') + '.jpg');
      try { await extract(abs, f, { atSec: t }); if (fs.existsSync(f)) { frames.push(f); times.push(t0); lipBurst.push(t0); } } catch { /* 少一帧 */ }
    }
    // 按时刻排好，帧号和时刻对得上
    const order = times.map((t, i) => [t, i]).sort((x, y) => x[0] - y[0]).map(([, i]) => i);
    const f2 = order.map((i) => frames[i]); const t2 = order.map((i) => times[i]);
    frames.splice(0, frames.length, ...f2); times.splice(0, times.length, ...t2);
  }
  if (!frames.length) return null;
  const getAsset = deps.getAsset || ((id) => Assets.get(id));
  const cos = costumeSpecOf(ctx.projectId, shot, getAsset);
  // 改了脸的状态图：裁掉左 1/3 面部特写只留身体，免得验收拿状态图上的脸认人
  for (let i = 0; i < cos.images.length; i++) {
    if (!cos.faceAltered[i]) continue;
    const f = path.join(dir, candId + '_cos' + i + '_body.jpg');
    try { await (deps.cropBody || ((src, out) => runFfmpegCapture(['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-vf', 'crop=iw*2/3:ih:iw/3:0', '-frames:v', '1', out])))(cos.images[i], f); if (fs.existsSync(f)) cos.images[i] = f; } catch { /* 裁不出就用原图，认人那句照样说明不比它的脸 */ }
  }
  // 具名名单：人名＋本镜所穿（服装资产名后半），给「重复」逐人数
  const castOf = (cid) => { const c = getAsset(cid); if (!c) return ''; const k = (shot.costume_ids || []).map(getAsset).find((x) => x && x.parent_id === cid); const d = k ? String(k.name || '').split('·').slice(1).join('·').slice(0, 30) : ''; return c.name + (d ? '（' + d + '）' : ''); };
  const cast = (shot.character_ids || []).map(castOf).filter(Boolean);
  const uniforms = uniformGroups(shot, getAsset);
  // Rule 26E：本场首镜全局锚点 + 最近同地点前镜双对照（避免只比相邻 2 镜将错镜当标准一路错到底）
  let cut = null;
  let cutAnchor = null;
  try {
    const chShots = (deps.listShots || ((pid) => Shots.list(pid)))(ctx.projectId);
    const absVideoOf = (s) => {
      if (!s) return '';
      const vp = ((deps.selectedForShot || ((id) => ShotVideos.selectedForShot(id)))(s.id) || {}).video_path || s.video_path;
      const pabs = vp ? resolveProjectPath(ctx.projectId, vp) : '';
      return pabs && fs.existsSync(pabs) ? pabs : '';
    };
    const extractMid = async (s, tag) => {
      const pabs = absVideoOf(s);
      if (!s || !pabs) return null;
      const pinfo = await (deps.probe || probeVideoInfo)(pabs).catch(() => ({}));
      const f = path.join(dir, candId + '_' + tag + s.idx + '.jpg');
      await extract(pabs, f, { atSec: (Number(pinfo && pinfo.duration) || Number(s.duration) || 4) / 2 });
      return fs.existsSync(f) ? { idx: s.idx, id: s.id, file: f } : null;
    };
    const prev = prevSameLocationShot(shot, chShots, getAsset);
    const anc = anchorSameLocationShot(shot, chShots, getAsset, { hasVideo: (s) => !!absVideoOf(s) });
    if (prev) cut = await extractMid(prev, 'prev');
    if (anc && (!cut || anc.id !== prev.id)) cutAnchor = await extractMid(anc, 'anchor');
  } catch { /* 对照帧抽不出就不比这一项 */ }
  const cutFiles = [cutAnchor, cut].filter(Boolean);
  const cutbackLabel = cutAnchor && cut
    ? '倒数第 2 张是本场首镜锚点第' + cutAnchor.idx + '镜中帧，最后 1 张是最近同地点前镜第' + cut.idx + '镜中帧'
    : (cut ? '第' + cut.idx + '镜' : (cutAnchor ? '第' + cutAnchor.idx + '镜' : ''));
  // 认人（12-12 审片类 2）：本镜有名人物的人物参考图，最多 3 张
  const faces = { names: [], images: [] };
  for (const cid of shot.character_ids || []) { if (faces.images.length >= 3) break; const c = getAsset(cid); const abs = c && c.image_path ? resolveProjectPath(ctx.projectId, c.image_path) : ''; if (abs && fs.existsSync(abs)) { faces.names.push(c.name); faces.images.push(abs); } }
  const spec = { wearNow: wearNowOf(shot.video_prompt), frameTimes: times, lipBurst, space: sp && sp.zh ? sp.zh : '', visual: shot.visual || '', subShots: typeof shot.sub_shots === 'string' ? shot.sub_shots : (shot.sub_shots ? JSON.stringify(shot.sub_shots) : ''), cast, costumes: cos.texts, costumeImages: cos.images.length, cutback: cutbackLabel, cutbackCount: cutFiles.length, screenHidden: screenHiddenOf(shot, getAsset), review: [...(deps.reviewTexts || ((pid, sid) => openReviewTextsOfShot(pid, sid)))(ctx.projectId, shot.id), ...neighborNotesOf(ctx.projectId, shot, deps)],
    uiInsert: shot.mode === 'ui_insert', faceImages: faces.images.length, faceNames: faces.names, faceAltered: cos.alteredNames, uniforms, mustSee: mustSeeOfShot(shot), mustSight: mustSightOfShot(shot), textHint: shot.mode === 'ui_insert' || /屏幕|手机|牌匾|招牌|字卡|纸|单据|合同|光幕|面板/.test(String(shot.visual || '')), lines: dialogueLinesOfShot(shot), eyelineExempt: eyelineCameraStareExempt({ visual: shot.visual, subShots: shot.sub_shots, videoPrompt: shot.video_prompt }), screenSides: screenSidesOf(shot.video_prompt) };
  // 声音类审片意见（多出来的人声、英文、念错、重复念、杂音）看图判不了（12-13 26-33：只看画面就判没过，永远过不了）：从看图里拿出来，改用听写核对
  // 审片表导入的意见带整集时间码「（4:20–4:24）」，验收按本镜内时间取帧，对不上就判「不在帧内」（12-13 17-23）：去掉时间码，按整条片判
  if (spec.review && spec.review.length) spec.review = spec.review.map(stripEpisodeTc);
  const soundNotes = (spec.review || []).filter(isSoundNote);
  if (soundNotes.length) spec.review = (spec.review || []).filter((t) => !isSoundNote(t));
  const keys = qaKeysFor(spec);
  const imgs = [...frames, ...cos.images, ...faces.images, ...cutFiles.map((c) => c.file)];
  const urls = imgs.map((f) => { const im = imageToDataUrl(f); return im ? 'data:' + im.mimeType + ';base64,' + im.data : ''; }).filter(Boolean);
  // 同一条片、验收输入没变（验收提示词、送去的每张图、模型）就沿用上次的看图结论，免得同一条片这次判过下次判不过（总导 12-13 22-7：15:47 过、16:25 不过）
  const qaText = qaPrompt(spec);
  const inputHash = qaInputHash(qaText, imgs, ctx.cfg);
  const outFile = path.join(dir, candId + '.json');
  let cached = null;
  if (((ctx.cfg && ctx.cfg.generation) || {}).clipQaCache !== false && !deps.noCache) {
    try { const prev = JSON.parse(fs.readFileSync(outFile, 'utf8')); if (prev && prev.input_hash === inputHash && prev.vision && Array.isArray(prev.vision.items)) cached = prev.vision; } catch { cached = null; }
  }
  let res;
  if (cached) res = { ...cached, cached: true };
  else {
    const r = await (deps.chat || brainChat)(ctx.cfg, [{ role: 'system', content: '你是短剧成片验收员，只输出 JSON。' }, buildVisionUserMessage(qaText, urls)], { json: true, temperature: 0.1, maxTokens: 2400 });
    let parsed = null; try { parsed = extractJson(r.content || ''); } catch { parsed = null; }
    res = parsed ? normalizeQa(parsed, keys) : { verdict: 'fail', items: [], failed: ['验收输出读不出 JSON'] };
    // 人数、重复两项再看两次、三取二（总导 12-13 抖动量测：同样输入连跑 3 次人数翻 4/24、重复翻 5/26；改提示词降不下来）。别的项不动。
    // 教训（12-13 重复项试过「模型只记每个人穿什么、代码比同款」）：78 次里 37 次模型没交 people 字段，有的还写了「已记入 people」；
    // 代码判本身 0 翻转，可输入时有时无，翻得比原来还多。以后再拆「模型记录、代码判」，先空跑量字段漏交率，漏交高的不拆。
    const votes = Number((((ctx.cfg && ctx.cfg.generation) || {}).clipQaCrowdVotes) ?? 3);
    const voteKeys = ['crowd', 'duplicates'].filter((k) => keys.includes(k));
    if (parsed && voteKeys.length && votes >= 3) {
      const more = [];
      for (let v = 1; v < votes; v++) {
        try {
          const r2 = await (deps.chat || brainChat)(ctx.cfg, [{ role: 'system', content: '你是短剧成片验收员，只输出 JSON。' }, buildVisionUserMessage(qaText, urls)], { json: true, temperature: 0.1, maxTokens: 2400 });
          const p2 = extractJson(r2.content || ''); if (p2) more.push(normalizeQa(p2, keys).items);
        } catch { /* 少一票 */ }
      }
      for (const k of voteKeys) res = voteItem(res, more.map((its) => its.find((x) => x.key === k)).filter(Boolean), k);
    }
  }
  // 漏答的项单独补问一次（总导 12-15：漏答不能直接放行，也不能当没过白出一条）；补问还没答的记「看不清」、不拦，验收记录里标 unanswered，审片重点看
  if (!cached && Array.isArray(res.items) && res.items.some((x) => x && x.note === MISSING_NOTE)) res = await reaskMissing(ctx, res, qaText, urls, deps);
  const vision = { verdict: res.verdict, items: res.items || [], failed: res.failed || [] };
  // 静止（12-12 审片类 13）：本机 freezedetect，超过 6 秒画面不动就不过
  if (dur > 6.5) {
    try {
      const fz = (await (deps.freeze || freezeSpans)(abs)).filter((x) => x.dur == null || x.dur >= 6);
      const it = { key: 'still', ok: !fz.length, note: fz.length ? fz.map((x) => Number(x.start).toFixed(1) + ' 秒起画面 ' + (x.dur == null ? '到结尾' : Number(x.dur).toFixed(1) + ' 秒') + '没动').join('；') : '' };
      const items = [...(res.items || []), it];
      res = { ...res, items, verdict: items.every((x) => x.ok) ? 'pass' : 'fail', failed: items.filter((x) => !x.ok).map((x) => (NAME_ZH[x.key] || x.key) + '：' + x.note) };
    } catch { /* 算不出就不比这一项 */ }
  }
  const appendHazardFail = (note) => {
    const curItems = [...(res.items || [])];
    const hi = curItems.findIndex((x) => x && x.key === 'hazard');
    if (hi >= 0) {
      const prevH = curItems[hi];
      curItems[hi] = {
        ...prevH,
        ok: false,
        note: prevH.ok ? note : [String(prevH.note || '').trim(), note].filter(Boolean).join('；'),
      };
    } else {
      curItems.push({ key: 'hazard', ok: false, note });
    }
    res = {
      ...res,
      items: curItems,
      verdict: curItems.every((x) => x.ok) ? 'pass' : 'fail',
      failed: curItems.filter((x) => !x.ok).map((x) => (NAME_ZH[x.key] || x.key) + '：' + x.note),
    };
  };
  // 承接接缝对齐核查（EP06 #21→#22 前 22 帧锁住尾帧，f22 首生成帧却发生 180° 翻转 MSE=11586）：
  // 归入 hazard 硬项，确保 chapter-video 自动重抽与 review-fix 自动拦回重抽，零破坏既有 key 约定。
  let leadInSeam = null;
  const seamCutExempt = cutsIn(shot) || /^\s*(?:【[^】]*】[^。，\s]{0,6}\s*)?(?:闪回|跳切|黑场|硬切|直接切|快切)/.test(String(shot.visual || ''));
  if (leadFrames > 0 && !seamCutExempt) {
    try {
      const seam = await (deps.checkSeam || checkLeadInSeam)(abs, { frames: leadFrames });
      if (seam && !seam.skipped) {
        leadInSeam = seam;
        if (!seam.ok) {
          const note = seam.reason || ('承接接缝跳变（第' + (leadFrames - 1) + '→' + leadFrames + '帧 MSE=' + seam.seamMse + '，正常运动 MSE=' + seam.motionMse + '）');
          appendHazardFail(note);
        }
      }
    } catch { /* 算不出就不拦 */ }
  }
  // 片头旧底板短闪切核查（EP5 #6/#20/#21/#29、EP8 #6/#25）：无承接帧且未裁切足量头帧时检出并归入 hazard 硬项
  let headFlash = null;
  if (leadFrames === 0 && (deps.detectHeadFlash || trimHeadFrames === 0)) {
    try {
      const hf = await (deps.detectHeadFlash || detectStaticHeadFlash)(abs, {
        hasDialogue: !!String((shot.dialogue || '') + (shot.narration || '')).trim(),
      });
      if (hf && !hf.skipped && hf.found) {
        headFlash = hf;
        if (trimHeadFrames < hf.frames) {
          appendHazardFail(hf.reason || ('片头残留 ' + hf.frames + ' 帧死静态旧底板闪切，未裁切'));
        }
      }
    } catch { /* 算不出就不拦 */ }
  }
  // 有台词的镜每条候选都听写（总导 12-13 22-7：两轮兜底选中的候选缺「子骁，走吧。」，导出时音轨核对才拦下）：缺句、重复、多出人声都是硬项
  let hasLines = false;
  try { hasLines = ((ctx.cfg && ctx.cfg.generation) || {}).clipAsr !== false && (await import('../core/audio-qa.js')).expectedLines([shot]).length > 0; } catch { hasLines = false; }
  if (soundNotes.length || hasLines) {
    try {
      const it = await audioItem(abs, shot, soundNotes, { ...deps, leadSec });
      if (!it) res = { ...res, audio_skipped: '听写不可用，' + (soundNotes.length ? '声音类意见没核：' + soundNotes.join('；').slice(0, 120) : '台词没核') };
      if (it) { const items = [...(res.items || []), it]; res = { ...res, items, verdict: items.every((x) => x.ok) ? 'pass' : 'fail', failed: items.filter((x) => !x.ok).map((x) => (NAME_ZH[x.key] || x.key) + '：' + x.note) }; }
    } catch (e) { res = { ...res, audio_skipped: '听写核对没跑成：' + String((e && e.message) || e).slice(0, 120) }; }
  }
  const out = { ...res, shot_id: shot.id, chapter: shot.chapter, idx: shot.idx, video: videoRel, at: Date.now(), basis: spec.space ? 'space' : 'visual', cutback_idx: cut ? cut.idx : (cutAnchor ? cutAnchor.idx : null), ...(cutAnchor ? { cutback_anchor_idx: cutAnchor.idx } : {}), ...(leadInSeam ? { lead_in_seam: leadInSeam } : {}), ...(headFlash ? { head_flash: headFlash } : {}), ...(framesMissing.length ? { frames_missing: framesMissing } : {}), frames: frames.map((f) => path.basename(f)), frame_times: times, input_hash: inputHash, vision };
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  // 每次验收留一行，结论翻了能对出是输入变了还是同一输入判得不一样
  try { fs.appendFileSync(path.join(dir, candId + '.history.jsonl'), JSON.stringify({ at: out.at, input_hash: inputHash, cached: !!cached, verdict: out.verdict, failed: out.failed || [] }) + '\n'); } catch { /* 记不下不挡验收 */ }
  return out;
}

/**
 * 选用片验收没过的随机问题项（AUTO_NOTE_KEYS）记成审片意见：来源「成片验收」、级别 Q，章节页「审片意见」里标红，
 * 「按意见重出」会重出、再验收、再选用。只记当前选用的那条（没选中的候选不记）；同一条候选同样的结论不重复记。
 */
export function noteQaFailures(projectId, shot, candId, r, deps = {}) {
  if (!r || r.verdict === 'pass') return null;
  const sel = (deps.selectedForShot || ((id) => ShotVideos.selectedForShot(id)))(shot.id);
  if (!sel || sel.id !== candId) return null;
  const bad = (r.items || []).filter((x) => x && !x.ok && AUTO_NOTE_KEYS.includes(x.key) && x.note !== '验收没给这一项' && !(x.key === 'duplicates' && x.kind === 'clothes'));
  if (!bad.length) return null;
  const text = '成片验收（候选 ' + String(candId).slice(0, 8) + '）：' + bad.map((x) => (NAME_ZH[x.key] || x.key) + '：' + x.note).join('；').slice(0, 600);
  return (deps.add || addReviewNotes)(projectId, [{ shot_id: shot.id, text, level: 'Q', category: bad.map((x) => x.key).join(','), source: 'clip-qa' }], [shot]);
}

/** Claude 现在调不调得到（走本机登录且登录失效、或 API 暂停）：调不到返回原因，调得到返回 ''。不等、不重试。 */
export async function claudeUnavailable(cfg, deps = {}) {
  if (String(cfg?.agent?.runtime || '') !== 'claude') return '';
  const v = (deps.routeView || claudeRouteView)();
  if (v.mode === 'paused') return v.kind || 'Claude API 暂停';
  if (v.mode === 'cc' && (await (deps.loginExpired || localLoginExpired)()).expired) return '本机 Claude 登录失效';
  return '';
}

/** 验收过的新候选换成选用（等图续出用）：本镜当前选用片不是它、它还在，就选它；返回 { stale }（承接过期的下一镜）或 null。 */
export function adoptCandidate(projectId, shotId, candId, deps = {}) {
  const SV = deps.ShotVideos || ShotVideos; const S = deps.Shots || Shots;
  const cand = SV.listByShot(shotId).find((v) => v.id === candId);
  const cur = SV.selectedForShot(shotId);
  if (!cand || (cur && cur.id === candId)) return null;
  withWriteContext('clip-qa:adopt', () => { SV.setSelected(shotId, candId); S.update(shotId, { video_path: cand.video_path }); });
  let stale = [];
  try { stale = (deps.staleAfterSelect || staleAfterSelect)(projectId, S.get(shotId)) || []; } catch { stale = []; }
  logger.info('等图续出：第' + ((S.get(shotId) || {}).idx) + '镜新候选验收过，换成选用', { shot: shotId, cand: candId });
  return { stale };
}

/** 出片后后台跑（不 await）：只报不拦。Claude 调不到时不排队等（12-11：登录到期后一章几十镜的验收挂着等，换版重启就丢），记「未验收」，重新登录后用补验入口补。 */
export function qaClipInBackground(ctx, shot, videoRel, candId, references) {
  if ((ctx.cfg && ctx.cfg.generation || {}).clipQa === false) return;
  claudeUnavailable(ctx.cfg).catch(() => '').then((why) => {
    if (why) {
      const line = '第' + shot.idx + '镜成片未验收（' + why + '），出片照常；通道恢复后自动补验';
      try { markSkipped(ctx.projectId, shot, candId, why); } catch (e) { logger.warn('记未验收失败：' + e.message); }
      logger.warn(line, { shot: shot.id, cand: candId });
      try { ctx.report && ctx.report({ phase: '成片验收', detail: line }); } catch { /* 任务结束了就不报 */ }
      return null;
    }
    return qaClip(ctx, shot, videoRel, candId, references).then(async (r) => {
      if (!r) return;
      const line = '第' + shot.idx + '镜成片验收' + (r.verdict === 'pass' ? '过' : '有问题：' + r.failed.join('；'));
      try { noteQaFailures(ctx.projectId, shot, candId, r); } catch (e) { logger.warn('成片验收记审片意见失败：' + e.message); }
      (r.verdict === 'pass' ? logger.info : logger.warn)(line, { shot: shot.id, cand: candId });
      // 续出换选用和按意见重写同一口径：硬项全过就换上，提醒照记（总导 12-13 14-27：新片只卡站位、切回同地点两项提醒没换上，旧片带着关单的合同留在选用里）
      let adoptable = r.verdict === 'pass';
      if (!adoptable && ctx.adoptPassingCandidate) { try { adoptable = (await import('./review-fix.js')).acceptQa(r).ok; } catch { adoptable = false; } }
      if (adoptable && ctx.adoptPassingCandidate) { try { const a = adoptCandidate(ctx.projectId, shot.id, candId); if (a && ctx.report) ctx.report({ phase: '成片验收', detail: '第' + shot.idx + (r.verdict === 'pass' ? '镜新候选验收过，已换成选用' : '镜新候选硬项全过，已换成选用（提醒：' + String((r.failed || []).join('；')).slice(0, 120) + '）') + (a.stale.length ? '；承接它的第' + a.stale.map((x) => x.idx).join('、') + '镜要跟着重出' : '') }); } catch (e) { logger.warn('换选用失败：' + e.message); } }
      try { ctx.report && ctx.report({ phase: '成片验收', detail: line.slice(0, 600) }); } catch { /* 任务结束了就不报 */ }
    });
  }).catch((e) => logger.warn('第' + shot.idx + '镜成片验收出错：' + e.message));
}

/** 未验收：选用片还没有验收文件的镜（chapter 不传 = 全项目）。 */
export function pendingClipQa(projectId, chapter = '', deps = {}) {
  const shots = (deps.shots || Shots.list(projectId)).filter((s) => s.status !== 'obsolete' && (!chapter || s.chapter === chapter));
  const selected = deps.selectedForShot || ((id) => ShotVideos.selectedForShot(id));
  const has = deps.has || ((cand) => fs.existsSync(path.join(projectDir(projectId), 'frames', 'qa', cand + '.json')));
  const out = [];
  // 指定候选重验（12-14 23-2：没选上的 e996cf5c 要按新验收口径重判，过了再由 IC 选用）：选没选上都验
  if (Array.isArray(deps.candIds) && deps.candIds.length) {
    const getVideo = deps.getVideo || ((id) => ShotVideos.get(id)); const byId = new Map(shots.map((s) => [s.id, s]));
    for (const id of deps.candIds) { const v = getVideo(id); const s = v && byId.get(v.shot_id); if (s && v.video_path) out.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, cand: v.id, video: v.video_path }); }
    return out;
  }
  const only = Array.isArray(deps.shotIds) && deps.shotIds.length ? new Set(deps.shotIds) : null;
  for (const s of shots) {
    if (only && !only.has(s.id)) continue;
    const v = selected(s.id);
    if (!v || !v.video_path || (!deps.again && has(v.id))) continue;
    out.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, cand: v.id, video: v.video_path });
  }
  return out;
}

// 「未验收」标记（总导 12-12：验收通道不可用时出片不能悄悄当成通过）：出片后验收被跳过的候选记在 frames/qa/_skipped.json，
// 通道恢复后自动补验（autoRecheckTick），验完（有验收文件）就不再算。
const skippedFile = (projectId) => path.join(projectDir(projectId), 'frames', 'qa', '_skipped.json');
export function loadSkipped(projectId) { try { return JSON.parse(fs.readFileSync(skippedFile(projectId), 'utf8')); } catch { return {}; } }
export function markSkipped(projectId, shot, candId, why) {
  const m = loadSkipped(projectId); m[candId] = { shot_id: shot.id, chapter: shot.chapter, idx: shot.idx, why, at: Date.now() };
  fs.mkdirSync(path.dirname(skippedFile(projectId)), { recursive: true }); fs.writeFileSync(skippedFile(projectId), JSON.stringify(m, null, 1));
}
/** 被跳过、还是选用片、还没验收文件的镜（自动补验的对象）。 */
export function skippedPending(projectId, deps = {}) {
  const m = loadSkipped(projectId);
  const ids = [...new Set(Object.values(m).map((x) => x.shot_id))];
  if (!ids.length) return [];
  return pendingClipQa(projectId, '', { ...deps, shotIds: ids }).filter((x) => m[x.cand]);
}

const recheckRunning = globalThis.__icClipQaRecheck || (globalThis.__icClipQaRecheck = new Map());
/** 补验：逐镜串行验，Claude 又调不到就停。返回 { started, count } 或 { error }。 */
export async function recheckClipQa(ctx, chapter = '', deps = {}) {
  if (recheckRunning.get(ctx.projectId)) return { error: '补验正在跑', running: recheckRunning.get(ctx.projectId) };
  const why = await (deps.unavailable || claudeUnavailable)(ctx.cfg);
  if (why) return { error: '现在调不到 Claude：' + why + '，重新登录后再补验' };
  const list = pendingClipQa(ctx.projectId, chapter, deps);
  const st = { at: Date.now(), total: list.length, done: 0 };
  recheckRunning.set(ctx.projectId, st);
  (async () => {
    try {
      for (const x of list) {
        if (await (deps.unavailable || claudeUnavailable)(ctx.cfg)) break;
        const shot = (deps.getShot || ((id) => Shots.get(id)))(x.shot_id);
        if (shot) { try { const r = await (deps.qa || qaClip)(ctx, shot, x.video, x.cand, []); if (!deps.qa && deps.notes !== false) noteQaFailures(ctx.projectId, shot, x.cand, r); } catch (e) { logger.warn('补验第' + x.idx + '镜出错：' + e.message); } }
        st.done++;
      }
    } finally { recheckRunning.delete(ctx.projectId); }
  })();
  return { started: true, count: list.length };
}

// 只补听写（总导 12-14：686 条有台词的选用片从没听写过，念两遍要到导出才拦下，打断导出）：
// 选用片按章顺序逐条在 CPU 上听写，结果并进该候选的验收文件（audio 项），选用排序和导出前都能直接用；不调 Claude、不占 GPU。
// 跨重启续跑（总导 12-14：上线一次断一次）：进度以验收文件里有没有现行口径（rule）的 audio 项为准，跑过的跳过；
// 这一轮的参数、跳过的候选、硬伤镜单落盘在 frames/qa/_audio_backfill_run.json，开机时 active 的自动接着跑。
const audioRunning = new Map();
const runFile = (projectId) => path.join(projectDir(projectId), 'frames', 'qa', '_audio_backfill_run.json');
export function readAudioRun(projectId) { try { return JSON.parse(fs.readFileSync(runFile(projectId), 'utf8')); } catch { return null; } }
function writeAudioRun(projectId, run) { try { fs.mkdirSync(path.dirname(runFile(projectId)), { recursive: true }); fs.writeFileSync(runFile(projectId), JSON.stringify(run, null, 1)); } catch (e) { logger.warn('写回填进度失败：' + e.message); } }
export function audioBackfillState(projectId) { return audioRunning.get(projectId) || readAudioRun(projectId) || null; }
export function audioPending(projectId, { chapters = [], shotIds = [], again = false, multiFirst = false, rule = '', skip = [] } = {}, deps = {}) {
  const order = (deps.shots || Shots.listInNarrativeOrder(projectId)).filter((s) => s.status !== 'obsolete' && s.status !== 'deleted');
  const only = shotIds.length ? new Set(shotIds) : null;
  const chs = chapters.length ? chapters : [...new Set(order.map((s) => s.chapter))];
  const selected = deps.selectedForShot || ((id) => ShotVideos.selectedForShot(id));
  const lines = deps.lines || ((s) => dialogueLinesOfShot(s));
  const out = [];
  for (const ch of chs) for (const s of order) {
    if (s.chapter !== ch || (only && !only.has(s.id))) continue;
    if (!lines(s).length) continue;
    const v = selected(s.id); if (!v || !v.video_path) continue;
    const q = readQa(path.join(projectDir(projectId), 'frames', 'qa', v.id + '.json'));
    // 有现行口径的 audio 项算跑过（没传 rule 时有 audio 项就算）；这一轮已判定跑不了的候选不再试
    if (!again && q && (q.items || []).some((x) => x.key === 'audio' && (!rule || x.rule === rule))) continue;
    if (skip.includes(v.id)) continue;
    out.push({ shot: s, cand: v.id, video: v.video_path, n: lines(s).length });
  }
  // 两句以上台词的镜先跑（漏句、借句多出在这类），单句镜最后（总导 12-14）；同档按章顺序
  return multiFirst ? [...out.filter((x) => x.n >= 2), ...out.filter((x) => x.n < 2)] : out;
}
/** 把一条听写结果并进验收文件：替换旧 audio 项，重算 verdict / failed，留一行历史。没有验收文件就只写 audio 项、verdict 按它定。 */
export function mergeAudioItem(prev, it, extra = {}) {
  const items = [...((prev && prev.items) || []).filter((x) => x.key !== 'audio'), it];
  return { ...(prev || {}), ...extra, items, verdict: items.every((x) => x.ok) ? 'pass' : 'fail', failed: items.filter((x) => !x.ok).map((x) => (NAME_ZH[x.key] || x.key) + '：' + x.note), audio_at: Date.now() };
}
export async function startAudioBackfill(ctx, opts = {}, deps = {}) {
  if (audioRunning.get(ctx.projectId)) return { error: '补听写正在跑', running: audioRunning.get(ctx.projectId) };
  // 和 audioItem 同一份台词口径（expectedLines）：它认为没台词的镜不听写，免得报「多出人声」
  const AQ = await import('../core/audio-qa.js');
  const prevRun = opts.resume ? readAudioRun(ctx.projectId) : null;
  const params = { chapters: opts.chapters || [], shotIds: opts.shotIds || [], multiFirst: !!opts.multiFirst };
  const rule = deps.rule != null ? deps.rule : AQ.AUDIO_RULE;
  const skipped = (prevRun && prevRun.rule === rule && Array.isArray(prevRun.skipped)) ? prevRun.skipped : [];
  const list = audioPending(ctx.projectId, { ...params, again: !!opts.again && !opts.resume, rule, skip: skipped }, { ...deps, lines: deps.lines || ((s) => AQ.expectedLines([s])) });
  const st = { at: (prevRun && prevRun.at) || Date.now(), resumed: !!prevRun, rule, params, active: true, total: list.length, done: 0, bad: (prevRun && prevRun.rule === rule && prevRun.bad) || [], skipped: [...skipped] };
  audioRunning.set(ctx.projectId, st);
  writeAudioRun(ctx.projectId, st);
  const dir = path.join(projectDir(ctx.projectId), 'frames', 'qa');
  (async () => {
    try {
      for (const x of list) {
        try {
          const abs = resolveProjectPath(ctx.projectId, x.video);
          if (!abs || !fs.existsSync(abs)) { st.skipped.push(x.cand); continue; }
          const it = await (deps.audio || audioItem)(abs, x.shot, [], deps);
          if (!it) { st.skipped.push(x.cand); continue; }
          const f = path.join(dir, x.cand + '.json');
          const prev = readQa(f);
          const out = mergeAudioItem(prev, it, prev ? {} : { shot_id: x.shot.id, chapter: x.shot.chapter, idx: x.shot.idx, video: x.video, at: Date.now() });
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(f, JSON.stringify(out, null, 1));
          try { fs.appendFileSync(path.join(dir, x.cand + '.history.jsonl'), JSON.stringify({ at: Date.now(), audio_only: true, verdict: out.verdict, failed: out.failed || [] }) + '\n'); } catch { /* 记不下不挡 */ }
          if (!it.ok) st.bad.push({ chapter: x.shot.chapter, idx: x.shot.idx, shot_id: x.shot.id, cand: x.cand, note: it.note });
        } catch (e) { st.skipped.push(x.cand); logger.warn('补听写第' + x.shot.chapter + x.shot.idx + '镜失败：' + e.message); }
        st.done++;
        if (st.done % 5 === 0) writeAudioRun(ctx.projectId, st);
      }
      st.active = false;   // 跑完才关；中途重启时 active 留着，开机接着跑
    } finally {
      st.finished = st.active ? null : Date.now();
      writeAudioRun(ctx.projectId, st);
      audioRunning.delete(ctx.projectId);
    }
  })();
  return { started: true, count: list.length };
}

/** 开机：上次没跑完（active）的听写回填接着跑。 */
export async function resumeAudioBackfills(projectIds, deps = {}) {
  const out = [];
  for (const pid of projectIds || []) {
    const run = readAudioRun(pid);
    if (!run || !run.active) continue;
    try { const r = await startAudioBackfill({ projectId: pid }, { ...(run.params || {}), resume: true }, deps); out.push({ projectId: pid, ...r }); }
    catch (e) { out.push({ projectId: pid, error: e.message }); }
  }
  if (out.length) logger.info('开机续跑听写回填', { runs: out });
  return out;
}

/** 通道恢复后自动补验被跳过的镜（每拍看一次；补验在跑、通道还不通、没有待补的就不动）。 */
export async function autoRecheckTick(projectId, cfg, deps = {}) {
  if ((cfg && cfg.generation || {}).clipQa === false) return null;
  if (recheckRunning.get(projectId)) return null;
  const list = (deps.skippedPending || skippedPending)(projectId, deps);
  if (!list.length) return null;
  if (await (deps.unavailable || claudeUnavailable)(cfg)) return null;
  logger.info('验收通道恢复，自动补验 ' + list.length + ' 镜', { projectId });
  return recheckClipQa({ projectId, cfg, report: () => {} }, '', { ...deps, shotIds: list.map((x) => x.shot_id) });
}

/**
 * 每条候选一份验收结果（总导 12-12：没审片意见的镜出片后没过，原因只在 frames/qa/<候选>.json 里、哪里都看不到）。
 * 列某镜（或某章）各候选的验收结论：{ shot_id, idx, cand, selected, at, verdict, failed:[…] | null（没验收文件）}。
 */
export function candidateQa(projectId, { shotId = '', chapter = '' } = {}, deps = {}) {
  const shots = (deps.shots || Shots.list(projectId)).filter((s) => s.status !== 'obsolete' && (shotId ? s.id === shotId : (!chapter || s.chapter === chapter)));
  const list = deps.listByShot || ((id) => ShotVideos.listByShot(id));
  const read = deps.read || ((cand) => { try { return JSON.parse(fs.readFileSync(path.join(projectDir(projectId), 'frames', 'qa', cand + '.json'), 'utf8')); } catch { return null; } });
  const out = [];
  for (const s of shots) for (const v of list(s.id)) {
    const q = read(v.id);
    out.push({ shot_id: s.id, chapter: s.chapter, idx: s.idx, cand: v.id, selected: !!v.selected, at: v.created_at || null,
      verdict: q ? q.verdict || '' : null, failed: q ? (Array.isArray(q.failed) ? q.failed : []) : null });
  }
  return out;
}

/** 整章出片（chapter-video）成片验收硬项集合（12-27 Fix 1）：复用 review-fix 硬项并纳入画面字/站位/地标等直接导致返工的硬伤 */
export const CHAPTER_QA_HARD_KEYS = Object.freeze(['review', 'duplicates', 'costume', 'crowd', 'hazard', 'panel', 'audio', 'text', 'blocking', 'landmarks', 'eyeline_camera_stare']);
export function chapterQaHardKeySet() {
  const s = new Set(CHAPTER_QA_HARD_KEYS);
  if (identityHardOn()) s.add('identity');
  return s;
}

/**
 * 整章出片单镜验收硬项失败自动重抽次数上限：
 * 优先读环境变量 IC_CHAPTER_QA_RETRIES，其次 config.generation.chapterQaRetries，默认 1（最多补抽 1 次、共 2 条候选）；
 * 设为 0 或关闭 clipQa 时禁用（返回 0）。限制在 [0, 3] 防止无限占卡。
 */
export function chapterQaRetryLimit(cfg = {}, env = process.env) {
  if ((cfg && cfg.generation || {}).clipQa === false) return 0;
  const rawEnv = env && env.IC_CHAPTER_QA_RETRIES;
  if (rawEnv !== undefined && String(rawEnv).trim() !== '') {
    const n = Number(String(rawEnv).trim());
    if (Number.isFinite(n)) return Math.max(0, Math.min(3, Math.trunc(n)));
  }
  const rawCfg = cfg && cfg.generation && cfg.generation.chapterQaRetries;
  if (rawCfg !== undefined && rawCfg !== null && String(rawCfg).trim() !== '') {
    const n = Number(rawCfg);
    if (Number.isFinite(n)) return Math.max(0, Math.min(3, Math.trunc(n)));
  }
  return 1;
}

/** 提取某条验收结果中命中的硬项失败列表（排除漏答 MISSING_NOTE）。 */
export function chapterHardFailures(qa, hardSet = chapterQaHardKeySet()) {
  if (!qa || qa.verdict === 'pass') return [];
  const items = Array.isArray(qa.items) ? qa.items : [];
  if (!items.length) return [];
  return items.filter((x) => x && x.ok !== true && x.note !== MISSING_NOTE && hardSet.has(x.key));
}

/**
 * 从多条已验候选中择优（pickLightest 口径）：
 * 1) 0 硬项失败优先（同为 0 硬项失败时，总失败数越少越优先，再按候选 idx 升序）；
 * 2) 若全有硬项失败：优先不含 hazard/audio → 硬项失败数最少 → 总失败数最少 → 较新候选。
 */
export function pickBestChapterCandidate(evaluated, hardSet = chapterQaHardKeySet()) {
  if (!Array.isArray(evaluated) || !evaluated.length) return null;
  const scored = evaluated.map((entry, order) => {
    const qa = entry && entry.qa ? entry.qa : null;
    const hard = qa ? chapterHardFailures(qa, hardSet) : [];
    const items = qa && Array.isArray(qa.items) ? qa.items : [];
    const totalFail = qa ? items.filter((x) => x && x.ok !== true && x.note !== MISSING_NOTE).length : 0;
    const hasSevere = hard.some((x) => x.key === 'hazard' || x.key === 'audio');
    return {
      entry,
      order,
      hasQa: !!qa,
      hardCount: hard.length,
      totalFail,
      hasSevere: hasSevere ? 1 : 0,
    };
  });
  scored.sort((a, b) => {
    // 没跑出 QA 的条目不优先于已验证 0 硬伤的条目
    if (a.hasQa !== b.hasQa) return a.hasQa ? -1 : 1;
    if ((a.hardCount === 0) !== (b.hardCount === 0)) return a.hardCount === 0 ? -1 : 1;
    if (a.hardCount === 0) return (a.totalFail - b.totalFail) || (a.order - b.order);
    return (a.hasSevere - b.hasSevere) || (a.hardCount - b.hardCount) || (a.totalFail - b.totalFail) || (b.order - a.order);
  });
  return scored[0].entry;
}

/**
 * 整章出片单镜同步验收 + 硬项失败自动重抽 + 择优（Fix 1）：
 * - 对首批已出候选跑 clip-qa；
 * - 若有任一候选 0 硬项失败，直接择优返回（不额外占卡）；
 * - 否则在 retries 预算内用新种子追加渲染并重验，一过即停；
 * - 若全未过，按 pickBestChapterCandidate 择优；若 QA 通道不可用或抛错，安全回退为首条候选（零阻断）。
 */
export async function runChapterShotQaRetry({
  ctx,
  shot,
  initialCreated = [],
  retries = 1,
  renderMore,
  runQa,
  unavailable = claudeUnavailable,
  markSkip = markSkipped,
  report = (d) => { try { ctx && ctx.report && ctx.report({ phase: '成片验收', detail: d }); } catch {} },
  isAborted = () => !!(ctx && ctx.isAborted && ctx.isAborted()),
  hardSet = chapterQaHardKeySet(),
} = {}) {
  const created = Array.isArray(initialCreated) ? initialCreated.slice() : [];
  if (!created.length || retries <= 0) {
    return { created, winner: created[0] || null, winnerQa: null, retried: 0, skippedReason: '', qaByCandId: new Map() };
  }
  let why = '';
  try { why = await unavailable(ctx && ctx.cfg); } catch { why = ''; }
  if (why) {
    for (const c of created) {
      try { if (ctx && ctx.projectId && shot) markSkip(ctx.projectId, shot, c.id, why); } catch { /* 记不下不挡 */ }
    }
    report('第' + (shot && shot.idx) + '镜成片未验收（' + why + '），跳过自动重抽，通道恢复后自动补验');
    return { created, winner: created[0], winnerQa: null, retried: 0, skippedReason: why, qaByCandId: new Map() };
  }

  const evaluated = [];
  const qaByCandId = new Map();
  let qaCallable = false;

  const evalCand = async (cand) => {
    try {
      const qa = await runQa(cand);
      if (qa && typeof qa === 'object') {
        qaCallable = true;
        qaByCandId.set(cand.id, qa);
        evaluated.push({ cand, qa });
        return qa;
      }
    } catch (e) {
      logger.warn('第' + (shot && shot.idx) + '镜成片验收出错（不阻断出片）：' + (e && e.message ? e.message : String(e)));
    }
    evaluated.push({ cand, qa: null });
    return null;
  };

  for (const c of created) {
    if (isAborted()) break;
    await evalCand(c);
  }

  // 若验收本身没返回任何结果（例如测试环境 / 无模型），不做无意义重抽
  if (!qaCallable) {
    return { created, winner: created[0], winnerQa: null, retried: 0, skippedReason: 'qa_unavailable', qaByCandId };
  }

  const hasPassing = () => evaluated.some((e) => e.qa && chapterHardFailures(e.qa, hardSet).length === 0);
  let retried = 0;
  let nextIdx = created.reduce((m, c) => Math.max(m, Number(c.idx) || 0), -1) + 1;

  while (!hasPassing() && retried < retries && typeof renderMore === 'function') {
    if (isAborted()) break;
    const last = evaluated[evaluated.length - 1];
    const lastHard = last && last.qa ? chapterHardFailures(last.qa, hardSet) : [];
    const reasonText = lastHard.map((x) => (NAME_ZH[x.key] || x.key) + '：' + String(x.note || '').slice(0, 60)).join('；').slice(0, 260);
    retried++;
    report('第' + (shot && shot.idx) + '镜成片验收硬项未过（' + (reasonText || '硬伤') + '），自动新种子重抽第 ' + retried + '/' + retries + ' 次');
    let moreCand = null;
    try {
      moreCand = await renderMore(nextIdx++);
    } catch (e) {
      if (isAborted() || (e && e.interrupted)) break;
      logger.warn('第' + (shot && shot.idx) + '镜自动重抽失败：' + (e && e.message ? e.message : String(e)));
      report('第' + (shot && shot.idx) + '镜自动重抽第 ' + retried + ' 次失败：' + (e && e.message ? e.message : String(e)));
      break;
    }
    if (!moreCand) break;
    created.push(moreCand);
    await evalCand(moreCand);
  }

  const best = pickBestChapterCandidate(evaluated, hardSet);
  const winner = (best && best.cand) || created[0];
  const winnerQa = (best && best.qa) || null;
  if (retried > 0 && winner) {
    const wHard = winnerQa ? chapterHardFailures(winnerQa, hardSet) : [];
    if (wHard.length === 0 && winnerQa) {
      report('第' + (shot && shot.idx) + '镜自动重抽通过硬项验收，已自动选用候选 #' + (Number(winner.idx) + 1));
    } else {
      report('第' + (shot && shot.idx) + '镜自动重抽 ' + retried + ' 次后仍有硬项未过，已按硬伤最少择优候选 #' + (Number(winner.idx) + 1) + '（硬项 ' + wHard.length + ' 项）');
    }
  } else if (winnerQa) {
    const line = '第' + (shot && shot.idx) + '镜成片验收' + (winnerQa.verdict === 'pass' ? '过' : '有问题：' + (winnerQa.failed || []).join('；'));
    report(line.slice(0, 600));
  }
  return { created, winner, winnerQa, retried, skippedReason: '', qaByCandId };
}
