// _MV 的戏份说明（总导 12-12 第22章：梅园正门门前_MV 审图判需人工，「戏份说明不全」）。
// 根因：分镜资产检查自动建的 _MV 行没带 note_key / location_id（底图那一行有），派单推「本格可见清单」和审图都读不到说明。
// ① 建行时、② 工作台每拍补：从底图那一行继承 note_key、location_id。
// ③ 派 _MV 前核说明齐不齐（布局表、出入口、机位、站位或动线）；不齐由调用方起资产分析补写，补完再派。
import { getGapList, mergeGapList } from './asset-gaps.js';
import { getSceneNote } from './scene-notes.js';
import { withWriteContext } from './index.js';

const isMvRow = (x) => x && x.kind === 'scene' && /_MV$/.test(String(x.name || ''));

/** 底图那一行（base_ref 指的资产对应的缺图单行）。 */
export function baseRowOf(row, items) {
  const b = row && row.base_ref;
  if (!b) return null;
  return (items || []).find((x) => x !== row && x.status !== 'void' && ((b.asset_id && x.asset_id === b.asset_id) || (b.name && x.name === b.name))) || null;
}

/** 这一行的戏份说明 key：自己有就用自己的，没有就用底图那一行的。 */
export function noteKeyOf(row, items) {
  if (row && row.note_key) return row.note_key;
  const base = baseRowOf(row, items);
  return (base && base.note_key) || '';
}

/** 补 _MV 行缺的 note_key / location_id（从底图那一行继承）。返回补了的行名。 */
export function fillMvNoteKeys(projectId, { jobId = 'mv-note-key' } = {}) {
  const items = getGapList(projectId).items || [];
  const fix = [];
  for (const x of items) {
    if (!isMvRow(x) || x.status === 'void' || (x.note_key && x.location_id)) continue;
    const base = baseRowOf(x, items);
    if (!base || (!base.note_key && !base.location_id)) continue;
    fix.push({ ...x, note_key: x.note_key || base.note_key || '', location_id: x.location_id || base.location_id || '' });
  }
  if (!fix.length) return [];
  withWriteContext('job:' + jobId, () => mergeGapList(projectId, { items: fix }, { job_id: jobId }));
  return fix.map((x) => x.name);
}

// 派 _MV 前要有的四样（asset-image ③「开做前要有的东西」）
const NEEDS = [
  ['布局表', /布局表|固定陈设|固定物|座位|座椅|座次/],
  ['出入口', /出入口|门、窗|门窗|车门/],
  ['机位和朝向', /机位/],
  // B、C 格各自的站点和朝向（12-13 龙津前院、学生街服装店：说明只写了 A 的机位，B/C 推不出、连退三轮）
  ['B 格机位', /B\s*(?:格|机位)?[^。\n|｜]{0,8}(?:在|：|:)[^。\n]{0,80}朝/],
  ['C 格机位', /C\s*(?:格|机位)?[^。\n|｜]{0,8}(?:在|：|:)[^。\n]{0,80}朝/],
  ['站位或动线', /站位|动线/],
];
/** 说明里缺哪几样（说明不存在就四样都缺）。 */
export function mvNoteGaps(text) {
  const t = String(text || '');
  return NEEDS.filter(([, re]) => !re.test(t)).map(([n]) => n);
}

/** 某 _MV 行的说明缺项：{ key, missing:[…] }。不是 _MV 行返回 null。 */
export function mvNoteStatus(projectId, row, items = null) {
  if (!isMvRow(row)) return null;
  const key = noteKeyOf(row, items || getGapList(projectId).items || []);
  const text = key ? ((getSceneNote(projectId, key) || {}).text || '') : '';
  return { key, missing: mvNoteGaps(text) };
}
