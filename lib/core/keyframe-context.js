import { finishText } from './scene-mv.js';

const text = (v) => typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v);
export const keyframeTextRule = 'Do not add subtitles, watermarks, workflow labels or unrelated writing/logos. Preserve physical writing and story UI explicitly required at this moment by the source or bound props. Exact text, names and amounts must come from supplied evidence; never guess missing words, identities or numbers. Scene-decoration text restrictions do not erase explicitly required story UI or prop writing.';

/** Shared evidence for image generation and review; never infer a prop phase in code. */
export function keyframeMomentContext({ shot, which, moment = '', master = {}, props = [], view = '' }) {
  const finish = finishText(master);
  const states = master.finish && typeof master.finish === 'object'
    ? Object.fromEntries(Object.entries(master.finish).filter(([k]) => /^桌面/.test(k))) : {};
  return [
    'CURRENT STILL / 当前单张：' + (which === 'last' ? 'last，镜头最后时点的末态' : 'first，镜头开始时点的初态') + '。只表现这一个时点，不把动作过程合成一张图。',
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
