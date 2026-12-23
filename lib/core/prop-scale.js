// 关键手持道具物理尺度硬锁 & 伤情单边状态持久化（Batch 4：根治道具忽大忽小/换色消失、左右脸伤情跳变）。
// 纯函数模块，不碰数据库与外部进程。

const UI_PROP_RE = /(?:UI\s*母版|光幕|屏幕|界面|正视UI|弹窗)/i;
const PROP_KEY_NAME_RE = /(?:金砖|金条|玫瑰|花束|外卖|塑料袋|纸袋|打包袋|提袋|袋|奶茶|火锅|汤锅|锅|手机|纸杯|文件|方案|包)/;
const PROP_DIM_DESC_RE = /(?:厘米|毫米|\bcm\b|\bmm\b|厚度?|掌心|巴掌|塑料|牛皮纸|梯形|长柄|英寸|公斤|克|约\s*\d)/i;
const STRICT_SCALE_NAME_RE = /(?:金砖|金条)/;
const STRICT_SCALE_DESC_RE = /(?:\d+(?:\.\d+)?\s*(?:×|x|\*)\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:厘米|毫米|cm\b|mm\b|英寸)|厚度)/i;

const PROP_SCALE_PRESENT_RE = /\b(?:palm(?:-sized)?|hand(?:-sized)?|fingers?|cm|mm|inch(?:es)?|thick(?:ness)?|chunky|heavy|solid|trapezoid(?:al)?|rectangular|bar|ingot|brick|length|width|height|size\s+of|fits?\s+in\s+(?:his|her|one|both)\s+(?:palm|hand)|roughly\s+\d|about\s+\d|compact|slim|slender|medium[- ]sized|small|large)\b|掌心|巴掌|手掌|手指|厘米|毫米|厚|宽|长约/i;

const stripAdmin = (t) => String(t || '')
  .replace(/^(?:\s*(?:我方资产ID|审核|挂在角色)[^；;\n]*[；;\n])+/g, '')
  .replace(/\r?\n?戏份说明[：:][\s\S]*$/m, '')
  .replace(/^\s*道具图(?:\s*\d+\s*张)?[：:]\s*/, '')
  .trim();

/**
 * 为关键物理道具提炼结构化尺度/外观硬锁（排除 UI 母版/光幕类资产）。
 * @returns {{ id: string, name: string, strict_scale: boolean, spec: string, scale_rule: string } | null}
 */
export function extractPropScaleLock(asset) {
  if (!asset || typeof asset !== 'object') return null;
  const name = String(asset.name || '').trim();
  if (!name || UI_PROP_RE.test(name)) return null;
  const rawDesc = stripAdmin(asset.description || '');
  if (!PROP_KEY_NAME_RE.test(name) && !PROP_DIM_DESC_RE.test(rawDesc)) return null;
  const strict_scale = STRICT_SCALE_NAME_RE.test(name) || STRICT_SCALE_DESC_RE.test(rawDesc);
  const spec = rawDesc.replace(/\s+/g, ' ').slice(0, 120);
  const scale_rule = '道具「' + name + '」物理尺度与外观硬锁（FX-033）：严格对齐道具参考图比例与外形'
    + (spec ? '（设定：' + spec + '）' : '')
    + '；提示词必须以成人手掌/手指相对比例写死长宽厚及颜色材质，禁止缩成薄片/迷你块或胀成巨物，禁止跨镜换色、换材质或凭空消失/复现。';
  return { id: String(asset.id || ''), name, strict_scale, spec, scale_rule };
}

/**
 * 检查提示词是否遗漏了带硬尺寸锁道具（strict_scale=true）的物理尺寸/比例描述。
 * 仅检查 strict_scale 道具，避免对普通无尺寸描述道具误杀。
 * @returns {string[]} 缺失尺度描述的道具名列表
 */
export function propScaleMissing(promptText, propLocks = []) {
  const strict = (propLocks || []).filter((p) => p && p.strict_scale && p.name);
  if (!strict.length) return [];
  const clean = String(promptText || '').replace(/<d>[\s\S]*?<\/d>/g, ' ');
  if (!clean.trim()) return strict.map((p) => p.name);
  if (PROP_SCALE_PRESENT_RE.test(clean)) return [];
  return strict.map((p) => p.name);
}

const INJURY_COSTUME_RE = /(?:挨耳光后|脸肿|红肿|淤青|受伤|伤妆|挂彩|血迹|带伤|包扎)/;
const INJURY_TEXT_RE = /(?:挨耳光后|脸肿|红肿|淤青|血痰|血丝|嘴角[^，。；\n]{0,6}血|唇角[^，。；\n]{0,6}血|吐[^，。；\n]{0,4}血|后槽牙|捂[左右]脸|左(?:脸|颊|嘴角|唇角)[^，。；\n]{0,6}(?:肿|红|印|痛|烫|巴掌|血)|右(?:脸|颊|嘴角|唇角)[^，。；\n]{0,6}(?:肿|红|印|痛|烫|巴掌|血)|耳光印|掌印|巴掌印|挂彩|流血|血迹|脸上带伤)/g;
const INJURY_CLEAR_RE = /(?:擦干血|擦净血|洗净|洗掉血|消肿|痊愈|养好伤|第二天|次日|几天后|一周后|数日后)/;
const INJURY_LEFT_RE = /(?:本人左侧|左脸|捂左脸|左侧脸|左颊|左嘴角|左唇角)/;
const INJURY_RIGHT_RE = /(?:本人右侧|右脸|捂右脸|右侧脸|右颊|右嘴角|右唇角)/;
const INJURY_BLOOD_RE = /(?:血痰|血丝|嘴角[^，。；\n]{0,6}血|唇角[^，。；\n]{0,6}血|吐[^，。；\n]{0,4}血|流血|血迹)/;

