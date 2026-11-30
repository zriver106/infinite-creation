// 首尾帧控制 S4（最小版）：一张关键帧交视频模型前的审图。视觉模型按临时规则「首尾帧控制审图」第三节五条给结论，
// 不自动修、不换种子（第二批再做）。结论存 shots.keyframe_review，审过才允许挂到首/尾帧槽位。
import fs from 'node:fs';
import { imageToDataUrl } from '../core/index.js';
import { buildVisionUserMessage, extractJson } from '../core/llm.js';
import { brainChat } from './brain.js';
import { keyframeTextRule, whiteboxSpatialContract } from '../core/keyframe-context.js';
import { uiReviewError } from '../core/ui-master.js';

export const REVIEW_KEYS = Object.freeze(['openings', 'costume', 'faces', 'props', 'positions']);
const KEY_NAME = { openings: '门窗开口', costume: '服装颜色', faces: '人物身份与背景人', props: '桌面物件与道具', positions: '人物位置' };

/** 审图提示词（纯函数，测试直接看）。 */
export function reviewPrompt({ which, openings = [], costumes = [], props = [], people = [], sceneName = '', sceneContext = '', uiProjection = null, stage = 'final' }) {
  const lines = [];
  lines.push('你是首尾帧审图员，只看图、只按下面五条判，任何一条不过就整张不过。图 1 是待审的' + (which === 'last' ? '尾帧' : '首帧') + '，图 2 是同机位从空间母本渲出的灰模（约束结构、占地与粗遮挡，不证明精细表演或材质）' + (costumes.length ? '，之后依次是人物定妆图' : '') + '。');
  lines.push(whiteboxSpatialContract);
  if (stage === 'scene') lines.push('当前只审场景底图阶段：所有实际可见占位必须已经变成自然人体及真实场景材质（不为被真实前景遮住的代理补头或挪人），不能仍是方块人、塑料积木或灰模。此阶段尚未逐人绑定脸部身份，不按具体身份长相退回；costume 项核源文明确的衣服颜色款式，不要求未提供的定妆细节。其余四项仍严格检查：座位、朝向、前后遮挡、谁的哪只手接触谁，以及当下道具状态必须成立；这些错误不能留给后续换脸解决。场景底图通过也不代表最终人物关键帧通过。');
  if (sceneName) lines.push('场景：' + sceneName + '。');
  if (sceneContext) lines.push('生成与审图共用的本帧依据（按当前端点核对，不能把未来动作或互斥阶段强加到本帧）：\n' + sceneContext);
  lines.push('文字与剧情 UI 按 props 项复核：只排除额外字幕、水印、流程字和无关文字；本帧源文或绑定道具明确要求的实物文字、剧情 UI 应保留，不能作为“有字”一概拒绝。姓名、金额和具体字样须有已有依据，不得猜写；未给内容时记录不确定性。' + keyframeTextRule);
  lines.push('1. 门窗开口（openings）：画面里每个门、窗、玻璃开口都要能在母本门窗清单里找到；母本里没有的开口，哪怕只是像窗，一律不过；玻璃隔断后面透出室外景色、母本里那面墙不是外窗的，也不过。同时核本机位依据中明确的门扇、把手、窗帘和当前外景状态，不能仅凭清单里有同名门窗就放过细节差异。母本门窗清单：' + (openings.length ? openings.join('；') : '（清单为空：画面里出现任何窗都不过）'));
  lines.push('2. 服装颜色（costume）：' + (stage === 'scene' ? '核本端源文明确的衣服颜色和款式；未提供的身份定妆细节留到最终人物审查。' : '每个剧中人物的服装颜色、款式对照定妆图逐项比，偏色（例如灰蓝出成纯灰）就不过。') + '人物：' + (costumes.length ? costumes.map((c, i) => c.name + '（定妆图 ' + (i + 3) + '）：' + (c.desc || '')).join('；') : stage === 'scene' ? '按本端源文人物核对，未附身份图' : '（无剧中人物）'));
  lines.push('3. 人物身份与背景人（faces）：' + (stage === 'scene' ? '此阶段具体身份尚未精修，不因未绑定脸退回。' : '每名具名人物按上述姓名对应的定妆图核脸型、五官、发型与当前可见身份特征；不能仅凭衣服颜色把错误人物当作通过。小脸、遮挡及背面只核实际可辨特征，不凭想象确认；源文要求读清的身份特征若糊成无法辨认则不过。') + '不能有糊脸、马赛克脸、缺五官；身体粗朝向和灰模占位相符，鼻子只作粗朝向提示，不能据此臆造独立头转、视线目标或正脸。保持世界占员与自然遮挡，人数不增不减，不为露出被挡的人再补一个人；整桌在场人数不等于画内可见人数。画边局部和被场景物件遮挡者按实际可见部分核对，不能把没有看清的眼神、手指或嘴部判作已证实。连续整图编辑还须检查未编辑人物的五官、表情及环境细节是否退化，不因目标区域改善而忽略整图变糊。');
  lines.push('4. 场景、物件与道具（props）：按本帧依据核对当下应出现的剧情道具、持有人、位置、数量和状态；绑定不等于每一端都必须入画，不把后续道具提前放到首帧。核对灰模大件及母本明确的材质、颜色、固定地标题材/位置；不能把指定材质换成别的，也不能把指定画作换成另一题材。仅核白模及本帧可见部分，不为看全物件改构图。未说明的小物件或不确定阶段不可凭猜测判错，写入 note；也不因属于某类房间就默认放过无关道具。本镜已绑道具定义：' + (props.length ? props.join('；') : '（未绑定，仍按原分镜明确写出的道具核对）'));
  lines.push('5. 人物位置与空间关系（positions）：核人物站/坐的世界锚点、桌的哪一侧、身体朝向、画面左右及相对相机的前后遮挡；这些概念不能互换。按本端源文逐项核谁的本人哪只手接触谁的哪一侧、接触点与持物归属、头/眼看向谁；不能因换机位交换牵手侧、搂腰侧或让人物看着身后的人。矩形局部重画可能覆盖另一人的手臂或桌沿，必须回看完整接触双方与前景遮挡。源文明确要求读清的嘴/手/物件看不清就不通过；未要求露全的自然遮挡不得靠移人移桌解决。白模没有精细手势时按源文核，不把中性小臂当表演答案。占位横向投影（0＝最左，1＝最右，只是投影，不是可见性证明）：' + (people.length ? people.map((p) => p.role + ' u=' + p.u).join('；') : '（无剧中人物）'));
  lines.push('观察证据边界：只有可连续追踪的肩、肘、腕及身体朝向，才能判定一只手属于谁及本人左右；上臂连接被遮的孤立手掌不能凭画面左右猜归属。可确认接触关系不成立时写具体可见缺陷，不编造被遮住的肢体。餐叉等所在区域被人或椅背遮挡、且本端未要求观众读清时，记录无法确认，不得只因未辨认就判不存在；也不得要求挪人挪物显露它。整体仍有其他已确认缺陷时照常判fail，不能用不确定性掩盖可见错误。');
  lines.push('只输出 JSON：{"verdict":"pass|fail","items":[{"key":"openings|costume|faces|props|positions","ok":true|false,"note":"一句话，写在画面哪里、错成什么"}],"fix":[{"key":"…","box":[x0,y0,x1,y1],"want":"该改成什么"}]}，box 用 0–1 的画面比例；过的项 note 可空。');
  if (uiProjection) lines.push('另审屏幕投影：最后两张分别为已采用正视UI母版和投影前同机位真实候选。整帧五项仍全部核；屏内文字逐字对母版，状态/持有人照当前端点，不得新增成功、支付或跳页。核真实手指仍在UI前、边框/反光自然、没有遮脸或改背景、文字可读且未拉伸。额外返回 ui:{state:' + JSON.stringify(uiProjection.spec.state) + ',state_ok:boolean,no_extra:boolean,geometry_ok:boolean,occlusion_ok:boolean,ownership_ok:boolean,readable:boolean,literals:[{expected:string,observed:string,ok:boolean}]}。每个要求字样都写实际读到的字：' + JSON.stringify(uiProjection.spec.literals) + '。投影参数只是待核证据，不能因为程序做过就判过：' + JSON.stringify(uiProjection.plan));
  return lines.join('\n');
}

