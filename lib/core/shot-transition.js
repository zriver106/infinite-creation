// One explicitly declared editorial cut, not an alternative way to plan a long move.
// The owning shot is authoritative: model-authored rig metadata cannot authorize CUT.
// Ignore only a complete prohibition, never an explicit CUT@ declaration or a
// double negative. Chinese production prose commonly says "无镜内CUT".
export function withoutCutProhibitions(text) {
  return String(text || '').replace(/(^|[，,。；;\n/·：:、])\s*(?:(?:全程|全镜|本镜|镜内)\s*)?(?:无|没有|禁止|不得|不要|不允许|不)\s*(?:任何|镜内)?\s*CUT(?=$|[\s，,。；;/·：:、])/gi, '$1');
}

export function transitionOfShot(shot) {
  const raw = String(shot?.camera || '');
  // Keep the existing strict contract when any explicit timing is present;
  // a contradictory prohibition must not make that declaration look valid.
  const camera = /\bCUT\s*@/i.test(raw) ? raw : withoutCutProhibitions(raw);
  const mentions = camera.match(/\bCUT\b/gi) || [];
  if (!mentions.length) return { type: 'continuous' };
  // Legacy prose remains readable and keeps the old continuous constraints.
  // Only the new explicit CUT@ contract opts into strict parsing/relaxed travel.
  if (!/\bCUT\s*@/i.test(camera)) return { type: 'continuous', review_needed: true, review_note: '旧 CUT 切点未结构化，待复核；保留原连续机位校验，不猜切点、不授权跨机位跳转。' };
  const m = /^\s*CUT@([0-9]+(?:\.[0-9]+)?)s(?=\s|[·|｜:：]|$)/i.exec(camera);
  if (!m || mentions.length !== 1) throw new Error('显式 CUT@ 仅支持一次合法切点（例如 CUT@2s）；非法或多个显式切点须先复核分镜');
  const at = Number(m[1]); const duration = Number(shot?.duration);
  if (!Number.isFinite(duration) || !(at > 0 && at < duration)) throw new Error('CUT 切点必须严格位于分镜时长之内');
  if (!['', 'auto', 'reference'].includes(String(shot?.mode || ''))) throw new Error('CUT 仅支持 reference 工作流加首尾锚点，不能使用 first_last/image/text 模式');
  return { type: 'cut', at_seconds: at };
}

export function transitionOfRig(shot, rig) {
  const expected = transitionOfShot(shot);
  const actual = rig?.transition || { type: 'continuous' };
  if (actual.type !== expected.type || (actual.type === 'cut' && actual.at_seconds !== expected.at_seconds)
    || (actual.type === 'continuous' && actual.at_seconds != null)) {
    throw new Error('rig.transition 必须与所属分镜 camera 的显式 CUT 声明一致；无声明按连续镜头校验');
  }
  if (expected.type === 'cut' && (!rig?.first || !rig?.last)) throw new Error('单次 CUT 必须同时具有首段 first 与末段 last 机位');
  return expected;
}

const tag = (which) => `IC_CUT_${which.toUpperCase()}`;
export const cutSection = (which, text) => `[[${tag(which)}]]\n${text}\n[[/${tag(which)}]]`;
const sectionRE = (which) => new RegExp('\\[\\[' + tag(which) + '\\]\\]([\\s\\S]*?)\\[\\[/' + tag(which) + '\\]\\]', 'g');
export function cutSectionText(text, which) {
  return [...String(text || '').matchAll(sectionRE(which))].map((m) => m[1]).join('\n');
}

