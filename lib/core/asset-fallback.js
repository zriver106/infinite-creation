// 资产出图兜底放行（总导 12-14）：连着几轮只剩分寸类软项不过（身材、肌肉程度、胖瘦、配色深浅、油光），
// 模型压不住，再退也是白耗；在已出的几轮里按 IC 审图结果选最轻的一轮放行，标「兜底放行」。硬项不过照常退。
// 跟视频「两轮没过选最轻」对齐。

// 一句话里有这些就是硬项：认不认得出人、多了少了东西、错了衣服道具、错了画风文字朝向、红块色块
const HARD_RE = /脸|五官|长相|眼镜|红块|色块|腮红|红斑|亮斑|橙红|面具|浴巾|毛巾|泥|污|头发|发型|发色|发际|刘海|衣|裤|鞋|帽|配饰|首饰|道具|文字|字|水印|人数|多人|多了|少了|缺|朝向|镜像|左右|画风|动漫|插画|描边|写实|涂抹|过锐|笔触|年龄|性别|布局|三视图|视角|构图|裸露|下身|背景/;
// 分寸类软项
const SOFT_RE = /身材|体型|身形|肌|胖|瘦|壮|健身|健美|肩宽|胸厚|上臂|肩背|肩臂|线条|油光|油亮|高光|光泽|偏深|偏浅|偏暗|偏亮|肤色|底色|深浅|饱和|色调|颜色深/;
const FAIL_RE = /不符|不过|未改|没改|不对|不一致|仍|超出|偏|明显|清楚|突出|鼓起|块状|分块|分段|看不出|看不到|没有|不是|像|多出|缺/;
const PASS_RE = /(?:^|[，；\s])(?:过|对得上|一致|符合|正确|可过|基本对)(?:[。；，]|$)/;
const HEAVY_RE = /清楚|明显|突出|鼓起|块状|六块|健身|健美|壮一圈|宽厚|可数|成片/g;
const LIGHT_RE = /隐约|略|稍|轻微|淡/g;

/** 审图结论里没过的检查项拆成一句一句的毛病。 */
export function failPoints(res) {
  const out = [];
  for (const [key, c] of Object.entries((res && res.checks) || {})) {
    if (!c || c.ok !== false) continue;
    const parts = String(c.note || '').split(/[①②③④⑤⑥⑦⑧⑨]|[；;。\n]|描述\s*\d\s*[：:]/).map((s) => s.trim()).filter(Boolean);
    for (const p of parts) {
      if (!FAIL_RE.test(p)) continue;
      if (PASS_RE.test(p) && !/不符|不过|仍/.test(p)) continue;
      out.push({ key, text: p });
    }
  }
  return out;
}

/** 一句毛病是硬项还是软项：硬词优先；只有软词才算软项；两样都没有按硬项（宁可照常退）。 */
export function pointKind(text) {
  // 逗号分开的小句里，说「一致、对得上、过」的是在夸，建议改描述的不是毛病，都先去掉
  const t = String(text || '').split(/[，,]/).filter((c) => !/一致|对得上|符合|无误|正确|基本对|可过|过$|建议/.test(c) || /不一致|不符|不过/.test(c)).join('，');
  if (!t.trim()) return 'soft';
  // 「图上偏深棕褐，比底图浅色底明显深」这类肤色深浅是软项；「看不出泥膜」是硬项
  const hard = HARD_RE.test(t.replace(/底图|描述|退回|人工/g, ''));
  const soft = SOFT_RE.test(t);
  if (soft && !hard) return 'soft';
  if (soft && hard && /肤色|底色/.test(t) && !/泥|红块|色块|橙红|亮斑|脸型|五官/.test(t)) return 'soft';
  return 'hard';
}

/** 一轮审图的分级：硬项、软项、轻重分（软项条数 ×2 + 重词数 − 轻词数）。审过的一轮 hard/soft 都空。 */
export function gradeRound(res) {
  if (!res) return null;
  if (res.verdict === 'pass') return { pass: true, hard: [], soft: [], score: 0 };
  const pts = failPoints(res);
  const hard = pts.filter((p) => pointKind(p.text) === 'hard');
  const soft = pts.filter((p) => pointKind(p.text) === 'soft');
  const words = soft.map((p) => p.text).join('；');
  const score = soft.length * 2 + (words.match(HEAVY_RE) || []).length - (words.match(LIGHT_RE) || []).length;
  return { pass: false, hard, soft, score, empty: !pts.length };
}

/** 已出的各轮里挑兜底放行的一轮：只剩软项（没硬项、拆得出毛病），分最低，同分取后面的轮。没有就 null。 */
export function pickFallback(rounds) {
  const ok = rounds.filter((r) => r && r.grade && !r.grade.pass && !r.grade.empty && !r.grade.hard.length && r.grade.soft.length && r.file);
  if (!ok.length) return null;
  ok.sort((a, b) => a.grade.score - b.grade.score || b.round - a.round);
  return ok[0];
}