/** 结论规整：五项缺了算不过；verdict 以各项为准（模型自己写 pass 但有一项不过，按不过）。 */
export function normalizeReview(raw) {
  const items = Array.isArray(raw && raw.items) ? raw.items : [];
  const byKey = new Map(items.filter((x) => x && REVIEW_KEYS.includes(x.key)).map((x) => [x.key, { key: x.key, ok: x.ok === true, note: String(x.note || '') }]));
  const out = REVIEW_KEYS.map((k) => byKey.get(k) || { key: k, ok: false, note: '审图没给这一项的结论' });
  return { verdict: out.every((x) => x.ok) ? 'pass' : 'fail', items: out, fix: Array.isArray(raw && raw.fix) ? raw.fix : [], failed: out.filter((x) => !x.ok).map((x) => KEY_NAME[x.key] + (x.note ? '：' + x.note : '')) };
}

const dataUrl = (abs) => { const im = abs && fs.existsSync(abs) ? imageToDataUrl(abs) : null; return im ? 'data:' + im.mimeType + ';base64,' + im.data : ''; };

/**
 * 审一张关键帧。
 * @param ctx { cfg }   @param inp { which, imageAbs, grayAbs, openings, costumes:[{name,desc,refAbs}], props, people, sceneName }
 */
export async function reviewKeyframe(ctx, inp, deps = {}) {
  const chat = deps.brainChat || brainChat;
  const required = [{ role: '待审关键帧', file: inp.imageAbs }, { role: '同机位白模', file: inp.grayAbs },
    ...(inp.costumes || []).map((c) => ({ role: c.name + '定妆图', file: c.refAbs }))];
  if (inp.uiProjection) required.push({ role: 'UI母版', file: inp.uiProjection.masterAbs }, { role: '投影前候选', file: inp.uiProjection.sourceAbs });
  // Dropping a missing middle image shifts every later identity slot. Fail
  // before vision instead of presenting the wrong person under a valid label.
  const images = required.map(({ role, file }) => { const url = dataUrl(file); if (!url) throw new Error('审图证据缺失：' + role + '：' + (file || '未绑定')); return url; });
  const r = await chat(ctx.cfg, [
    { role: 'system', content: '你是短剧首尾帧审图员。严格按给出的五条判，只输出 JSON。' },
    buildVisionUserMessage(reviewPrompt(inp), images),
  ], { json: true, temperature: 0.1, maxTokens: 1500 });
  if (r?.isError || r?.finishReason === 'length') return { verdict: 'fail', items: REVIEW_KEYS.map((key) => ({ key, ok: false, note: '审图调用失败或结果被截断' })), fix: [], failed: ['审图调用失败或结果被截断，不能采用残留的通过结论'], at: Date.now() };
  let parsed = null;
  try { parsed = extractJson(r.content || ''); } catch { parsed = null; }
  if (!parsed) return { verdict: 'fail', items: REVIEW_KEYS.map((k) => ({ key: k, ok: false, note: '' })), fix: [], failed: ['审图输出读不出 JSON'], raw: String(r.content || '').slice(0, 500), at: Date.now() };
  const normalized = normalizeReview(parsed);
  if (inp.uiProjection) {
    normalized.ui = parsed.ui;
    const problem = uiReviewError(parsed.ui, inp.uiProjection.spec, { projected: true });
    if (problem) { normalized.verdict = 'fail'; normalized.failed.push(problem); }
  }
  return { ...normalized, at: Date.now() };
}
