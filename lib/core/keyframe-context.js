import { finishText } from './scene-mv.js';

const text = (v) => typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v);
export const keyframeTextRule = 'Do not add subtitles, watermarks, workflow labels or unrelated writing/logos. Preserve physical writing and story UI explicitly required at this moment by the source or bound props. Exact text, names and amounts must come from supplied evidence; never guess missing words, identities or numbers. Scene-decoration text restrictions do not erase explicitly required story UI or prop writing.';

export const backgroundVisibilityRule = '背景可见性证据边界：世界占员、座位和总人数不得增减。代理头盒露边或头中心入画不等于真人必露，须结合前景真实头发、头姿及前后深度判断。仅当源文要求可读而未读清，或明确无遮挡的应在位置为空时，才可据此判缺人；自然遮挡下无法判定的写不确定，不据此补头或移动人物，也不宣称已确认隐藏人物确实生成。此边界不豁免已确认的移位、数量错误或无依据新增人物。';
export const whiteboxSpatialContract = [
  'WHITEBOX SPATIAL CONTRACT / 白模空间约定：This is a proxy layout for this camera and this one endpoint, not a finished appearance or detailed performance reference.',
  'World north/east/south/west belong to the fixed room. Frame left/right and nearer/farther belong to this camera. A person\'s own left/right belongs to that person, never to the viewer; a reverse view changes projection, not the hand used or the world relationship. Avoid unqualified left/right/front/behind.',
  'Preserve room geometry, floor/seat anchors, assigned occupancy and depth/occlusion order. Nose and head markings indicate only rough proxy heading. Cuboid proportions, axis-aligned limbs, colors and neutral arms do not prove exact anatomy, independent head turn, eye line, fingers, hand ownership or interpersonal contact. Identity, garment design and color come from the bound appearance references; room finish comes from the scene master.',
  'Resolve each authored interaction at this endpoint as actor + own body side + action + named target/contact point + current state. If the source specifies A\'s right hand holding B\'s left hand, keep those anatomical hands even when their screen sides reverse. Do not invent such contact when absent. Head/eyes follow only the authored target; body heading alone never authorizes looking at the camera or at the first nearby person.',
  backgroundVisibilityRule,
  'Keep foreground occluders in front. Do not move people, chairs or hands merely to expose a face or prop; a projected centre or rectangular edit area does not certify visibility or protect a crossing arm. Verify the whole resulting image, especially both people and the contact region after local edits. Unmodelled gestures must be checked against the source, not claimed to be locked by the whitebox.',
].join('\n');

/** Shared evidence for image generation and review; never infer a prop phase in code. */
export function keyframeMomentContext({ shot, which, moment = '', master = {}, props = [], view = '', spatial = '', armContacts = [], orientations = [] }) {
  const finish = finishText(master);
  const states = master.finish && typeof master.finish === 'object'
    ? Object.fromEntries(Object.entries(master.finish).filter(([k]) => /^桌面/.test(k))) : {};
  return [
    'CURRENT STILL / 当前单张：' + (which === 'last' ? 'last，镜头最后时点的末态' : 'first，镜头开始时点的初态') + '。只表现这一个时点，不把动作过程合成一张图。',
    whiteboxSpatialContract,
    orientations.length ? 'EXPLICIT ORIENTATION PROXIES / 本端点独立方向契约：下身基准、上身、头部与目光目标分别读取；显式head_yaw只让头和鼻子表达粗头向，不证明眼神。未显式的头向仍未知，不能从随身体的中性鼻子补造头转。gaze只是具名目标，不自动把身体或头转向目标。此代理没有验证真实脊柱活动度、关节、膝足或原座转身自然性；不可据此挪椅、挪人或宣称姿势已验收。世界角度仅供幕后核对，生图按当前机位分别投影，不把世界方向当画面左右。\n' + JSON.stringify(orientations) : '',
    armContacts.length ? 'EXPLICIT ARM CONTACT PROXIES / 本端点已校验的粗接触例外：仅下列具名人物本人的肩-肘-腕及目标腰面为显式结构约束。依据basis落实当前端点接触，保持本人左右手；坐标是幕后空间依据，不是可见文字。代理可被真实遮挡，不能为露手挪人。它不证明手指质量、最终服装、身份或眼神，未声明的动作仍未知。审图仍须核最终整图接触与邻人是否被错误改动。\n' + JSON.stringify(armContacts) : '',
    spatial ? 'CURRENT ENDPOINT SPATIAL EVIDENCE / 当前端点空间依据（世界位置与画面投影分开理解，不推断眼神或手势）：\n' + spatial : '',
    moment ? '当前端点说明：' + moment : '当前端点未另写说明：仅依据原分镜判断该端点，不编造动作或道具。',
    '以下整镜叙事仅作为时序依据，不是本帧全部入画的清单。首帧不能提前表现后续才发生的动作或道具状态；尾帧只落实源文中到末尾已发生的状态，不保留已结束的互斥状态。',
    '完整 shot.visual：' + text(shot?.visual),
    '完整 shot.sub_shots：' + text(shot?.sub_shots),
    '本镜已绑道具的外观定义（不是要求每件在首尾都出现）：' + (props.length ? props.join('；') : '未绑定道具资产；仍以原分镜明确写出的道具为准'),
    Object.keys(states).length ? '母本时段/阶段候选状态（互斥选项，不可同时画出）：' + JSON.stringify(states) : '',
    '按当前端点、整镜时序和源文判断哪些道具已经出现、由谁持有及位置；不得仅因房间类型补新道具，不能把画外或后续才出现的道具搬入本帧。不明确的状态保留不确定性，审图写入 note，不猜测阶段或凭空补齐。',
    keyframeTextRule,
    finish ? 'Authoritative location materials and finish / 母本固定材质：' + finish : '',
    view ? '本机位可见结构、门窗和固定地标依据：' + view : '',
  ].filter(Boolean).join('\n');
}