function inferInjurySide(text) {
  const cleaned = String(text || '')
    .replace(/画面[左右]侧?/g, '')
    .replace(/比(?:左|右)(?:脸|颊|侧|半张脸)/g, '');
  if (/本人左侧/.test(cleaned)) return 'left';
  if (/本人右侧/.test(cleaned)) return 'right';
  const lm = INJURY_LEFT_RE.exec(cleaned);
  const rm = INJURY_RIGHT_RE.exec(cleaned);
  if (lm && !rm) return 'left';
  if (rm && !lm) return 'right';
  if (lm && rm) return lm.index <= rm.index ? 'left' : 'right';
  return '';
}

const sceneIdsOf = (s) => {
  if (!s) return [];
  if (Array.isArray(s.scene_ids)) return s.scene_ids.filter(Boolean);
  try { const a = JSON.parse(s.scene_ids || '[]'); return Array.isArray(a) ? a.filter(Boolean) : []; } catch { return []; }
};
const sameSceneShots = (a, b) => {
  if (!a || !b) return false;
  const sa = new Set(sceneIdsOf(a));
  if (sa.size && sceneIdsOf(b).some((id) => sa.has(id))) return true;
  return !!(a.scene_name && b.scene_name && a.scene_name === b.scene_name);
};

/**
 * 提取本镜活跃伤情单边锁定（优先读已绑定伤妆服装资产 description 的权威单边方向与血迹，再回退同场前 3 镜 / 跨集衔接上章尾镜文本线索）。
 * @returns {{ active: boolean, side: string, has_blood: boolean, cues: string[], costumes: string[], lock_rule: string } | null}
 */
export function extractInjuryStateLock(shot, narrative = [], assetsById = null) {
  if (!shot || typeof shot !== 'object') return null;
  const lookup = (id) => {
    if (!assetsById || !id) return null;
    return assetsById instanceof Map ? assetsById.get(id) : assetsById[id];
  };
  let costumeIds = shot.costume_ids;
  if (typeof costumeIds === 'string') { try { costumeIds = JSON.parse(costumeIds || '[]'); } catch { costumeIds = []; } }
  const injuryCostumeAssets = (Array.isArray(costumeIds) ? costumeIds : [])
    .map(lookup)
    .filter((a) => a && INJURY_COSTUME_RE.test(String(a.name || '')));
  const injuryCostumes = injuryCostumeAssets.map((a) => String(a.name));

  // 权威单边方向与血迹状态：优先从已绑定伤情服装资产的 description（去管理前缀后）提取
  let costumeSide = '';
  let costumeHasBlood = false;
  for (const a of injuryCostumeAssets) {
    const desc = stripAdmin(a.description || '');
    const combined = String(a.name || '') + ' ' + desc;
    if (!costumeSide) costumeSide = inferInjurySide(combined);
    if (INJURY_BLOOD_RE.test(combined)) costumeHasBlood = true;
  }

  // 收集本镜 + 同场前 3 镜（跳过插入镜）+ 若本镜为本章首镜则看上章末镜（跨集连续）
  const windowShots = [];
  const list = Array.isArray(narrative) ? narrative.filter((x) => x && x.status !== 'obsolete') : [];
  const pos = list.findIndex((x) => x.id === shot.id);
  if (pos > 0) {
    let sameSceneCount = 0;
    let firstInChapter = true;
    for (let k = pos - 1; k >= 0; k--) {
      const p = list[k];
      if (p.mode === 'ui_insert' || /^\s*插入[：:]/.test(String(p.visual || ''))) continue;
      if (p.chapter === shot.chapter) {
        firstInChapter = false;
        if (!sameSceneShots(p, shot)) break;
        windowShots.unshift(p);
        sameSceneCount++;
        if (sameSceneCount >= 3) break;
      } else {
        // 跨集衔接：仅当本镜是本章第一条非插入实景镜，且与上章尾镜同场景或承接
        if (firstInChapter && sameSceneShots(p, shot)) windowShots.unshift(p);
        break;
      }
    }
  }
  windowShots.push(shot);

  const cues = [];
  let clearedAfter = false;
  let textSide = '';
  let textHasBlood = false;
  for (const s of windowShots) {
    const t = String(s.visual || '') + '\n' + (typeof s.sub_shots === 'string' ? s.sub_shots : '');
    const hits = [...t.matchAll(INJURY_TEXT_RE)].map((m) => m[0].trim());
    if (hits.length) {
      clearedAfter = false;
      for (const h of hits) if (!cues.includes(h)) cues.push(h);
      const sd = inferInjurySide(t);
      if (sd) textSide = sd;
      if (INJURY_BLOOD_RE.test(t)) textHasBlood = true;
    } else if (cues.length && INJURY_CLEAR_RE.test(t)) {
      clearedAfter = true;
    }
  }
  // 服装已明确绑定伤情变体时不受文本清理影响
  if (!injuryCostumes.length && (!cues.length || clearedAfter)) return null;

  const side = costumeSide || textSide;
  const hasBlood = costumeHasBlood || textHasBlood;

  const sideZh = side === 'left'
    ? '本人左侧（正面面对镜头时严格位于画面右侧 screen-right：his own anatomical left cheek and left mouth corner on the screen-right side when facing the camera, opposite side screen-left completely clean；严禁因写 left 而画到画面左侧）'
    : (side === 'right'
      ? '本人右侧（正面面对镜头时严格位于画面左侧 screen-left：his own anatomical right cheek and right mouth corner on the screen-left side when facing the camera, opposite side screen-right completely clean；严禁因写 right 而画到画面右侧）'
      : '同一受伤侧（按前镜或伤妆服装参考锁死单边本人左/右侧，注意正面镜头下与画面左右镜像相反，绝不左右翻转）');
  const bloodZh = hasBlood ? '并保持嘴角/唇边血迹状态一致（剧本未写擦拭前不得消失或突增）' : '按 FX-023 只写轮廓微肿与自然肤色、不画大片红斑或凭空添血';
  const lock_rule = '伤情单边持久化锁（FX-035）：本镜存在活跃伤情'
    + (injuryCostumes.length ? '（伤妆服装：' + injuryCostumes.join('、') + '）' : '')
    + (cues.length ? '（线索：' + cues.slice(0, 4).join('、') + '）' : '')
    + '，必须锁定' + sideZh + '，' + bloodZh + '，直至剧本明确写明擦拭、处理或转场离开。';
  return { active: true, side, has_blood: hasBlood, cues: cues.slice(0, 6), costumes: injuryCostumes, lock_rule };
}