// Unlike the continuous-scene shorthand, an overview prefix alone is insufficient:
// both time-scoped sections must survive, including their distinct camera geometry.
export function ensureCutSpace(text, core) {
  if (!String(core).includes('[[IC_CUT_FIRST]]')) return null;
  let result = String(text || ''); let added = false;
  const norm = (s) => String(s).replace(/[\s\p{P}\p{S}]+/gu, '');
  for (const which of ['first', 'last']) {
    const body = cutSectionText(core, which).trim();
    if (!body) throw new Error('CUT 空间说明缺少首段或末段');
    const current = cutSectionText(result, which);
    // Actor sentences may be interleaved and names legitimately substituted.
    // Require every geometry sentence within its own time scope, not one
    // contiguous string spanning the mutable actor descriptions.
    if (current && body.split(/(?<=\.)\s+/).every((sentence) => norm(current).includes(norm(sentence)))) continue;
    added = true;
    if (current) result = result.replace(sectionRE(which), (_, old) => cutSection(which, body + '\n' + old.trim()));
    else {
      const block = cutSection(which, body) + '\n';
      // Keep chronological order when repairing a missing tail section.
      const first = which === 'last' ? sectionRE('first').exec(result) : null;
      if (first) {
        const end = first.index + first[0].length;
        result = result.slice(0, end) + '\n' + block + result.slice(end);
        continue;
      }
      const m = /detailed_description:\s*\n/.exec(result);
      result = m ? result.slice(0, m.index + m[0].length) + block + result.slice(m.index + m[0].length) : block + result;
    }
  }
  return { text: result, added };
}

export function scopedSpatialChecks(text, space, checker, names = {}) {
  if (!space?.segments) return checker(text, space?.facings || [], names);
  const errors = space.segments.flatMap((segment) => {
    const body = cutSectionText(text, segment.which);
    if (!body) return ['CUT 缺少 ' + segment.which + ' 分段空间说明，不能按全镜判断朝向'];
    return checker(body, segment.facings, names).map((s) => segment.which + '：段内朝向与端点快照不同，需核动作时序（有依据的段内转向不算错误）：' + s);
  });
  const outside = String(text || '').replace(sectionRE('first'), '').replace(sectionRE('last'), '');
  const ambiguous = [...new Set(space.segments.flatMap((s) => checker(outside, s.facings, names)))];
  return [...errors, ...ambiguous.map((s) => 'CUT 标记外的方向描述缺少时间范围：' + s)];
}

export function cutProductionPrompt(text, shot, rig) {
  const t = transitionOfRig(shot, rig);
  if (t.type !== 'cut') return String(text || '');
  const prompt = String(text || '');
  if ([...prompt.matchAll(/<d>([\s\S]*?)<\/d>/g)].some((m) => /\[\[\/?IC_CUT_/.test(m[1]))) throw new Error('CUT 分段标记不得进入对白');
  // Dialogue is immutable: a spoken phrase such as "no cuts" is not a camera rule.
  const clean = prompt.split(/(<d>[\s\S]*?<\/d>)/g).map((part) => {
    if (part.startsWith('<d>')) return part;
    const instructions = part.replace(/The whole shot is one continuous camera move from the opening frame to the final keyframe, with no cut and no dissolve\.?/gi, '')
      .replace(/\[\[\/?IC_CUT_(?:FIRST|LAST)\]\]/g, '');
    if (/\bno cuts?\b|\bwithout (?:any )?cuts?\b|\bone continuous camera move\b/i.test(instructions)) throw new Error('CUT 提示词仍含不切镜的冲突要求，须先重写');
    return instructions;
  }).join('').trimEnd();
  return clean + `\nAt exactly ${t.at_seconds} seconds, make ONE hard editorial cut from the first camera view to the second camera view. Do not travel or morph between the two camera positions. The opening keyframe is the whole-shot opening actor/state anchor; the final keyframe is the whole-shot final actor/state anchor, not automatically the cut-entry state. Use the corresponding camera view within each segment while actors perform the authored intermediate action and reach the final state at the authored end time. Keep the original speaker identities, dialogue and voice references. Follow the authored speech windows within their own segment; do not extend speech across the cut or transfer the voice or lip movement to the reaction character. Only the authored non-vocal ambience may bridge the cut. No dissolve. Timing and segment labels are production instructions, never visible text or spoken words.`;
}
