// 成片验收的「重复人」提醒（后端 lib/agent/clip-qa.js duplicateFlags）。只提醒，不拦。
import { idxRanges } from './sceneGaps.js';

export const DUP_LABEL = { person: '重复人', clothes: '同款衣服', '': '疑似重复' };
export const dupLabel = (d) => DUP_LABEL[(d && d.kind) || ''] || DUP_LABEL[''];
/** [{idx,kind}] → ['重复人：第 3、7 镜', '同款衣服：第 9 镜']，没有返回 [] */
export function dupLines(list) {
  return ['person', '', 'clothes'].map((k) => {
    const idx = (list || []).filter((d) => ((d && d.kind) || '') === k).map((d) => d.idx);
    return idx.length ? DUP_LABEL[k] + '：第 ' + idxRanges(idx) + ' 镜' : '';
  }).filter(Boolean);
}