const FURNITURE_SCENE_RE = /(?:办公|工位|隔板|餐厅|餐桌|金店|柜台|教室|会议室)/g;
const MOTION_PATH_MOVE_RE = /(?:走向|走回|走去|走出|离开|推门|进门|出门|起身|走|绕|退|跨)/g;
export const ANTI_CLIPPING_EN = 'strictly respecting solid furniture: never walk, pass, clip, or phase through desks, monitors, chairs, or cubicle partitions; exit only along open walkways or off screen in front of the desk row';

/**
 * 实体家具场景人物走动防穿模硬锁（FX-037）：
 * 仅当场景命中连续实体家具区且画面/分段含人物位移走动词时触发；非家具静态镜返回 null（0 噪音）。
 * @returns {{ active: boolean, scene_cues: string[], motion_cues: string[], en_anchor: string, rule: string } | null}
 */
export function extractMotionPathLock(shot) {
  if (!shot || typeof shot !== 'object') return null;
  const sceneBlob = [shot.scene_name, shot.visual, shot.camera].filter(Boolean).join('\n');
  const sub = typeof shot.sub_shots === 'string' ? shot.sub_shots : (shot.sub_shots ? JSON.stringify(shot.sub_shots) : '');
  const motionBlob = [shot.visual, sub].filter(Boolean).join('\n');
  const sceneHits = [...new Set([...sceneBlob.matchAll(FURNITURE_SCENE_RE)].map((m) => m[0]))];
  if (!sceneHits.length) return null;
  const motionHits = [...new Set([...motionBlob.matchAll(MOTION_PATH_MOVE_RE)].map((m) => m[0]))];
  if (!motionHits.length) return null;
  const hasPlate = !!String(shot.first_frame_path || '').trim();
  const rule = '物理防穿模与动线避障硬规（FX-037）：本镜属于实体家具区走动镜（场景：'
    + sceneHits.slice(0, 4).join('、')
    + '；动作：' + motionHits.slice(0, 4).join('、') + '）。'
    + '人物走动、转身、离场或进场必须严格沿清晰可见的空过道行进，或沿前景桌外空地直接走出画面边缘，严禁横穿实心桌面、电脑显示器、工位隔板、柜台或椅子。'
    + (hasPlate ? '本镜已挂首帧/机位底图：若底图中人物身前紧贴实心隔板、办公桌或柜台，严禁迎着镜头向前穿越阻挡物，必须先转弯沿空过道移动。' : '')
    + '英文提示词须显式写明无遮挡行进路线并附防穿模硬禁令：' + ANTI_CLIPPING_EN;
  return { active: true, scene_cues: sceneHits.slice(0, 6), motion_cues: motionHits.slice(0, 6), en_anchor: ANTI_CLIPPING_EN, rule };
}
